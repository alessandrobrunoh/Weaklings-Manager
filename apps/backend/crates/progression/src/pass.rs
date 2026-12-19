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
    Curve, effective_max_level, find_covering_season, guild_ranks, lifetime_xp as lifetime_xp_of,
    load_settings, rank_progress, season_view,
};

/// Reward kinds the system grants on its own.
const AUTOMATIC_KINDS: [&str; 2] = ["buff", "achievement"];
/// Every accepted reward kind.
const KINDS: [&str; 9] = [
    "title",
    "discord_role",
    "silver",
    "item",
    "regear",
    "build",
    "buff",
    "achievement",
    "other",
];
/// Most of one item a reward or inventory row can hold.
pub(crate) const MAX_QUANTITY: i32 = 9_999;
/// Levels shown past the furthest one anybody reached, on a track with no last level.
const TRACK_LOOKAHEAD: i32 = 10;
/// Days "this week" covers.
const WEEK_DAYS: i64 = 7;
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
    /// Role of a `discord_role` reward; assigned on claim when `delivery` is `automatic`.
    pub discord_role_id: Option<String>,
    pub buff_definition_id: Option<i64>,
    pub buff_name: Option<String>,
    pub buff_duration_days: Option<i32>,
    pub achievement_definition_id: Option<i64>,
    pub achievement_name: Option<String>,
    /// Albion item identifier, for the icon.
    pub item_identifier: Option<String>,
    pub quantity: i32,
    /// Silver credited to the wallet when a `silver` reward is claimed.
    pub silver_amount: Option<i64>,
    /// Granted by the system when the level is reached, without a claim (buffs, achievements).
    pub automatic: bool,
    /// `automatic` when the system applies it (on claim, or at the level for buffs and
    /// achievements); `manual` when an officer hands it over in game.
    pub delivery: String,
    /// For the caller: `locked`, `unlocked` (ready to claim), `claimed` (in the inventory),
    /// `delivered` or `skipped`. `None` in the admin list.
    pub state: Option<String>,
}

/// One ranked member of the season, for the track and the standings.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassMemberView {
    pub user_id: i64,
    pub display_name: String,
    pub level: i32,
    pub xp: i64,
    /// 1-based rank among the members the Pass counts.
    pub rank: i64,
}

/// The caller's last seven days.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassWeekView {
    /// Events organised or completed.
    pub events: i64,
    /// XP earned.
    pub xp: i64,
    /// Places gained (positive) or lost (negative) over the week.
    pub rank_change: i64,
}

/// What the caller's inventory holds, for the header badge.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PassInventoryCountView {
    /// Items waiting to be requested.
    pub available: i64,
    /// Items requested and not handed over yet.
    pub requested: i64,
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
    /// The caller is exempt from the Guild Pass: no XP, no rank, nothing to claim.
    pub exempt: bool,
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
    /// Highest level; `0` when the track has no last level.
    pub max_level: i32,
    /// Levels from 1 with their cumulative XP. With no last level the list stops a few levels past
    /// the furthest member and the highest reward.
    pub levels: Vec<LevelThresholdView>,
    pub ranks: Vec<GuildRankView>,
    pub rates: PassRatesView,
    pub rewards: Vec<PassRewardView>,
    pub me: PassMeView,
    /// Every member the Pass counts, best first.
    pub members: Vec<PassMemberView>,
    /// The caller's last seven days.
    pub week: PassWeekView,
    /// What the season pays when it ends, with who would get it today.
    pub season_rewards: Vec<super::season_rewards::SeasonRewardView>,
    pub inventory: PassInventoryCountView,
}

