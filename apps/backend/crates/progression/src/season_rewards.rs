//! Season-end rewards: what a season pays when it ends.
//!
//! A reward goes either to a final rank range (`rank_from..=rank_to`, e.g. #2–3) or to everyone
//! who reached `min_level`. While the season runs, the Pass shows who would get each reward
//! today. Once it has ended an officer grants them: items land in the inventories (silver is
//! credited to the wallet), buffs are applied by the system. Granting twice changes nothing.

use std::collections::HashMap;

use chrono::{DateTime, Duration, FixedOffset, Utc};
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter,
    QueryOrder,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use backend_core::errors::AppError;
use backend_entities::buffs::buff_definition;
use backend_entities::progression::{
    InventoryItemColumn, InventoryItemEntity, ProgressionSeasonEntity,
    ProgressionSeasonRewardActiveModel, ProgressionSeasonRewardColumn,
    ProgressionSeasonRewardEntity, ProgressionSeasonRewardModel,
};
use backend_identity::audit::service::AuditService;

use super::inventory::{self, RewardGrant, SOURCE_SEASON_END};
use super::members::PassMembers;
use super::pass::{
    PassMemberView, normalize_discord_role_id, normalize_item_identifier, ranked_members,
    validate_amounts,
};
use super::service::load_settings;

/// Kinds a season-end reward can be.
const KINDS: [&str; 8] = [
    "silver",
    "item",
    "regear",
    "build",
    "buff",
    "title",
    "discord_role",
    "other",
];
/// Members listed by name under a level reward; the rest are only counted.
const HOLDER_PREVIEW: usize = 8;

/// A member who would get (or got) a season-end reward.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SeasonRewardHolderView {
    pub user_id: i64,
    pub display_name: String,
    pub level: i32,
    pub rank: i64,
}

/// One season-end reward with who qualifies for it today.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SeasonRewardView {
    pub id: i64,
    pub season_id: i64,
    /// First rank paid; set with `rank_to` for a rank reward.
    pub rank_from: Option<i32>,
    pub rank_to: Option<i32>,
    /// Paid to everyone at or above this level; set instead of a rank range.
    pub min_level: Option<i32>,
    pub title: String,
    pub description: Option<String>,
    /// `silver`, `item`, `regear`, `build`, `buff`, `title`, `discord_role` or `other`.
    pub kind: String,
    pub item_identifier: Option<String>,
    pub quantity: i32,
    pub silver_amount: Option<i64>,
    pub buff_definition_id: Option<i64>,
    pub buff_name: Option<String>,
    pub buff_duration_days: Option<i32>,
    /// Role of a `discord_role` reward.
    pub discord_role_id: Option<String>,
    /// `automatic` when the system applies it at grant time (buffs always); `manual` when an
    /// officer hands it over in game.
    pub delivery: String,
    /// Members who qualify today, best first (at most 8 for a level reward).
    pub holders: Vec<SeasonRewardHolderView>,
    /// How many members qualify today.
    pub holder_count: i64,
    /// How many members already received it.
    pub granted_count: i64,
}

/// Body to create or replace a season-end reward. Give either `rank_from` and `rank_to`, or
/// `min_level`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertSeasonRewardRequest {
    #[serde(default)]
    pub rank_from: Option<i32>,
    #[serde(default)]
    pub rank_to: Option<i32>,
    #[serde(default)]
    pub min_level: Option<i32>,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    pub kind: String,
    #[serde(default)]
    pub item_identifier: Option<String>,
    #[serde(default)]
    pub quantity: Option<i32>,
    #[serde(default)]
    pub silver_amount: Option<i64>,
    #[serde(default)]
    pub buff_definition_id: Option<i64>,
    #[serde(default)]
    pub buff_duration_days: Option<i32>,
    /// Role of a `discord_role` reward.
    #[serde(default)]
    pub discord_role_id: Option<String>,
    /// `manual` (default) or `automatic`: titles, Discord roles, regears and silver can be
    /// applied by the system when the rewards are granted. Buffs are always automatic.
    #[serde(default)]
    pub delivery: Option<String>,
}

