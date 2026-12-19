//! The member inventory: what a member owns and can ask an officer to hand over in game.
//!
//! Items arrive from a claimed Guild Pass level reward, a season-end reward or an officer. The
//! owner requests an item; an officer marks it delivered once it is sent in game. Silver rewards
//! with an amount skip the queue: they are credited to the wallet when they arrive.
//!
//! A reward whose delivery is `automatic` is applied by the system as soon as it lands: a title
//! is recorded, a Discord role is assigned, regear requests are credited to the regear balance.
//! The row then arrives delivered; if applying fails it stays available for an officer.
//!
//! Officers with `progression.rewards.deliver` read every inventory and add, edit, deliver or
//! remove items.

use std::collections::HashMap;

use chrono::{DateTime, FixedOffset, Utc};
use rust_decimal::Decimal;
use sea_orm::sea_query::OnConflict;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait,
    PaginatorTrait, QueryFilter, QueryOrder, QuerySelect,
};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use backend_core::errors::AppError;
use backend_entities::progression::{
    InventoryItemActiveModel, InventoryItemColumn, InventoryItemEntity, InventoryItemModel,
};
use backend_entities::users::{Column as UserColumn, Entity as UserEntity};
use backend_identity::audit::service::AuditService;
use backend_identity::users::display_name;

use super::pass::{normalize_item_identifier, validate_amounts};

/// An item from a claimed Guild Pass level reward.
pub const SOURCE_PASS_LEVEL: &str = "pass_level";
/// An item from a season-end reward.
pub const SOURCE_SEASON_END: &str = "season_end";
/// An item an officer added.
pub const SOURCE_ADMIN: &str = "admin";

/// Waiting for the owner to request it.
pub const STATUS_AVAILABLE: &str = "available";
/// Requested; an officer has to send it in game.
pub const STATUS_REQUESTED: &str = "requested";
/// Handed over (or credited to the wallet).
pub const STATUS_DELIVERED: &str = "delivered";

const STATUSES: [&str; 3] = [STATUS_AVAILABLE, STATUS_REQUESTED, STATUS_DELIVERED];
/// Kinds an inventory item can be. `buff` rows are a record of a season-end buff the system
/// applied; they arrive delivered.
pub const KINDS: [&str; 8] = [
    "silver",
    "item",
    "regear",
    "build",
    "title",
    "discord_role",
    "buff",
    "other",
];
/// An officer hands the reward over in game.
pub const DELIVERY_MANUAL: &str = "manual";
/// The system applies the reward when it lands.
pub const DELIVERY_AUTOMATIC: &str = "automatic";
/// Kinds the system can apply on its own when delivery is `automatic`.
pub const AUTO_APPLY_KINDS: [&str; 4] = ["silver", "title", "discord_role", "regear"];

/// Where to assign a Discord role: the bot configuration and the tenant's Discord guild.
#[derive(Clone, Copy)]
pub struct DiscordTarget<'a> {
    pub cfg: &'a backend_core::config::Config,
    pub guild_id: &'a str,
}

/// How a reward is applied when it lands with `automatic` delivery.
#[derive(Clone, Copy)]
pub struct AutoApply<'a> {
    /// Role to assign for a `discord_role` reward.
    pub discord_role_id: Option<&'a str>,
    /// Bot access for the role; without it the role waits for an officer.
    pub discord: Option<DiscordTarget<'a>>,
}

/// Checks a requested delivery mode against the reward kind. `None` means `manual`.
///
/// # Errors
///
/// `Validation` for an unknown mode or a kind the system cannot apply by itself.
pub fn validate_delivery(
    delivery: Option<&str>,
    kind: &str,
    discord_role_id: Option<&str>,
) -> Result<String, AppError> {
    let delivery = delivery
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DELIVERY_MANUAL)
        .to_lowercase();
    match delivery.as_str() {
        DELIVERY_MANUAL => Ok(delivery),
        DELIVERY_AUTOMATIC if !AUTO_APPLY_KINDS.contains(&kind) => Err(AppError::Validation(
            format!(
                "only {} rewards can be delivered automatically",
                AUTO_APPLY_KINDS.join(", ")
            ),
        )),
        DELIVERY_AUTOMATIC if kind == "discord_role" && discord_role_id.is_none() => Err(
            AppError::Validation("an automatic Discord role reward needs discord_role_id".into()),
        ),
        DELIVERY_AUTOMATIC => Ok(delivery),
        _ => Err(AppError::Validation(
            "delivery must be manual or automatic".into(),
        )),
    }
}

