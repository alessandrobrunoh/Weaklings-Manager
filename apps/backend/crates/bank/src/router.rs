//! Bank routing module.
//!
//! Exposes HTTP endpoints for the Guild Bank ledger: balance, transactions, withdrawal requests,
//! and officer acceptance/payout of those requests.

use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    http::StatusCode,
    routing::{get, patch, post},
};

use crate::schemas::{
    ApiResponseBalanceSummary, ApiResponseBankAnalyticsSummary, ApiResponseGuildBankSummary,
    ApiResponseTransactionView, ApiResponseTransactionViewList, ApiResponseUnclaimedBalancesReport,
    PaginatedTransactionView,
};
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::pagination::PaginationParams;
use backend_core::responses::ApiResponse;
use backend_identity::auth::{Permission, Permissions, UserContext};
use backend_identity::tenant::{ControlDb, CurrentTenantId, TenantRegistry};

use super::alliance::{self, AllianceCaller};
use super::models::{
    AcceptWithdrawalRequest, CreateTransactionRequest, ExpireBalanceRequest,
    RejectWithdrawalRequest, TransactionFilters, TransactionView, UnclaimedBalancesReport,
    UpdateTransactionRequest, WithdrawRequest,
};
use super::service::{BankService, UNCLAIMED_OVERDUE_DAYS, UNCLAIMED_STALE_DAYS};

/// Router query parameters for the balance endpoint.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct BalanceQuery {
    /// Optional user id to view another user's balance; requires administrator privileges.
    pub user_id: Option<i64>,
}

/// Router query parameters for listing transactions, combining pagination and filtering.
///
/// The pagination fields are declared inline rather than via `#[serde(flatten)]` on
/// `PaginationParams`, since axum's `Query` extractor (backed by `serde_html_form`) cannot
/// deserialize non-string fields (e.g. `u64`) through a flattened struct from a query string.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct ListTransactionsQuery {
    /// The page number to fetch (1-indexed). Defaults to 1.
    pub page: Option<u64>,
    /// The maximum number of items per page. Defaults to 10.
    pub limit: Option<u64>,
    /// The filter query parameters.
    #[serde(flatten)]
    pub filters: TransactionFilters,
    /// Optional user id to view another user's transactions; requires administrator privileges.
    pub user_id: Option<i64>,
    /// If `true`, returns transactions for all users. Requires administrator privileges.
    pub global: Option<bool>,
}

impl ListTransactionsQuery {
    fn pagination(&self) -> PaginationParams {
        PaginationParams {
            page: self.page,
            limit: self.limit,
        }
    }
}

#[derive(serde::Deserialize)]
struct DeleteTransactionQuery {
    guild_tenant_id: Option<String>,
}

/// Creates the router for the bank module.
pub fn router() -> Router {
    Router::new()
        .route("/balance", get(get_balance))
        .route("/guild/summary", get(get_guild_summary))
        .route("/admin/summary", get(get_admin_summary))
        .route(
            "/transactions",
            get(list_transactions).post(create_transaction),
        )
        .route(
            "/transactions/{id}",
            patch(update_transaction).delete(delete_transaction),
        )
        .route("/transactions/withdraw", post(withdraw))
        .route("/transactions/withdraw/accept", post(accept_withdrawal))
        .route("/transactions/withdraw/reject", post(reject_withdrawal))
        .route("/unclaimed", get(list_unclaimed_balances))
        .route("/transactions/expire", post(expire_unclaimed_balance))
        .merge(super::bank_log::router::router())
}

/// Resolves which user's ledger to act on, honoring the admin override query param.
///
/// If `requested` is `Some(id)` different from the caller's own id, the caller
/// must hold the `BankViewOthers` permission.
async fn resolve_target_user(
    user: &UserContext,
    perms: &Permissions,
    requested: Option<i64>,
) -> Result<i64, AppError> {
    match requested {
        Some(id) if id != user.user_id => {
            user.require(perms, Permission::BankViewOthers).await?;
            Ok(id)
        }
        _ => Ok(user.user_id),
    }
}

