//! The Guild Pass: one track of season levels that carries the guild ranks and the per-season
//! rewards, plus the officer delivery queue.
//!
//! "Unlocked" is never stored: a reward is unlocked when the member's season level reaches it.
//! `buff` and `achievement` rewards are granted by the system when the level is reached; every
//! other kind waits in the delivery queue until an officer marks it delivered or skipped.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, FixedOffset, Utc};
use sea_orm::prelude::Decimal;
use sea_orm::sea_query::OnConflict;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, ConnectionTrait, DatabaseConnection,
    EntityTrait, QueryFilter, QueryOrder,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use backend_core::errors::AppError;
use backend_entities::achievements::achievement_definition;
use backend_entities::albion::albion_link;
use backend_entities::buffs::buff_definition;
use backend_entities::progression::{
    ProgressionAccountColumn, ProgressionAccountEntity, ProgressionPassDeliveryActiveModel,
    ProgressionPassDeliveryColumn, ProgressionPassDeliveryEntity, ProgressionPassRewardActiveModel,
    ProgressionPassRewardColumn, ProgressionPassRewardEntity, ProgressionPassRewardModel,
    ProgressionSeasonEntity, ProgressionSeasonModel, ProgressionXpLedgerColumn,
    ProgressionXpLedgerEntity,
};
use backend_entities::status::progression::XpSource;
use backend_entities::users::Entity as UserEntity;
use backend_identity::audit::service::AuditService;
use backend_identity::users::display_name;

use super::curve::{threshold, xp_to_next};
use super::models::{GuildRankView, LevelThresholdView, SeasonView};
use super::service::{
    Curve, find_covering_season, guild_ranks, lifetime_xp as lifetime_xp_of, load_settings,
    rank_for, rank_progress, season_view,
};

/// Reward kinds the system grants on its own.
const AUTOMATIC_KINDS: [&str; 2] = ["buff", "achievement"];
/// Every accepted reward kind.
const KINDS: [&str; 7] = [
    "title",
    "discord_role",
    "silver",
    "item",
    "buff",
    "achievement",
    "other",
];
/// Days of ledger the personal pace looks back over.
const PACE_WINDOW_DAYS: i64 = 14;
/// Below this many days of data the pace is too noisy to show.
const PACE_MIN_DAYS: f64 = 3.0;

/// XP each source pays, as members need to know it.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassRatesView {
    pub message: i32,
    pub message_cooldown_secs: i32,
    pub message_min_chars: i32,
    pub event_create: i32,
    pub fight_attendance: i32,
    pub event_complete: i32,
    pub vod: i32,
}

/// One reward on the track.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassRewardView {
    pub id: i64,
    pub season_id: i64,
    pub level: i32,
    pub title: String,
    pub description: Option<String>,
    /// `title`, `discord_role`, `silver`, `item`, `buff`, `achievement` or `other`.
    pub kind: String,
    /// Display only; roles are never assigned automatically.
    pub discord_role_id: Option<String>,
    pub buff_definition_id: Option<i64>,
    pub buff_name: Option<String>,
    pub buff_duration_days: Option<i32>,
    pub achievement_definition_id: Option<i64>,
    pub achievement_name: Option<String>,
    /// Granted by the system when the level is reached.
    pub automatic: bool,
    /// For the caller: `locked`, `unlocked` (waiting for an officer), `delivered` or `skipped`.
    /// `None` in the admin list.
    pub state: Option<String>,
}

/// The caller's place on the track.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassMeView {
    pub level: i32,
    pub xp: i64,
    /// XP of the current level's threshold, for the progress bar.
    pub level_floor_xp: i64,
    /// Cumulative threshold of the next level (`0` at cap).
    pub next_level_at: i64,
    /// XP still needed for the next level (`0` at cap).
    pub xp_to_next: i64,
    /// 1-based rank in the season, `None` without a season.
    pub rank: Option<i64>,
    pub guild_rank: Option<GuildRankView>,
    pub next_guild_rank: Option<GuildRankView>,
    /// Live XP multiplier from buffs.
    #[schema(value_type = String, example = "1.0")]
    pub multiplier: Decimal,
    /// Average XP per day over the last 14 days, admin adjustments excluded. `None` with fewer
    /// than 3 days of data.
    pub pace_xp_per_day: Option<f64>,
    /// Days the pace was measured over.
    pub pace_window_days: f64,
    /// Whether the caller has a linked Albion character (needed for fight XP).
    pub albion_linked: bool,
    pub lifetime_xp: i64,
}