/// Transaction type of silver credited by a Guild Pass reward.
const TRANSACTION_TYPE: &str = "guild_pass_reward";
/// Most rows the officer list returns.
const ADMIN_LIST_LIMIT: u64 = 500;

/// One inventory item.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct InventoryItemView {
    pub id: i64,
    pub user_id: i64,
    /// Owner's display name.
    pub display_name: String,
    /// `silver`, `item`, `regear`, `build`, `title`, `discord_role` or `other`.
    pub kind: String,
    pub title: String,
    pub description: Option<String>,
    /// Albion item identifier, for the icon.
    pub item_identifier: Option<String>,
    pub quantity: i32,
    pub silver_amount: Option<i64>,
    /// `available`, `requested` or `delivered`.
    pub status: String,
    /// `pass_level`, `season_end` or `admin`.
    pub source: String,
    pub season_id: Option<i64>,
    pub note: Option<String>,
    pub created_at: String,
    pub requested_at: Option<String>,
    pub delivered_at: Option<String>,
    /// Officer who handed it over.
    pub delivered_by_name: Option<String>,
}

/// `GET /api/progression/inventory/me`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MyInventoryView {
    /// Newest first, delivered items last.
    pub items: Vec<InventoryItemView>,
}

/// Query of the officer list.
#[derive(Debug, Clone, Default, Deserialize, IntoParams)]
pub struct InventoryListQuery {
    /// Only this member's items.
    pub user_id: Option<i64>,
    /// Only items in this status.
    pub status: Option<String>,
}

/// Body to add an item to one or more inventories.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateInventoryItemRequest {
    /// Members who receive the item; each gets their own row.
    pub user_ids: Vec<i64>,
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub item_identifier: Option<String>,
    #[serde(default)]
    pub quantity: Option<i32>,
    #[serde(default)]
    pub silver_amount: Option<i64>,
    #[serde(default)]
    pub note: Option<String>,
}

/// Body to edit an item. Absent fields stay as they are; an empty string clears a text field.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateInventoryItemRequest {
    pub kind: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub item_identifier: Option<String>,
    pub quantity: Option<i32>,
    pub silver_amount: Option<i64>,
    /// `available`, `requested` or `delivered`.
    pub status: Option<String>,
    pub note: Option<String>,
}

/// A reward landing in an inventory.
pub struct RewardGrant<'a> {
    pub source: &'a str,
    pub source_id: i64,
    pub season_id: i64,
    pub kind: &'a str,
    pub title: &'a str,
    pub description: Option<&'a str>,
    pub item_identifier: Option<&'a str>,
    pub quantity: i32,
    pub silver_amount: Option<i64>,
    pub note: &'a str,
}

/// Counts for the Pass header.
pub async fn counts(
    db: &DatabaseConnection,
    user_id: i64,
) -> Result<super::pass::PassInventoryCountView, AppError> {
    let count = |status: &'static str| {
        InventoryItemEntity::find()
            .filter(InventoryItemColumn::UserId.eq(user_id))
            .filter(InventoryItemColumn::Status.eq(status))
            .count(db)
    };
    Ok(super::pass::PassInventoryCountView {
        available: i64::try_from(count(STATUS_AVAILABLE).await?).unwrap_or(i64::MAX),
        requested: i64::try_from(count(STATUS_REQUESTED).await?).unwrap_or(i64::MAX),
    })
}