/// Retrieve the caller's derived Guild Bank balance (or another user's, for administrators).
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if a non-administrator requests another user's balance.
#[utoipa::path(
    get,
    path = "/api/bank/balance",
    tag = "bank",
    summary = "Get the caller's Guild Bank balance (pending vs. already-requested)",
    description = "Returns two independent totals, computed live from the `transactions` table (there \
        is no stored balance column): `pending_total`/`pending_count` — owed but not yet asked for — \
        and `requested_total`/`requested_count` — asked for via `POST /transactions/withdraw` but not \
        yet paid out by an officer. Money that has been `withdrawn` is excluded from both; fetch \
        `GET /transactions?status=withdrawn` for payout history. Pass `?user_id=<id>` to view another \
        member's balance — only administrators may do this; everyone else may only omit it (defaults \
        to their own balance) or pass their own id. Rejected withdrawals are counted as pending \
        balance because the member must explicitly request them again before payout.",
    security(("session_cookie" = [])),
    params(BalanceQuery),
    responses(
        (status = 200, description = "Balance retrieved successfully", body = ApiResponseBalanceSummary),
        (status = 403, description = "Forbidden - only administrators can view another user's balance", body = ProblemDetails)
    )
)]
async fn get_balance(
    user: UserContext,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(perms): Extension<Permissions>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Query(query): Query<BalanceQuery>,
) -> Result<Json<ApiResponse<super::models::BalanceSummary>>, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        if query.user_id.is_some_and(|id| id != user.user_id) {
            user.require(&perms, Permission::BankViewOthers).await?;
        }
        let balance = alliance::get_balance(
            &control.0,
            &registry,
            &tenant.0,
            &db,
            &AllianceCaller::from_user(&user),
            query.user_id,
        )
        .await?;
        return Ok(Json(ApiResponse::new(balance)));
    }
    let target = resolve_target_user(&user, &perms, query.user_id).await?;
    let service = BankService::new();
    let balance = service.get_balance(&db, target).await?;
    Ok(Json(ApiResponse::new(balance)))
}

/// Retrieve the guild-wide aggregate of all settled Guild Bank payouts.
///
/// Returns only the aggregate `paid_total`/`paid_count` (sum over every member's
/// `withdrawn` transactions), so it does not expose any per-member data and is safe
/// to surface on every authenticated member's dashboard.
#[utoipa::path(
    get,
    path = "/api/bank/guild/summary",
    tag = "bank",
    summary = "Get the guild-wide total the Guild Bank has paid out",
    description = "Computes the sum and count of every `withdrawn` transaction across the entire \n        guild — i.e. silver the officers have already settled. `BalanceSummary` only exposes the \n        `pending`/`requested` totals per user, so this endpoint exists for the dashboard's \n        \"how much the guild has paid in total\" metric. Returns an aggregate; no individual \n        member balances leak through, so any authenticated member may call it.",
    security(("session_cookie" = [])),
    responses(
        (status = 200, description = "Guild summary retrieved successfully", body = ApiResponseGuildBankSummary)
    )
)]
async fn get_guild_summary(
    _user: UserContext,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
) -> Result<Json<ApiResponse<super::models::GuildBankSummary>>, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let summary = alliance::get_guild_summary(&control.0, &registry, &tenant.0).await?;
        return Ok(Json(ApiResponse::new(summary)));
    }
    let service = BankService::new();
    let summary = service.get_guild_summary(&db).await?;
    Ok(Json(ApiResponse::new(summary)))
}

/// Retrieve guild-wide bank analytics for the administrator panel.
#[utoipa::path(
    get,
    path = "/api/bank/admin/summary",
    tag = "bank",
    summary = "Get guild-wide Guild Bank money-flow analytics",
    description = "Returns totals and grouped source, destination, and transaction-type breakdowns for every ledger row. Requires `bank.view_others` because the response includes guild-wide member-level labels.",
    security(("session_cookie" = ["bank.view_others"])),
    responses(
        (status = 200, description = "Bank analytics retrieved successfully", body = ApiResponseBankAnalyticsSummary),
        (status = 403, description = "Forbidden - requires bank.view_others", body = ProblemDetails)
    )
)]
pub async fn get_admin_summary(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
) -> Result<Json<ApiResponse<super::models::BankAnalyticsSummary>>, AppError> {
    user.require(&perms, Permission::BankViewOthers).await?;
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let summary = alliance::get_admin_summary(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
        )
        .await?;
        return Ok(Json(ApiResponse::new(summary)));
    }
    let summary = BankService::new().get_analytics_summary(&db).await?;
    Ok(Json(ApiResponse::new(summary)))
}

