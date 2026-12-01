//! Buff HTTP routes, nested by the progression router under `/api/progression/buffs`.

use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    routing::{get, patch, post},
};

use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_identity::auth::{Permission, Permissions, UserContext};

use super::models::{
    AssignBuffRequest, BuffAssignmentView, BuffDefinitionView, CreateBuffDefinitionRequest,
    RevokeBuffRequest, UpdateBuffAssignmentRequest, UpdateBuffDefinitionRequest, UserBuffsView,
};
use super::service::{self, Actor};

/// Creates the buff router.
pub fn router() -> Router {
    Router::new()
        .route(
            "/definitions",
            get(list_definitions).post(create_definition),
        )
        .route("/definitions/{id}", patch(update_definition))
        .route("/assignments", get(list_assignments).post(assign_buff))
        .route("/assignments/{id}", patch(update_assignment))
        .route("/assignments/{id}/revoke", post(revoke_assignment))
        .route("/users/{id}", get(get_user_buffs))
}

/// Query for `GET /api/progression/buffs/definitions`.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct DefinitionsQuery {
    /// Include retired definitions.
    pub include_archived: Option<bool>,
}

/// Query for `GET /api/progression/buffs/assignments`.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct AssignmentsQuery {
    /// Only this member.
    pub user_id: Option<i64>,
    /// Only live assignments (default `true`).
    pub active_only: Option<bool>,
}

async fn require_any(
    user: &UserContext,
    perms: &Permissions,
    permissions: &[Permission],
) -> Result<(), AppError> {
    for permission in permissions {
        if user.has_permission(perms, *permission).await {
            return Ok(());
        }
    }
    let keys: Vec<&str> = permissions.iter().map(AsRef::as_ref).collect();
    Err(AppError::missing_permission(&keys))
}

async fn actor(user: &UserContext, perms: &Permissions) -> Actor {
    Actor {
        user_id: user.user_id,
        can_manage: user.has_permission(perms, Permission::BuffsManage).await,
    }
}