/// What granting the rewards of a season did.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct GrantSeasonRewardsView {
    /// Rewards newly handed out (one per member and reward).
    pub granted: i64,
    /// Members who already had the reward.
    pub already_granted: i64,
    pub rewards: Vec<SeasonRewardView>,
}

/// The season-end rewards of a season with who qualifies today, for the Pass.
pub async fn standings(
    db: &DatabaseConnection,
    season_id: i64,
    members: &[PassMemberView],
) -> Result<Vec<SeasonRewardView>, AppError> {
    let rows = rows_of(db, season_id).await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let buff_names = buff_names(db, &rows).await?;
    let granted = granted_counts(db, &rows).await?;
    Ok(rows
        .iter()
        .map(|row| view(row, members, &buff_names, &granted))
        .collect())
}

/// The season-end rewards of a season, for the editor.
pub async fn list(
    db: &DatabaseConnection,
    season_id: i64,
) -> Result<Vec<SeasonRewardView>, AppError> {
    season_exists(db, season_id).await?;
    let counted = PassMembers::load(db, &load_settings(db).await?).await?;
    let members = ranked_members(db, season_id, &counted).await?;
    standings(db, season_id, &members).await
}

/// Adds a season-end reward.
pub async fn create(
    db: &DatabaseConnection,
    actor_user_id: i64,
    season_id: i64,
    req: &UpsertSeasonRewardRequest,
) -> Result<Vec<SeasonRewardView>, AppError> {
    season_exists(db, season_id).await?;
    let fields = validate(db, req).await?;
    let row = fields.apply(ProgressionSeasonRewardActiveModel {
        season_id: Set(season_id),
        updated_by_user_id: Set(Some(actor_user_id)),
        ..Default::default()
    });
    let row = row.insert(db).await?;
    audit(db, "SEASON_REWARD_CREATE", row.id, actor_user_id, req).await;
    list(db, season_id).await
}

/// Replaces a season-end reward.
pub async fn update(
    db: &DatabaseConnection,
    actor_user_id: i64,
    reward_id: i64,
    req: &UpsertSeasonRewardRequest,
) -> Result<Vec<SeasonRewardView>, AppError> {
    let existing = reward_or_404(db, reward_id).await?;
    let fields = validate(db, req).await?;
    let season_id = existing.season_id;
    let mut active: ProgressionSeasonRewardActiveModel = existing.into();
    active.updated_by_user_id = Set(Some(actor_user_id));
    fields.apply(active).update(db).await?;
    audit(db, "SEASON_REWARD_UPDATE", reward_id, actor_user_id, req).await;
    list(db, season_id).await
}

/// Deletes a season-end reward. Items already granted stay in the inventories.
pub async fn delete(
    db: &DatabaseConnection,
    actor_user_id: i64,
    reward_id: i64,
) -> Result<Vec<SeasonRewardView>, AppError> {
    let existing = reward_or_404(db, reward_id).await?;
    ProgressionSeasonRewardEntity::delete_by_id(reward_id)
        .exec(db)
        .await?;
    let _ = AuditService::log(
        db,
        "SEASON_REWARD_DELETE",
        Some("PROGRESSION_SEASON_REWARD"),
        Some(reward_id),
        Some(actor_user_id),
        Some(serde_json::json!({ "season_id": existing.season_id, "title": existing.title })),
    )
    .await;
    list(db, existing.season_id).await
}