/// List the caller's transactions with pagination and optional status filtering.
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if a non-administrator requests another user's transactions.
#[utoipa::path(
    get,
    path = "/api/bank/transactions",
    tag = "bank",
    summary = "List/search the caller's Guild Bank transaction history",
    description = "Every row is a single Guild Bank ledger entry owed to the caller, in any status. \
        `from_label` is a display-ready string: `\"Guild Bank\"` while `status` is `pending` or \
        `requested`, or the paying officer's user id once `status` is `withdrawn`. Filter with \
        `?status=pending`, `?status=requested`, `?status=rejected`, or `?status=withdrawn` (see \
        `TransactionStatus`); omit it to get every status. Search recipients with `search` \
        (case-insensitive display-name substring; linked Albion character names are searched before \
        falling back to the username). Sort with `sort=created_at|amount|status|to_username` \
        and `order=asc|desc` (default `created_at` desc). Standard `page`/`limit` pagination. Pass `?user_id=<id>` to view \
        another member's transactions — administrator-only, same rule as `GET /bank/balance`. Pass `?global=true` to list \
        every member's transactions instead (the officer withdrawal review queue); this requires either `bank.view_others` \
        (administrators) or `bank.withdraw.accept` (officers reviewing requested withdrawals). Pass `?split_id=<id>` to \
        list every transaction linked to one split (e.g. the split detail page) — since that spans every participant, \
        not just the caller, it requires the same permission as `?global=true`.",
    security(("session_cookie" = [])),
    params(ListTransactionsQuery),
    responses(
        (status = 200, description = "Transactions retrieved successfully", body = ApiResponse<PaginatedTransactionView>),
        (status = 403, description = "Forbidden - viewing another user's transactions requires bank.view_others, and ?global=true requires bank.view_others or bank.withdraw.accept", body = ProblemDetails)
    )
)]
async fn list_transactions(
    user: UserContext,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(perms): Extension<Permissions>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Query(query): Query<ListTransactionsQuery>,
) -> Result<Json<ApiResponse<PaginatedTransactionView>>, AppError> {
    let lists_across_users = query.global.unwrap_or(false) || query.filters.split_id.is_some();
    if lists_across_users {
        // Officers reviewing the withdrawal queue only hold `bank.withdraw.accept`,
        // not the admin-only `bank.view_others` — either is enough to list every
        // member's transactions. A `split_id` filter needs the same check: it spans
        // every participant of that split, not just the caller.
        let can_view_others = user
            .has_permission(&perms, Permission::BankViewOthers)
            .await;
        let can_review_withdrawals = user
            .has_permission(&perms, Permission::BankWithdrawAccept)
            .await;
        if !can_view_others && !can_review_withdrawals {
            return Err(AppError::missing_permission(&[
                Permission::BankViewOthers.as_str(),
                Permission::BankWithdrawAccept.as_str(),
            ]));
        }
    } else if query.user_id.is_some_and(|id| id != user.user_id) {
        user.require(&perms, Permission::BankViewOthers).await?;
    }

    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let paginated = alliance::list_transactions(
            &control.0,
            &registry,
            &tenant.0,
            &db,
            &AllianceCaller::from_user(&user),
            query.user_id,
            lists_across_users,
            &query.pagination(),
            &query.filters,
        )
        .await?;
        return Ok(Json(ApiResponse::new(paginated)));
    }

    let target = if lists_across_users {
        None
    } else {
        Some(resolve_target_user(&user, &perms, query.user_id).await?)
    };

    let service = BankService::new();
    let pagination = query.pagination();
    let paginated = service
        .list_transactions(&db, target, &pagination, &query.filters)
        .await?;
    Ok(Json(ApiResponse::new(PaginatedTransactionView::from(
        paginated,
    ))))
}