/// `GET /api/progression/pass`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ProgressionPassView {
    /// Season covering now, if any.
    pub season: Option<SeasonView>,
    /// Whole days until the season ends.
    pub days_left: Option<i64>,
    /// Share of the season already elapsed, `0..=1`.
    pub season_progress: Option<f64>,
    pub max_level: i32,
    /// Every level from 1 to `max_level` with its cumulative XP.
    pub levels: Vec<LevelThresholdView>,
    pub ranks: Vec<GuildRankView>,
    pub rates: PassRatesView,
    pub rewards: Vec<PassRewardView>,
    pub me: PassMeView,
}

/// Body to create or replace a reward.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpsertPassRewardRequest {
    pub level: i32,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub discord_role_id: Option<String>,
    pub buff_definition_id: Option<i64>,
    pub buff_duration_days: Option<i32>,
    pub achievement_definition_id: Option<i64>,
}

/// Body to copy rewards between seasons.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CopyPassRewardsRequest {
    pub from_season_id: i64,
}

/// One unlocked reward waiting for an officer.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassDeliveryQueueItem {
    pub reward_id: i64,
    pub season_id: i64,
    pub level: i32,
    pub title: String,
    pub kind: String,
    pub discord_role_id: Option<String>,
    pub user_id: i64,
    pub username: String,
    pub user_level: i32,
}

/// Body to record a delivery decision.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RecordPassDeliveryRequest {
    pub user_id: i64,
    /// `delivered` or `skipped`.
    pub status: String,
    pub note: Option<String>,
}

/// A recorded delivery.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassDeliveryView {
    pub id: i64,
    pub reward_id: i64,
    pub user_id: i64,
    pub status: String,
    pub note: Option<String>,
    pub actor_user_id: Option<i64>,
    pub created_at: String,
}

/// The member's Pass page.
pub async fn get_pass(
    db: &DatabaseConnection,
    user_id: i64,
) -> Result<ProgressionPassView, AppError> {
    let settings = load_settings(db).await?;
    let curve = Curve::from_settings(&settings);
    let now: DateTime<FixedOffset> = Utc::now().into();
    let season = find_covering_season(db, now).await?;
    let ranks = guild_ranks(&settings);

    let account = match &season {
        Some(season) => {
            ProgressionAccountEntity::find()
                .filter(ProgressionAccountColumn::UserId.eq(user_id))
                .filter(ProgressionAccountColumn::SeasonId.eq(season.id))
                .one(db)
                .await?
        }
        None => None,
    };
    let (xp, level) = account.as_ref().map_or((0, 1), |row| (row.xp, row.level));
    let (guild_rank, next_guild_rank) = if season.is_some() {
        rank_progress(&ranks, level)
    } else {
        (None, None)
    };
    let rank = match &season {
        Some(season) => Some(rank_for(db, season.id, user_id, xp).await?),
        None => None,
    };
    let (pace_xp_per_day, pace_window_days) = match &season {
        Some(season) => pace(db, user_id, season, now).await?,
        None => (None, 0.0),
    };
    let rewards = match &season {
        Some(season) => reward_views(db, season.id, Some((user_id, level))).await?,
        None => Vec::new(),
    };

    let me = PassMeView {
        level,
        xp,
        level_floor_xp: threshold(level, curve.base, curve.exponent),
        next_level_at: if level >= curve.max_level {
            0
        } else {
            threshold(level + 1, curve.base, curve.exponent)
        },
        xp_to_next: if season.is_some() {
            xp_to_next(xp, level, curve.base, curve.exponent, curve.max_level)
        } else {
            0
        },
        rank,
        guild_rank,
        next_guild_rank,
        multiplier: backend_buffs::service::xp_multiplier(db, user_id, now)
            .await?
            .min(Decimal::from(5)),
        pace_xp_per_day,
        pace_window_days,
        albion_linked: albion_linked(db, user_id).await?,
        lifetime_xp: lifetime_xp_of(db, user_id).await?,
    };

    Ok(ProgressionPassView {
        days_left: season
            .as_ref()
            .map(|season| (season.ends_at - now).num_days().max(0)),
        season_progress: season.as_ref().map(|season| season_progress(season, now)),
        season: season.as_ref().map(season_view),
        max_level: curve.max_level,
        levels: (1..=curve.max_level)
            .map(|level| LevelThresholdView {
                level,
                xp: threshold(level, curve.base, curve.exponent),
            })
            .collect(),
        ranks,
        rates: PassRatesView {
            message: settings.xp_message,
            message_cooldown_secs: settings.message_cooldown_secs,
            message_min_chars: settings.message_min_chars,
            event_create: settings.xp_event_create,
            fight_attendance: settings.xp_fight_attendance,
            event_complete: settings.xp_event_complete,
            vod: settings.xp_vod,
        },
        rewards,
        me,
    })
}

/// Rewards of one season, for the admin editor.
pub async fn list_rewards(
    db: &DatabaseConnection,
    season_id: i64,
) -> Result<Vec<PassRewardView>, AppError> {
    season_or_404(db, season_id).await?;
    reward_views(db, season_id, None).await
}

