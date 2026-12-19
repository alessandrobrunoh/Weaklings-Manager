//! Organigram HTTP routes: the staff roles with their holders, the logistics units and who
//! staffs them. Every route needs `roles.manage`, like the Roles page it sits beside.

use axum::{
    Extension, Json, Router,
    extract::Path,
    routing::{get, post, put},
};
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use sea_orm::DatabaseConnection;

use super::models::{
    AddLogisticsMemberRequest, CreateLogisticsRequest, OrganigramView, ReorderLogisticsRequest,
    UpdateLogisticsMemberRequest, UpdateLogisticsRequest,
};
use super::service::OrganigramService;
use crate::auth::{Permission, Permissions, UserContext};

pub fn router() -> Router {
    Router::new()
        .route("/", get(get_organigram))
        .route("/logistics", post(create_logistics))
        .route("/logistics/order", put(reorder_logistics))
        .route(
            "/logistics/{id}",
            axum::routing::patch(update_logistics).delete(delete_logistics),
        )
        .route("/logistics/{id}/members", post(add_member))
        .route(
            "/logistics/{id}/members/{user_id}",
            axum::routing::patch(update_member).delete(remove_member),
        )
}

type Db = Extension<DatabaseConnection>;
type Perms = Extension<Permissions>;

/// The organigram: staff roles with holders, logistics units with members.
///
/// # Errors
///
/// Returns `403` without `roles.manage`.
#[utoipa::path(
    get,
    path = "/api/admin/organigram",
    tag = "admin",
    summary = "Read the organigram",
    description = "Returns the staff roles (every gestionale role except the default fallback and \
        the generic staff ping role) with the active members whose highest role each is, and the \
        logistics units in display order with the members staffing them and the role each holds \
        there. Requires `roles.manage`.",
    security(("session_cookie" = ["roles.manage"])),
    responses(
        (status = 200, description = "Organigram", body = ApiResponse<OrganigramView>),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails)
    )
)]
pub async fn get_organigram(
    user: UserContext,
    perms: Perms,
    db: Db,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(OrganigramService::view(&db).await?)))
}

/// Create a logistics unit at the end of the order.
///
/// # Errors
///
/// Returns `400` for an empty or too long name, `403` without `roles.manage`, `409` when the
/// name is taken.
#[utoipa::path(
    post,
    path = "/api/admin/organigram/logistics",
    tag = "admin",
    summary = "Create a logistics unit",
    security(("session_cookie" = ["roles.manage"])),
    request_body = CreateLogisticsRequest,
    responses(
        (status = 200, description = "Organigram with the new unit", body = ApiResponse<OrganigramView>),
        (status = 400, description = "Invalid name", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails),
        (status = 409, description = "Name already taken", body = ProblemDetails)
    )
)]
pub async fn create_logistics(
    user: UserContext,
    perms: Perms,
    db: Db,
    Json(body): Json<CreateLogisticsRequest>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(
        OrganigramService::create_logistics(&db, user.user_id, &body).await?,
    )))
}

/// Rename a unit or change its description.
///
/// # Errors
///
/// Returns `400`/`409` as for create, `403` without `roles.manage`, `404` for an unknown unit.
#[utoipa::path(
    patch,
    path = "/api/admin/organigram/logistics/{id}",
    tag = "admin",
    summary = "Update a logistics unit",
    security(("session_cookie" = ["roles.manage"])),
    params(("id" = i64, Path, description = "Logistics unit id")),
    request_body = UpdateLogisticsRequest,
    responses(
        (status = 200, description = "Organigram after the update", body = ApiResponse<OrganigramView>),
        (status = 400, description = "Invalid name", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails),
        (status = 404, description = "Unit not found", body = ProblemDetails),
        (status = 409, description = "Name already taken", body = ProblemDetails)
    )
)]
pub async fn update_logistics(
    user: UserContext,
    perms: Perms,
    db: Db,
    Path(id): Path<i64>,
    Json(body): Json<UpdateLogisticsRequest>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(
        OrganigramService::update_logistics(&db, user.user_id, id, &body).await?,
    )))
}

/// Delete a unit together with its member assignments.
///
/// # Errors
///
/// Returns `403` without `roles.manage`, `404` for an unknown unit.
#[utoipa::path(
    delete,
    path = "/api/admin/organigram/logistics/{id}",
    tag = "admin",
    summary = "Delete a logistics unit",
    security(("session_cookie" = ["roles.manage"])),
    params(("id" = i64, Path, description = "Logistics unit id")),
    responses(
        (status = 200, description = "Organigram without the unit", body = ApiResponse<OrganigramView>),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails),
        (status = 404, description = "Unit not found", body = ProblemDetails)
    )
)]
pub async fn delete_logistics(
    user: UserContext,
    perms: Perms,
    db: Db,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(
        OrganigramService::delete_logistics(&db, user.user_id, id).await?,
    )))
}

