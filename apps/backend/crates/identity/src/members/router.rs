//! Members HTTP routes.

use axum::{Extension, Json, Router, routing::post};
use sea_orm::{DatabaseConnection, EntityTrait};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::auth::BotSecret;
use crate::platform::service::PlatformService;
use crate::tenant::{ControlDb, CurrentTenantId};
use crate::users::identity::{self, MemberSeed, Presence, Via};
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_entities::users::Entity as UserEntity;

/// Creates the members router.
pub fn router() -> Router {
    Router::new()
        .route("/ensure", post(ensure_member))
        .route("/left", post(member_left))
}

/// Checks a Discord snowflake sent by the bot.
fn snowflake(raw: &str) -> Result<&str, AppError> {
    let discord_id = raw.trim();
    if discord_id.is_empty()
        || discord_id.len() > 25
        || !discord_id.chars().all(|c| c.is_ascii_digit())
    {
        return Err(AppError::Validation(
            "discord_id must be a Discord snowflake".to_string(),
        ));
    }
    Ok(discord_id)
}

/// Body of `POST /api/members/left`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct MemberLeftRequest {
    /// Discord snowflake of a member who left, was kicked or was banned from this server.
    pub discord_id: String,
}

/// Result of `POST /api/members/left`.
#[derive(Debug, Serialize, ToSchema)]
pub struct MemberLeftView {
    /// Local `users.id`, when this tenant knew the member.
    pub user_id: Option<i64>,
    /// The row was deactivated or had roles cleared by this call.
    pub changed: bool,
}

/// Records that a member left this server.
///
/// The bot calls it on Discord's member-remove event. The row is deactivated, loses its Discord
/// roles and falls back to the default role, so a departed Officer stops being listed as one.
/// History (splits, bank, events) stays. Joining again reactivates the row through `/ensure` or
/// the next login.
#[utoipa::path(
    post,
    path = "/api/members/left",
    tag = "members",
    summary = "Deactivate a member who left this server",
    description = "Requires the configured X-Bot-Secret and X-Guild-Id. Idempotent; an unknown \
        member is a no-op.",
    request_body = MemberLeftRequest,
    responses(
        (status = 200, description = "Member marked as left", body = ApiResponse<MemberLeftView>),
        (status = 400, description = "Invalid Discord id", body = ProblemDetails),
        (status = 401, description = "Invalid or missing bot secret", body = ProblemDetails)
    )
)]
pub async fn member_left(
    _bot: BotSecret,
    Extension(db): Extension<DatabaseConnection>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<MemberLeftRequest>,
) -> Result<Json<ApiResponse<MemberLeftView>>, AppError> {
    let discord_id = snowflake(&req.discord_id)?;
    let user_id = identity::user_id_for_discord_id(&db, discord_id).await?;
    let changed = match user_id {
        Some(id) => {
            identity::mark_left(&db, id, identity::LEFT_REASON_LEFT, chrono::Utc::now()).await?
        }
        None => false,
    };
    if !tenant.0.trim().is_empty() {
        PlatformService::forget_membership(&control.0, discord_id, &tenant.0).await?;
    }
    Ok(Json(ApiResponse::new(MemberLeftView { user_id, changed })))
}

/// Body of `POST /api/members/ensure`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct EnsureMemberRequest {
    /// Discord snowflake of a member the bot has just seen in this server.
    pub discord_id: String,
    /// Discord username, used for new rows and kept current.
    pub username: Option<String>,
    /// Optional Discord role snowflakes; replaces the stored snapshot when present.
    pub role_ids: Option<Vec<String>>,
}

/// Result of `POST /api/members/ensure`.
#[derive(Debug, Serialize, ToSchema)]
pub struct EnsureMemberView {
    /// Local `users.id`.
    pub user_id: i64,
    /// The row was created by this call.
    pub created: bool,
    /// The row is active in this tenant after the call.
    pub active: bool,
}