/// Puts a reward in a member's inventory once (a second call for the same source is a no-op).
/// Silver with an amount is credited to the wallet and the row is stored as delivered; if the
/// credit fails the row stays available for an officer to pay by hand.
pub async fn grant_reward(
    db: &DatabaseConnection,
    user_id: i64,
    grant: RewardGrant<'_>,
) -> Result<Option<InventoryItemModel>, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let kind = if KINDS.contains(&grant.kind) {
        grant.kind
    } else {
        "other"
    };
    let inserted = InventoryItemEntity::insert(InventoryItemActiveModel {
        user_id: Set(user_id),
        kind: Set(kind.to_owned()),
        title: Set(grant.title.chars().take(80).collect()),
        description: Set(grant.description.map(str::to_owned)),
        item_identifier: Set(grant.item_identifier.map(str::to_owned)),
        quantity: Set(grant.quantity.max(1)),
        silver_amount: Set(grant.silver_amount),
        status: Set(STATUS_AVAILABLE.to_owned()),
        source: Set(grant.source.to_owned()),
        source_id: Set(Some(grant.source_id)),
        season_id: Set(Some(grant.season_id)),
        note: Set(Some(grant.note.chars().take(280).collect())),
        created_by_user_id: Set(None),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    })
    .on_conflict(
        OnConflict::columns([
            InventoryItemColumn::Source,
            InventoryItemColumn::SourceId,
            InventoryItemColumn::UserId,
        ])
        .do_nothing()
        .to_owned(),
    )
    .exec_without_returning(db)
    .await?;
    if inserted == 0 {
        return Ok(None);
    }
    let row = InventoryItemEntity::find()
        .filter(InventoryItemColumn::Source.eq(grant.source))
        .filter(InventoryItemColumn::SourceId.eq(grant.source_id))
        .filter(InventoryItemColumn::UserId.eq(user_id))
        .one(db)
        .await?
        .ok_or_else(|| AppError::Internal("inventory row missing after insert".into()))?;
    if kind == "silver"
        && let Some(amount) = grant.silver_amount
    {
        return credit_silver(db, row, amount).await.map(Some);
    }
    Ok(Some(row))
}

/// Credits silver to the owner's wallet and marks the row delivered. A failed credit is logged
/// and leaves the row available.
async fn credit_silver(
    db: &DatabaseConnection,
    row: InventoryItemModel,
    amount: i64,
) -> Result<InventoryItemModel, AppError> {
    let request = backend_bank::models::CreateTransactionRequest {
        to_user_id: row.user_id,
        amount: Decimal::from(amount),
        status: None,
        r#type: Some(TRANSACTION_TYPE.to_owned()),
        split_id: None,
        to_guild_bank: None,
        from_user_id: None,
        guild_tenant_id: None,
    };
    match backend_bank::service::BankService
        .create_transaction(db, &request, row.user_id)
        .await
    {
        Ok(_) => {
            let now: DateTime<FixedOffset> = Utc::now().into();
            let mut active: InventoryItemActiveModel = row.into();
            active.status = Set(STATUS_DELIVERED.to_owned());
            active.delivered_at = Set(Some(now));
            active.updated_at = Set(now);
            active.note = Set(Some("Credited to the wallet".into()));
            Ok(active.update(db).await?)
        }
        Err(error) => {
            tracing::warn!(
                item_id = row.id,
                %error,
                "could not credit a Guild Pass silver reward; it stays in the inventory"
            );
            Ok(row)
        }
    }
}

/// Marks a row delivered because the system applied it (a season-end buff).
pub(crate) async fn mark_applied(
    db: &DatabaseConnection,
    row: InventoryItemModel,
) -> Result<InventoryItemModel, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut active: InventoryItemActiveModel = row.into();
    active.status = Set(STATUS_DELIVERED.to_owned());
    active.delivered_at = Set(Some(now));
    active.updated_at = Set(now);
    Ok(active.update(db).await?)
}

/// Applies an `automatic` reward that just landed: records a title, credits regear requests or
/// assigns a Discord role. Returns the row delivered when the system applied it; a failure is
/// logged and leaves the row available for an officer.
pub(crate) async fn apply_automatic(
    db: &DatabaseConnection,
    row: InventoryItemModel,
    apply: AutoApply<'_>,
) -> Result<InventoryItemModel, AppError> {
    if row.status == STATUS_DELIVERED {
        return Ok(row);
    }
    let note = match row.kind.as_str() {
        "title" => Some("Title granted".to_owned()),
        "regear" => credit_regears(db, &row).await,
        "discord_role" => assign_role(db, &row, apply).await?,
        _ => None,
    };
    let Some(note) = note else {
        return Ok(row);
    };
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut active: InventoryItemActiveModel = row.into();
    active.status = Set(STATUS_DELIVERED.to_owned());
    active.delivered_at = Set(Some(now));
    active.updated_at = Set(now);
    active.note = Set(Some(note));
    Ok(active.update(db).await?)
}

/// Credits `quantity` regear requests to the owner's bonus pool.
async fn credit_regears(db: &DatabaseConnection, row: &InventoryItemModel) -> Option<String> {
    let credited = async {
        let settings = backend_entities::regear::load_settings(db).await?;
        backend_regear::credits::credit_bonus(db, &settings, row.user_id, row.quantity).await
    }
    .await;
    match credited {
        Ok(()) if row.quantity == 1 => Some("1 regear request added to your balance".into()),
        Ok(()) => Some(format!(
            "{} regear requests added to your balance",
            row.quantity
        )),
        Err(error) => {
            tracing::warn!(item_id = row.id, %error, "could not credit a regear reward");
            None
        }
    }
}