/// Adds a reward to a season.
pub async fn create_reward(
    db: &DatabaseConnection,
    actor_user_id: i64,
    season_id: i64,
    req: &UpsertPassRewardRequest,
) -> Result<PassRewardView, AppError> {
    season_or_404(db, season_id).await?;
    let fields = validate_reward(db, req).await?;
    let row = ProgressionPassRewardActiveModel {
        season_id: Set(season_id),
        level: Set(fields.level),
        title: Set(fields.title),
        description: Set(fields.description),
        kind: Set(fields.kind),
        discord_role_id: Set(fields.discord_role_id),
        buff_definition_id: Set(fields.buff_definition_id),
        buff_duration_days: Set(fields.buff_duration_days),
        achievement_definition_id: Set(fields.achievement_definition_id),
        updated_at: Set(Utc::now().into()),
        updated_by_user_id: Set(Some(actor_user_id)),
        ..Default::default()
    }
    .insert(db)
    .await?;
    audit(
        db,
        "PASS_REWARD_CREATE",
        row.id,
        actor_user_id,
        serde_json::to_value(req).ok(),
    )
    .await;
    single_view(db, &row).await
}

/// Replaces a reward's fields.
pub async fn update_reward(
    db: &DatabaseConnection,
    actor_user_id: i64,
    reward_id: i64,
    req: &UpsertPassRewardRequest,
) -> Result<PassRewardView, AppError> {
    let existing = reward_or_404(db, reward_id).await?;
    let fields = validate_reward(db, req).await?;
    let mut active: ProgressionPassRewardActiveModel = existing.into();
    active.level = Set(fields.level);
    active.title = Set(fields.title);
    active.description = Set(fields.description);
    active.kind = Set(fields.kind);
    active.discord_role_id = Set(fields.discord_role_id);
    active.buff_definition_id = Set(fields.buff_definition_id);
    active.buff_duration_days = Set(fields.buff_duration_days);
    active.achievement_definition_id = Set(fields.achievement_definition_id);
    active.updated_at = Set(Utc::now().into());
    active.updated_by_user_id = Set(Some(actor_user_id));
    let row = active.update(db).await?;
    audit(
        db,
        "PASS_REWARD_UPDATE",
        row.id,
        actor_user_id,
        serde_json::to_value(req).ok(),
    )
    .await;
    single_view(db, &row).await
}

/// Deletes a reward and its delivery records.
pub async fn delete_reward(
    db: &DatabaseConnection,
    actor_user_id: i64,
    reward_id: i64,
) -> Result<(), AppError> {
    let existing = reward_or_404(db, reward_id).await?;
    ProgressionPassDeliveryEntity::delete_many()
        .filter(ProgressionPassDeliveryColumn::RewardId.eq(reward_id))
        .exec(db)
        .await?;
    ProgressionPassRewardEntity::delete_by_id(reward_id)
        .exec(db)
        .await?;
    audit(
        db,
        "PASS_REWARD_DELETE",
        reward_id,
        actor_user_id,
        Some(serde_json::json!({ "season_id": existing.season_id, "title": existing.title })),
    )
    .await;
    Ok(())
}

/// Copies every reward of `from_season_id` into `season_id`, skipping exact duplicates and
/// clamping levels to the current cap.
pub async fn copy_rewards(
    db: &DatabaseConnection,
    actor_user_id: i64,
    season_id: i64,
    req: &CopyPassRewardsRequest,
) -> Result<Vec<PassRewardView>, AppError> {
    if req.from_season_id == season_id {
        return Err(AppError::Validation(
            "pick a different season to copy from".into(),
        ));
    }
    season_or_404(db, season_id).await?;
    season_or_404(db, req.from_season_id).await?;
    let max_level = load_settings(db).await?.max_level.max(1);
    let source = rewards_of(db, req.from_season_id).await?;
    let existing: HashSet<(i32, String)> = rewards_of(db, season_id)
        .await?
        .into_iter()
        .map(|row| (row.level, row.title))
        .collect();
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut copied = 0;
    for row in source {
        let level = row.level.min(max_level);
        if existing.contains(&(level, row.title.clone())) {
            continue;
        }
        ProgressionPassRewardActiveModel {
            season_id: Set(season_id),
            level: Set(level),
            title: Set(row.title),
            description: Set(row.description),
            kind: Set(row.kind),
            discord_role_id: Set(row.discord_role_id),
            buff_definition_id: Set(row.buff_definition_id),
            buff_duration_days: Set(row.buff_duration_days),
            achievement_definition_id: Set(row.achievement_definition_id),
            updated_at: Set(now),
            updated_by_user_id: Set(Some(actor_user_id)),
            ..Default::default()
        }
        .insert(db)
        .await?;
        copied += 1;
    }
    audit(
        db,
        "PASS_REWARD_COPY",
        season_id,
        actor_user_id,
        Some(serde_json::json!({ "from_season_id": req.from_season_id, "copied": copied })),
    )
    .await;
    reward_views(db, season_id, None).await
}