/// Body of `POST /api/progression/pass/claim`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ClaimPassRewardsRequest {
    /// Rewards to claim; omitted or empty claims every unlocked one.
    #[serde(default)]
    pub reward_ids: Vec<i64>,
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
    /// Albion item identifier such as `T8_CAPEITEM_MORGANA`, for the icon.
    #[serde(default)]
    pub item_identifier: Option<String>,
    /// How many; `1` when omitted.
    #[serde(default)]
    pub quantity: Option<i32>,
    /// Silver a `silver` reward credits to the wallet when claimed.
    #[serde(default)]
    pub silver_amount: Option<i64>,
    /// `manual` (default) or `automatic`: titles, Discord roles, regears and silver can be
    /// applied by the system on claim. Buffs and achievements are always automatic.
    #[serde(default)]
    pub delivery: Option<String>,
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
    let exempt_ids = super::exempt::exempt_user_ids(db, &settings).await?;
    let exempt = exempt_ids.contains(&user_id);
    let members = match &season {
        Some(season) => ranked_members(db, season.id, &exempt_ids).await?,
        None => Vec::new(),
    };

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
    // Ranked among the members the Pass counts; an exempt caller has no rank.
    let rank = (season.is_some() && !exempt).then(|| rank_among(&members, user_id, xp));
    let (pace_xp_per_day, pace_window_days) = match &season {
        Some(season) => pace(db, user_id, season, now).await?,
        None => (None, 0.0),
    };
    let rewards = match &season {
        Some(season) => reward_views(db, season.id, Some((user_id, level))).await?,
        None => Vec::new(),
    };
    let week = match &season {
        Some(season) if !exempt => week(db, season.id, user_id, &members, now).await?,
        _ => PassWeekView {
            events: 0,
            xp: 0,
            rank_change: 0,
        },
    };
    let season_rewards = match &season {
        Some(season) => super::season_rewards::standings(db, season.id, &members).await?,
        None => Vec::new(),
    };
    let top_level = members
        .iter()
        .map(|member| member.level)
        .chain(rewards.iter().map(|reward| reward.level))
        .chain(season_rewards.iter().filter_map(|reward| reward.min_level))
        .chain(std::iter::once(level))
        .max()
        .unwrap_or(1);
    let last_shown_level = if curve.unlimited() {
        top_level.saturating_add(TRACK_LOOKAHEAD)
    } else {
        curve.max_level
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
        exempt,
    };

    Ok(ProgressionPassView {
        days_left: season
            .as_ref()
            .map(|season| (season.ends_at - now).num_days().max(0)),
        season_progress: season.as_ref().map(|season| season_progress(season, now)),
        season: season.as_ref().map(season_view),
        max_level: if curve.unlimited() {
            0
        } else {
            curve.max_level
        },
        levels: (1..=last_shown_level)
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
        members,
        week,
        season_rewards,
        inventory: super::inventory::counts(db, user_id).await?,
    })
}

/// Members the Pass counts in a season (active, not blocked, not exempt), best first.
pub(crate) async fn ranked_members(
    db: &DatabaseConnection,
    season_id: i64,
    exempt: &HashSet<i64>,
) -> Result<Vec<PassMemberView>, AppError> {
    let accounts = ProgressionAccountEntity::find()
        .filter(ProgressionAccountColumn::SeasonId.eq(season_id))
        .order_by_desc(ProgressionAccountColumn::Xp)
        .order_by_asc(ProgressionAccountColumn::UserId)
        .all(db)
        .await?;
    let user_ids: Vec<i64> = accounts.iter().map(|row| row.user_id).collect();
    let counted: HashSet<i64> = UserEntity::find()
        .filter(backend_entities::users::Column::Id.is_in(user_ids.clone()))
        .all(db)
        .await?
        .into_iter()
        .filter(|user| user.active && user.blocked_at.is_none() && !exempt.contains(&user.id))
        .map(|user| user.id)
        .collect();
    let names = display_name::resolve_by_ids(db, &user_ids).await?;
    Ok(accounts
        .into_iter()
        .filter(|row| counted.contains(&row.user_id))
        .enumerate()
        .map(|(index, row)| PassMemberView {
            user_id: row.user_id,
            display_name: names
                .get(&row.user_id)
                .cloned()
                .unwrap_or_else(|| "Unknown".into()),
            level: row.level,
            xp: row.xp,
            rank: i64::try_from(index).unwrap_or(i64::MAX - 1) + 1,
        })
        .collect())
}