/// Assigns the reward's Discord role to the owner.
async fn assign_role(
    db: &DatabaseConnection,
    row: &InventoryItemModel,
    apply: AutoApply<'_>,
) -> Result<Option<String>, AppError> {
    let (Some(role_id), Some(target)) = (apply.discord_role_id, apply.discord) else {
        return Ok(None);
    };
    let discord_id = UserEntity::find_by_id(row.user_id)
        .one(db)
        .await?
        .and_then(|user| user.discord_id)
        .filter(|id| !id.trim().is_empty());
    let Some(discord_id) = discord_id else {
        return Ok(None);
    };
    if backend_identity::albion::discord_guild_role::assign_discord_role(
        target.cfg,
        target.guild_id,
        &discord_id,
        role_id,
    )
    .await
    {
        Ok(Some("Discord role assigned".into()))
    } else {
        tracing::warn!(item_id = row.id, "could not assign a Discord role reward");
        Ok(None)
    }
}

/// The caller's inventory.
pub async fn mine(db: &DatabaseConnection, user_id: i64) -> Result<MyInventoryView, AppError> {
    let rows = InventoryItemEntity::find()
        .filter(InventoryItemColumn::UserId.eq(user_id))
        .order_by_desc(InventoryItemColumn::CreatedAt)
        .order_by_desc(InventoryItemColumn::Id)
        .all(db)
        .await?;
    let mut items = views(db, rows).await?;
    // Delivered items sink to the bottom; the order stays newest first inside each group.
    items.sort_by_key(|item| item.status == STATUS_DELIVERED);
    Ok(MyInventoryView { items })
}

/// The owner asks for an item. Only an available item can be requested.
pub async fn request(
    db: &DatabaseConnection,
    user_id: i64,
    item_id: i64,
) -> Result<InventoryItemView, AppError> {
    let row = owned(db, user_id, item_id).await?;
    if row.status != STATUS_AVAILABLE {
        return Err(AppError::Conflict("this item was already requested".into()));
    }
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut active: InventoryItemActiveModel = row.into();
    active.status = Set(STATUS_REQUESTED.to_owned());
    active.requested_at = Set(Some(now));
    active.updated_at = Set(now);
    let row = active.update(db).await?;
    audit(db, "INVENTORY_ITEM_REQUEST", row.id, user_id, None).await;
    single(db, row).await
}

/// The owner withdraws a request that no officer handled yet.
pub async fn cancel_request(
    db: &DatabaseConnection,
    user_id: i64,
    item_id: i64,
) -> Result<InventoryItemView, AppError> {
    let row = owned(db, user_id, item_id).await?;
    if row.status != STATUS_REQUESTED {
        return Err(AppError::Conflict("this item is not requested".into()));
    }
    let mut active: InventoryItemActiveModel = row.into();
    active.status = Set(STATUS_AVAILABLE.to_owned());
    active.requested_at = Set(None);
    active.updated_at = Set(Utc::now().into());
    let row = active.update(db).await?;
    audit(db, "INVENTORY_ITEM_REQUEST_CANCEL", row.id, user_id, None).await;
    single(db, row).await
}

/// Every inventory, for officers: requested items first (oldest request first), then the rest
/// newest first.
pub async fn list(
    db: &DatabaseConnection,
    query: &InventoryListQuery,
) -> Result<Vec<InventoryItemView>, AppError> {
    let mut find = InventoryItemEntity::find();
    if let Some(user_id) = query.user_id {
        find = find.filter(InventoryItemColumn::UserId.eq(user_id));
    }
    if let Some(status) = query.status.as_deref().filter(|s| !s.is_empty()) {
        if !STATUSES.contains(&status) {
            return Err(AppError::Validation(format!(
                "status must be one of {}",
                STATUSES.join(", ")
            )));
        }
        find = find.filter(InventoryItemColumn::Status.eq(status));
    }
    let rows = find
        .order_by_desc(InventoryItemColumn::CreatedAt)
        .order_by_desc(InventoryItemColumn::Id)
        .limit(ADMIN_LIST_LIMIT)
        .all(db)
        .await?;
    let mut items = views(db, rows).await?;
    items.sort_by(|a, b| {
        let rank = |item: &InventoryItemView| match item.status.as_str() {
            STATUS_REQUESTED => 0,
            STATUS_AVAILABLE => 1,
            _ => 2,
        };
        rank(a).cmp(&rank(b)).then_with(|| {
            if a.status == STATUS_REQUESTED {
                a.requested_at.cmp(&b.requested_at)
            } else {
                std::cmp::Ordering::Equal
            }
        })
    });
    Ok(items)
}

