//! `Battles` routing module.
//!
//! The read endpoints are gated on `fights.view`. They used to be session-only,
//! which meant any authenticated member could read the guild's full killboard
//! history while the equivalent `/api/fights` endpoints required a permission.
//! - `GET /` — list battles of the configured Weaklings guild (paginated).
//! - `GET /{battle_id}` — full detail (battle + kills).
//! - `GET /me` — battles the calling user participated in.
//! - `GET /refresh` — refresh state of the tenant's battle sync (`fights.view`).
//! - `POST /refresh` — run the battle sync now (`fights.edit`); `?force=true` re-walks the
//!   whole catalog and re-derives every stored battle (`admin.settings.manage`).

use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    http::StatusCode,
    routing::get,
};
use sea_orm::DatabaseConnection;
use serde::Deserialize;
use utoipa::IntoParams;

use super::models::BattleDetail;
use super::refresh::{BattleRefreshHub, BattleRefreshStatus, RefreshMode, RefreshOutcome};
use super::service::{BattleRangeFilters, BattlesService};
use crate::battles::schemas::{ApiResponsePaginatedBattles, PaginatedBattleSummary};
use backend_albion_data::albiondata::service::AlbionDataService;
use backend_core::config::Config;
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::pagination::{PaginationParams, SortOrder};
use backend_core::responses::ApiResponse;
use backend_identity::albion_scope;
use backend_identity::auth::{Permission, Permissions, UserContext};
use backend_identity::tenant::{ControlDb, CurrentTenantId};

/// Creates the router for the `battles` module.
///
/// `/me` is registered alongside `/{battle_id}` — axum's path matcher handles
/// the literal segment `/me` first when it's a registered route, and the
/// numeric `i64` extractor on `/{battle_id}` rejects any non-numeric value
/// anyway (returning 404 for `/battles/foo`).
pub fn router() -> Router {
    Router::new()
        .route("/", get(list_battles))
        .route("/me", get(list_my_battles))
        .route("/refresh", get(get_refresh_status).post(request_refresh))
        .route("/{battle_id}", get(get_battle))
}

/// Query parameters for `POST /refresh`.
#[derive(Debug, Deserialize, IntoParams)]
pub struct RefreshQuery {
    /// `true` for the admin-only forced refresh. Defaults to a normal refresh.
    pub force: Option<bool>,
}

/// Refresh state of the tenant's battle sync.
#[utoipa::path(
    get,
    path = "/api/battles/refresh",
    tag = "battles",
    summary = "Get the battle sync refresh state",
    description = "Whether a sync run is in progress (with its phase and counters), the last \
        finished run, and how long until a normal or forced refresh is accepted again. Poll it \
        after `POST /api/battles/refresh` and reload the battle list once `running` is false.",
    security(("session_cookie" = ["fights.view"])),
    responses(
        (status = 200, description = "Refresh state", body = crate::battles::schemas::ApiResponseBattleRefreshStatus),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails),
        (status = 403, description = "Missing the fights.view permission", body = ProblemDetails)
    )
)]
pub async fn get_refresh_status(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(hub): Extension<BattleRefreshHub>,
    Extension(CurrentTenantId(tenant_id)): Extension<CurrentTenantId>,
) -> Result<Json<ApiResponse<BattleRefreshStatus>>, AppError> {
    user.require(&perms, Permission::FightsView).await?;
    Ok(Json(ApiResponse::new(hub.status(&tenant_id))))
}

/// Run the battle sync now.
#[utoipa::path(
    post,
    path = "/api/battles/refresh",
    tag = "battles",
    summary = "Refresh battles now",
    description = "Wakes the tenant's battle-sync worker. A normal refresh (`fights.edit`) \
        stores new battles, refetches recent and partial ones and continues the backfill. \
        `force=true` (`admin.settings.manage`) walks the whole upstream catalog bypassing the \
        caches, stores or refetches every missing, recent or partial battle, seeds missing \
        fights and re-derives every stored battle. One run at a time per tenant; a normal \
        refresh is accepted every 5 minutes and a forced one every 15. The body says whether \
        the run `started`, one is `already_running`, the request hit the `cooldown` (see \
        `retry_after_seconds` / `force_retry_after_seconds`) or the tenant has no worker \
        (`unavailable`).",
    security(("session_cookie" = ["fights.edit", "admin.settings.manage"])),
    params(RefreshQuery),
    responses(
        (status = 202, description = "The refresh started", body = crate::battles::schemas::ApiResponseBattleRefreshStatus),
        (status = 200, description = "Not started: already running, cooling down or unavailable", body = crate::battles::schemas::ApiResponseBattleRefreshStatus),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails),
        (status = 403, description = "Missing fights.edit, or admin.settings.manage for force", body = ProblemDetails)
    )
)]
pub async fn request_refresh(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(hub): Extension<BattleRefreshHub>,
    Extension(CurrentTenantId(tenant_id)): Extension<CurrentTenantId>,
    Query(query): Query<RefreshQuery>,
) -> Result<(StatusCode, Json<ApiResponse<BattleRefreshStatus>>), AppError> {
    let mode = if query.force.unwrap_or(false) {
        user.require(&perms, Permission::AdminSettingsManage)
            .await?;
        RefreshMode::Force
    } else {
        user.require(&perms, Permission::FightsEdit).await?;
        RefreshMode::Normal
    };
    let status = hub.request(&tenant_id, mode);
    tracing::info!(
        tenant_id,
        user_id = %user.id,
        ?mode,
        outcome = ?status.outcome,
        "battle refresh requested"
    );
    let code = if status.outcome == Some(RefreshOutcome::Started) {
        StatusCode::ACCEPTED
    } else {
        StatusCode::OK
    };
    Ok((code, Json(ApiResponse::new(status))))
}