/// Unlocked manual rewards no officer has handled yet, lowest level first.
pub async fn delivery_queue(
    db: &DatabaseConnection,
    season_id: Option<i64>,
) -> Result<Vec<PassDeliveryQueueItem>, AppError> {
    let season_id = match season_id {
        Some(id) => id,
        None => match find_covering_season(db, Utc::now().into()).await? {
            Some(season) => season.id,
            None => return Ok(Vec::new()),
        },
    };
    let rewards: Vec<ProgressionPassRewardModel> = rewards_of(db, season_id)
        .await?
        .into_iter()
        .filter(|row| !AUTOMATIC_KINDS.contains(&row.kind.as_str()))
        .collect();
    let Some(min_level) = rewards.iter().map(|row| row.level).min() else {
        return Ok(Vec::new());
    };
    let accounts = ProgressionAccountEntity::find()
        .filter(ProgressionAccountColumn::SeasonId.eq(season_id))
        .filter(ProgressionAccountColumn::Level.gte(min_level))
        .all(db)
        .await?;
    let handled: HashSet<(i64, i64)> = ProgressionPassDeliveryEntity::find()
        .filter(
            ProgressionPassDeliveryColumn::RewardId
                .is_in(rewards.iter().map(|row| row.id).collect::<Vec<_>>()),
        )
        .all(db)
        .await?
        .into_iter()
        .map(|row| (row.reward_id, row.user_id))
        .collect();
    let user_ids: Vec<i64> = accounts.iter().map(|row| row.user_id).collect();
    let active_users: HashSet<i64> = UserEntity::find()
        .filter(backend_entities::users::Column::Id.is_in(user_ids.clone()))
        .all(db)
        .await?
        .into_iter()
        .filter(|user| user.active)
        .map(|user| user.id)
        .collect();
    let names = display_name::resolve_by_ids(db, &user_ids).await?;
    let mut items = Vec::new();
    for reward in &rewards {
        for account in accounts.iter().filter(|row| row.level >= reward.level) {
            if handled.contains(&(reward.id, account.user_id))
                || !active_users.contains(&account.user_id)
            {
                continue;
            }
            items.push(PassDeliveryQueueItem {
                reward_id: reward.id,
                season_id,
                level: reward.level,
                title: reward.title.clone(),
                kind: reward.kind.clone(),
                discord_role_id: reward.discord_role_id.clone(),
                user_id: account.user_id,
                username: names
                    .get(&account.user_id)
                    .cloned()
                    .unwrap_or_else(|| "Unknown".into()),
                user_level: account.level,
            });
        }
    }
    items.sort_by(|a, b| {
        (a.level, a.username.to_lowercase(), a.reward_id).cmp(&(
            b.level,
            b.username.to_lowercase(),
            b.reward_id,
        ))
    });
    Ok(items)
}

/// Marks a reward delivered or skipped for one member. Idempotent per reward and member: a second
/// call replaces the decision.
pub async fn record_delivery(
    db: &DatabaseConnection,
    actor_user_id: i64,
    reward_id: i64,
    req: &RecordPassDeliveryRequest,
) -> Result<PassDeliveryView, AppError> {
    let reward = reward_or_404(db, reward_id).await?;
    if !matches!(req.status.as_str(), "delivered" | "skipped") {
        return Err(AppError::Validation(
            "status must be delivered or skipped".into(),
        ));
    }
    if AUTOMATIC_KINDS.contains(&reward.kind.as_str()) {
        return Err(AppError::Validation(
            "buff and achievement rewards are granted automatically".into(),
        ));
    }
    let account = ProgressionAccountEntity::find()
        .filter(ProgressionAccountColumn::UserId.eq(req.user_id))
        .filter(ProgressionAccountColumn::SeasonId.eq(reward.season_id))
        .one(db)
        .await?;
    if account.is_none_or(|row| row.level < reward.level) {
        return Err(AppError::Validation(
            "the member has not unlocked this reward yet".into(),
        ));
    }
    let note = req
        .note
        .as_deref()
        .map(str::trim)
        .filter(|note| !note.is_empty())
        .map(|note| note.chars().take(280).collect::<String>());
    let existing = ProgressionPassDeliveryEntity::find()
        .filter(ProgressionPassDeliveryColumn::RewardId.eq(reward_id))
        .filter(ProgressionPassDeliveryColumn::UserId.eq(req.user_id))
        .one(db)
        .await?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let row = match existing {
        Some(row) => {
            let mut active: ProgressionPassDeliveryActiveModel = row.into();
            active.status = Set(req.status.clone());
            active.note = Set(note.clone());
            active.actor_user_id = Set(Some(actor_user_id));
            active.created_at = Set(now);
            active.update(db).await?
        }
        None => {
            ProgressionPassDeliveryActiveModel {
                reward_id: Set(reward_id),
                user_id: Set(req.user_id),
                status: Set(req.status.clone()),
                note: Set(note.clone()),
                actor_user_id: Set(Some(actor_user_id)),
                created_at: Set(now),
                ..Default::default()
            }
            .insert(db)
            .await?
        }
    };
    audit(
        db,
        "PASS_REWARD_DELIVERY",
        reward_id,
        actor_user_id,
        Some(serde_json::json!({
            "target_user_id": req.user_id,
            "status": req.status,
            "note": note,
            "title": reward.title,
        })),
    )
    .await;
    Ok(PassDeliveryView {
        id: row.id,
        reward_id: row.reward_id,
        user_id: row.user_id,
        status: row.status,
        note: row.note,
        actor_user_id: row.actor_user_id,
        created_at: row.created_at.to_rfc3339(),
    })
}