/// Hands out the rewards of an ended season by the final standings. Safe to run again: members
/// who already received a reward are skipped. Rewards with `automatic` delivery are applied on
/// the spot (a Discord role needs `discord`).
///
/// # Errors
///
/// `Validation` while the season is still running.
pub async fn grant(
    db: &DatabaseConnection,
    actor_user_id: i64,
    season_id: i64,
    discord: Option<inventory::DiscordTarget<'_>>,
) -> Result<GrantSeasonRewardsView, AppError> {
    let season = ProgressionSeasonEntity::find_by_id(season_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("season {season_id} not found")))?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    if season.ends_at > now {
        return Err(AppError::Validation(
            "season-end rewards can be granted once the season has ended".into(),
        ));
    }
    let counted = PassMembers::load(db, &load_settings(db).await?).await?;
    let members = ranked_members(db, season_id, &counted).await?;
    let rows = rows_of(db, season_id).await?;
    let mut granted = 0;
    let mut already_granted = 0;
    for row in &rows {
        let note = format!("{}: {}", season.name, tier_label(row));
        for member in qualifying(row, &members) {
            let landed = inventory::grant_reward(
                db,
                member.user_id,
                RewardGrant {
                    source: SOURCE_SEASON_END,
                    source_id: row.id,
                    season_id,
                    kind: &row.kind,
                    title: &row.title,
                    description: row.description.as_deref(),
                    item_identifier: row.item_identifier.as_deref(),
                    quantity: row.quantity,
                    silver_amount: row.silver_amount,
                    note: &note,
                },
            )
            .await?;
            let Some(item) = landed else {
                already_granted += 1;
                continue;
            };
            granted += 1;
            if row.kind == "buff"
                && let Some(definition_id) = row.buff_definition_id
            {
                let expires_at = row
                    .buff_duration_days
                    .map(|days| now + Duration::days(i64::from(days)));
                backend_buffs::service::grant_system(
                    db,
                    member.user_id,
                    backend_buffs::service::SystemDefinition::Id(definition_id),
                    None,
                    expires_at,
                    "season_reward",
                    Some(row.id.to_string()),
                    &note,
                    None,
                )
                .await?;
                inventory::mark_applied(db, item).await?;
            } else if row.delivery == inventory::DELIVERY_AUTOMATIC {
                inventory::apply_automatic(
                    db,
                    item,
                    inventory::AutoApply {
                        discord_role_id: row.discord_role_id.as_deref(),
                        discord,
                    },
                )
                .await?;
            }
        }
    }
    let _ = AuditService::log(
        db,
        "SEASON_REWARDS_GRANT",
        Some("PROGRESSION_SEASON"),
        Some(season_id),
        Some(actor_user_id),
        Some(serde_json::json!({ "granted": granted, "already_granted": already_granted })),
    )
    .await;
    Ok(GrantSeasonRewardsView {
        granted,
        already_granted,
        rewards: standings(db, season_id, &members).await?,
    })
}

/// Members a reward goes to under the given standings.
fn qualifying<'a>(
    row: &ProgressionSeasonRewardModel,
    members: &'a [PassMemberView],
) -> Vec<&'a PassMemberView> {
    match (row.rank_from, row.rank_to, row.min_level) {
        (Some(from), Some(to), _) => members
            .iter()
            .filter(|m| m.rank >= i64::from(from) && m.rank <= i64::from(to) && m.xp > 0)
            .collect(),
        (_, _, Some(level)) => members.iter().filter(|m| m.level >= level).collect(),
        _ => Vec::new(),
    }
}

fn tier_label(row: &ProgressionSeasonRewardModel) -> String {
    match (row.rank_from, row.rank_to, row.min_level) {
        (Some(from), Some(to), _) if from == to => format!("#{from}"),
        (Some(from), Some(to), _) => format!("#{from}-{to}"),
        (_, _, Some(level)) => format!("level {level}+"),
        _ => String::new(),
    }
}

