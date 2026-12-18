use axum::{
    Extension, Json, Router,
    extract::Path,
    routing::{get, post},
};
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
use serde::Serialize;

use crate::trials::service::TrialService;
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_entities::auth::role;
use backend_identity::auth::{BotDiscordUser, Permission, Permissions, UserContext};
use serde::Deserialize;

use super::service::ApplicationService;
use backend_entities::applications::{Column, Entity, Model};

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct ApplicationView {
    pub id: i64,
    pub user_discord_id: String,
    pub username: String,
    pub channel_id: String,
    pub status: String,
    pub default_role_discord_id: Option<String>,
    /// Discord role to add on top when the member was accepted as a Trial.
    pub trial_role_discord_id: Option<String>,
    /// When the trial is due; present only for a trial accept.
    #[schema(value_type = Option<String>, format = DateTime)]
    pub trial_ends_at: Option<sea_orm::prelude::DateTimeWithTimeZone>,
    /// Albion character the applicant gave when opening the ticket.
    pub ingame_name: Option<String>,
    /// How many times this same ticket has been brought back from the archive.
    pub reopen_count: i32,
}

impl From<Model> for ApplicationView {
    fn from(value: Model) -> Self {
        Self {
            id: value.id,
            user_discord_id: value.user_discord_id,
            username: value.username_snapshot,
            channel_id: value.channel_id,
            status: value.status,
            default_role_discord_id: None,
            trial_role_discord_id: None,
            trial_ends_at: None,
            ingame_name: value.ingame_name,
            reopen_count: value.reopen_count,
        }
    }
}

pub fn router() -> Router {
    Router::new()
        .route("/", post(create_application))
        .route("/active", get(get_active_application))
        .route("/latest", get(get_latest_application))
        .route("/{id}/reopen", post(reopen_application))
        .route("/{id}/accept", post(accept_application))
        .route("/{id}/decline", post(decline_application))
        .route("/{id}/close", post(close_application))
        .route("/members/{discord_id}", post(create_application_for_member))
        .route(
            "/members/{discord_id}/active",
            get(get_active_application_for_member),
        )
}

/// Body of `POST /api/applications/members/{discord_id}`.
#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub struct CreateApplicationForMemberBody {
    /// The private thread the bot opened for the member.
    pub channel_id: String,
    /// The member's Discord username at the time.
    pub username: String,
    /// Albion character, when the manager typed one.
    #[serde(default)]
    pub ingame_name: Option<String>,
}

/// `OpenAPI` wrapper of one application.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct ApiResponseApplicationView {
    #[schema(example = "success")]
    pub status: String,
    pub data: ApplicationView,
}

/// `OpenAPI` wrapper of an optional application.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct ApiResponseOptionalApplicationView {
    #[schema(example = "success")]
    pub status: String,
    pub data: Option<ApplicationView>,
}

/// Open an application for a member, as if they had pressed Apply.
///
/// For members whose Discord client cannot open the form. Works while applications are closed.
///
/// # Errors
///
/// Returns `403` without `applications.manage`, `409` when the member already has one open.
#[utoipa::path(
    post,
    path = "/api/applications/members/{discord_id}",
    tag = "applications",
    summary = "Open an application on a member's behalf",
    security(("bot_secret" = ["applications.manage"])),
    params(("discord_id" = String, Path, description = "The member's Discord id")),
    request_body = CreateApplicationForMemberBody,
    responses(
        (status = 200, description = "Application opened", body = ApiResponseApplicationView),
        (status = 400, description = "Invalid payload", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 409, description = "The member already has an open application", body = ProblemDetails)
    )
)]
pub async fn create_application_for_member(
    Path(discord_id): Path<String>,
    actor: BotDiscordUser,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(body): Json<CreateApplicationForMemberBody>,
) -> Result<Json<ApiResponse<ApplicationView>>, AppError> {
    perms
        .require(
            actor.is_superadmin,
            &actor.roles,
            Permission::ApplicationsManage,
        )
        .await?;
    let application = ApplicationService::create_on_behalf(
        &db,
        &discord_id,
        &body.username,
        &body.channel_id,
        body.ingame_name.as_deref(),
    )
    .await?;
    Ok(Json(ApiResponse::new(application.into())))
}