/// 1-based rank of `user_id` with `xp` among `members`: everyone with more XP, or the same XP and
/// a lower id, is ahead.
fn rank_among(members: &[PassMemberView], user_id: i64, xp: i64) -> i64 {
    let ahead = members
        .iter()
        .filter(|m| m.user_id != user_id && (m.xp > xp || (m.xp == xp && m.user_id < user_id)))
        .count();
    i64::try_from(ahead).unwrap_or(i64::MAX - 1) + 1
}

/// The caller's last seven days: events, XP and places gained.
async fn week(
    db: &DatabaseConnection,
    season_id: i64,
    user_id: i64,
    members: &[PassMemberView],
    now: DateTime<FixedOffset>,
) -> Result<PassWeekView, AppError> {
    let since = now - Duration::days(WEEK_DAYS);
    let rows = ProgressionXpLedgerEntity::find()
        .filter(ProgressionXpLedgerColumn::SeasonId.eq(season_id))
        .filter(ProgressionXpLedgerColumn::CreatedAt.gte(since))
        .all(db)
        .await?;
    let mut gained: HashMap<i64, i64> = HashMap::new();
    for row in &rows {
        *gained.entry(row.user_id).or_default() += row.applied_amount;
    }
    let events = rows
        .iter()
        .filter(|row| {
            row.user_id == user_id
                && (row.source == XpSource::EventCreate.as_str()
                    || row.source == XpSource::EventComplete.as_str())
        })
        .count();
    let Some(me) = members.iter().find(|m| m.user_id == user_id) else {
        return Ok(PassWeekView {
            events: i64::try_from(events).unwrap_or(0),
            xp: gained.get(&user_id).copied().unwrap_or(0),
            rank_change: 0,
        });
    };
    let then: Vec<PassMemberView> = members
        .iter()
        .map(|m| PassMemberView {
            xp: m.xp - gained.get(&m.user_id).copied().unwrap_or(0),
            ..m.clone()
        })
        .collect();
    let my_xp_then = me.xp - gained.get(&user_id).copied().unwrap_or(0);
    Ok(PassWeekView {
        events: i64::try_from(events).unwrap_or(0),
        xp: gained.get(&user_id).copied().unwrap_or(0),
        rank_change: rank_among(&then, user_id, my_xp_then) - me.rank,
    })
}

