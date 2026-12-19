//! The members' organigram, mounted at `/api/organigram`: who holds each staff role and who runs
//! each logistics unit, so a member knows whom to ask. Read-only; any signed-in member.

use axum::{Extension, Json, Router, routing::get};
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use sea_orm::DatabaseConnection;

use super::models::OrganigramView;
use super::service::{Audience, OrganigramService};
use crate::auth::UserContext;

pub fn router() -> Router {
    Router::new().route("/", get(get_public_organigram))
}

/// The organigram as members see it.
///
/// # Errors
///
/// Returns `401` when not signed in.
#[utoipa::path(
    get,
    path = "/api/organigram",
    tag = "members",
    summary = "Read the guild organigram",
    description = "Returns the staff roles with the active, unblocked members holding each, and \
        the logistics units in display order with their active, unblocked members, leads first. \
        Any signed-in member.",
    security(("session_cookie" = [])),
    responses(
        (status = 200, description = "Organigram", body = ApiResponse<OrganigramView>),
        (status = 401, description = "Not signed in", body = ProblemDetails)
    )
)]
pub async fn get_public_organigram(
    _user: UserContext,
    Extension(db): Extension<DatabaseConnection>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    Ok(Json(ApiResponse::new(
        OrganigramService::view_for(&db, Audience::Members).await?,
    )))
}