/// Request withdrawal of one, several, or all of the caller's requestable transactions.
///
/// This does not pay them out — it moves them to `"requested"` status, awaiting an officer to
/// accept via `POST /api/bank/transactions/withdraw/accept`. Always acts on the caller's own
/// ledger — there is no admin-requests-for-others feature.
///
/// # Errors
///
/// * Returns `AppError::Validation` if the request selects transactions that aren't the caller's
///   or aren't pending.
#[utoipa::path(
    post,
    path = "/api/bank/transactions/withdraw",
    tag = "bank",
    summary = "Step 1 of 2: request a withdrawal (does not pay out)",
    description = "Self-service only — always acts on the caller's own ledger, there is no \
        \"request on behalf of another user\" option. Moves the selected `pending` or `rejected` \
        transactions to `requested` status and stamps `requested_at`; `from_user_id`/`from_label` stay as the Guild \
        Bank until an officer completes step 2. Provide either `transaction_ids` (specific rows — \
        each must belong to the caller and currently be `pending` or `rejected`, or the whole call fails with no \
        partial effect) or `all: true` (every one of the caller's currently-requestable transactions, \
        which may be an empty list — that's not an error). After this call, the amounts move from \
        `pending_total` to `requested_total` in `GET /bank/balance`; nothing is payable to the member \
        yet. See `POST /transactions/withdraw/accept` for the officer side.",
    security(("session_cookie" = [])),
    request_body(content = WithdrawRequest, description = "Either `transaction_ids` (specific rows) or `all: true`; provide exactly one of the two."),
    responses(
        (status = 200, description = "The transactions that were moved to \"requested\" status (may be an empty list, body = ApiResponse<Vec<TransactionView>>)", body = ApiResponseTransactionViewList),
        (status = 400, description = "Validation error - neither transaction_ids nor all=true was provided, or a selected transaction isn't the caller's / isn't requestable", body = ProblemDetails),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails)
    )
)]
async fn withdraw(
    user: UserContext,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<WithdrawRequest>,
) -> Result<Json<ApiResponse<Vec<TransactionView>>>, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let requested = alliance::request_withdrawal(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
            &req,
        )
        .await?;
        return Ok(Json(ApiResponse::new(requested)));
    }
    let service = BankService::new();
    let requested = service.request_withdrawal(&db, user.user_id, &req).await?;
    Ok(Json(ApiResponse::new(requested)))
}

/// Accept (and pay out) one, several, or all currently-requested withdrawals.
///
/// Requires the Admin or Officer role. The accepting officer is recorded as the payer.
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if the caller lacks the required role.
/// * Returns `AppError::Validation` if the request selects transactions that aren't currently
///   requested.
#[utoipa::path(
    post,
    path = "/api/bank/transactions/withdraw/accept",
    tag = "bank",
    summary = "Step 2 of 2: accept and pay out requested withdrawals (Officer/Admin only)",
    description = "This is the only endpoint that ever sets a transaction's `from_user_id` — it is \
        stamped with **the caller's own** user id, recording this officer as the one who physically \
        paid the member. Moves the selected `requested` transactions to `withdrawn` and stamps \
        `withdrawn_at`. Unlike `POST /transactions/withdraw`, `all: true` here is guild-wide: it \
        accepts every currently-`requested` transaction across every member, not just the caller's \
        own (officers don't have a personal Guild Bank balance to withdraw in the normal case). \
        Provide either `transaction_ids` (each must currently be `requested`, or the whole call fails \
        with no partial effect) or `all: true`. Requires the Admin or Officer role.",
    security(("session_cookie" = ["bank.withdraw.accept"])),
    request_body(content = AcceptWithdrawalRequest, description = "Either `transaction_ids` (specific rows, any member) or `all: true` for every currently-requested transaction guild-wide; provide exactly one of the two."),
    responses(
        (status = 200, description = "The transactions that were accepted and paid out (may be an empty list, body = ApiResponse<Vec<TransactionView>>)", body = ApiResponseTransactionViewList),
        (status = 403, description = "Forbidden - lacks administrator/officer role", body = ProblemDetails),
        (status = 400, description = "Validation error - neither transaction_ids nor all=true was provided, or a selected transaction isn't currently requested", body = ProblemDetails)
    )
)]
async fn accept_withdrawal(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<AcceptWithdrawalRequest>,
) -> Result<Json<ApiResponse<Vec<TransactionView>>>, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let accepted = alliance::accept_withdrawal(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
            &req,
        )
        .await?;
        return Ok(Json(ApiResponse::new(accepted)));
    }
    user.require(&perms, Permission::BankWithdrawAccept).await?;
    let service = BankService::new();
    let accepted = service.accept_withdrawal(&db, user.user_id, &req).await?;
    Ok(Json(ApiResponse::new(accepted)))
}

