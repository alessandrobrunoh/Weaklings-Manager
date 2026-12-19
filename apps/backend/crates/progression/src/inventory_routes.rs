//! Routes for claiming Pass rewards, the member inventory and the season-end rewards, merged
//! into the progression router.

use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    routing::{get, patch, post, put},
};

use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_identity::auth::{Permission, Permissions, UserContext};

use super::inventory::{
    self, CreateInventoryItemRequest, InventoryItemView, InventoryListQuery, MyInventoryView,
    UpdateInventoryItemRequest,
};
use super::pass::{self, ClaimPassRewardsRequest, ProgressionPassView};
use super::season_rewards::{
    self, GrantSeasonRewardsView, SeasonRewardView, UpsertSeasonRewardRequest,
};

type Db = Extension<sea_orm::DatabaseConnection>;
type Perms = Extension<Permissions>;

/// Routes added on top of the core progression router.
pub fn router() -> Router {
    Router::new()
        .route("/pass/claim", post(claim_pass_rewards))
        .route("/inventory/me", get(get_my_inventory))
        .route(
            "/inventory/items",
            get(list_inventory_items).post(create_inventory_items),
        )
        .route(
            "/inventory/items/{item_id}",
            patch(update_inventory_item).delete(delete_inventory_item),
        )
        .route(
            "/inventory/items/{item_id}/request",
            post(request_inventory_item),
        )
        .route(
            "/inventory/items/{item_id}/cancel-request",
            post(cancel_inventory_request),
        )
        .route(
            "/seasons/{season_id}/season-rewards",
            get(list_season_rewards).post(create_season_reward),
        )
        .route(
            "/seasons/{season_id}/season-rewards/grant",
            post(grant_season_rewards),
        )
        .route(
            "/season-rewards/{reward_id}",
            put(update_season_reward).delete(delete_season_reward),
        )
}

const SETTINGS_EDIT: [Permission; 2] = [
    Permission::ProgressionSettingsEdit,
    Permission::ProgressionSettingsManage,
];

async fn require_settings_edit(user: &UserContext, perms: &Permissions) -> Result<(), AppError> {
    for permission in SETTINGS_EDIT {
        if user.has_permission(perms, permission).await {
            return Ok(());
        }
    }
    let keys: Vec<&str> = SETTINGS_EDIT.iter().map(AsRef::as_ref).collect();
    Err(AppError::missing_permission(&keys))
}

/// Claim unlocked rewards into the inventory.
#[utoipa::path(
    post,
    path = "/api/progression/pass/claim",
    operation_id = "claim_pass_rewards",
    tag = "progression",
    summary = "Claim Guild Pass rewards",
    description = "Moves the caller's unlocked level rewards (the listed ones, or every unlocked \
        one) into their inventory. Silver rewards with an amount are credited to the wallet; \
        rewards with automatic delivery are applied on the spot (title recorded, Discord role \
        assigned, regear requests credited). Buff and achievement rewards are granted at the \
        level and are never claimed. Returns the updated Pass.",
    request_body = ClaimPassRewardsRequest,
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Pass", body = ApiResponse<ProgressionPassView>),
        (status = 400, description = "No season, or the caller is exempt", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn claim_pass_rewards(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Extension(cfg): Extension<backend_core::config::Config>,
    Extension(tenant): Extension<backend_identity::tenant::CurrentTenantId>,
    Json(req): Json<ClaimPassRewardsRequest>,
) -> Result<Json<ApiResponse<ProgressionPassView>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    let discord = inventory::DiscordTarget {
        cfg: &cfg,
        guild_id: &tenant.0,
    };
    Ok(Json(ApiResponse::new(
        pass::claim_rewards(&db, user.user_id, &req, Some(discord)).await?,
    )))
}

/// The caller's inventory.
#[utoipa::path(
    get,
    path = "/api/progression/inventory/me",
    operation_id = "get_my_inventory",
    tag = "progression",
    summary = "Get the caller's inventory",
    description = "Everything the caller owns from the Guild Pass, season-end rewards and \
        officers, newest first, delivered items last.",
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Inventory", body = ApiResponse<MyInventoryView>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn get_my_inventory(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
) -> Result<Json<ApiResponse<MyInventoryView>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    Ok(Json(ApiResponse::new(
        inventory::mine(&db, user.user_id).await?,
    )))
}

/// Ask an officer for an item.
#[utoipa::path(
    post,
    path = "/api/progression/inventory/items/{item_id}/request",
    operation_id = "request_inventory_item",
    tag = "progression",
    summary = "Request an inventory item",
    description = "The owner asks for an available item; an officer sends it in game and marks it \
        delivered.",
    params(("item_id" = i64, Path, description = "Item id")),
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Item", body = ApiResponse<InventoryItemView>),
        (status = 404, description = "Not the caller's item", body = ProblemDetails),
        (status = 409, description = "Already requested or delivered", body = ProblemDetails)
    )
)]
pub async fn request_inventory_item(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(item_id): Path<i64>,
) -> Result<Json<ApiResponse<InventoryItemView>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    Ok(Json(ApiResponse::new(
        inventory::request(&db, user.user_id, item_id).await?,
    )))
}