/// Grants the automatic (`buff`, `achievement`) rewards of `season_id` up to `level` that
/// `user_id` has not received yet. The delivery row is claimed first, so concurrent calls grant
/// once.
pub async fn grant_level_rewards(
    db: &DatabaseConnection,
    user_id: i64,
    season_id: i64,
    level: i32,
) -> Result<(), AppError> {
    let rewards = ProgressionPassRewardEntity::find()
        .filter(ProgressionPassRewardColumn::SeasonId.eq(season_id))
        .filter(ProgressionPassRewardColumn::Level.lte(level))
        .filter(ProgressionPassRewardColumn::Kind.is_in(AUTOMATIC_KINDS))
        .all(db)
        .await?;
    for reward in rewards {
        let claimed = ProgressionPassDeliveryEntity::insert(ProgressionPassDeliveryActiveModel {
            reward_id: Set(reward.id),
            user_id: Set(user_id),
            status: Set("delivered".into()),
            note: Set(Some("Granted automatically".into())),
            actor_user_id: Set(None),
            created_at: Set(Utc::now().into()),
            ..Default::default()
        })
        .on_conflict(
            OnConflict::columns([
                ProgressionPassDeliveryColumn::RewardId,
                ProgressionPassDeliveryColumn::UserId,
            ])
            .do_nothing()
            .to_owned(),
        )
        .exec_without_returning(db)
        .await?;
        if claimed == 0 {
            continue;
        }
        match reward.kind.as_str() {
            "buff" => {
                if let Some(definition_id) = reward.buff_definition_id {
                    let expires_at = reward.buff_duration_days.map(|days| {
                        DateTime::<FixedOffset>::from(Utc::now()) + Duration::days(i64::from(days))
                    });
                    backend_buffs::service::grant_system(
                        db,
                        user_id,
                        backend_buffs::service::SystemDefinition::Id(definition_id),
                        None,
                        expires_at,
                        "pass_reward",
                        Some(reward.id.to_string()),
                        &format!("Guild Pass level {}: {}", reward.level, reward.title),
                        None,
                    )
                    .await?;
                }
            }
            "achievement" => {
                if let Some(definition_id) = reward.achievement_definition_id {
                    super::achievements::grant_from_system(
                        db,
                        user_id,
                        definition_id,
                        "pass_reward",
                        &format!("Guild Pass level {}", reward.level),
                    )
                    .await?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// The highest reward level of a season, for the "Pass Complete" achievement.
pub(crate) async fn top_reward_level<C: ConnectionTrait>(
    db: &C,
    season_id: i64,
) -> Result<Option<i32>, AppError> {
    Ok(ProgressionPassRewardEntity::find()
        .filter(ProgressionPassRewardColumn::SeasonId.eq(season_id))
        .order_by_desc(ProgressionPassRewardColumn::Level)
        .one(db)
        .await?
        .map(|row| row.level))
}

/// The next reward the member has not reached yet, for the bot's `/rank`.
pub async fn next_reward(
    db: &DatabaseConnection,
    season_id: i64,
    level: i32,
) -> Result<Option<PassRewardView>, AppError> {
    let row = ProgressionPassRewardEntity::find()
        .filter(ProgressionPassRewardColumn::SeasonId.eq(season_id))
        .filter(ProgressionPassRewardColumn::Level.gt(level))
        .order_by_asc(ProgressionPassRewardColumn::Level)
        .order_by_asc(ProgressionPassRewardColumn::Id)
        .one(db)
        .await?;
    match row {
        Some(row) => Ok(Some(single_view(db, &row).await?)),
        None => Ok(None),
    }
}

struct RewardFields {
    level: i32,
    title: String,
    description: Option<String>,
    kind: String,
    discord_role_id: Option<String>,
    buff_definition_id: Option<i64>,
    buff_duration_days: Option<i32>,
    achievement_definition_id: Option<i64>,
}

async fn validate_reward(
    db: &DatabaseConnection,
    req: &UpsertPassRewardRequest,
) -> Result<RewardFields, AppError> {
    let max_level = load_settings(db).await?.max_level.max(1);
    if !(1..=max_level).contains(&req.level) {
        return Err(AppError::Validation(format!(
            "level must be between 1 and {max_level}"
        )));
    }
    let title = req.title.trim();
    if title.is_empty() || title.chars().count() > 60 {
        return Err(AppError::Validation("title must be 1-60 characters".into()));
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
    let discord_role_id = req
        .discord_role_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    if let Some(role) = &discord_role_id
        && (!(17..=20).contains(&role.len()) || !role.chars().all(|c| c.is_ascii_digit()))
    {
        return Err(AppError::Validation(
            "discord_role_id must be a Discord snowflake".into(),
        ));
    }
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
    let achievement_definition_id = if kind == "achievement" {
        let id = req.achievement_definition_id.ok_or_else(|| {
            AppError::Validation("an achievement reward needs achievement_definition_id".into())
        })?;
        let definition = achievement_definition::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::Validation(format!("achievement {id} not found")))?;
        if definition.archived_at.is_some() || definition.kind != "manual" {
            return Err(AppError::Validation(
                "pick an active manual achievement for the reward".into(),
            ));
        }
        Some(id)
    } else {
        None
    };
    Ok(RewardFields {
        level: req.level,
        title: title.to_owned(),
        description,
        kind,
        discord_role_id,
        buff_definition_id,
        buff_duration_days,
        achievement_definition_id,
    })
}

async fn rewards_of<C: ConnectionTrait>(
    db: &C,
    season_id: i64,
) -> Result<Vec<ProgressionPassRewardModel>, AppError> {
    Ok(ProgressionPassRewardEntity::find()
        .filter(ProgressionPassRewardColumn::SeasonId.eq(season_id))
        .order_by_asc(ProgressionPassRewardColumn::Level)
        .order_by_asc(ProgressionPassRewardColumn::Id)
        .all(db)
        .await?)
}

async fn reward_views(
    db: &DatabaseConnection,
    season_id: i64,
    caller: Option<(i64, i32)>,
) -> Result<Vec<PassRewardView>, AppError> {
    let rows = rewards_of(db, season_id).await?;
    let deliveries: HashMap<i64, String> = match caller {
        Some((user_id, _)) if !rows.is_empty() => ProgressionPassDeliveryEntity::find()
            .filter(ProgressionPassDeliveryColumn::UserId.eq(user_id))
            .filter(
                ProgressionPassDeliveryColumn::RewardId
                    .is_in(rows.iter().map(|row| row.id).collect::<Vec<_>>()),
            )
            .all(db)
            .await?
            .into_iter()
            .map(|row| (row.reward_id, row.status))
            .collect(),
        _ => HashMap::new(),
    };
    let names = definition_names(db, &rows).await?;
    Ok(rows
        .iter()
        .map(|row| {
            let state = caller.map(|(_, level)| {
                if level < row.level {
                    "locked".to_owned()
                } else {
                    deliveries
                        .get(&row.id)
                        .cloned()
                        .unwrap_or_else(|| "unlocked".to_owned())
                }
            });
            view(row, &names, state)
        })
        .collect())
}

async fn single_view(
    db: &DatabaseConnection,
    row: &ProgressionPassRewardModel,
) -> Result<PassRewardView, AppError> {
    let names = definition_names(db, std::slice::from_ref(row)).await?;
    Ok(view(row, &names, None))
}

struct DefinitionNames {
    buffs: HashMap<i64, String>,
    achievements: HashMap<i64, String>,
}

async fn definition_names(
    db: &DatabaseConnection,
    rows: &[ProgressionPassRewardModel],
) -> Result<DefinitionNames, AppError> {
    let buff_ids: Vec<i64> = rows
        .iter()
        .filter_map(|row| row.buff_definition_id)
        .collect();
    let achievement_ids: Vec<i64> = rows
        .iter()
        .filter_map(|row| row.achievement_definition_id)
        .collect();
    let buffs = if buff_ids.is_empty() {
        HashMap::new()
    } else {
        buff_definition::Entity::find()
            .filter(buff_definition::Column::Id.is_in(buff_ids))
            .all(db)
            .await?
            .into_iter()
            .map(|row| (row.id, row.name))
            .collect()
    };
    let achievements = if achievement_ids.is_empty() {
        HashMap::new()
    } else {
        achievement_definition::Entity::find()
            .filter(achievement_definition::Column::Id.is_in(achievement_ids))
            .all(db)
            .await?
            .into_iter()
            .map(|row| (row.id, row.name))
            .collect()
    };
    Ok(DefinitionNames {
        buffs,
        achievements,
    })
}

fn view(
    row: &ProgressionPassRewardModel,
    names: &DefinitionNames,
    state: Option<String>,
) -> PassRewardView {
    PassRewardView {
        id: row.id,
        season_id: row.season_id,
        level: row.level,
        title: row.title.clone(),
        description: row.description.clone(),
        kind: row.kind.clone(),
        discord_role_id: row.discord_role_id.clone(),
        buff_definition_id: row.buff_definition_id,
        buff_name: row
            .buff_definition_id
            .and_then(|id| names.buffs.get(&id).cloned()),
        buff_duration_days: row.buff_duration_days,
        achievement_definition_id: row.achievement_definition_id,
        achievement_name: row
            .achievement_definition_id
            .and_then(|id| names.achievements.get(&id).cloned()),
        automatic: AUTOMATIC_KINDS.contains(&row.kind.as_str()),
        state,
    }
}

async fn season_or_404(
    db: &DatabaseConnection,
    season_id: i64,
) -> Result<ProgressionSeasonModel, AppError> {
    ProgressionSeasonEntity::find_by_id(season_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("season {season_id} not found")))
}

async fn reward_or_404(
    db: &DatabaseConnection,
    reward_id: i64,
) -> Result<ProgressionPassRewardModel, AppError> {
    ProgressionPassRewardEntity::find_by_id(reward_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("reward {reward_id} not found")))
}

/// `(xp per day, window days)` over the last [`PACE_WINDOW_DAYS`] of the season.
async fn pace(
    db: &DatabaseConnection,
    user_id: i64,
    season: &ProgressionSeasonModel,
    now: DateTime<FixedOffset>,
) -> Result<(Option<f64>, f64), AppError> {
    let start = (now - Duration::days(PACE_WINDOW_DAYS)).max(season.starts_at);
    #[allow(clippy::cast_precision_loss)]
    let days = (now - start).num_seconds().max(0) as f64 / 86_400.0;
    let rows = ProgressionXpLedgerEntity::find()
        .filter(ProgressionXpLedgerColumn::UserId.eq(user_id))
        .filter(ProgressionXpLedgerColumn::SeasonId.eq(season.id))
        .filter(ProgressionXpLedgerColumn::CreatedAt.gte(start))
        .filter(ProgressionXpLedgerColumn::Source.ne(XpSource::AdminAdjust.as_str()))
        .all(db)
        .await?;
    if days < PACE_MIN_DAYS {
        return Ok((None, days));
    }
    let total: i64 = rows.iter().map(|row| row.applied_amount).sum();
    #[allow(clippy::cast_precision_loss)]
    let per_day = total as f64 / days;
    Ok((Some((per_day * 10.0).round() / 10.0), days))
}

fn season_progress(season: &ProgressionSeasonModel, now: DateTime<FixedOffset>) -> f64 {
    let total = (season.ends_at - season.starts_at).num_seconds();
    if total <= 0 {
        return 1.0;
    }
    let elapsed = (now - season.starts_at).num_seconds().clamp(0, total);
    #[allow(clippy::cast_precision_loss)]
    let share = elapsed as f64 / total as f64;
    share
}

async fn albion_linked(db: &DatabaseConnection, user_id: i64) -> Result<bool, AppError> {
    let Some(discord_id) = UserEntity::find_by_id(user_id)
        .one(db)
        .await?
        .and_then(|user| user.discord_id)
    else {
        return Ok(false);
    };
    Ok(albion_link::Entity::find()
        .filter(albion_link::Column::DiscordId.eq(discord_id))
        .one(db)
        .await?
        .is_some())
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
        Some("PROGRESSION_PASS_REWARD"),
        Some(entity_id),
        Some(actor_user_id),
        details,
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_entities::progression::{
        ProgressionAccountActiveModel, ProgressionSeasonActiveModel,
    };

    async fn insert_user(db: &DatabaseConnection, name: &str) -> i64 {
        backend_entities::users::ActiveModel {
            username: Set(name.into()),
            email: Set(format!("{name}@example.test")),
            role: Set("User".into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap()
        .id
    }

    async fn insert_season(db: &DatabaseConnection) -> i64 {
        let now = Utc::now();
        ProgressionSeasonActiveModel {
            name: Set("S".into()),
            starts_at: Set((now - Duration::days(10)).into()),
            ends_at: Set((now + Duration::days(20)).into()),
            is_active: Set(true),
            updated_at: Set(now.into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap()
        .id
    }

    async fn set_level(db: &DatabaseConnection, user_id: i64, season_id: i64, level: i32) {
        let now: DateTime<FixedOffset> = Utc::now().into();
        ProgressionAccountActiveModel {
            user_id: Set(user_id),
            season_id: Set(season_id),
            xp: Set(threshold(level, 100.0, 1.5)),
            level: Set(level),
            xp_multiplier: Set(Decimal::ONE),
            xp_remainder: Set(Decimal::ZERO),
            created_at: Set(now),
            updated_at: Set(now),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
    }

    fn reward(level: i32, title: &str, kind: &str) -> UpsertPassRewardRequest {
        UpsertPassRewardRequest {
            level,
            title: title.into(),
            description: None,
            kind: kind.into(),
            discord_role_id: None,
            buff_definition_id: None,
            buff_duration_days: None,
            achievement_definition_id: None,
        }
    }

    #[tokio::test]
    async fn reward_state_is_derived_from_level_and_deliveries() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db).await;
        set_level(&db, member, season, 6).await;
        let early = create_reward(&db, officer, season, &reward(5, "Title", "title"))
            .await
            .unwrap();
        create_reward(&db, officer, season, &reward(8, "Silver", "silver"))
            .await
            .unwrap();

        let pass = get_pass(&db, member).await.unwrap();
        let states: Vec<_> = pass
            .rewards
            .iter()
            .map(|r| r.state.clone().unwrap())
            .collect();
        assert_eq!(states, vec!["unlocked", "locked"]);
        assert_eq!(pass.levels.len(), 50);
        assert!(!pass.me.albion_linked);

        let queue = delivery_queue(&db, Some(season)).await.unwrap();
        assert_eq!(queue.len(), 1);
        assert_eq!(queue[0].user_id, member);

        let request = RecordPassDeliveryRequest {
            user_id: member,
            status: "delivered".into(),
            note: None,
        };
        record_delivery(&db, officer, early.id, &request)
            .await
            .unwrap();
        record_delivery(&db, officer, early.id, &request)
            .await
            .unwrap();
        assert!(delivery_queue(&db, Some(season)).await.unwrap().is_empty());
        let pass = get_pass(&db, member).await.unwrap();
        assert_eq!(pass.rewards[0].state.as_deref(), Some("delivered"));
    }

    #[tokio::test]
    async fn locked_rewards_cannot_be_delivered_and_buff_rewards_need_a_buff() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db).await;
        set_level(&db, member, season, 2).await;
        let locked = create_reward(&db, officer, season, &reward(5, "Title", "title"))
            .await
            .unwrap();
        let result = record_delivery(
            &db,
            officer,
            locked.id,
            &RecordPassDeliveryRequest {
                user_id: member,
                status: "delivered".into(),
                note: None,
            },
        )
        .await;
        assert!(matches!(result, Err(AppError::Validation(_))));
        assert!(
            create_reward(&db, officer, season, &reward(3, "Boost", "buff"))
                .await
                .is_err()
        );
        assert!(
            create_reward(&db, officer, season, &reward(99, "Too high", "title"))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn buff_rewards_are_granted_once_when_the_level_is_reached() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db).await;
        let boost = backend_buffs::service::definition_by_key(&db, "xp_boost")
            .await
            .unwrap()
            .unwrap();
        let mut request = reward(3, "Boost", "buff");
        request.buff_definition_id = Some(boost.id);
        request.buff_duration_days = Some(2);
        create_reward(&db, officer, season, &request).await.unwrap();

        grant_level_rewards(&db, member, season, 2).await.unwrap();
        let now: DateTime<FixedOffset> = Utc::now().into();
        assert_eq!(
            backend_buffs::service::xp_multiplier(&db, member, now)
                .await
                .unwrap(),
            Decimal::ONE
        );
        grant_level_rewards(&db, member, season, 3).await.unwrap();
        grant_level_rewards(&db, member, season, 4).await.unwrap();
        let now: DateTime<FixedOffset> = Utc::now().into();
        assert_eq!(
            backend_buffs::service::xp_multiplier(&db, member, now)
                .await
                .unwrap(),
            Decimal::new(125, 2),
            "granted once, not stacked by the second call"
        );
    }

    #[tokio::test]
    async fn copy_skips_duplicates() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let old = insert_season(&db).await;
        let new = insert_season(&db).await;
        create_reward(&db, officer, old, &reward(5, "Title", "title"))
            .await
            .unwrap();
        create_reward(&db, officer, new, &reward(5, "Title", "title"))
            .await
            .unwrap();
        create_reward(&db, officer, old, &reward(9, "Silver", "silver"))
            .await
            .unwrap();
        let copied = copy_rewards(
            &db,
            officer,
            new,
            &CopyPassRewardsRequest {
                from_season_id: old,
            },
        )
        .await
        .unwrap();
        assert_eq!(copied.len(), 2);
    }
}