/// Reject one, several, or all currently-requested withdrawals, requiring a fresh request later.
///
/// Requires the Admin or Officer role.
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if the caller lacks the required role.
/// * Returns `AppError::Validation` if the request selects transactions that aren't currently
///   requested.
#[utoipa::path(
    post,
    path = "/api/bank/transactions/withdraw/reject",
    tag = "bank",
    summary = "Reject requested withdrawals (Officer/Admin only)",
    description = "Moves the selected `requested` transactions to `rejected`. Rejected transactions \
        remain part of the member's requestable balance but cannot be accepted until the member \
        submits a fresh withdrawal request. Provide either `transaction_ids` (specific rows, any \
        member) or `all: true` for every currently-requested transaction guild-wide. Requires the \
        Admin or Officer role.",
    security(("session_cookie" = ["bank.withdraw.accept"])),
    request_body(content = RejectWithdrawalRequest, description = "Either `transaction_ids` or `all: true`."),
    responses(
        (status = 200, description = "The transactions that were rejected (may be an empty list, body = ApiResponse<Vec<TransactionView>>)", body = ApiResponseTransactionViewList),
        (status = 403, description = "Forbidden - lacks administrator/officer role", body = ProblemDetails),
        (status = 400, description = "Validation error", body = ProblemDetails)
    )
)]
pub async fn reject_withdrawal(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<RejectWithdrawalRequest>,
) -> Result<Json<ApiResponse<Vec<TransactionView>>>, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let rejected = alliance::reject_withdrawal(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
            &req,
        )
        .await?;
        return Ok(Json(ApiResponse::new(rejected)));
    }
    user.require(&perms, Permission::BankWithdrawAccept).await?;
    let service = BankService::new();
    let rejected = service.reject_withdrawal(&db, user.user_id, &req).await?;
    Ok(Json(ApiResponse::new(rejected)))
}

/// List members whose balance has been unclaimed for two weeks or more.
///
/// # Errors
///
/// * Returns `AppError::Forbidden` without `bank.view_others` or `bank.withdraw.accept`.
#[utoipa::path(
    get,
    path = "/api/bank/unclaimed",
    tag = "bank",
    summary = "List members whose balance has been unclaimed for two weeks or more",
    description = "One entry per member with requestable credits created at least \
        `stale_after_days` (14) days ago, oldest first. `age` is `two_weeks` from 14 days and \
        `four_weeks` from `overdue_after_days` (28). `unclaimed_total` is the part of the member's \
        balance that `POST /transactions/expire` would expire; `balance` is the whole requestable \
        balance. Requested rows are never counted. Requires `bank.view_others` or \
        `bank.withdraw.accept`.",
    security(("session_cookie" = [])),
    responses(
        (status = 200, description = "Unclaimed balances", body = ApiResponseUnclaimedBalancesReport),
        (status = 403, description = "Forbidden - requires bank.view_others or bank.withdraw.accept", body = ProblemDetails)
    )
)]
pub async fn list_unclaimed_balances(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
) -> Result<Json<ApiResponse<UnclaimedBalancesReport>>, AppError> {
    let now = chrono::Utc::now();
    let (members, unavailable_guilds) =
        if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
            alliance::list_unclaimed_balances(
                &control.0,
                &registry,
                &tenant.0,
                &AllianceCaller::from_user(&user),
                now,
            )
            .await?
        } else {
            let can_view_others = user
                .has_permission(&perms, Permission::BankViewOthers)
                .await;
            if !can_view_others {
                user.require(&perms, Permission::BankWithdrawAccept).await?;
            }
            (
                BankService::new().list_unclaimed_balances(&db, now).await?,
                Vec::new(),
            )
        };
    Ok(Json(ApiResponse::new(UnclaimedBalancesReport {
        stale_after_days: UNCLAIMED_STALE_DAYS,
        overdue_after_days: UNCLAIMED_OVERDUE_DAYS,
        members,
        unavailable_guilds,
    })))
}