/// A member's open application, if any.
///
/// # Errors
///
/// Returns `403` without `applications.manage`.
#[utoipa::path(
    get,
    path = "/api/applications/members/{discord_id}/active",
    tag = "applications",
    summary = "A member's open application",
    security(("bot_secret" = ["applications.manage"])),
    params(("discord_id" = String, Path, description = "The member's Discord id")),
    responses(
        (status = 200, description = "The open application, or null", body = ApiResponseOptionalApplicationView),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn get_active_application_for_member(
    Path(discord_id): Path<String>,
    actor: BotDiscordUser,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<Option<ApplicationView>>>, AppError> {
    perms
        .require(
            actor.is_superadmin,
            &actor.roles,
            Permission::ApplicationsManage,
        )
        .await?;
    let application = Entity::find()
        .filter(Column::UserDiscordId.eq(discord_id.trim()))
        .filter(Column::Status.eq("open"))
        .one(&db)
        .await?
        .map(Into::into);
    Ok(Json(ApiResponse::new(application)))
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum CreateApplicationBody {
    ChannelId(String),
    Payload {
        channel_id: String,
        #[serde(default)]
        username: Option<String>,
        /// Albion character the applicant typed into the opening form.
        #[serde(default)]
        ingame_name: Option<String>,
    },
}

impl CreateApplicationBody {
    fn channel_id(&self) -> &str {
        match self {
            Self::ChannelId(channel_id) | Self::Payload { channel_id, .. } => channel_id,
        }
    }

    fn username<'a>(&'a self, actor: &'a BotDiscordUser) -> &'a str {
        match self {
            Self::Payload {
                username: Some(username),
                ..
            } if !username.trim().is_empty() => username.trim(),
            _ => actor
                .username
                .as_deref()
                .filter(|value| !value.is_empty())
                .unwrap_or(&actor.discord_id),
        }
    }

    fn ingame_name(&self) -> Option<&str> {
        match self {
            Self::Payload { ingame_name, .. } => ingame_name.as_deref(),
            Self::ChannelId(_) => None,
        }
    }
}

async fn create_application(
    actor: BotDiscordUser,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(body): Json<CreateApplicationBody>,
) -> Result<Json<ApiResponse<ApplicationView>>, AppError> {
    let application = ApplicationService::create(
        &db,
        &actor.discord_id,
        actor.user_id,
        body.username(&actor),
        body.channel_id(),
        body.ingame_name(),
    )
    .await?;
    Ok(Json(ApiResponse::new(application.into())))
}

/// The caller's most recent ticket, in whatever state it ended.
async fn get_latest_application(
    actor: BotDiscordUser,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<Option<ApplicationView>>>, AppError> {
    let application = ApplicationService::latest_for_user(&db, &actor.discord_id)
        .await?
        .map(Into::into);
    Ok(Json(ApiResponse::new(application)))
}

#[derive(Debug, Default, Deserialize)]
struct ReopenApplicationBody {
    /// Albion character given in the reopening form, when the applicant retyped it.
    #[serde(default)]
    ingame_name: Option<String>,
}

/// Brings the caller's own archived ticket back to `open`.
///
/// Only the applicant reopens their ticket: it happens when they press the
/// panel button again, and `ApplicationService::reopen` refuses a row that
/// belongs to anyone else.
async fn reopen_application(
    Path(id): Path<i64>,
    actor: BotDiscordUser,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    body: Option<Json<ReopenApplicationBody>>,
) -> Result<Json<ApiResponse<ApplicationView>>, AppError> {
    let body = body.map(|Json(body)| body).unwrap_or_default();
    let application =
        ApplicationService::reopen(&db, id, &actor.discord_id, body.ingame_name.as_deref()).await?;
    Ok(Json(ApiResponse::new(application.into())))
}

async fn get_active_application(
    actor: BotDiscordUser,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<Option<ApplicationView>>>, AppError> {
    let application = Entity::find()
        .filter(Column::UserDiscordId.eq(&actor.discord_id))
        .filter(Column::Status.eq("open"))
        .one(&db)
        .await?
        .map(Into::into);
    Ok(Json(ApiResponse::new(application)))
}

/// Body of the accept endpoint. Clients that send no body get the plain member accept.
#[derive(Debug, Default, Deserialize)]
struct AcceptApplicationBody {
    /// Accept as a Trial: standard role plus the configured trial role for the configured duration.
    #[serde(default)]
    as_trial: bool,
}

async fn accept_application(
    Path(id): Path<i64>,
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    body: Option<Json<AcceptApplicationBody>>,
) -> Result<Json<ApiResponse<ApplicationView>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    let as_trial = body.is_some_and(|Json(body)| body.as_trial);
    // Validate the trial configuration *before* resolving, so a misconfigured guild gets a
    // clean 409 and the application stays open instead of half-accepting the applicant.
    let trial_configured = if as_trial {
        Some(TrialService::trial_config(&db).await?)
    } else {
        None
    };
    let settings = backend_identity::admin::service::AdminService::get_guild_settings(&db)
        .await
        .ok();
    let accepted_application_role = settings
        .as_ref()
        .and_then(|s| s.discord_applications_accepted_role_id.clone());
    let default_role_discord_id = role::Entity::find()
        .filter(role::Column::IsDefault.eq(true))
        .one(&db)
        .await?
        .and_then(|item| item.discord_role_id);
    let assigned_role = accepted_application_role.or(default_role_discord_id);
    let application = ApplicationService::resolve(&db, id, &user.id, "accepted").await?;
    let trial = match trial_configured {
        Some(_) => Some(TrialService::start_from_accept(&db, &application, &user.id).await?),
        None => None,
    };
    let mut view: ApplicationView = application.into();
    view.default_role_discord_id = assigned_role;
    if let (Some(config), Some(trial)) = (trial_configured.as_ref(), trial) {
        view.trial_role_discord_id = Some(config.role_id.clone());
        view.trial_ends_at = Some(trial.ends_at);
    }
    Ok(Json(ApiResponse::new(view)))
}

async fn decline_application(
    Path(id): Path<i64>,
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<ApplicationView>>, AppError> {
    user.require(&perms, Permission::ApplicationsManage).await?;
    let application = ApplicationService::resolve(&db, id, &user.id, "declined").await?;
    Ok(Json(ApiResponse::new(application.into())))
}

async fn close_application(
    Path(id): Path<i64>,
    actor: BotDiscordUser,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<ApplicationView>>, AppError> {
    let existing = Entity::find()
        .filter(Column::Id.eq(id))
        .one(&db)
        .await?
        .ok_or_else(|| AppError::NotFound("Application not found".into()))?;
    if existing.user_discord_id != actor.discord_id {
        perms
            .require(
                actor.is_superadmin,
                &actor.roles,
                Permission::ApplicationsManage,
            )
            .await?;
    }
    let application = ApplicationService::resolve(&db, id, &actor.discord_id, "closed").await?;
    Ok(Json(ApiResponse::new(application.into())))
}