/// Moves the caller's unlocked rewards into their inventory: every reward of `req.reward_ids`
/// (or every unlocked one when the list is empty) that is not granted automatically and was not
/// handled yet. Silver with an amount is credited to the wallet straight away, and rewards with
/// `automatic` delivery are applied on the spot (a Discord role needs `discord`).
///
/// # Errors
///
/// `Validation` without a running season or for an exempt member; database errors otherwise.
pub async fn claim_rewards(
    db: &DatabaseConnection,
    user_id: i64,
    req: &ClaimPassRewardsRequest,
    discord: Option<super::inventory::DiscordTarget<'_>>,
) -> Result<ProgressionPassView, AppError> {
    let settings = load_settings(db).await?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let season = find_covering_season(db, now)
        .await?
        .ok_or_else(|| AppError::Validation("no season is running".into()))?;
    let user = UserEntity::find_by_id(user_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("user {user_id} not found")))?;
    if super::exempt::is_exempt(db, &settings, &user).await? {
        return Err(AppError::Validation(
            "you are exempt from the Guild Pass".into(),
        ));
    }
    let level = ProgressionAccountEntity::find()
        .filter(ProgressionAccountColumn::UserId.eq(user_id))
        .filter(ProgressionAccountColumn::SeasonId.eq(season.id))
        .one(db)
        .await?
        .map_or(1, |row| row.level);
    let wanted: HashSet<i64> = req.reward_ids.iter().copied().collect();
    let rewards: Vec<ProgressionPassRewardModel> = rewards_of(db, season.id)
        .await?
        .into_iter()
        .filter(|row| row.level <= level && !AUTOMATIC_KINDS.contains(&row.kind.as_str()))
        .filter(|row| wanted.is_empty() || wanted.contains(&row.id))
        .collect();
    let mut claimed = Vec::new();
    for reward in rewards {
        let inserted = ProgressionPassDeliveryEntity::insert(ProgressionPassDeliveryActiveModel {
            reward_id: Set(reward.id),
            user_id: Set(user_id),
            status: Set("claimed".into()),
            note: Set(Some("Claimed to the inventory".into())),
            actor_user_id: Set(Some(user_id)),
            created_at: Set(now),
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
        if inserted == 0 {
            continue;
        }
        let landed = super::inventory::grant_reward(
            db,
            user_id,
            super::inventory::RewardGrant {
                source: super::inventory::SOURCE_PASS_LEVEL,
                source_id: reward.id,
                season_id: reward.season_id,
                kind: &reward.kind,
                title: &reward.title,
                description: reward.description.as_deref(),
                item_identifier: reward.item_identifier.as_deref(),
                quantity: reward.quantity,
                silver_amount: reward.silver_amount,
                note: &format!("Guild Pass level {}", reward.level),
            },
        )
        .await?;
        if reward.delivery == super::inventory::DELIVERY_AUTOMATIC
            && let Some(item) = landed
        {
            super::inventory::apply_automatic(
                db,
                item,
                super::inventory::AutoApply {
                    discord_role_id: reward.discord_role_id.as_deref(),
                    discord,
                },
            )
            .await?;
        }
        claimed.push(reward.id);
    }
    if !claimed.is_empty() {
        let _ = AuditService::log(
            db,
            "PASS_REWARD_CLAIM",
            Some("PROGRESSION_PASS_REWARD"),
            None,
            Some(user_id),
            Some(serde_json::json!({ "reward_ids": claimed, "season_id": season.id })),
        )
        .await;
    }
    get_pass(db, user_id).await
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
        item_identifier: Set(fields.item_identifier),
        quantity: Set(fields.quantity),
        silver_amount: Set(fields.silver_amount),
        delivery: Set(fields.delivery),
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
    active.item_identifier = Set(fields.item_identifier);
    active.quantity = Set(fields.quantity);
    active.silver_amount = Set(fields.silver_amount);
    active.delivery = Set(fields.delivery);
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
    let max_level = effective_max_level(load_settings(db).await?.max_level);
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
            item_identifier: Set(row.item_identifier),
            quantity: Set(row.quantity),
            silver_amount: Set(row.silver_amount),
            delivery: Set(row.delivery),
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
    let exempt = super::exempt::exempt_user_ids(db, &load_settings(db).await?).await?;
    let user_ids: Vec<i64> = accounts.iter().map(|row| row.user_id).collect();
    let active_users: HashSet<i64> = UserEntity::find()
        .filter(backend_entities::users::Column::Id.is_in(user_ids.clone()))
        .all(db)
        .await?
        .into_iter()
        .filter(|user| user.active && user.blocked_at.is_none() && !exempt.contains(&user.id))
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
    item_identifier: Option<String>,
    quantity: i32,
    silver_amount: Option<i64>,
    delivery: String,
}

/// Trims an Albion item identifier and checks its shape (`T8_CAPEITEM_MORGANA`, `@1` suffixes).
pub(crate) fn normalize_item_identifier(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(value) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if value.len() > 80
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '@')
    {
        return Err(AppError::Validation(
            "item_identifier must be an Albion item id such as T8_CAPEITEM_MORGANA".into(),
        ));
    }
    Ok(Some(value.to_ascii_uppercase()))
}

/// Trims a Discord role id and checks it is a snowflake.
pub(crate) fn normalize_discord_role_id(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(role) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if !(17..=20).contains(&role.len()) || !role.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation(
            "discord_role_id must be a Discord snowflake".into(),
        ));
    }
    Ok(Some(role.to_owned()))
}

/// Checks a quantity (`1` when omitted) and a silver amount.
pub(crate) fn validate_amounts(
    quantity: Option<i32>,
    silver_amount: Option<i64>,
) -> Result<(i32, Option<i64>), AppError> {
    let quantity = quantity.unwrap_or(1);
    if !(1..=MAX_QUANTITY).contains(&quantity) {
        return Err(AppError::Validation(format!(
            "quantity must be between 1 and {MAX_QUANTITY}"
        )));
    }
    if silver_amount.is_some_and(|amount| amount <= 0) {
        return Err(AppError::Validation(
            "silver_amount must be greater than 0".into(),
        ));
    }
    Ok((quantity, silver_amount))
}