/// Expire a member's credits unclaimed for two weeks or more: the silver stays with the guild.
///
/// # Errors
///
/// * Returns `AppError::Forbidden` without `bank.withdraw.accept`.
/// * Returns `AppError::Conflict` if the member has nothing old enough to expire.
#[utoipa::path(
    post,
    path = "/api/bank/transactions/expire",
    tag = "bank",
    summary = "Expire a member's unclaimed balance to the Guild Bank (Officer/Admin only)",
    description = "Consolidates the member's open credits, then moves every `pending` or \
        `rejected` credit created at least 14 days ago to `expired`, destination the Guild Bank, \
        with the caller recorded as `from_user_id`. Newer credits and `requested` rows are left \
        alone. Irreversible: settled rows cannot be edited or deleted. Requires \
        `bank.withdraw.accept`.",
    security(("session_cookie" = ["bank.withdraw.accept"])),
    request_body(content = ExpireBalanceRequest, description = "The member to expire."),
    responses(
        (status = 200, description = "The transactions that expired", body = ApiResponseTransactionViewList),
        (status = 403, description = "Forbidden - requires bank.withdraw.accept", body = ProblemDetails),
        (status = 409, description = "Nothing unclaimed for 14 days, or the ledger changed meanwhile", body = ProblemDetails)
    )
)]
pub async fn expire_unclaimed_balance(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<ExpireBalanceRequest>,
) -> Result<Json<ApiResponse<Vec<TransactionView>>>, AppError> {
    let now = chrono::Utc::now();
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let expired = alliance::expire_unclaimed_balance(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
            &req,
            now,
        )
        .await?;
        return Ok(Json(ApiResponse::new(expired)));
    }
    user.require(&perms, Permission::BankWithdrawAccept).await?;
    let expired = BankService::new()
        .expire_unclaimed_balance(&db, user.user_id, req.user_id, now)
        .await?;
    Ok(Json(ApiResponse::new(expired)))
}

/// Manually create a bank transaction (Admin only).
///
/// Normal transactions are created as a side effect of completing a split — this is the
/// administrator override for one-off bonuses and corrections that can't go through that flow.
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if the caller lacks `bank.transactions.create`.
/// * Returns `AppError::Validation` if `amount` is zero. Negative values are
///   accepted as shorthand for a donation back to the Guild Bank.
/// * Returns `AppError::NotFound` if `to_user_id`, `from_user_id`, or `split_id` don't exist.
#[utoipa::path(
    post,
    path = "/api/bank/transactions",
    tag = "bank",
    summary = "Manually create a bank transaction (Admin only)",
    description = "Inserts a new ledger row directly, bypassing the normal split-completion flow. \
        `status` defaults to `pending` and `type` defaults to `manual_adjustment` if omitted. \
        `requested_at`/`withdrawn_at` are always left unset on create regardless of the chosen \
        status — set them naturally by driving the row through the withdraw/accept flow \
        afterwards if needed. Admin only.",
    security(("session_cookie" = ["bank.transactions.create"])),
    request_body(content = CreateTransactionRequest, description = "The transaction to create."),
    responses(
        (status = 200, description = "The created transaction", body = ApiResponseTransactionView),
        (status = 400, description = "Validation error - amount must be non-zero", body = ProblemDetails),
        (status = 403, description = "Forbidden - requires bank.transactions.create", body = ProblemDetails),
        (status = 404, description = "Not found - to_user_id, from_user_id, or split_id doesn't exist", body = ProblemDetails)
    )
)]
async fn create_transaction(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<CreateTransactionRequest>,
) -> Result<Json<ApiResponse<TransactionView>>, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let created = alliance::create_transaction(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
            &req,
        )
        .await?;
        return Ok(Json(ApiResponse::new(created)));
    }
    user.require(&perms, Permission::BankTransactionsCreate)
        .await?;
    let service = BankService::new();
    let created = service.create_transaction(&db, &req, user.user_id).await?;
    Ok(Json(ApiResponse::new(created)))
}

