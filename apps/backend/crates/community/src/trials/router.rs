//! Trial HTTP routes: the list for the panel and `/application trials`, the due trials the bot
//! announces, and the manager's decision.

use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use backend_core::config::Config;
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_identity::auth::{Permission, Permissions, UserContext};
use backend_identity::tenant::CurrentTenantId;
use backend_identity::users::member_roles::LiveDiscord;

use super::review::{TrialDecisionView, TrialFilter, TrialReview, TrialView};

pub fn router() -> Router {
    Router::new()
        .route("/", get(list_trials))
        .route("/due", get(list_due_trials))
        .route("/{id}", get(get_trial))
        .route("/{id}/notified", post(mark_trial_notified))
        .route("/{id}/keep", post(keep_trial))
        .route("/{id}/extend", post(extend_trial))
        .route("/{id}/remove", post(remove_trial))
}

/// Query for `GET /api/trials`.
#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ListTrialsQuery {
    /// `active` (default), `ended` or `all`.
    pub status: Option<String>,
}

/// Body of `POST /api/trials/{id}/extend`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ExtendTrialBody {
    /// Days to add, 1–90. Counted from now when the deadline already passed.
    pub days: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ApiResponseTrialView {
    #[schema(example = "success")]
    pub status: String,
    pub data: TrialView,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ApiResponseTrialViewList {
    #[schema(example = "success")]
    pub status: String,
    pub data: Vec<TrialView>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ApiResponseTrialDecisionView {
    #[schema(example = "success")]
    pub status: String,
    pub data: TrialDecisionView,
}

/// List trials with each member's record during the trial.
///
/// # Errors
///
/// Returns `403` without `applications.manage`.
#[utoipa::path(
    get,
    path = "/api/trials",
    tag = "trials",
    summary = "List trials with the members' stats",
    security(("session_cookie" = ["applications.manage"])),
    params(ListTrialsQuery),
    responses(
        (status = 200, description = "Trials", body = ApiResponseTrialViewList),
        (status = 400, description = "Invalid status", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn list_trials(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<ListTrialsQuery>,
) -> Result<Json<ApiResponse<Vec<TrialView>>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    let filter = TrialFilter::parse(query.status.as_deref())?;
    Ok(Json(ApiResponse::new(
        TrialReview::list(&db, filter).await?,
    )))
}

/// Active trials past their deadline that were not announced yet.
///
/// # Errors
///
/// Returns `403` without `applications.manage`.
#[utoipa::path(
    get,
    path = "/api/trials/due",
    tag = "trials",
    summary = "Trials due for a decision and not announced yet",
    security(("session_cookie" = ["applications.manage"])),
    responses(
        (status = 200, description = "Due trials", body = ApiResponseTrialViewList),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn list_due_trials(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<Vec<TrialView>>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    Ok(Json(ApiResponse::new(TrialReview::due(&db).await?)))
}

/// One trial with the member's record.
///
/// # Errors
///
/// Returns `403` without `applications.manage`, `404` for an unknown trial.
#[utoipa::path(
    get,
    path = "/api/trials/{id}",
    tag = "trials",
    summary = "One trial",
    security(("session_cookie" = ["applications.manage"])),
    params(("id" = i64, Path, description = "Trial id")),
    responses(
        (status = 200, description = "Trial", body = ApiResponseTrialView),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn get_trial(
    Path(id): Path<i64>,
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<TrialView>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    Ok(Json(ApiResponse::new(TrialReview::get(&db, id).await?)))
}

/// Record that the bot announced the end of the trial.
///
/// # Errors
///
/// Returns `403` without `applications.manage`, `404` for an unknown trial.
#[utoipa::path(
    post,
    path = "/api/trials/{id}/notified",
    tag = "trials",
    summary = "Mark a trial's end as announced",
    security(("session_cookie" = ["applications.manage"])),
    params(("id" = i64, Path, description = "Trial id")),
    responses(
        (status = 200, description = "Trial", body = ApiResponseTrialView),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn mark_trial_notified(
    Path(id): Path<i64>,
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<TrialView>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    Ok(Json(ApiResponse::new(
        TrialReview::mark_notified(&db, id).await?,
    )))
}

/// Keep the member: the trial ends as `converted`.
///
/// # Errors
///
/// Returns `403` without `applications.manage`, `404` for an unknown trial, `409` when it
/// already ended.
#[utoipa::path(
    post,
    path = "/api/trials/{id}/keep",
    tag = "trials",
    summary = "Keep a member on trial",
    security(("session_cookie" = ["applications.manage"])),
    params(("id" = i64, Path, description = "Trial id")),
    responses(
        (status = 200, description = "Decision", body = ApiResponseTrialDecisionView),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails),
        (status = 409, description = "Already ended", body = ProblemDetails)
    )
)]
pub async fn keep_trial(
    Path(id): Path<i64>,
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(tenant): Extension<CurrentTenantId>,
) -> Result<Json<ApiResponse<TrialDecisionView>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    let decision = TrialReview::keep(&db, id, &user.id).await?;
    Ok(Json(ApiResponse::new(
        decision.sync_roles(discord(&cfg, &tenant).as_ref()).await,
    )))
}

/// Extend a trial.
///
/// # Errors
///
/// Returns `400` for days outside 1–90, `403` without `applications.manage`, `409` when it
/// already ended.
#[utoipa::path(
    post,
    path = "/api/trials/{id}/extend",
    tag = "trials",
    summary = "Extend a trial",
    security(("session_cookie" = ["applications.manage"])),
    params(("id" = i64, Path, description = "Trial id")),
    request_body = ExtendTrialBody,
    responses(
        (status = 200, description = "Decision", body = ApiResponseTrialDecisionView),
        (status = 400, description = "Invalid days", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails),
        (status = 409, description = "Already ended", body = ProblemDetails)
    )
)]
pub async fn extend_trial(
    Path(id): Path<i64>,
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(body): Json<ExtendTrialBody>,
) -> Result<Json<ApiResponse<TrialDecisionView>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    let decision = TrialReview::extend(&db, id, body.days).await?;
    Ok(Json(ApiResponse::new(
        decision.sync_roles(None::<&LiveDiscord>).await,
    )))
}

/// Do not keep the member: the trial ends as `removed`. The bot takes their roles away.
///
/// # Errors
///
/// Returns `403` without `applications.manage`, `404` for an unknown trial, `409` when it
/// already ended.
#[utoipa::path(
    post,
    path = "/api/trials/{id}/remove",
    tag = "trials",
    summary = "End a trial without keeping the member",
    security(("session_cookie" = ["applications.manage"])),
    params(("id" = i64, Path, description = "Trial id")),
    responses(
        (status = 200, description = "Decision", body = ApiResponseTrialDecisionView),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails),
        (status = 409, description = "Already ended", body = ProblemDetails)
    )
)]
pub async fn remove_trial(
    Path(id): Path<i64>,
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(tenant): Extension<CurrentTenantId>,
) -> Result<Json<ApiResponse<TrialDecisionView>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    let decision = TrialReview::remove(&db, id, &user.id).await?;
    Ok(Json(ApiResponse::new(
        decision.sync_roles(discord(&cfg, &tenant).as_ref()).await,
    )))
}

/// The tenant's Discord server, or `None` when the backend has no bot token: the bot then
/// changes the roles itself.
fn discord(cfg: &Config, tenant: &CurrentTenantId) -> Option<LiveDiscord> {
    LiveDiscord::for_guild(cfg, &tenant.0).ok()
}
