use crate::tickets::service::TicketService;
use axum::{
    Extension, Json, Router,
    extract::Path,
    routing::{get, post},
};
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_entities::tickets::{Column, Entity, Model};
use backend_identity::auth::{BotDiscordUser, Permission, Permissions};
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct TicketView {
    pub id: i64,
    pub user_discord_id: String,
    pub username: String,
    pub thread_id: String,
    pub status: String,
}

impl From<Model> for TicketView {
    fn from(value: Model) -> Self {
        Self {
            id: value.id,
            user_discord_id: value.user_discord_id,
            username: value.username_snapshot,
            thread_id: value.thread_id,
            status: value.status,
        }
    }
}

#[derive(Debug, Deserialize)]
struct CreateTicketBody {
    thread_id: String,
    username: Option<String>,
}

pub fn router() -> Router {
    Router::new()
        .route("/", post(create_ticket))
        .route("/active", get(active_ticket))
        .route("/{id}/close", post(close_ticket))
        .route("/members/{discord_id}", post(create_ticket_for_member))
        .route(
            "/members/{discord_id}/active",
            get(active_ticket_for_member),
        )
}

/// Body of `POST /api/tickets/members/{discord_id}`.
#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub struct CreateTicketForMemberBody {
    /// The private thread the bot opened for the member.
    pub thread_id: String,
    /// The member's Discord username at the time.
    pub username: String,
}

/// `OpenAPI` wrapper of one ticket.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct ApiResponseTicketView {
    #[schema(example = "success")]
    pub status: String,
    pub data: TicketView,
}

/// `OpenAPI` wrapper of an optional ticket.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct ApiResponseOptionalTicketView {
    #[schema(example = "success")]
    pub status: String,
    pub data: Option<TicketView>,
}

async fn require_manage(actor: &BotDiscordUser, perms: &Permissions) -> Result<(), AppError> {
    perms
        .require(
            actor.is_superadmin,
            &actor.roles,
            Permission::ApplicationsManage,
        )
        .await
}

/// Open a support ticket for a member, as if they had pressed "Open a ticket".
///
/// # Errors
///
/// Returns `403` without `applications.manage`, `409` when the member already has one open.
#[utoipa::path(
    post,
    path = "/api/tickets/members/{discord_id}",
    tag = "tickets",
    summary = "Open a ticket on a member's behalf",
    security(("bot_secret" = ["applications.manage"])),
    params(("discord_id" = String, Path, description = "The member's Discord id")),
    request_body = CreateTicketForMemberBody,
    responses(
        (status = 200, description = "Ticket opened", body = ApiResponseTicketView),
        (status = 400, description = "Invalid payload", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 409, description = "The member already has an open ticket", body = ProblemDetails)
    )
)]
pub async fn create_ticket_for_member(
    Path(discord_id): Path<String>,
    actor: BotDiscordUser,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(body): Json<CreateTicketForMemberBody>,
) -> Result<Json<ApiResponse<TicketView>>, AppError> {
    require_manage(&actor, &perms).await?;
    let discord_id = discord_id.trim();
    if discord_id.is_empty() || !discord_id.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation(
            "discord_id must be a Discord id".into(),
        ));
    }
    let user_id = backend_entities::users::Entity::find()
        .filter(backend_entities::users::Column::DiscordId.eq(discord_id))
        .one(&db)
        .await?
        .map(|user| user.id);
    let ticket =
        TicketService::create(&db, discord_id, user_id, &body.username, &body.thread_id).await?;
    Ok(Json(ApiResponse::new(ticket.into())))
}

/// A member's open ticket, if any.
///
/// # Errors
///
/// Returns `403` without `applications.manage`.
#[utoipa::path(
    get,
    path = "/api/tickets/members/{discord_id}/active",
    tag = "tickets",
    summary = "A member's open ticket",
    security(("bot_secret" = ["applications.manage"])),
    params(("discord_id" = String, Path, description = "The member's Discord id")),
    responses(
        (status = 200, description = "The open ticket, or null", body = ApiResponseOptionalTicketView),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn active_ticket_for_member(
    Path(discord_id): Path<String>,
    actor: BotDiscordUser,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<Option<TicketView>>>, AppError> {
    require_manage(&actor, &perms).await?;
    Ok(Json(ApiResponse::new(
        TicketService::active_for_user(&db, discord_id.trim())
            .await?
            .map(Into::into),
    )))
}

async fn create_ticket(
    actor: BotDiscordUser,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(body): Json<CreateTicketBody>,
) -> Result<Json<ApiResponse<TicketView>>, AppError> {
    let username = body
        .username
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(actor.discord_id.as_str());
    let ticket = TicketService::create(
        &db,
        &actor.discord_id,
        actor.user_id,
        username,
        &body.thread_id,
    )
    .await?;
    Ok(Json(ApiResponse::new(ticket.into())))
}

async fn active_ticket(
    actor: BotDiscordUser,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<Option<TicketView>>>, AppError> {
    Ok(Json(ApiResponse::new(
        TicketService::active_for_user(&db, &actor.discord_id)
            .await?
            .map(Into::into),
    )))
}

async fn close_ticket(
    Path(id): Path<i64>,
    actor: BotDiscordUser,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<TicketView>>, AppError> {
    let existing = Entity::find()
        .filter(Column::Id.eq(id))
        .one(&db)
        .await?
        .ok_or_else(|| AppError::NotFound("Ticket not found".into()))?;
    if existing.user_discord_id != actor.discord_id {
        perms
            .require(
                actor.is_superadmin,
                &actor.roles,
                Permission::ApplicationsManage,
            )
            .await?;
    }
    Ok(Json(ApiResponse::new(
        TicketService::close(&db, id, &actor.discord_id)
            .await?
            .into(),
    )))
}