async fn validate_reward(
    db: &DatabaseConnection,
    req: &UpsertPassRewardRequest,
) -> Result<RewardFields, AppError> {
    let max_level = effective_max_level(load_settings(db).await?.max_level);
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
    let discord_role_id = normalize_discord_role_id(req.discord_role_id.as_deref())?;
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
    let item_identifier = normalize_item_identifier(req.item_identifier.as_deref())?;
    let (quantity, silver_amount) = validate_amounts(req.quantity, req.silver_amount)?;
    let delivery = if AUTOMATIC_KINDS.contains(&kind.as_str()) {
        super::inventory::DELIVERY_AUTOMATIC.to_owned()
    } else {
        super::inventory::validate_delivery(
            req.delivery.as_deref(),
            &kind,
            discord_role_id.as_deref(),
        )?
    };
    Ok(RewardFields {
        delivery,
        level: req.level,
        title: title.to_owned(),
        description,
        silver_amount: if kind == "silver" {
            silver_amount
        } else {
            None
        },
        kind,
        discord_role_id,
        buff_definition_id,
        buff_duration_days,
        achievement_definition_id,
        item_identifier,
        quantity,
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
        item_identifier: row.item_identifier.clone(),
        quantity: row.quantity,
        silver_amount: row.silver_amount,
        automatic: AUTOMATIC_KINDS.contains(&row.kind.as_str()),
        delivery: row.delivery.clone(),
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
            item_identifier: None,
            quantity: None,
            silver_amount: None,
            delivery: None,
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

    fn item_reward(level: i32, title: &str, item: &str) -> UpsertPassRewardRequest {
        UpsertPassRewardRequest {
            item_identifier: Some(item.into()),
            ..reward(level, title, "item")
        }
    }

    fn silver_reward(level: i32, amount: i64) -> UpsertPassRewardRequest {
        UpsertPassRewardRequest {
            silver_amount: Some(amount),
            ..reward(level, "Silver", "silver")
        }
    }

    async fn settings(
        db: &DatabaseConnection,
        req: crate::models::UpdateProgressionSettingsRequest,
    ) -> crate::models::ProgressionSettingsView {
        crate::service::ProgressionService::new()
            .update_settings(db, 1, &req)
            .await
            .expect("settings")
    }

    #[tokio::test]
    async fn claiming_moves_rewards_to_the_inventory_and_credits_silver_once() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db).await;
        set_level(&db, member, season, 6).await;
        let cape = create_reward(
            &db,
            officer,
            season,
            &item_reward(5, "Morgana cape", "t8_capeitem_morgana"),
        )
        .await
        .unwrap();
        assert_eq!(cape.item_identifier.as_deref(), Some("T8_CAPEITEM_MORGANA"));
        create_reward(&db, officer, season, &silver_reward(4, 250_000))
            .await
            .unwrap();
        create_reward(&db, officer, season, &item_reward(8, "Later", "T8_BAG"))
            .await
            .unwrap();

        let pass = claim_rewards(&db, member, &ClaimPassRewardsRequest::default(), None)
            .await
            .unwrap();
        let states: Vec<_> = pass
            .rewards
            .iter()
            .map(|r| (r.level, r.state.clone().unwrap()))
            .collect();
        assert_eq!(
            states,
            vec![
                (4, "claimed".to_owned()),
                (5, "claimed".to_owned()),
                (8, "locked".to_owned())
            ]
        );
        assert_eq!(pass.inventory.available, 1, "the silver went to the wallet");
        assert!(delivery_queue(&db, Some(season)).await.unwrap().is_empty());

        // A second claim adds nothing.
        claim_rewards(&db, member, &ClaimPassRewardsRequest::default(), None)
            .await
            .unwrap();
        let items = super::super::inventory::mine(&db, member)
            .await
            .unwrap()
            .items;
        assert_eq!(items.len(), 2);
        let silver = items.iter().find(|i| i.kind == "silver").unwrap();
        assert_eq!(silver.status, "delivered");
        let credited = backend_entities::bank::Entity::find()
            .filter(backend_entities::bank::Column::ToUserId.eq(member))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credited.len(), 1);
        assert_eq!(credited[0].amount, Decimal::from(250_000));

        let item = items.iter().find(|i| i.kind == "item").unwrap();
        let requested = super::super::inventory::request(&db, member, item.id)
            .await
            .unwrap();
        assert_eq!(requested.status, "requested");
        assert!(
            super::super::inventory::request(&db, officer, item.id)
                .await
                .is_err(),
            "only the owner can request"
        );
        let delivered = super::super::inventory::update(
            &db,
            officer,
            item.id,
            &super::super::inventory::UpdateInventoryItemRequest {
                status: Some("delivered".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(delivered.delivered_by_name.as_deref(), Some("officer"));
    }

    #[tokio::test]
    async fn exempt_members_earn_nothing_and_are_not_ranked() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let season = insert_season(&db).await;
        let ranked = insert_user(&db, "ranked").await;
        let staff = insert_user(&db, "staff").await;
        let by_role = insert_user(&db, "byrole").await;
        set_level(&db, ranked, season, 3).await;
        set_level(&db, staff, season, 9).await;
        set_level(&db, by_role, season, 7).await;
        let officer_role = backend_entities::auth::role::ActiveModel {
            id: Set("council".into()),
            name: Set("Council".into()),
            priority: Set(80),
            discord_role_id: Set(Some("900000000000000001".into())),
            is_default: Set(false),
            is_staff: Set(false),
            grants_staff: Set(true),
        }
        .insert(&db)
        .await
        .unwrap();
        let mut row: backend_entities::users::ActiveModel = UserEntity::find_by_id(by_role)
            .one(&db)
            .await
            .unwrap()
            .unwrap()
            .into();
        // Held through Discord only: the highest role stays "User".
        row.discord_role_ids = Set(r#"["900000000000000001"]"#.into());
        row.update(&db).await.unwrap();

        let view = settings(
            &db,
            crate::models::UpdateProgressionSettingsRequest {
                pass_exempt_user_ids: Some(vec![staff]),
                pass_exempt_role_ids: Some(vec![officer_role.id.clone()]),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(view.pass_exempt_role_ids, vec!["council".to_string()]);
        assert_eq!(
            view.pass_exempt_users
                .iter()
                .map(|user| user.user_id)
                .collect::<Vec<_>>(),
            vec![staff]
        );
        // The picker lists every role, so officers can pick ones nobody holds yet.
        assert!(
            view.pass_role_options
                .iter()
                .any(|option| option.role_id == "council" && option.name == "Council")
        );

        let pass = get_pass(&db, ranked).await.unwrap();
        let ids: Vec<i64> = pass.members.iter().map(|m| m.user_id).collect();
        assert_eq!(ids, vec![ranked]);
        assert_eq!(pass.me.rank, Some(1));
        let staff_pass = get_pass(&db, staff).await.unwrap();
        assert!(staff_pass.me.exempt);
        assert_eq!(staff_pass.me.rank, None);
        assert!(get_pass(&db, by_role).await.unwrap().me.exempt);

        let outcome = crate::service::ProgressionService::new()
            .award(
                &db,
                crate::models::AwardSpec {
                    user_id: staff,
                    source: XpSource::Vod,
                    base_amount: Some(50),
                    idempotency_key: "vod:test".into(),
                    actor_user_id: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(outcome, crate::models::AwardOutcome::Ineligible);

        let board = crate::service::ProgressionService::new()
            .leaderboard(
                &db,
                Some(season),
                &backend_core::pagination::PaginationParams {
                    page: None,
                    limit: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(board.total_items, 1);
        assert!(
            claim_rewards(&db, staff, &ClaimPassRewardsRequest::default(), None)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn season_rewards_are_granted_once_after_the_season_ends() {
        use super::super::season_rewards::{self, UpsertSeasonRewardRequest};
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let first = insert_user(&db, "first").await;
        let second = insert_user(&db, "second").await;
        let season = insert_season(&db).await;
        set_level(&db, first, season, 9).await;
        set_level(&db, second, season, 4).await;
        let base = UpsertSeasonRewardRequest {
            rank_from: None,
            rank_to: None,
            min_level: None,
            title: "Armored horse".into(),
            description: None,
            kind: "item".into(),
            item_identifier: Some("T8_MOUNT_ARMORED_HORSE".into()),
            quantity: None,
            silver_amount: None,
            buff_definition_id: None,
            buff_duration_days: None,
            discord_role_id: None,
            delivery: None,
        };
        season_rewards::create(
            &db,
            officer,
            season,
            &UpsertSeasonRewardRequest {
                rank_from: Some(1),
                rank_to: Some(1),
                ..base.clone()
            },
        )
        .await
        .unwrap();
        let rewards = season_rewards::create(
            &db,
            officer,
            season,
            &UpsertSeasonRewardRequest {
                min_level: Some(3),
                title: "Silver".into(),
                kind: "silver".into(),
                item_identifier: None,
                silver_amount: Some(500_000),
                ..base.clone()
            },
        )
        .await
        .unwrap();
        assert_eq!(rewards[0].holders[0].user_id, first);
        assert_eq!(rewards[1].holder_count, 2);
        assert!(
            season_rewards::create(&db, officer, season, &base)
                .await
                .is_err(),
            "a reward needs a rank range or a level"
        );

        assert!(
            season_rewards::grant(&db, officer, season, None)
                .await
                .is_err()
        );
        let mut row: backend_entities::progression::ProgressionSeasonActiveModel =
            ProgressionSeasonEntity::find_by_id(season)
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .into();
        row.ends_at = Set((Utc::now() - Duration::hours(1)).into());
        row.update(&db).await.unwrap();

        let result = season_rewards::grant(&db, officer, season, None)
            .await
            .unwrap();
        assert_eq!(result.granted, 3);
        let again = season_rewards::grant(&db, officer, season, None)
            .await
            .unwrap();
        assert_eq!(again.granted, 0);
        assert_eq!(again.already_granted, 3);
        let mine = super::super::inventory::mine(&db, first)
            .await
            .unwrap()
            .items;
        assert_eq!(mine.len(), 2);
    }

    fn automatic(mut request: UpsertPassRewardRequest) -> UpsertPassRewardRequest {
        request.delivery = Some("automatic".into());
        request
    }

    #[tokio::test]
    async fn automatic_rewards_are_applied_on_claim() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db).await;
        set_level(&db, member, season, 6).await;
        let title = create_reward(&db, officer, season, &automatic(reward(2, "Champion", "title")))
            .await
            .unwrap();
        assert_eq!(title.delivery, "automatic");
        let mut regear = automatic(reward(3, "Two regears", "regear"));
        regear.quantity = Some(2);
        create_reward(&db, officer, season, &regear).await.unwrap();
        let mut role = automatic(reward(4, "Veteran role", "discord_role"));
        role.discord_role_id = Some("123456789012345678".into());
        create_reward(&db, officer, season, &role).await.unwrap();
        create_reward(&db, officer, season, &reward(5, "Hand-made", "title"))
            .await
            .unwrap();

        claim_rewards(&db, member, &ClaimPassRewardsRequest::default(), None)
            .await
            .unwrap();
        let items = super::super::inventory::mine(&db, member)
            .await
            .unwrap()
            .items;
        let status = |title: &str| {
            items
                .iter()
                .find(|item| item.title == title)
                .map(|item| item.status.clone())
                .unwrap()
        };
        assert_eq!(status("Champion"), "delivered");
        assert_eq!(status("Two regears"), "delivered");
        assert_eq!(
            status("Veteran role"),
            "available",
            "without Discord access the role waits for an officer"
        );
        assert_eq!(status("Hand-made"), "available", "manual stays manual");
        let balance = backend_entities::regear::RegearRequestBalanceEntity::find()
            .filter(backend_entities::regear::RegearRequestBalanceColumn::UserId.eq(member))
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(balance.bonus_balance, 2);
    }

    #[tokio::test]
    async fn only_kinds_the_system_can_apply_may_be_automatic() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let season = insert_season(&db).await;
        let result = create_reward(
            &db,
            officer,
            season,
            &automatic(item_reward(2, "Cape", "T8_CAPEITEM_MORGANA")),
        )
        .await;
        assert!(matches!(result, Err(AppError::Validation(_))));
        let result = create_reward(
            &db,
            officer,
            season,
            &automatic(reward(2, "Role", "discord_role")),
        )
        .await;
        assert!(
            matches!(result, Err(AppError::Validation(_))),
            "an automatic role needs the role id"
        );
        let mut bad = reward(2, "Title", "title");
        bad.delivery = Some("sometimes".into());
        assert!(create_reward(&db, officer, season, &bad).await.is_err());
        let plain = create_reward(&db, officer, season, &reward(2, "Title", "title"))
            .await
            .unwrap();
        assert_eq!(plain.delivery, "manual");
    }

    #[tokio::test]
    async fn resetting_a_season_wipes_what_members_earned_and_restarts_it() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db).await;
        let now = Utc::now();
        let other = ProgressionSeasonActiveModel {
            name: Set("Past".into()),
            starts_at: Set((now - Duration::days(90)).into()),
            ends_at: Set((now - Duration::days(30)).into()),
            is_active: Set(false),
            updated_at: Set(now.into()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap()
        .id;
        set_level(&db, member, season, 6).await;
        set_level(&db, member, other, 3).await;
        create_reward(&db, officer, season, &reward(2, "Champion", "title"))
            .await
            .unwrap();
        create_reward(&db, officer, season, &silver_reward(3, 1_000))
            .await
            .unwrap();
        claim_rewards(&db, member, &ClaimPassRewardsRequest::default(), None)
            .await
            .unwrap();
        crate::service::ProgressionService::new()
            .award_in_season(
                &db,
                crate::models::AwardSpec {
                    user_id: member,
                    source: XpSource::Vod,
                    base_amount: Some(40),
                    idempotency_key: "reset-test".into(),
                    actor_user_id: None,
                },
                season,
            )
            .await
            .unwrap();

        let view = super::super::season_reset::reset_season(&db, officer, season)
            .await
            .unwrap();
        assert!(view.restarted);
        assert_eq!(view.accounts, 1);
        assert_eq!(view.deliveries, 2);
        assert_eq!(view.inventory_items, 2);
        assert!(view.xp_entries >= 1);

        let pass = get_pass(&db, member).await.unwrap();
        assert_eq!(pass.me.level, 1);
        assert!(
            pass.rewards
                .iter()
                .all(|r| r.state.as_deref() == Some("unlocked") || r.level > 1),
            "claims are gone"
        );
        assert_eq!(pass.rewards.len(), 2, "the configured rewards stay");
        assert!(
            super::super::inventory::mine(&db, member)
                .await
                .unwrap()
                .items
                .is_empty()
        );
        let kept = ProgressionAccountEntity::find()
            .filter(ProgressionAccountColumn::UserId.eq(member))
            .filter(ProgressionAccountColumn::SeasonId.eq(other))
            .one(&db)
            .await
            .unwrap();
        assert!(kept.is_some(), "other seasons are untouched");
        let restarted = ProgressionSeasonEntity::find_by_id(season)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert!(restarted.starts_at > (Utc::now() - Duration::minutes(1)));
        let credited = backend_entities::bank::Entity::find()
            .filter(backend_entities::bank::Column::ToUserId.eq(member))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credited.len(), 1, "silver already paid stays in the wallet");
    }

    #[tokio::test]
    async fn a_track_with_no_last_level_shows_levels_past_the_furthest_member() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db).await;
        set_level(&db, member, season, 60).await;
        settings(
            &db,
            crate::models::UpdateProgressionSettingsRequest {
                max_level: Some(0),
                ..Default::default()
            },
        )
        .await;
        let pass = get_pass(&db, member).await.unwrap();
        assert_eq!(pass.max_level, 0);
        assert_eq!(pass.levels.len(), 70);
        assert!(
            pass.me.xp_to_next > 0,
            "no cap: there is always a next level"
        );
    }
}