/// Query parameters for listing battles.
#[derive(Debug, Deserialize, IntoParams)]
pub struct BattlesListQuery {
    /// 1-indexed page number. Defaults to 1.
    pub page: Option<u64>,
    /// Page size. Defaults to 10.
    pub limit: Option<u64>,
    /// Minimum total players threshold. Defaults to 10.
    pub min_players: Option<i64>,
    /// Case-insensitive match on battle id, guild name, or alliance.
    pub search: Option<String>,
    /// Sort column: `start_time` (default), `fame`, `kills`, `deaths`, `players`, `id`, `outcome`.
    pub sort: Option<String>,
    /// Sort direction: `asc` or `desc` (default).
    pub order: Option<String>,
    /// Derived outcome filter: `victory`, `defeat`, or `contested`.
    pub outcome: Option<String>,
}

/// Query parameters for `/me`.
#[derive(Debug, Deserialize, IntoParams)]
pub struct MyBattlesQuery {
    /// 1-indexed page number. Defaults to 1.
    pub page: Option<u64>,
    /// Maximum number of items per page. Defaults to 10.
    pub limit: Option<u64>,
    /// Case-insensitive match on battle id, guild name, or alliance.
    pub search: Option<String>,
    /// Sort column: `start_time` (default), `fame`, `kills`, `deaths`, `players`, `id`, `outcome`.
    pub sort: Option<String>,
    /// Sort direction: `asc` or `desc` (default).
    pub order: Option<String>,
    /// Derived outcome filter: `victory`, `defeat`, or `contested`.
    pub outcome: Option<String>,
    /// Earliest battle start, RFC 3339 (inclusive).
    pub from: Option<String>,
    /// Latest battle start, RFC 3339 (inclusive).
    pub to: Option<String>,
    /// Minimum total players.
    pub min_players: Option<i64>,
    /// Maximum total players.
    pub max_players: Option<i64>,
    /// Minimum total kills.
    pub min_kills: Option<i64>,
    /// Maximum total kills.
    pub max_kills: Option<i64>,
    /// Minimum total fame.
    pub min_fame: Option<i64>,
    /// Maximum total fame.
    pub max_fame: Option<i64>,
}

impl MyBattlesQuery {
    fn ranges(&self) -> BattleRangeFilters {
        BattleRangeFilters {
            from: self.from.clone(),
            to: self.to.clone(),
            min_players: self.min_players,
            max_players: self.max_players,
            min_kills: self.min_kills,
            max_kills: self.max_kills,
            min_fame: self.min_fame,
            max_fame: self.max_fame,
        }
    }
}