/// List the buff catalog.
#[utoipa::path(
    get,
    path = "/api/progression/buffs/definitions",
    operation_id = "list_buff_definitions",
    tag = "buffs",
    summary = "List buff definitions",
    description = "The catalog of buffs and debuffs with how many members hold each right now. \
        Requires `buffs.view`, `buffs.assign` or `buffs.manage`.",
    params(DefinitionsQuery),
    security(("session_cookie" = ["buffs.view"])),
    responses(
        (status = 200, description = "Catalog", body = ApiResponse<Vec<BuffDefinitionView>>),
        (status = 401, description = "Unauthorized", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn list_definitions(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<DefinitionsQuery>,
) -> Result<Json<ApiResponse<Vec<BuffDefinitionView>>>, AppError> {
    require_any(
        &user,
        &perms,
        &[
            Permission::BuffsView,
            Permission::BuffsAssign,
            Permission::BuffsManage,
        ],
    )
    .await?;
    let rows = service::list_definitions(&db, query.include_archived.unwrap_or(false)).await?;
    Ok(Json(ApiResponse::new(rows)))
}

/// Add a buff to the catalog.
#[utoipa::path(
    post,
    path = "/api/progression/buffs/definitions",
    operation_id = "create_buff_definition",
    tag = "buffs",
    summary = "Create a buff definition",
    description = "A negative `value_percent` makes it a debuff. Requires `buffs.manage`.",
    request_body = CreateBuffDefinitionRequest,
    security(("session_cookie" = ["buffs.manage"])),
    responses(
        (status = 200, description = "Created", body = ApiResponse<BuffDefinitionView>),
        (status = 400, description = "Invalid definition", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn create_definition(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(req): Json<CreateBuffDefinitionRequest>,
) -> Result<Json<ApiResponse<BuffDefinitionView>>, AppError> {
    user.require(&perms, Permission::BuffsManage).await?;
    let view = service::create_definition(&db, user.user_id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Edit or retire a buff definition.
#[utoipa::path(
    patch,
    path = "/api/progression/buffs/definitions/{id}",
    operation_id = "update_buff_definition",
    tag = "buffs",
    summary = "Update a buff definition",
    description = "Partial update; `archived: true` retires it. Existing assignments keep running \
        until they expire. Requires `buffs.manage`.",
    params(("id" = i64, Path, description = "Definition id")),
    request_body = UpdateBuffDefinitionRequest,
    security(("session_cookie" = ["buffs.manage"])),
    responses(
        (status = 200, description = "Updated", body = ApiResponse<BuffDefinitionView>),
        (status = 400, description = "Invalid update", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn update_definition(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Json(req): Json<UpdateBuffDefinitionRequest>,
) -> Result<Json<ApiResponse<BuffDefinitionView>>, AppError> {
    user.require(&perms, Permission::BuffsManage).await?;
    let view = service::update_definition(&db, user.user_id, id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// List buff assignments.
#[utoipa::path(
    get,
    path = "/api/progression/buffs/assignments",
    operation_id = "list_buff_assignments",
    tag = "buffs",
    summary = "List buff assignments",
    description = "Newest first. Requires `buffs.view`, `buffs.assign` or `buffs.manage`.",
    params(AssignmentsQuery),
    security(("session_cookie" = ["buffs.view"])),
    responses(
        (status = 200, description = "Assignments", body = ApiResponse<Vec<BuffAssignmentView>>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn list_assignments(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<AssignmentsQuery>,
) -> Result<Json<ApiResponse<Vec<BuffAssignmentView>>>, AppError> {
    require_any(
        &user,
        &perms,
        &[
            Permission::BuffsView,
            Permission::BuffsAssign,
            Permission::BuffsManage,
        ],
    )
    .await?;
    let rows =
        service::list_assignments(&db, query.user_id, query.active_only.unwrap_or(true)).await?;
    Ok(Json(ApiResponse::new(rows)))
}

/// Assign a buff to a member.
#[utoipa::path(
    post,
    path = "/api/progression/buffs/assignments",
    operation_id = "assign_buff",
    tag = "buffs",
    summary = "Assign a buff",
    description = "Nobody can buff themselves. With `buffs.assign` only officer-assignable \
        definitions up to their limit; `buffs.manage` lifts both limits.",
    request_body = AssignBuffRequest,
    security(("session_cookie" = ["buffs.assign"])),
    responses(
        (status = 200, description = "Assigned", body = ApiResponse<BuffAssignmentView>),
        (status = 400, description = "Invalid assignment", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn assign_buff(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(req): Json<AssignBuffRequest>,
) -> Result<Json<ApiResponse<BuffAssignmentView>>, AppError> {
    require_any(
        &user,
        &perms,
        &[Permission::BuffsAssign, Permission::BuffsManage],
    )
    .await?;
    let view = service::assign(&db, actor(&user, &perms).await, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Change a live assignment.
#[utoipa::path(
    patch,
    path = "/api/progression/buffs/assignments/{id}",
    operation_id = "update_buff_assignment",
    tag = "buffs",
    summary = "Update a buff assignment",
    description = "Extend, shorten or re-value a live assignment. Rule-driven ones need \
        `buffs.manage`.",
    params(("id" = i64, Path, description = "Assignment id")),
    request_body = UpdateBuffAssignmentRequest,
    security(("session_cookie" = ["buffs.assign"])),
    responses(
        (status = 200, description = "Updated", body = ApiResponse<BuffAssignmentView>),
        (status = 400, description = "Invalid update", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn update_assignment(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Json(req): Json<UpdateBuffAssignmentRequest>,
) -> Result<Json<ApiResponse<BuffAssignmentView>>, AppError> {
    require_any(
        &user,
        &perms,
        &[Permission::BuffsAssign, Permission::BuffsManage],
    )
    .await?;
    let view = service::update_assignment(&db, actor(&user, &perms).await, id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Revoke an assignment.
#[utoipa::path(
    post,
    path = "/api/progression/buffs/assignments/{id}/revoke",
    operation_id = "revoke_buff_assignment",
    tag = "buffs",
    summary = "Revoke a buff assignment",
    description = "Ends it now; the row stays for the audit trail. A reason is required.",
    params(("id" = i64, Path, description = "Assignment id")),
    request_body = RevokeBuffRequest,
    security(("session_cookie" = ["buffs.assign"])),
    responses(
        (status = 200, description = "Revoked", body = ApiResponse<BuffAssignmentView>),
        (status = 400, description = "Already revoked", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn revoke_assignment(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Json(req): Json<RevokeBuffRequest>,
) -> Result<Json<ApiResponse<BuffAssignmentView>>, AppError> {
    require_any(
        &user,
        &perms,
        &[Permission::BuffsAssign, Permission::BuffsManage],
    )
    .await?;
    let view = service::revoke(&db, actor(&user, &perms).await, id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// A member's live buffs.
#[utoipa::path(
    get,
    path = "/api/progression/buffs/users/{id}",
    operation_id = "get_user_buffs",
    tag = "buffs",
    summary = "Get a member's active buffs",
    description = "Live buffs and the resolved total per target. Members can read any profile's \
        buffs, the same way they see guild ranks.",
    params(("id" = i64, Path, description = "User id")),
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Buffs", body = ApiResponse<UserBuffsView>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn get_user_buffs(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<UserBuffsView>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    let view = service::user_buffs(&db, id).await?;
    Ok(Json(ApiResponse::new(view)))
}
