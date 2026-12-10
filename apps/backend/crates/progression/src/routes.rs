//! Guild Pass, forecast and achievement routes, merged into the progression router.

use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    routing::{get, patch, post, put},
};

use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_identity::auth::{BotSecret, Permission, Permissions, UserContext};

use super::achievements::{
    self, AchievementDefinitionView, CreateAchievementDefinitionRequest, EvaluationSummary,
    GrantAchievementRequest, PendingAchievementAnnouncements, ProfileAchievementsView,
    RevokeAchievementRequest, UpdateAchievementDefinitionRequest, UserAchievementView,
};
use super::forecast::{self, ForecastActivityView};
use super::pass::{
    self, CopyPassRewardsRequest, PassDeliveryQueueItem, PassDeliveryView, PassRewardView,
    ProgressionPassView, RecordPassDeliveryRequest, UpsertPassRewardRequest,
};

/// Routes added on top of the core progression router.
pub fn router() -> Router {
    Router::new()
        .route("/pass", get(get_pass))
        .route(
            "/seasons/{season_id}/rewards",
            get(list_pass_rewards).post(create_pass_reward),
        )
        .route("/seasons/{season_id}/rewards/copy", post(copy_pass_rewards))
        .route("/rewards/queue", get(get_delivery_queue))
        .route(
            "/rewards/{reward_id}",
            put(update_pass_reward).delete(delete_pass_reward),
        )
        .route(
            "/rewards/{reward_id}/deliveries",
            post(record_pass_delivery),
        )
        .route("/forecast/activity", get(get_forecast_activity))
        .route(
            "/achievements/definitions",
            get(list_achievement_definitions).post(create_achievement_definition),
        )
        .route(
            "/achievements/definitions/{id}",
            patch(update_achievement_definition),
        )
        .route("/achievements/users/{id}", get(get_user_achievements))
        .route("/achievements/grants", post(grant_achievement))
        .route("/achievements/grants/{id}/revoke", post(revoke_achievement))
        .route("/achievements/evaluate", post(evaluate_achievements))
        .route(
            "/achievements/announcements/pending",
            get(list_pending_achievement_announcements),
        )
        .route(
            "/achievements/announcements/{id}/ack",
            post(ack_achievement_announcement),
        )
}

/// Query for the delivery queue.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct QueueQuery {
    /// Season to read. Defaults to the covering season.
    pub season_id: Option<i64>,
}

/// Query for the forecast activity.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct ForecastQuery {
    /// Season to measure. Defaults to the covering season, else the latest.
    pub season_id: Option<i64>,
    /// Days of activity to look back over (7-60, default 14).
    pub window_days: Option<i64>,
}

/// Query for the achievement catalog.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct AchievementCatalogQuery {
    /// Include retired definitions (admins only).
    pub include_archived: Option<bool>,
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

const SETTINGS_EDIT: [Permission; 2] = [
    Permission::ProgressionSettingsEdit,
    Permission::ProgressionSettingsManage,
];

/// The caller's Guild Pass: season, levels, ranks, rates, rewards and personal pace.
#[utoipa::path(
    get,
    path = "/api/progression/pass",
    operation_id = "get_progression_pass",
    tag = "progression",
    summary = "Get the caller's Guild Pass",
    description = "One track of levels carrying the guild ranks and this season's rewards (with \
        the caller's state for each), the XP each source pays, and the caller's place and pace. \
        Exposes no channel ids or deny-lists.",
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Pass", body = ApiResponse<ProgressionPassView>),
        (status = 401, description = "Unauthorized", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn get_pass(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<ProgressionPassView>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    Ok(Json(ApiResponse::new(
        pass::get_pass(&db, user.user_id).await?,
    )))
}

/// Rewards of a season, for the editor.
#[utoipa::path(
    get,
    path = "/api/progression/seasons/{season_id}/rewards",
    operation_id = "list_pass_rewards",
    tag = "progression",
    summary = "List a season's Guild Pass rewards",
    params(("season_id" = i64, Path, description = "Season id")),
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Rewards", body = ApiResponse<Vec<PassRewardView>>),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Season not found", body = ProblemDetails)
    )
)]
pub async fn list_pass_rewards(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(season_id): Path<i64>,
) -> Result<Json<ApiResponse<Vec<PassRewardView>>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    Ok(Json(ApiResponse::new(
        pass::list_rewards(&db, season_id).await?,
    )))
}