/// An officer adds the same item to each listed member's inventory.
pub async fn create(
    db: &DatabaseConnection,
    actor_user_id: i64,
    req: &CreateInventoryItemRequest,
) -> Result<Vec<InventoryItemView>, AppError> {
    if req.user_ids.is_empty() {
        return Err(AppError::Validation("pick at least one member".into()));
    }
    let mut user_ids = req.user_ids.clone();
    user_ids.sort_unstable();
    user_ids.dedup();
    let known = UserEntity::find()
        .filter(UserColumn::Id.is_in(user_ids.clone()))
        .count(db)
        .await?;
    if usize::try_from(known).unwrap_or(0) != user_ids.len() {
        return Err(AppError::Validation("unknown member in user_ids".into()));
    }
    let kind = validate_kind(&req.kind)?;
    let title = validate_title(&req.title)?;
    let description = clean_text(req.description.as_deref(), 280, "description")?;
    let note = clean_text(req.note.as_deref(), 280, "note")?;
    let item_identifier = normalize_item_identifier(req.item_identifier.as_deref())?;
    let (quantity, silver_amount) = validate_amounts(req.quantity, req.silver_amount)?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut rows = Vec::with_capacity(user_ids.len());
    for user_id in &user_ids {
        rows.push(
            InventoryItemActiveModel {
                user_id: Set(*user_id),
                kind: Set(kind.clone()),
                title: Set(title.clone()),
                description: Set(description.clone()),
                item_identifier: Set(item_identifier.clone()),
                quantity: Set(quantity),
                silver_amount: Set(silver_amount),
                status: Set(STATUS_AVAILABLE.to_owned()),
                source: Set(SOURCE_ADMIN.to_owned()),
                source_id: Set(None),
                season_id: Set(None),
                note: Set(note.clone()),
                created_by_user_id: Set(Some(actor_user_id)),
                created_at: Set(now),
                updated_at: Set(now),
                ..Default::default()
            }
            .insert(db)
            .await?,
        );
    }
    let _ = AuditService::log(
        db,
        "INVENTORY_ITEM_CREATE",
        Some("INVENTORY_ITEM"),
        None,
        Some(actor_user_id),
        Some(serde_json::json!({ "user_ids": user_ids, "title": title, "kind": kind })),
    )
    .await;
    views(db, rows).await
}

/// An officer edits an item; setting `delivered` records who handed it over.
pub async fn update(
    db: &DatabaseConnection,
    actor_user_id: i64,
    item_id: i64,
    req: &UpdateInventoryItemRequest,
) -> Result<InventoryItemView, AppError> {
    let row = item_or_404(db, item_id).await?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut active: InventoryItemActiveModel = row.clone().into();
    if let Some(kind) = &req.kind {
        active.kind = Set(validate_kind(kind)?);
    }
    if let Some(title) = &req.title {
        active.title = Set(validate_title(title)?);
    }
    if req.description.is_some() {
        active.description = Set(clean_text(req.description.as_deref(), 280, "description")?);
    }
    if req.note.is_some() {
        active.note = Set(clean_text(req.note.as_deref(), 280, "note")?);
    }
    if req.item_identifier.is_some() {
        active.item_identifier = Set(normalize_item_identifier(req.item_identifier.as_deref())?);
    }
    if req.quantity.is_some() || req.silver_amount.is_some() {
        let (quantity, silver_amount) = validate_amounts(
            req.quantity.or(Some(row.quantity)),
            req.silver_amount.or(row.silver_amount),
        )?;
        active.quantity = Set(quantity);
        active.silver_amount = Set(silver_amount);
    }
    if let Some(status) = req.status.as_deref()
        && status != row.status
    {
        match status {
            STATUS_AVAILABLE => {
                active.requested_at = Set(None);
                active.delivered_at = Set(None);
                active.delivered_by_user_id = Set(None);
            }
            STATUS_REQUESTED => {
                active.requested_at = Set(Some(row.requested_at.unwrap_or(now)));
                active.delivered_at = Set(None);
                active.delivered_by_user_id = Set(None);
            }
            STATUS_DELIVERED => {
                active.delivered_at = Set(Some(now));
                active.delivered_by_user_id = Set(Some(actor_user_id));
            }
            _ => {
                return Err(AppError::Validation(format!(
                    "status must be one of {}",
                    STATUSES.join(", ")
                )));
            }
        }
        active.status = Set(status.to_owned());
    }
    active.updated_at = Set(now);
    let updated = active.update(db).await?;
    audit(
        db,
        "INVENTORY_ITEM_UPDATE",
        updated.id,
        actor_user_id,
        serde_json::to_value(req).ok(),
    )
    .await;
    single(db, updated).await
}