/// Store the display order of the units.
///
/// # Errors
///
/// Returns `400` unless `ids` lists every unit exactly once, `403` without `roles.manage`.
#[utoipa::path(
    put,
    path = "/api/admin/organigram/logistics/order",
    tag = "admin",
    summary = "Reorder the logistics units",
    security(("session_cookie" = ["roles.manage"])),
    request_body = ReorderLogisticsRequest,
    responses(
        (status = 200, description = "Organigram in the new order", body = ApiResponse<OrganigramView>),
        (status = 400, description = "Not every unit listed exactly once", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails)
    )
)]
pub async fn reorder_logistics(
    user: UserContext,
    perms: Perms,
    db: Db,
    Json(body): Json<ReorderLogisticsRequest>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(
        OrganigramService::reorder(&db, user.user_id, &body.ids).await?,
    )))
}

/// Add a member to a unit.
///
/// # Errors
///
/// Returns `400` for an unknown role, `403` without `roles.manage`, `404` for an unknown unit or
/// member, `409` when the member already staffs the unit.
#[utoipa::path(
    post,
    path = "/api/admin/organigram/logistics/{id}/members",
    tag = "admin",
    summary = "Add a member to a logistics unit",
    security(("session_cookie" = ["roles.manage"])),
    params(("id" = i64, Path, description = "Logistics unit id")),
    request_body = AddLogisticsMemberRequest,
    responses(
        (status = 200, description = "Organigram with the member", body = ApiResponse<OrganigramView>),
        (status = 400, description = "Unknown role", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails),
        (status = 404, description = "Unit or member not found", body = ProblemDetails),
        (status = 409, description = "Already in the unit", body = ProblemDetails)
    )
)]
pub async fn add_member(
    user: UserContext,
    perms: Perms,
    db: Db,
    Path(id): Path<i64>,
    Json(body): Json<AddLogisticsMemberRequest>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(
        OrganigramService::add_member(&db, user.user_id, id, &body).await?,
    )))
}

/// Set or clear the role a member holds in a unit.
///
/// # Errors
///
/// Returns `400` for an unknown role, `403` without `roles.manage`, `404` when the member is
/// not in the unit.
#[utoipa::path(
    patch,
    path = "/api/admin/organigram/logistics/{id}/members/{user_id}",
    tag = "admin",
    summary = "Set the role a member holds in a unit",
    security(("session_cookie" = ["roles.manage"])),
    params(
        ("id" = i64, Path, description = "Logistics unit id"),
        ("user_id" = i64, Path, description = "Internal user id")
    ),
    request_body = UpdateLogisticsMemberRequest,
    responses(
        (status = 200, description = "Organigram after the update", body = ApiResponse<OrganigramView>),
        (status = 400, description = "Unknown role", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails),
        (status = 404, description = "Member not in the unit", body = ProblemDetails)
    )
)]
pub async fn update_member(
    user: UserContext,
    perms: Perms,
    db: Db,
    Path((id, user_id)): Path<(i64, i64)>,
    Json(body): Json<UpdateLogisticsMemberRequest>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(
        OrganigramService::update_member(&db, user.user_id, id, user_id, &body).await?,
    )))
}

/// Remove a member from a unit.
///
/// # Errors
///
/// Returns `403` without `roles.manage`, `404` when the member is not in the unit.
#[utoipa::path(
    delete,
    path = "/api/admin/organigram/logistics/{id}/members/{user_id}",
    tag = "admin",
    summary = "Remove a member from a logistics unit",
    security(("session_cookie" = ["roles.manage"])),
    params(
        ("id" = i64, Path, description = "Logistics unit id"),
        ("user_id" = i64, Path, description = "Internal user id")
    ),
    responses(
        (status = 200, description = "Organigram without the member", body = ApiResponse<OrganigramView>),
        (status = 403, description = "Forbidden - lacks roles.manage", body = ProblemDetails),
        (status = 404, description = "Member not in the unit", body = ProblemDetails)
    )
)]
pub async fn remove_member(
    user: UserContext,
    perms: Perms,
    db: Db,
    Path((id, user_id)): Path<(i64, i64)>,
) -> Result<Json<ApiResponse<OrganigramView>>, AppError> {
    user.require(&perms, Permission::RolesManage).await?;
    Ok(Json(ApiResponse::new(
        OrganigramService::remove_member(&db, user.user_id, id, user_id).await?,
    )))
}