/// List recent battles of the configured Weaklings guild.
#[utoipa::path(
    get,
    path = "/api/battles",
    tag = "battles",
    summary = "List recent battles of the configured Weaklings guild",
    description = "Paginated list of battles involving the configured guild. AlbionBB cannot sort, \
        so the backend hydrates recent pages, then filters/sorts/paginates locally. \
        `min_players` defaults to 10. Use `/battles/{battle_id}` for full per-player details.",
    security(("session_cookie" = ["fights.view"])),
    params(BattlesListQuery),
    responses(
        (status = 200, description = "Battles retrieved successfully", body = ApiResponsePaginatedBattles),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails),
        (status = 403, description = "Missing the fights.view permission", body = ProblemDetails),
        (status = 502, description = "Upstream AlbionBB API error", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn list_battles(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(service): Extension<BattlesService>,
    Extension(db): Extension<DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(ControlDb(control)): Extension<ControlDb>,
    Extension(CurrentTenantId(tenant_id)): Extension<CurrentTenantId>,
    Query(query): Query<BattlesListQuery>,
) -> Result<Json<ApiResponse<PaginatedBattleSummary>>, AppError> {
    user.require(&perms, Permission::FightsView).await?;
    let service = scoped_battles(&service, &control, &cfg, &tenant_id).await?;
    let pagination = PaginationParams {
        page: query.page,
        limit: query.limit,
    };
    let paginated = service
        .list_guild_battles(
            &db,
            query.min_players,
            &pagination,
            query.search.as_deref(),
            query.sort.as_deref(),
            SortOrder::from_query(query.order.as_deref()),
            query.outcome.as_deref(),
        )
        .await?;
    Ok(Json(ApiResponse::new(PaginatedBattleSummary::from(
        paginated,
    ))))
}

/// Fetch full detail for a battle.
#[utoipa::path(
    get,
    path = "/api/battles/{battle_id}",
    tag = "battles",
    summary = "Get full detail for a single battle (players + kill timeline)",
    description = "Combines AlbionBB's battle detail and kill feed into one response. The kill \
        timeline preserves the entire upstream kill event in each entry's `raw` field.",
    security(("session_cookie" = ["fights.view"])),
    params(("battle_id" = i64, Path, description = "AlbionBB battle id")),
    responses(
        (status = 200, description = "Battle retrieved successfully", body = crate::battles::schemas::ApiResponseBattleDetail),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails),
        (status = 403, description = "Missing the fights.view permission", body = ProblemDetails),
        (status = 404, description = "No battle exists with this id", body = ProblemDetails),
        (status = 502, description = "Upstream AlbionBB API error", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn get_battle(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(service): Extension<BattlesService>,
    Extension(albiondata): Extension<AlbionDataService>,
    Extension(db): Extension<DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(ControlDb(control)): Extension<ControlDb>,
    Extension(CurrentTenantId(tenant_id)): Extension<CurrentTenantId>,
    Path(battle_id): Path<i64>,
) -> Result<Json<ApiResponse<BattleDetail>>, AppError> {
    user.require(&perms, Permission::FightsView).await?;
    let service = scoped_battles(&service, &control, &cfg, &tenant_id).await?;
    let scope = albion_scope::load_albion_scope(&control, &tenant_id)
        .await
        .map_err(AppError::from)?;
    let albiondata = albiondata.with_default_server(scope.region);
    let detail = service
        .get_battle_detail_with_losses(&db, battle_id, &albiondata)
        .await?;
    Ok(Json(ApiResponse::new(detail)))
}

/// List battles the calling user participated in.
#[utoipa::path(
    get,
    path = "/api/battles/me",
    tag = "battles",
    summary = "List battles the calling user participated in (linked Albion character)",
    description = "Requires the caller to have linked an Albion character via `POST /albion/link`. \
        Returns `400` otherwise. Pages through up to 5 AlbionBB pages of the configured guild's \
        battles, fetches each battle's detail (cached 24h), and keeps only those whose players list \
        contains the linked Albion player id. Results are sorted newest-first and paginated locally. \
        `from`/`to` (RFC 3339) bound the battle start, and `min_players`/`max_players`, \
        `min_kills`/`max_kills`, `min_fame`/`max_fame` bound the battle-wide totals.",
    security(("session_cookie" = ["fights.view"])),
    params(MyBattlesQuery),
    responses(
        (status = 200, description = "Battles retrieved successfully", body = ApiResponsePaginatedBattles),
        (status = 400, description = "Caller has not linked an Albion character, or a malformed date", body = ProblemDetails),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails),
        (status = 403, description = "Missing the fights.view permission", body = ProblemDetails),
        (status = 502, description = "Upstream AlbionBB API error", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn list_my_battles(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(service): Extension<BattlesService>,
    Extension(db): Extension<DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(ControlDb(control)): Extension<ControlDb>,
    Extension(CurrentTenantId(tenant_id)): Extension<CurrentTenantId>,
    Query(query): Query<MyBattlesQuery>,
) -> Result<Json<ApiResponse<PaginatedBattleSummary>>, AppError> {
    user.require(&perms, Permission::FightsView).await?;
    let service = scoped_battles(&service, &control, &cfg, &tenant_id).await?;
    let pagination = PaginationParams {
        page: query.page,
        limit: query.limit,
    };
    let paginated = service
        .list_my_battles(
            &db,
            &user.id,
            &pagination,
            query.search.as_deref(),
            query.sort.as_deref(),
            SortOrder::from_query(query.order.as_deref()),
            query.outcome.as_deref(),
            &query.ranges(),
        )
        .await?;
    Ok(Json(ApiResponse::new(PaginatedBattleSummary::from(
        paginated,
    ))))
}

async fn scoped_battles(
    service: &BattlesService,
    control: &DatabaseConnection,
    _cfg: &Config,
    tenant_id: &str,
) -> Result<BattlesService, AppError> {
    let scope = albion_scope::load_albion_scope(control, tenant_id)
        .await
        .map_err(AppError::from)?;
    Ok(service.for_scope(&scope))
}