/// An officer removes an item.
pub async fn delete(
    db: &DatabaseConnection,
    actor_user_id: i64,
    item_id: i64,
) -> Result<(), AppError> {
    let row = item_or_404(db, item_id).await?;
    InventoryItemEntity::delete_by_id(row.id).exec(db).await?;
    audit(
        db,
        "INVENTORY_ITEM_DELETE",
        row.id,
        actor_user_id,
        Some(serde_json::json!({ "user_id": row.user_id, "title": row.title })),
    )
    .await;
    Ok(())
}

async fn owned(
    db: &DatabaseConnection,
    user_id: i64,
    item_id: i64,
) -> Result<InventoryItemModel, AppError> {
    let row = item_or_404(db, item_id).await?;
    if row.user_id != user_id {
        return Err(AppError::NotFound(format!("item {item_id} not found")));
    }
    Ok(row)
}

async fn item_or_404(
    db: &DatabaseConnection,
    item_id: i64,
) -> Result<InventoryItemModel, AppError> {
    InventoryItemEntity::find_by_id(item_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("item {item_id} not found")))
}

fn validate_kind(kind: &str) -> Result<String, AppError> {
    let kind = kind.trim().to_lowercase();
    if KINDS.contains(&kind.as_str()) {
        Ok(kind)
    } else {
        Err(AppError::Validation(format!(
            "kind must be one of {}",
            KINDS.join(", ")
        )))
    }
}

fn validate_title(title: &str) -> Result<String, AppError> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 80 {
        return Err(AppError::Validation("title must be 1-80 characters".into()));
    }
    Ok(title.to_owned())
}

fn clean_text(value: Option<&str>, max: usize, label: &str) -> Result<Option<String>, AppError> {
    let value = value.map(str::trim).filter(|value| !value.is_empty());
    if value.is_some_and(|value| value.chars().count() > max) {
        return Err(AppError::Validation(format!(
            "{label} must be at most {max} characters"
        )));
    }
    Ok(value.map(str::to_owned))
}

async fn single(
    db: &DatabaseConnection,
    row: InventoryItemModel,
) -> Result<InventoryItemView, AppError> {
    views(db, vec![row])
        .await?
        .pop()
        .ok_or_else(|| AppError::Internal("inventory view missing".into()))
}

async fn views(
    db: &DatabaseConnection,
    rows: Vec<InventoryItemModel>,
) -> Result<Vec<InventoryItemView>, AppError> {
    let mut ids: Vec<i64> = rows.iter().map(|row| row.user_id).collect();
    ids.extend(rows.iter().filter_map(|row| row.delivered_by_user_id));
    ids.sort_unstable();
    ids.dedup();
    let names: HashMap<i64, String> = display_name::resolve_by_ids(db, &ids).await?;
    Ok(rows
        .into_iter()
        .map(|row| InventoryItemView {
            id: row.id,
            user_id: row.user_id,
            display_name: names
                .get(&row.user_id)
                .cloned()
                .unwrap_or_else(|| "Unknown".into()),
            kind: row.kind,
            title: row.title,
            description: row.description,
            item_identifier: row.item_identifier,
            quantity: row.quantity,
            silver_amount: row.silver_amount,
            status: row.status,
            source: row.source,
            season_id: row.season_id,
            note: row.note,
            created_at: row.created_at.to_rfc3339(),
            requested_at: row.requested_at.map(|at| at.to_rfc3339()),
            delivered_at: row.delivered_at.map(|at| at.to_rfc3339()),
            delivered_by_name: row
                .delivered_by_user_id
                .and_then(|id| names.get(&id).cloned()),
        })
        .collect())
}

async fn audit(
    db: &DatabaseConnection,
    action: &str,
    entity_id: i64,
    actor_user_id: i64,
    details: Option<serde_json::Value>,
) {
    let _ = AuditService::log(
        db,
        action,
        Some("INVENTORY_ITEM"),
        Some(entity_id),
        Some(actor_user_id),
        details,
    )
    .await;
}