/// Add a reward to a season.
#[utoipa::path(
    post,
    path = "/api/progression/seasons/{season_id}/rewards",
    operation_id = "create_pass_reward",
    tag = "progression",
    summary = "Create a Guild Pass reward",
    description = "`buff` and `achievement` rewards are granted automatically when a member \
        reaches the level; every other kind goes to the officer delivery queue. Requires \
        `progression.settings.edit`.",
    params(("season_id" = i64, Path, description = "Season id")),
    request_body = UpsertPassRewardRequest,
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Created", body = ApiResponse<PassRewardView>),
        (status = 400, description = "Invalid reward", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Season not found", body = ProblemDetails)
    )
)]
pub async fn create_pass_reward(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(season_id): Path<i64>,
    Json(req): Json<UpsertPassRewardRequest>,
) -> Result<Json<ApiResponse<PassRewardView>>, AppError> {
    require_any(&user, &perms, &SETTINGS_EDIT).await?;
    let view = pass::create_reward(&db, user.user_id, season_id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Copy another season's rewards.
#[utoipa::path(
    post,
    path = "/api/progression/seasons/{season_id}/rewards/copy",
    operation_id = "copy_pass_rewards",
    tag = "progression",
    summary = "Copy Guild Pass rewards from another season",
    description = "Skips rewards already present (same level and title) and clamps levels to \
        the current cap. Requires `progression.settings.edit`.",
    params(("season_id" = i64, Path, description = "Target season id")),
    request_body = CopyPassRewardsRequest,
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Rewards of the target season", body = ApiResponse<Vec<PassRewardView>>),
        (status = 400, description = "Invalid copy", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn copy_pass_rewards(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(season_id): Path<i64>,
    Json(req): Json<CopyPassRewardsRequest>,
) -> Result<Json<ApiResponse<Vec<PassRewardView>>>, AppError> {
    require_any(&user, &perms, &SETTINGS_EDIT).await?;
    let rows = pass::copy_rewards(&db, user.user_id, season_id, &req).await?;
    Ok(Json(ApiResponse::new(rows)))
}

/// Replace a reward.
#[utoipa::path(
    put,
    path = "/api/progression/rewards/{reward_id}",
    operation_id = "update_pass_reward",
    tag = "progression",
    summary = "Update a Guild Pass reward",
    params(("reward_id" = i64, Path, description = "Reward id")),
    request_body = UpsertPassRewardRequest,
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Updated", body = ApiResponse<PassRewardView>),
        (status = 400, description = "Invalid reward", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn update_pass_reward(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(reward_id): Path<i64>,
    Json(req): Json<UpsertPassRewardRequest>,
) -> Result<Json<ApiResponse<PassRewardView>>, AppError> {
    require_any(&user, &perms, &SETTINGS_EDIT).await?;
    let view = pass::update_reward(&db, user.user_id, reward_id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Delete a reward.
#[utoipa::path(
    delete,
    path = "/api/progression/rewards/{reward_id}",
    operation_id = "delete_pass_reward",
    tag = "progression",
    summary = "Delete a Guild Pass reward",
    description = "Deletes the reward and its delivery records. Requires \
        `progression.settings.edit`.",
    params(("reward_id" = i64, Path, description = "Reward id")),
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Deleted", body = ApiResponse<bool>),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn delete_pass_reward(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(reward_id): Path<i64>,
) -> Result<Json<ApiResponse<bool>>, AppError> {
    require_any(&user, &perms, &SETTINGS_EDIT).await?;
    pass::delete_reward(&db, user.user_id, reward_id).await?;
    Ok(Json(ApiResponse::new(true)))
}

/// Unlocked rewards waiting for an officer.
#[utoipa::path(
    get,
    path = "/api/progression/rewards/queue",
    operation_id = "get_pass_delivery_queue",
    tag = "progression",
    summary = "List Guild Pass rewards to deliver",
    description = "Every unlocked manual reward without a delivery decision, lowest level first. \
        Requires `progression.rewards.deliver`.",
    params(QueueQuery),
    security(("session_cookie" = ["progression.rewards.deliver"])),
    responses(
        (status = 200, description = "Queue", body = ApiResponse<Vec<PassDeliveryQueueItem>>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn get_delivery_queue(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<QueueQuery>,
) -> Result<Json<ApiResponse<Vec<PassDeliveryQueueItem>>>, AppError> {
    user.require(&perms, Permission::ProgressionRewardsDeliver)
        .await?;
    Ok(Json(ApiResponse::new(
        pass::delivery_queue(&db, query.season_id).await?,
    )))
}

/// Mark a reward delivered or skipped for one member.
#[utoipa::path(
    post,
    path = "/api/progression/rewards/{reward_id}/deliveries",
    operation_id = "record_pass_delivery",
    tag = "progression",
    summary = "Record a Guild Pass delivery",
    description = "Idempotent per reward and member; a second call replaces the decision. \
        Requires `progression.rewards.deliver`.",
    params(("reward_id" = i64, Path, description = "Reward id")),
    request_body = RecordPassDeliveryRequest,
    security(("session_cookie" = ["progression.rewards.deliver"])),
    responses(
        (status = 200, description = "Recorded", body = ApiResponse<PassDeliveryView>),
        (status = 400, description = "Not unlocked or automatic", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn record_pass_delivery(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(reward_id): Path<i64>,
    Json(req): Json<RecordPassDeliveryRequest>,
) -> Result<Json<ApiResponse<PassDeliveryView>>, AppError> {
    user.require(&perms, Permission::ProgressionRewardsDeliver)
        .await?;
    let view = pass::record_delivery(&db, user.user_id, reward_id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Activity per member and source, for the admin forecast.
#[utoipa::path(
    get,
    path = "/api/progression/forecast/activity",
    operation_id = "get_forecast_activity",
    tag = "progression",
    summary = "Get member activity for the XP forecast",
    description = "Action counts per member and source over a window (admin adjustments \
        excluded), achievement XP on its own, and each member's effective multiplier. The admin \
        page prices the actions with draft settings. Requires `progression.settings.edit`.",
    params(ForecastQuery),
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Activity", body = ApiResponse<ForecastActivityView>),
        (status = 400, description = "No season", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn get_forecast_activity(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<ForecastQuery>,
) -> Result<Json<ApiResponse<ForecastActivityView>>, AppError> {
    require_any(&user, &perms, &SETTINGS_EDIT).await?;
    let view = forecast::activity(&db, query.season_id, query.window_days).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// The achievement catalog.
#[utoipa::path(
    get,
    path = "/api/progression/achievements/definitions",
    operation_id = "list_achievement_definitions",
    tag = "achievements",
    summary = "List achievement definitions",
    description = "With holders and rarity. Hidden and retired definitions are listed only for \
        holders of `achievements.grant` or `achievements.manage`.",
    params(AchievementCatalogQuery),
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Catalog", body = ApiResponse<Vec<AchievementDefinitionView>>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn list_achievement_definitions(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<AchievementCatalogQuery>,
) -> Result<Json<ApiResponse<Vec<AchievementDefinitionView>>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    let staff = user
        .has_permission(&perms, Permission::AchievementsGrant)
        .await
        || user
            .has_permission(&perms, Permission::AchievementsManage)
            .await;
    let rows = achievements::list_definitions(
        &db,
        staff,
        staff && query.include_archived.unwrap_or(false),
    )
    .await?;
    Ok(Json(ApiResponse::new(rows)))
}

/// Add an achievement to the catalog.
#[utoipa::path(
    post,
    path = "/api/progression/achievements/definitions",
    operation_id = "create_achievement_definition",
    tag = "achievements",
    summary = "Create an achievement definition",
    description = "Requires `achievements.manage`.",
    request_body = CreateAchievementDefinitionRequest,
    security(("session_cookie" = ["achievements.manage"])),
    responses(
        (status = 200, description = "Created", body = ApiResponse<AchievementDefinitionView>),
        (status = 400, description = "Invalid definition", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 409, description = "Key already used", body = ProblemDetails)
    )
)]
pub async fn create_achievement_definition(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(req): Json<CreateAchievementDefinitionRequest>,
) -> Result<Json<ApiResponse<AchievementDefinitionView>>, AppError> {
    user.require(&perms, Permission::AchievementsManage).await?;
    let view = achievements::create_definition(&db, user.user_id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Edit or retire an achievement.
#[utoipa::path(
    patch,
    path = "/api/progression/achievements/definitions/{id}",
    operation_id = "update_achievement_definition",
    tag = "achievements",
    summary = "Update an achievement definition",
    description = "Partial update; only the catalog decides XP. Requires `achievements.manage`.",
    params(("id" = i64, Path, description = "Definition id")),
    request_body = UpdateAchievementDefinitionRequest,
    security(("session_cookie" = ["achievements.manage"])),
    responses(
        (status = 200, description = "Updated", body = ApiResponse<AchievementDefinitionView>),
        (status = 400, description = "Invalid update", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn update_achievement_definition(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Json(req): Json<UpdateAchievementDefinitionRequest>,
) -> Result<Json<ApiResponse<AchievementDefinitionView>>, AppError> {
    user.require(&perms, Permission::AchievementsManage).await?;
    let view = achievements::update_definition(&db, user.user_id, id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// A member's achievements.
#[utoipa::path(
    get,
    path = "/api/progression/achievements/users/{id}",
    operation_id = "get_user_achievements",
    tag = "achievements",
    summary = "Get a member's achievements",
    description = "Unlocks, the three rarest as a showcase, and progress toward the next tier \
        of each automatic family. Any member can read any profile.",
    params(("id" = i64, Path, description = "User id")),
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Achievements", body = ApiResponse<ProfileAchievementsView>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn get_user_achievements(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<ProfileAchievementsView>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    Ok(Json(ApiResponse::new(
        achievements::profile(&db, id).await?,
    )))
}

/// Grant an achievement by hand.
#[utoipa::path(
    post,
    path = "/api/progression/achievements/grants",
    operation_id = "grant_achievement",
    tag = "achievements",
    summary = "Grant an achievement",
    description = "Pays the catalog XP; nobody can grant to themselves. Requires \
        `achievements.grant`.",
    request_body = GrantAchievementRequest,
    security(("session_cookie" = ["achievements.grant"])),
    responses(
        (status = 200, description = "Granted", body = ApiResponse<UserAchievementView>),
        (status = 400, description = "Invalid grant", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 409, description = "Already held", body = ProblemDetails)
    )
)]
pub async fn grant_achievement(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Json(req): Json<GrantAchievementRequest>,
) -> Result<Json<ApiResponse<UserAchievementView>>, AppError> {
    require_any(
        &user,
        &perms,
        &[
            Permission::AchievementsGrant,
            Permission::AchievementsManage,
        ],
    )
    .await?;
    let view = achievements::grant(&db, user.user_id, &req).await?;
    Ok(Json(ApiResponse::new(view)))
}

/// Revoke an unlock.
#[utoipa::path(
    post,
    path = "/api/progression/achievements/grants/{id}/revoke",
    operation_id = "revoke_achievement",
    tag = "achievements",
    summary = "Revoke an achievement",
    description = "Takes its XP back while the season is running; a revoked automatic unlock is \
        never granted again. Requires `achievements.grant`.",
    params(("id" = i64, Path, description = "Unlock id")),
    request_body = RevokeAchievementRequest,
    security(("session_cookie" = ["achievements.grant"])),
    responses(
        (status = 200, description = "Revoked", body = ApiResponse<bool>),
        (status = 400, description = "Already revoked", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn revoke_achievement(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Json(req): Json<RevokeAchievementRequest>,
) -> Result<Json<ApiResponse<bool>>, AppError> {
    require_any(
        &user,
        &perms,
        &[
            Permission::AchievementsGrant,
            Permission::AchievementsManage,
        ],
    )
    .await?;
    achievements::revoke(&db, user.user_id, id, &req).await?;
    Ok(Json(ApiResponse::new(true)))
}

/// Run the automatic evaluator now.
#[utoipa::path(
    post,
    path = "/api/progression/achievements/evaluate",
    operation_id = "evaluate_achievements",
    tag = "achievements",
    summary = "Evaluate automatic achievements now",
    description = "The worker runs this every few minutes; admins can trigger it after a catalog \
        change. Requires `achievements.manage`.",
    security(("session_cookie" = ["achievements.manage"])),
    responses(
        (status = 200, description = "Summary", body = ApiResponse<EvaluationSummary>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn evaluate_achievements(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<EvaluationSummary>>, AppError> {
    user.require(&perms, Permission::AchievementsManage).await?;
    Ok(Json(ApiResponse::new(achievements::evaluate(&db).await?)))
}

/// Rare unlocks the bot still has to post.
#[utoipa::path(
    get,
    path = "/api/progression/achievements/announcements/pending",
    operation_id = "list_pending_achievement_announcements",
    tag = "achievements",
    summary = "List pending achievement announcements",
    description = "Requires the configured X-Bot-Secret.",
    responses((status = 200, description = "Pending announcements", body = ApiResponse<PendingAchievementAnnouncements>))
)]
pub async fn list_pending_achievement_announcements(
    _bot: BotSecret,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
) -> Result<Json<ApiResponse<PendingAchievementAnnouncements>>, AppError> {
    Ok(Json(ApiResponse::new(
        achievements::pending_announcements(&db).await?,
    )))
}

/// Mark an announcement posted.
#[utoipa::path(
    post,
    path = "/api/progression/achievements/announcements/{id}/ack",
    operation_id = "ack_achievement_announcement",
    tag = "achievements",
    summary = "Acknowledge an achievement announcement",
    description = "Requires the configured X-Bot-Secret. Returns false when it was not pending.",
    params(("id" = i64, Path, description = "Unlock id")),
    responses((status = 200, description = "Acknowledged", body = ApiResponse<bool>))
)]
pub async fn ack_achievement_announcement(
    _bot: BotSecret,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<bool>>, AppError> {
    Ok(Json(ApiResponse::new(
        achievements::ack_announcement(&db, id).await?,
    )))
}