/// Provisions a member the bot has verified is in this server.
///
/// Use it for a target chosen with a user option (`/warn`, `/xp`, `/rank`, `/warns`): the bot
/// calls it only after the option resolved to a server member. Backend-only references (a
/// `user_ref` on a warning) never reach this route and never activate a member.
#[utoipa::path(
    post,
    path = "/api/members/ensure",
    tag = "members",
    summary = "Create or reactivate a member the bot verified is in this server",
    description = "Requires the configured X-Bot-Secret and X-Guild-Id. Idempotent; concurrent \
        first calls converge on one row.",
    responses(
        (status = 200, description = "Member row ensured"),
        (status = 400, description = "Invalid Discord id", body = ProblemDetails),
        (status = 401, description = "Invalid or missing bot secret", body = ProblemDetails)
    )
)]
pub async fn ensure_member(
    _bot: BotSecret,
    Extension(db): Extension<DatabaseConnection>,
    Extension(control): Extension<ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Json(req): Json<EnsureMemberRequest>,
) -> Result<Json<ApiResponse<EnsureMemberView>>, AppError> {
    let discord_id = snowflake(&req.discord_id)?;
    let username = req
        .username
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| name.chars().take(100).collect::<String>());
    let ensured = identity::ensure_member(
        &db,
        MemberSeed {
            discord_id,
            username: username.as_deref(),
            verified_email: None,
            role_ids: req.role_ids.as_deref(),
            presence: Presence::Present,
            via: Via::Bot,
            event_at: chrono::Utc::now(),
        },
    )
    .await?;
    if !tenant.0.trim().is_empty() {
        PlatformService::record_membership(&control.0, discord_id, &tenant.0).await?;
    }
    let row = UserEntity::find_by_id(ensured.user_id)
        .one(&db)
        .await?
        .ok_or_else(|| AppError::Internal("member row vanished".to_string()))?;
    Ok(Json(ApiResponse::new(EnsureMemberView {
        user_id: ensured.user_id,
        created: ensured.created,
        active: row.active,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::Database;

    async fn tenant_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    fn request(discord_id: &str) -> EnsureMemberRequest {
        EnsureMemberRequest {
            discord_id: discord_id.to_string(),
            username: Some("  Nouveau  ".to_string()),
            role_ids: None,
        }
    }

    /// Control database for the route; the tenant id is empty, so no membership row is written.
    async fn control() -> ControlDb {
        ControlDb(
            Database::connect("sqlite::memory:")
                .await
                .expect("control sqlite"),
        )
    }

    #[tokio::test]
    async fn ensure_creates_once_and_repeats_are_idempotent() {
        let db = tenant_db().await;
        let tenant = CurrentTenantId(String::new());
        let first = ensure_member(
            BotSecret,
            Extension(db.clone()),
            Extension(control().await),
            Extension(tenant.clone()),
            Json(request("4711")),
        )
        .await
        .expect("first")
        .0
        .data;
        assert!(first.created);
        assert!(first.active);

        let second = ensure_member(
            BotSecret,
            Extension(db.clone()),
            Extension(control().await),
            Extension(tenant),
            Json(request("4711")),
        )
        .await
        .expect("second")
        .0
        .data;
        assert!(!second.created);
        assert_eq!(second.user_id, first.user_id);

        let stored = crate::users::identity::find_by_discord_id(&db, "4711")
            .await
            .expect("lookup")
            .expect("row");
        assert_eq!(stored.provisioned_via, "bot");
        assert_eq!(stored.username, "Nouveau");
    }

    #[tokio::test]
    async fn left_deactivates_the_member_and_drops_a_stale_role_and_join_brings_them_back() {
        let db = tenant_db().await;
        let tenant = CurrentTenantId(String::new());
        let ensured = ensure_member(
            BotSecret,
            Extension(db.clone()),
            Extension(control().await),
            Extension(tenant.clone()),
            Json(request("5150")),
        )
        .await
        .expect("ensure")
        .0
        .data;
        crate::users::identity::set_role(&db, ensured.user_id, "Officer")
            .await
            .expect("role");

        let left = member_left(
            BotSecret,
            Extension(db.clone()),
            Extension(control().await),
            Extension(tenant.clone()),
            Json(MemberLeftRequest {
                discord_id: "5150".into(),
            }),
        )
        .await
        .expect("left")
        .0
        .data;
        assert_eq!(left.user_id, Some(ensured.user_id));
        assert!(left.changed);
        let row = UserEntity::find_by_id(ensured.user_id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert!(!row.active);
        assert_ne!(row.role, "Officer");
        assert_eq!(row.left_reason.as_deref(), Some("left"));

        // Unknown members are a no-op.
        let unknown = member_left(
            BotSecret,
            Extension(db.clone()),
            Extension(control().await),
            Extension(tenant.clone()),
            Json(MemberLeftRequest {
                discord_id: "999".into(),
            }),
        )
        .await
        .expect("unknown")
        .0
        .data;
        assert_eq!(unknown.user_id, None);
        assert!(!unknown.changed);

        let back = ensure_member(
            BotSecret,
            Extension(db.clone()),
            Extension(control().await),
            Extension(tenant),
            Json(request("5150")),
        )
        .await
        .expect("rejoin")
        .0
        .data;
        assert!(back.active);
    }

    #[tokio::test]
    async fn ensure_rejects_anything_that_is_not_a_snowflake() {
        let db = tenant_db().await;
        let too_long = "9".repeat(26);
        for bad in ["", "  ", "12a", "@someone", too_long.as_str()] {
            let err = ensure_member(
                BotSecret,
                Extension(db.clone()),
                Extension(control().await),
                Extension(CurrentTenantId(String::new())),
                Json(request(bad)),
            )
            .await
            .expect_err(bad);
            assert!(matches!(err, AppError::Validation(_)), "{bad:?}");
        }
    }
}