fn view(
    row: &ProgressionSeasonRewardModel,
    members: &[PassMemberView],
    buff_names: &HashMap<i64, String>,
    granted: &HashMap<i64, i64>,
) -> SeasonRewardView {
    let qualifying = qualifying(row, members);
    let limit = if row.min_level.is_some() {
        HOLDER_PREVIEW
    } else {
        qualifying.len()
    };
    SeasonRewardView {
        id: row.id,
        season_id: row.season_id,
        rank_from: row.rank_from,
        rank_to: row.rank_to,
        min_level: row.min_level,
        title: row.title.clone(),
        description: row.description.clone(),
        kind: row.kind.clone(),
        item_identifier: row.item_identifier.clone(),
        quantity: row.quantity,
        silver_amount: row.silver_amount,
        buff_definition_id: row.buff_definition_id,
        buff_name: row
            .buff_definition_id
            .and_then(|id| buff_names.get(&id).cloned()),
        buff_duration_days: row.buff_duration_days,
        discord_role_id: row.discord_role_id.clone(),
        delivery: row.delivery.clone(),
        holders: qualifying
            .iter()
            .take(limit)
            .map(|m| SeasonRewardHolderView {
                user_id: m.user_id,
                display_name: m.display_name.clone(),
                level: m.level,
                rank: m.rank,
            })
            .collect(),
        holder_count: i64::try_from(qualifying.len()).unwrap_or(i64::MAX),
        granted_count: granted.get(&row.id).copied().unwrap_or(0),
    }
}

/// Rank rewards first (best rank first), then level rewards (highest level first).
async fn rows_of(
    db: &DatabaseConnection,
    season_id: i64,
) -> Result<Vec<ProgressionSeasonRewardModel>, AppError> {
    let mut rows = ProgressionSeasonRewardEntity::find()
        .filter(ProgressionSeasonRewardColumn::SeasonId.eq(season_id))
        .order_by_asc(ProgressionSeasonRewardColumn::Id)
        .all(db)
        .await?;
    rows.sort_by_key(|row| match (row.rank_from, row.min_level) {
        (Some(from), _) => (0, from),
        (None, Some(level)) => (1, -level),
        (None, None) => (2, 0),
    });
    Ok(rows)
}

async fn buff_names(
    db: &DatabaseConnection,
    rows: &[ProgressionSeasonRewardModel],
) -> Result<HashMap<i64, String>, AppError> {
    let ids: Vec<i64> = rows
        .iter()
        .filter_map(|row| row.buff_definition_id)
        .collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(buff_definition::Entity::find()
        .filter(buff_definition::Column::Id.is_in(ids))
        .all(db)
        .await?
        .into_iter()
        .map(|row| (row.id, row.name))
        .collect())
}

async fn granted_counts(
    db: &DatabaseConnection,
    rows: &[ProgressionSeasonRewardModel],
) -> Result<HashMap<i64, i64>, AppError> {
    let mut counts = HashMap::new();
    for item in InventoryItemEntity::find()
        .filter(InventoryItemColumn::Source.eq(SOURCE_SEASON_END))
        .filter(InventoryItemColumn::SourceId.is_in(rows.iter().map(|row| row.id)))
        .all(db)
        .await?
    {
        if let Some(id) = item.source_id {
            *counts.entry(id).or_insert(0) += 1;
        }
    }
    Ok(counts)
}

struct Fields {
    rank_from: Option<i32>,
    rank_to: Option<i32>,
    min_level: Option<i32>,
    title: String,
    description: Option<String>,
    kind: String,
    item_identifier: Option<String>,
    quantity: i32,
    silver_amount: Option<i64>,
    buff_definition_id: Option<i64>,
    buff_duration_days: Option<i32>,
    discord_role_id: Option<String>,
    delivery: String,
}

impl Fields {
    fn apply(
        self,
        mut active: ProgressionSeasonRewardActiveModel,
    ) -> ProgressionSeasonRewardActiveModel {
        active.rank_from = Set(self.rank_from);
        active.rank_to = Set(self.rank_to);
        active.min_level = Set(self.min_level);
        active.title = Set(self.title);
        active.description = Set(self.description);
        active.kind = Set(self.kind);
        active.item_identifier = Set(self.item_identifier);
        active.quantity = Set(self.quantity);
        active.silver_amount = Set(self.silver_amount);
        active.buff_definition_id = Set(self.buff_definition_id);
        active.buff_duration_days = Set(self.buff_duration_days);
        active.discord_role_id = Set(self.discord_role_id);
        active.delivery = Set(self.delivery);
        active.updated_at = Set(Utc::now().into());
        active
    }
}