/// Edit an existing bank transaction (Admin only).
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if the caller lacks `bank.transactions.edit`.
/// * Returns `AppError::Validation` if a provided `amount` is zero.
/// * Returns `AppError::NotFound` if the transaction, or a newly-referenced
///   `to_user_id`/`from_user_id`/`split_id`, don't exist.
#[utoipa::path(
    patch,
    path = "/api/bank/transactions/{id}",
    tag = "bank",
    summary = "Edit a bank transaction (Admin only)",
    description = "Every field is optional; only fields present in the request body are changed. \
        `from_user_id`/`split_id` use an explicit `null` to clear vs. omitting the field to leave \
        the current value alone. Admin only.",
    security(("session_cookie" = ["bank.transactions.edit"])),
    params(("id" = i64, Path, description = "The transaction id")),
    request_body(content = UpdateTransactionRequest, description = "The fields to change."),
    responses(
        (status = 200, description = "The updated transaction", body = ApiResponseTransactionView),
        (status = 400, description = "Validation error - amount must be non-zero", body = ProblemDetails),
        (status = 403, description = "Forbidden - requires bank.transactions.edit", body = ProblemDetails),
        (status = 404, description = "Not found - the transaction, or a newly-referenced id, doesn't exist", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
async fn update_transaction(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Path(id): Path<i64>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<UpdateTransactionRequest>,
) -> Result<Json<ApiResponse<TransactionView>>, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        let updated = alliance::update_transaction(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
            id,
            &req,
        )
        .await?;
        return Ok(Json(ApiResponse::new(updated)));
    }
    user.require(&perms, Permission::BankTransactionsEdit)
        .await?;
    let service = BankService::new();
    let updated = service
        .update_transaction(&db, id, &req, user.user_id)
        .await?;
    Ok(Json(ApiResponse::new(updated)))
}

/// Permanently delete a bank transaction (Admin only).
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if the caller lacks `bank.transactions.delete`.
/// * Returns `AppError::NotFound` if the transaction doesn't exist.
#[utoipa::path(
    delete,
    path = "/api/bank/transactions/{id}",
    tag = "bank",
    summary = "Delete a bank transaction (Admin only)",
    description = "Hard delete — nothing else references a transaction row, so there's no \
        blocking-reference check. If the transaction was linked to a split, that split's \
        `updated_at` is bumped so its \"last activity\" stays accurate. Admin only.",
    security(("session_cookie" = ["bank.transactions.delete"])),
    params(("id" = i64, Path, description = "The transaction id")),
    responses(
        (status = 204, description = "The transaction was deleted"),
        (status = 403, description = "Forbidden - requires bank.transactions.delete", body = ProblemDetails),
        (status = 404, description = "Not found - the transaction doesn't exist", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
async fn delete_transaction(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Path(id): Path<i64>,
    Query(query): Query<DeleteTransactionQuery>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
) -> Result<StatusCode, AppError> {
    if alliance::tenant_is_alliance(&registry, &tenant.0).await? {
        alliance::delete_transaction(
            &control.0,
            &registry,
            &tenant.0,
            &AllianceCaller::from_user(&user),
            id,
            query.guild_tenant_id.as_deref(),
        )
        .await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    user.require(&perms, Permission::BankTransactionsDelete)
        .await?;
    let service = BankService::new();
    service.delete_transaction(&db, id, user.user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}