/// Withdraw a request.
#[utoipa::path(
    post,
    path = "/api/progression/inventory/items/{item_id}/cancel-request",
    operation_id = "cancel_inventory_request",
    tag = "progression",
    summary = "Withdraw an inventory request",
    description = "The owner withdraws a request no officer has handled yet.",
    params(("item_id" = i64, Path, description = "Item id")),
    security(("session_cookie" = ["progression.view"])),
    responses(
        (status = 200, description = "Item", body = ApiResponse<InventoryItemView>),
        (status = 404, description = "Not the caller's item", body = ProblemDetails),
        (status = 409, description = "Not requested", body = ProblemDetails)
    )
)]
pub async fn cancel_inventory_request(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(item_id): Path<i64>,
) -> Result<Json<ApiResponse<InventoryItemView>>, AppError> {
    user.require(&perms, Permission::ProgressionView).await?;
    Ok(Json(ApiResponse::new(
        inventory::cancel_request(&db, user.user_id, item_id).await?,
    )))
}

/// Every inventory, for officers.
#[utoipa::path(
    get,
    path = "/api/progression/inventory/items",
    operation_id = "list_inventory_items",
    tag = "progression",
    summary = "List inventory items",
    description = "Items of every member (or one), requested ones first. At most 500 rows. \
        Requires `progression.rewards.deliver`.",
    params(InventoryListQuery),
    security(("session_cookie" = ["progression.rewards.deliver"])),
    responses(
        (status = 200, description = "Items", body = ApiResponse<Vec<InventoryItemView>>),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn list_inventory_items(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Query(query): Query<InventoryListQuery>,
) -> Result<Json<ApiResponse<Vec<InventoryItemView>>>, AppError> {
    user.require(&perms, Permission::ProgressionRewardsDeliver)
        .await?;
    Ok(Json(ApiResponse::new(inventory::list(&db, &query).await?)))
}

/// Add an item to inventories.
#[utoipa::path(
    post,
    path = "/api/progression/inventory/items",
    operation_id = "create_inventory_items",
    tag = "progression",
    summary = "Add an item to inventories",
    description = "Adds the same item to each listed member's inventory. Requires \
        `progression.rewards.deliver`.",
    request_body = CreateInventoryItemRequest,
    security(("session_cookie" = ["progression.rewards.deliver"])),
    responses(
        (status = 200, description = "Created items", body = ApiResponse<Vec<InventoryItemView>>),
        (status = 400, description = "Invalid item", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn create_inventory_items(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Json(req): Json<CreateInventoryItemRequest>,
) -> Result<Json<ApiResponse<Vec<InventoryItemView>>>, AppError> {
    user.require(&perms, Permission::ProgressionRewardsDeliver)
        .await?;
    Ok(Json(ApiResponse::new(
        inventory::create(&db, user.user_id, &req).await?,
    )))
}

/// Edit or deliver an item.
#[utoipa::path(
    patch,
    path = "/api/progression/inventory/items/{item_id}",
    operation_id = "update_inventory_item",
    tag = "progression",
    summary = "Edit an inventory item",
    description = "Changes the listed fields; `status: delivered` records the officer who handed \
        it over. Requires `progression.rewards.deliver`.",
    params(("item_id" = i64, Path, description = "Item id")),
    request_body = UpdateInventoryItemRequest,
    security(("session_cookie" = ["progression.rewards.deliver"])),
    responses(
        (status = 200, description = "Item", body = ApiResponse<InventoryItemView>),
        (status = 400, description = "Invalid change", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn update_inventory_item(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(item_id): Path<i64>,
    Json(req): Json<UpdateInventoryItemRequest>,
) -> Result<Json<ApiResponse<InventoryItemView>>, AppError> {
    user.require(&perms, Permission::ProgressionRewardsDeliver)
        .await?;
    Ok(Json(ApiResponse::new(
        inventory::update(&db, user.user_id, item_id, &req).await?,
    )))
}

/// Remove an item.
#[utoipa::path(
    delete,
    path = "/api/progression/inventory/items/{item_id}",
    operation_id = "delete_inventory_item",
    tag = "progression",
    summary = "Remove an inventory item",
    description = "Requires `progression.rewards.deliver`.",
    params(("item_id" = i64, Path, description = "Item id")),
    security(("session_cookie" = ["progression.rewards.deliver"])),
    responses(
        (status = 200, description = "Removed", body = ApiResponse<bool>),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn delete_inventory_item(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(item_id): Path<i64>,
) -> Result<Json<ApiResponse<bool>>, AppError> {
    user.require(&perms, Permission::ProgressionRewardsDeliver)
        .await?;
    inventory::delete(&db, user.user_id, item_id).await?;
    Ok(Json(ApiResponse::new(true)))
}

/// Season-end rewards of a season.
#[utoipa::path(
    get,
    path = "/api/progression/seasons/{season_id}/season-rewards",
    operation_id = "list_season_rewards",
    tag = "progression",
    summary = "List season-end rewards",
    description = "Rank rewards first, then level rewards, each with who qualifies today and how \
        many already received it. Requires `progression.settings.edit`.",
    params(("season_id" = i64, Path, description = "Season id")),
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Rewards", body = ApiResponse<Vec<SeasonRewardView>>),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn list_season_rewards(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(season_id): Path<i64>,
) -> Result<Json<ApiResponse<Vec<SeasonRewardView>>>, AppError> {
    require_settings_edit(&user, &perms).await?;
    Ok(Json(ApiResponse::new(
        season_rewards::list(&db, season_id).await?,
    )))
}

/// Add a season-end reward.
#[utoipa::path(
    post,
    path = "/api/progression/seasons/{season_id}/season-rewards",
    operation_id = "create_season_reward",
    tag = "progression",
    summary = "Add a season-end reward",
    description = "A reward for a final rank range or for everyone at a minimum level. Returns the \
        season's rewards. Requires `progression.settings.edit`.",
    params(("season_id" = i64, Path, description = "Season id")),
    request_body = UpsertSeasonRewardRequest,
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Rewards", body = ApiResponse<Vec<SeasonRewardView>>),
        (status = 400, description = "Invalid reward", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails)
    )
)]
pub async fn create_season_reward(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(season_id): Path<i64>,
    Json(req): Json<UpsertSeasonRewardRequest>,
) -> Result<Json<ApiResponse<Vec<SeasonRewardView>>>, AppError> {
    require_settings_edit(&user, &perms).await?;
    Ok(Json(ApiResponse::new(
        season_rewards::create(&db, user.user_id, season_id, &req).await?,
    )))
}

/// Replace a season-end reward.
#[utoipa::path(
    put,
    path = "/api/progression/season-rewards/{reward_id}",
    operation_id = "update_season_reward",
    tag = "progression",
    summary = "Edit a season-end reward",
    description = "Returns the season's rewards. Requires `progression.settings.edit`.",
    params(("reward_id" = i64, Path, description = "Reward id")),
    request_body = UpsertSeasonRewardRequest,
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Rewards", body = ApiResponse<Vec<SeasonRewardView>>),
        (status = 400, description = "Invalid reward", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn update_season_reward(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(reward_id): Path<i64>,
    Json(req): Json<UpsertSeasonRewardRequest>,
) -> Result<Json<ApiResponse<Vec<SeasonRewardView>>>, AppError> {
    require_settings_edit(&user, &perms).await?;
    Ok(Json(ApiResponse::new(
        season_rewards::update(&db, user.user_id, reward_id, &req).await?,
    )))
}

/// Delete a season-end reward.
#[utoipa::path(
    delete,
    path = "/api/progression/season-rewards/{reward_id}",
    operation_id = "delete_season_reward",
    tag = "progression",
    summary = "Delete a season-end reward",
    description = "Items already granted stay in the inventories. Returns the season's rewards. \
        Requires `progression.settings.edit`.",
    params(("reward_id" = i64, Path, description = "Reward id")),
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Rewards", body = ApiResponse<Vec<SeasonRewardView>>),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn delete_season_reward(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Path(reward_id): Path<i64>,
) -> Result<Json<ApiResponse<Vec<SeasonRewardView>>>, AppError> {
    require_settings_edit(&user, &perms).await?;
    Ok(Json(ApiResponse::new(
        season_rewards::delete(&db, user.user_id, reward_id).await?,
    )))
}

/// Hand out the rewards of an ended season.
#[utoipa::path(
    post,
    path = "/api/progression/seasons/{season_id}/season-rewards/grant",
    operation_id = "grant_season_rewards",
    tag = "progression",
    summary = "Grant season-end rewards",
    description = "Once the season has ended, puts each reward in the inventory of every member \
        who qualifies by the final standings (silver is credited, buffs are applied). Running it \
        again only reaches members who did not get a reward yet. Requires \
        `progression.settings.edit`.",
    params(("season_id" = i64, Path, description = "Season id")),
    security(("session_cookie" = ["progression.settings.edit"])),
    responses(
        (status = 200, description = "Result", body = ApiResponse<GrantSeasonRewardsView>),
        (status = 400, description = "The season is still running", body = ProblemDetails),
        (status = 403, description = "Forbidden", body = ProblemDetails),
        (status = 404, description = "Not found", body = ProblemDetails)
    )
)]
pub async fn grant_season_rewards(
    user: UserContext,
    Extension(perms): Perms,
    Extension(db): Db,
    Extension(cfg): Extension<backend_core::config::Config>,
    Extension(tenant): Extension<backend_identity::tenant::CurrentTenantId>,
    Path(season_id): Path<i64>,
) -> Result<Json<ApiResponse<GrantSeasonRewardsView>>, AppError> {
    require_settings_edit(&user, &perms).await?;
    let discord = inventory::DiscordTarget {
        cfg: &cfg,
        guild_id: &tenant.0,
    };
    Ok(Json(ApiResponse::new(
        season_rewards::grant(&db, user.user_id, season_id, Some(discord)).await?,
    )))
}