async fn validate(
    db: &DatabaseConnection,
    req: &UpsertSeasonRewardRequest,
) -> Result<Fields, AppError> {
    let (rank_from, rank_to, min_level) = match (req.rank_from, req.rank_to, req.min_level) {
        (Some(from), to, None) => {
            let to = to.unwrap_or(from);
            if from < 1 || to < from || to > 1000 {
                return Err(AppError::Validation(
                    "the rank range must start at 1 or more and not end before it starts".into(),
                ));
            }
            (Some(from), Some(to), None)
        }
        (None, None, Some(level)) => {
            if level < 1 {
                return Err(AppError::Validation("min_level must be at least 1".into()));
            }
            (None, None, Some(level))
        }
        _ => {
            return Err(AppError::Validation(
                "give either a rank range or a minimum level".into(),
            ));
        }
    };
    let title = req.title.trim();
    if title.is_empty() || title.chars().count() > 80 {
        return Err(AppError::Validation("title must be 1-80 characters".into()));
    }
    let description = req
        .description
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    if description
        .as_ref()
        .is_some_and(|value| value.chars().count() > 280)
    {
        return Err(AppError::Validation(
            "description must be at most 280 characters".into(),
        ));
    }
    let kind = req.kind.trim().to_lowercase();
    if !KINDS.contains(&kind.as_str()) {
        return Err(AppError::Validation(format!(
            "kind must be one of {}",
            KINDS.join(", ")
        )));
    }
    let item_identifier = normalize_item_identifier(req.item_identifier.as_deref())?;
    let (quantity, silver_amount) = validate_amounts(req.quantity, req.silver_amount)?;
    let (buff_definition_id, buff_duration_days) = if kind == "buff" {
        let id = req
            .buff_definition_id
            .ok_or_else(|| AppError::Validation("a buff reward needs buff_definition_id".into()))?;
        let definition = buff_definition::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::Validation(format!("buff definition {id} not found")))?;
        if definition.archived_at.is_some()
            || backend_buffs::service::is_system(definition.key.as_deref())
        {
            return Err(AppError::Validation(
                "pick an active, non-system buff for the reward".into(),
            ));
        }
        if req
            .buff_duration_days
            .is_some_and(|days| !(1..=365).contains(&days))
        {
            return Err(AppError::Validation(
                "buff_duration_days must be between 1 and 365".into(),
            ));
        }
        (Some(id), req.buff_duration_days)
    } else {
        (None, None)
    };
    let discord_role_id = if kind == "discord_role" {
        normalize_discord_role_id(req.discord_role_id.as_deref())?
    } else {
        None
    };
    let delivery = if kind == "buff" {
        inventory::DELIVERY_AUTOMATIC.to_owned()
    } else {
        inventory::validate_delivery(req.delivery.as_deref(), &kind, discord_role_id.as_deref())?
    };
    Ok(Fields {
        discord_role_id,
        delivery,
        rank_from,
        rank_to,
        min_level,
        title: title.to_owned(),
        description,
        silver_amount: if kind == "silver" {
            silver_amount
        } else {
            None
        },
        kind,
        item_identifier,
        quantity,
        buff_definition_id,
        buff_duration_days,
    })
}

async fn season_exists(db: &DatabaseConnection, season_id: i64) -> Result<(), AppError> {
    ProgressionSeasonEntity::find_by_id(season_id)
        .one(db)
        .await?
        .map(|_| ())
        .ok_or_else(|| AppError::NotFound(format!("season {season_id} not found")))
}

async fn reward_or_404(
    db: &DatabaseConnection,
    reward_id: i64,
) -> Result<ProgressionSeasonRewardModel, AppError> {
    ProgressionSeasonRewardEntity::find_by_id(reward_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("season reward {reward_id} not found")))
}

async fn audit(
    db: &DatabaseConnection,
    action: &str,
    reward_id: i64,
    actor_user_id: i64,
    req: &UpsertSeasonRewardRequest,
) {
    let _ = AuditService::log(
        db,
        action,
        Some("PROGRESSION_SEASON_REWARD"),
        Some(reward_id),
        Some(actor_user_id),
        serde_json::to_value(req).ok(),
    )
    .await;
}
