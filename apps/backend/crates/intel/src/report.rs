//! The guild report: one aggregate behind every Intel dashboard tab.
//!
//! # Shape of the computation
//!
//! Everything is derived from a **single bulk load**: one query per table,
//! range-filtered, then folded in memory. There is deliberately no `find_by_id`
//! inside any loop — the report spans a dozen tables and an N+1 here would turn
//! an officer's dashboard into a minute-long query storm.
//!
//! # What the data can and cannot tell us
//!
//! Two limits are surfaced rather than smoothed over, because a number that
//! quietly means something narrower than it appears is worse than no number:
//!
//! - **Attribution.** A battle only maps to one of our comps through an event.
//!   Battles picked up by the background sync and never linked contribute to
//!   performance totals but not to per-comp records, so both counts are
//!   reported.
//! - **Character linking.** Snapshot-derived per-member figures join on Albion
//!   character *name*, resolved through `albion_links`. Members who never
//!   linked are invisible to those columns, so they are listed explicitly.
//!
//! The reference implementation also had a per-map breakdown. `AlbionBB` does not
//! carry a map or zone for a battle anywhere in this pipeline, so that view is
//! replaced by an hour-of-day histogram, which the data does support.

use std::collections::{HashMap, HashSet};

use rust_decimal::prelude::ToPrimitive;
use sea_orm::prelude::{DateTimeWithTimeZone, Decimal};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::matchups::{MatchupRow, best_counter, matchups};
use crate::similarity::ROLE_KEYS;
use backend_battles::battles::models::{BattleGuildSummary, BattleKillEvent};
use backend_battles::battles::roles::{RoleClassifier, normalize_item_id, weapons_by_player};
use backend_core::albion_common::BattleLinkingContext;
use backend_core::errors::AppError;
use backend_core::ratios::{kill_death_ratio, ratio_percent};
use backend_entities::albion::albion_link;
use backend_entities::bank as transaction;
use backend_entities::battles as snapshot;
use backend_entities::battles::{BattleLossEstimate, BattlePlayer};
use backend_entities::comps::{build, comp, comp_build};
use backend_entities::events::{event, event_battle, event_participation, fight, fight_battle};
use backend_entities::fight_analytics::fight_stat;
use backend_entities::intel::{scouted_comp, scouted_comp_battle};
use backend_entities::regear;
use backend_entities::siphoned;
use backend_entities::splits::{split, split_participant};
use backend_entities::users as user;

/// Default window when the caller does not supply one.
const DEFAULT_WINDOW_DAYS: i64 = 30;
/// Entries kept in the activity timeline.
const TIMELINE_LIMIT: usize = 20;
/// Fights kept in a single player's report.
const PLAYER_RECENT_FIGHTS_LIMIT: usize = 15;
/// Weapons kept in each meta distribution.
const META_LIMIT: usize = 12;
/// A win is worth this much in the fight score, a loss the same against.
const FIGHT_SCORE_OUTCOME: i64 = 8;
/// Kill fame per point contributed to the fight score.
const FIGHT_SCORE_FAME_UNIT: i64 = 200_000;

/// Inclusive time window the report covers.
#[derive(Debug, Clone, Copy)]
pub struct DateRange {
    pub from: DateTimeWithTimeZone,
    pub to: DateTimeWithTimeZone,
}

impl DateRange {
    /// Parses RFC 3339 bounds, defaulting to the last 30 days.
    pub fn resolve(from: Option<&str>, to: Option<&str>) -> Result<Self, AppError> {
        let to = match to {
            Some(raw) => parse_ts(raw, "to")?,
            None => chrono::Utc::now().into(),
        };
        let from = match from {
            Some(raw) => parse_ts(raw, "from")?,
            None => to - chrono::Duration::days(DEFAULT_WINDOW_DAYS),
        };
        if from > to {
            return Err(AppError::Validation(
                "`from` must not be after `to`".to_string(),
            ));
        }
        Ok(Self { from, to })
    }
}

fn parse_ts(raw: &str, field: &str) -> Result<DateTimeWithTimeZone, AppError> {
    raw.parse()
        .map_err(|_| AppError::Validation(format!("`{field}` must be an RFC 3339 timestamp")))
}

/// Query parameters for the report endpoints.
#[derive(Debug, Clone, Deserialize, IntoParams)]
pub struct ReportParams {
    /// Window start, RFC 3339. Defaults to 30 days before `to`.
    pub from: Option<String>,
    /// Window end, RFC 3339. Defaults to now.
    pub to: Option<String>,
    /// Aggregation bucket size: "day" or "week" (default: "week").
    pub granularity: Option<String>,
}

/// Headline combat performance.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct ReportOverview {
    pub fights: i64,
    pub wins: i64,
    pub losses: i64,
    pub win_rate: f64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_death_ratio: f64,
    pub kill_fame: i64,
    pub silver_lost: i64,
    pub avg_item_power: f64,
    pub enemy_avg_item_power: f64,
    /// Our average item power minus theirs; negative means we field lighter.
    pub item_power_delta: f64,
    /// Consecutive wins counting back from the most recent fight.
    pub win_streak: i64,
    pub best_fight: Option<FightSummary>,
    pub worst_fight: Option<FightSummary>,
    /// Fights that could be attributed to one of our comps via an event.
    pub attributed_fights: i64,
}

/// One battle, scored so the best and worst can be surfaced.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FightSummary {
    pub battle_id: i64,
    pub started_at: String,
    pub is_win: bool,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    pub opponent: Option<String>,
    /// `(kills - deaths) ± 8 for the outcome + 1 per 200k kill fame`.
    pub score: i64,
}

/// Roster, attendance and role coverage.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct ReportOperations {
    pub roster: i64,
    pub officers: i64,
    /// Members with no linked Albion character.
    pub unlinked: i64,
    pub events_total: i64,
    pub events_live: i64,
    pub events_scheduled: i64,
    pub events_finished: i64,
    pub call_to_arms: i64,
    pub cta_rate: f64,
    /// Total signups across events in range.
    pub attendance: i64,
    /// Total seats those events called for.
    pub slots: i64,
    pub fill_rate: f64,
    /// Seats each role was asked for, from comp build quantities.
    pub role_need: HashMap<String, i64>,
    /// Seats each role was actually filled with, from signups.
    pub role_fill: HashMap<String, i64>,
    /// Members with no signups in the window.
    pub inactive_members: Vec<String>,
    /// Weekly regear request-pool cap currently configured.
    pub regear_weekly_cap: i64,
    /// Bonus (giveaway-earned) regear request-pool cap currently configured.
    pub regear_bonus_cap: i64,
}

/// Silver in and out.
///
/// Regear and split figures are **breakdowns of** `outflow_total`, not addends
/// to it. See [`compute_economy`] for why that distinction matters.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct ReportEconomy {
    pub loot_in: i64,
    pub outflow_total: i64,
    pub outflow_splits: i64,
    pub outflow_regear: i64,
    pub outflow_other: i64,
    pub net: i64,
    pub bank_pending: i64,
    pub bank_requested: i64,
    pub bank_withdrawn: i64,
    pub bank_donated: i64,
    /// Unclaimed member credits an officer expired to the Guild Bank (status `expired`).
    pub bank_expired: i64,
    pub regear_open: i64,
    pub regear_paid: i64,
    pub regear_approved_total: i64,
    pub regear_approved_count: i64,
    pub regear_pending_count: i64,
    pub split_pending: i64,
    pub split_completed: i64,
    pub split_completed_count: i64,
    pub split_pending_count: i64,
    /// Gross market value (`estimated_market_value`) across completed splits in window.
    pub split_gross_loot: i64,
    /// Silver bags (`bags_value`) across completed splits in window.
    pub split_bags_total: i64,
    /// Repair expenses (`repair_value`) across completed splits in window.
    pub split_repair_total: i64,
    /// Guild tax retained across completed splits in window.
    pub split_tax_total: i64,
    /// Net silver distributed to participants after repairs and guild tax.
    pub split_net_distributed: i64,
    /// Effective guild tax rate across completed splits in window (`0.0..=100.0`).
    pub split_avg_fee_pct: f64,
    /// Repair expenses across pending/awaiting splits in window.
    pub split_pending_repair_total: i64,
    /// Expected guild tax across pending/awaiting splits in window.
    pub split_pending_tax_total: i64,
    /// Guild treasury net balance from splits and regears (`split_tax_total + bank_donated + bank_expired - regear_paid - outflow_other`).
    pub guild_treasury_net: i64,
    pub siphoned_net: i64,
    pub fame_per_player: i64,
    /// Kill fame earned per million silver lost.
    pub fame_per_million_lost: i64,
}

/// One member's contribution over the window.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MemberRow {
    pub user_id: i64,
    pub username: String,
    pub albion_name: Option<String>,
    pub role: String,
    pub is_officer: bool,
    pub linked: bool,
    pub events_signed: i64,
    pub fill_rate: f64,
    pub fights: i64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_death_ratio: f64,
    pub kill_fame: i64,
    pub death_fame: i64,
    pub silver_lost: i64,
    pub regears_claimed: i64,
    /// Approved regears inside the rolling cap window, using the same
    /// definition the enforcement path applies.
    pub regears_used_this_month: i64,
    pub regear_silver: i64,
    pub split_earnings: i64,
    pub bank_pending: i64,
    pub siphoned: i64,
}

/// One of our comps and how it has performed.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CompRow {
    pub comp_id: i64,
    pub name: String,
    pub seats: i64,
    pub events: i64,
    pub fights: i64,
    pub wins: i64,
    pub losses: i64,
    pub win_rate: f64,
    pub kills: i64,
    pub deaths: i64,
    pub fill_rate: f64,
}

/// One scouted opponent and our record against them.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct EnemyRow {
    pub scouted_comp_id: i64,
    pub name: String,
    pub opponent_guild_name: String,
    pub category: String,
    pub player_count: i64,
    pub wins: i64,
    pub losses: i64,
    pub threat_score: i64,
    pub last_seen: String,
    /// Our best-performing comp against them, when we have fought them.
    pub counter_comp_name: Option<String>,
}

/// One weapon's share of a force.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct WeaponShare {
    pub weapon: String,
    pub count: i64,
}

/// Activity in one UTC hour.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct HourBucket {
    pub hour: u32,
    pub fights: i64,
    pub wins: i64,
    pub losses: i64,
}

/// One calendar week's activity, Monday-anchored in UTC.
///
/// Every metric on the guild report is a total over the window; a total says
/// nothing about direction. Trends exist so "62% win rate" can be read
/// alongside "up from 48% three weeks ago" instead of standing alone.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TrendBucket {
    /// Monday 00:00 UTC of this week, RFC 3339.
    pub week_start: String,
    pub fights: i64,
    pub wins: i64,
    pub losses: i64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    pub silver_lost: i64,
    /// Events scheduled with a date inside this week.
    pub events: i64,
    /// Sign-ups across those events.
    pub attendance: i64,
    /// Silver from splits completed this week.
    pub loot_in: i64,
    /// Gross market loot from splits completed in this bucket.
    pub gross_loot: i64,
    /// Silver bags from splits completed in this bucket.
    pub bags_in: i64,
    /// Repair expenses deducted from splits completed in this bucket.
    pub repair_cost: i64,
    /// Guild tax retained from splits completed in this bucket.
    pub tax_in: i64,
    /// Net silver distributed to participants from splits completed in this bucket.
    pub net_distributed: i64,
    /// Silver withdrawn from the bank this week.
    pub outflow: i64,
    /// Regear credits actually withdrawn from the bank this week.
    pub regear_paid: i64,
}

/// One entry in the unified activity feed.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TimelineEntry {
    pub at: String,
    /// `battle`, `event` or `scout`.
    pub kind: String,
    pub title: String,
    pub detail: String,
}

/// Members ranked on a single measure.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct LeaderboardEntry {
    pub user_id: i64,
    pub username: String,
    pub value: i64,
}

/// Every leaderboard, recomputed from real activity.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct ReportLeaderboards {
    pub attendance: Vec<LeaderboardEntry>,
    pub kills: Vec<LeaderboardEntry>,
    pub deaths: Vec<LeaderboardEntry>,
    pub kill_fame: Vec<LeaderboardEntry>,
    pub death_fame: Vec<LeaderboardEntry>,
    pub silver_lost: Vec<LeaderboardEntry>,
    pub split_earnings: Vec<LeaderboardEntry>,
    pub regear_silver: Vec<LeaderboardEntry>,
    pub siphoned: Vec<LeaderboardEntry>,
}

/// Caveats that explain gaps in the numbers above.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct ReportDataQuality {
    pub total_battles: i64,
    pub attributed_battles: i64,
    /// Albion characters seen in battle that map to no linked member.
    pub unlinked_players: Vec<String>,
}

/// One member's activity in a single week, the per-player counterpart to
/// [`TrendBucket`].
///
/// Unlike the guild-wide bucket this carries `win_rate` directly rather than
/// leaving the caller to divide `wins` by `wins + losses`: a single player's
/// week is thin enough (often 0-3 fights) that "no fights" and "0% win rate"
/// need to stay visibly different, which a client-side division would blur.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PlayerTrendBucket {
    /// Monday 00:00 UTC of this week, RFC 3339.
    pub week_start: String,
    pub fights: i64,
    pub wins: i64,
    pub losses: i64,
    pub win_rate: f64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    pub silver_lost: i64,
}

/// One member's combat record, isolated from the guild report.
///
/// `member` carries every total the guild report's roster table already
/// shows for this user (fights, silver, splits, siphoned, fill rate); `weekly`
/// and `recent_fights` are the two things a single roster row cannot show —
/// how those totals built up over the window, and the individual fights
/// behind them.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PlayerReport {
    pub user_id: i64,
    pub username: String,
    pub albion_name: Option<String>,
    pub role: String,
    pub is_officer: bool,
    pub linked: bool,
    pub from: String,
    pub to: String,
    pub member: MemberRow,
    /// One entry per week in the window, oldest first, zero-filled gaps
    /// included — same convention as [`GuildReport::trends`].
    pub weekly: Vec<PlayerTrendBucket>,
    /// This member's fights, newest first, capped at
    /// [`PLAYER_RECENT_FIGHTS_LIMIT`].
    pub recent_fights: Vec<FightSummary>,
    /// Consecutive wins counting back from the most recent fight.
    pub win_streak: i64,
}

/// The whole aggregate.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct GuildReport {
    pub from: String,
    pub to: String,
    pub overview: ReportOverview,
    pub operations: ReportOperations,
    pub economy: ReportEconomy,
    pub members: Vec<MemberRow>,
    pub comps: Vec<CompRow>,
    pub enemies: Vec<EnemyRow>,
    /// Weapon distribution of our own players, from the kill feed.
    pub our_meta: Vec<WeaponShare>,
    /// Weapon distribution across every scouted enemy composition.
    pub enemy_meta: Vec<WeaponShare>,
    pub hours: Vec<HourBucket>,
    /// One entry per calendar week in the window, oldest first, including
    /// weeks with no activity — a trend needs an unbroken axis, not just
    /// the weeks that happened to have something in them.
    pub trends: Vec<TrendBucket>,
    pub timeline: Vec<TimelineEntry>,
    pub leaderboards: ReportLeaderboards,
    pub data_quality: ReportDataQuality,
}

/// Everything the report needs, loaded once.
struct RawData {
    snapshots: Vec<snapshot::Model>,
    events: Vec<event::Model>,
    event_battles: Vec<event_battle::Model>,
    /// Canonical Fights belonging to `events` above (via `fights.event_id`).
    /// One row per distinct engagement, regardless of how many
    /// `event_battles`/segment rows it spans — see `compute_comps`.
    fights: Vec<fight::Model>,
    /// Analytics rollups for `fights` above, keyed by `fight_id` (unique).
    /// A Fight never (re)computed by `fight_analytics` has no row here.
    fight_stats: Vec<fight_stat::Model>,
    participations: Vec<event_participation::Model>,
    transactions: Vec<transaction::Model>,
    regears: Vec<regear::regear_death::Model>,
    splits: Vec<split::Model>,
    split_participants: Vec<split_participant::Model>,
    siphoned: Vec<siphoned::Model>,
    users: Vec<user::Model>,
    links: Vec<albion_link::Model>,
    comps: Vec<comp::Model>,
    comp_builds: Vec<comp_build::Model>,
    builds: Vec<build::Model>,
    /// Approved regears inside the rolling cap window, regardless of the
    /// report's own range — the cap is measured on its own clock.
    monthly_approvals: Vec<regear::regear_death::Model>,
    regear_settings: Option<regear::regear_setting::Model>,
    scouts: Vec<scouted_comp::Model>,
    scout_links: Vec<scouted_comp_battle::Model>,
}

/// Builds the full guild report for a window.
///
/// Takes no market-data client: every silver figure already lives in the
/// database, so the report can never fail because an upstream API is down.
pub async fn build_guild_report(
    db: &DatabaseConnection,
    guild_ctx: &BattleLinkingContext,
    range: DateRange,
    granularity: &str,
) -> Result<GuildReport, AppError> {
    let raw = load(db, range).await?;
    let classifier = RoleClassifier::load(db).await?;
    let matchup_rows = matchups(db, &[]).await?.rows;

    // One decoded view of each snapshot, reused by every tab below.
    let fights = decode_fights(&raw.snapshots, guild_ctx)?;
    let name_to_user = link_names_to_users(&raw);

    let attributed: HashSet<i64> = raw
        .event_battles
        .iter()
        .filter_map(|row| row.albionbb_battle_id.parse::<i64>().ok())
        .collect();

    let overview = compute_overview(&fights, &attributed);
    let operations = compute_operations(&raw, &range);
    let economy = compute_economy(&raw, &overview, &fights);
    let members = compute_members(&raw, &fights, &name_to_user);
    let comps = compute_comps(&raw, &matchup_rows);
    let enemies = compute_enemies(&raw, &matchup_rows);
    let (our_meta, enemy_meta) = compute_meta(&raw, &fights, &classifier);
    let hours = compute_hours(&fights);
    let trends = compute_trends(&raw, &fights, &range, granularity);
    let timeline = compute_timeline(&raw, &fights);
    let leaderboards = compute_leaderboards(&members);
    let data_quality = ReportDataQuality {
        total_battles: fights.len() as i64,
        attributed_battles: overview.attributed_fights,
        unlinked_players: unresolved_players(&fights, &name_to_user),
    };

    Ok(GuildReport {
        from: range.from.to_rfc3339(),
        to: range.to.to_rfc3339(),
        overview,
        operations,
        economy,
        members,
        comps,
        enemies,
        our_meta,
        enemy_meta,
        hours,
        trends,
        timeline,
        leaderboards,
        data_quality,
    })
}

/// Builds one member's report for a window — the roster row from
/// [`build_guild_report`] plus what a single row cannot show.
///
/// Runs its own bulk load rather than reading from [`ReportCache`], since the
/// cache only ever holds the folded [`GuildReport`], not the intermediate
/// `fights` this needs for the weekly breakdown. The cost is the same as one
/// guild report computation — nothing here is per-user in complexity, it
/// just discards every other member's rows at the end instead of keeping
/// them.
///
/// Returns `Ok(None)` when `user_id` does not exist, so the router can 404
/// instead of returning an empty-looking report.
///
/// [`ReportCache`]: crate::cache::ReportCache
pub async fn build_player_report(
    db: &DatabaseConnection,
    guild_ctx: &BattleLinkingContext,
    user_id: i64,
    range: DateRange,
) -> Result<Option<PlayerReport>, AppError> {
    let raw = load(db, range).await?;
    let Some(user_row) = raw.users.iter().find(|u| u.id == user_id) else {
        return Ok(None);
    };

    let fights = decode_fights(&raw.snapshots, guild_ctx)?;
    let name_to_user = link_names_to_users(&raw);
    let members = compute_members(&raw, &fights, &name_to_user);
    let Some(member) = members.into_iter().find(|m| m.user_id == user_id) else {
        return Ok(None);
    };

    let own_fights: Vec<&Fight> = fights
        .iter()
        .filter(|fight| {
            fight
                .our_players
                .iter()
                .any(|p| name_to_user.get(&p.name.to_ascii_lowercase()).copied() == Some(user_id))
        })
        .collect();

    let weekly = compute_member_trend(&fights, &name_to_user, user_id, &range);

    let mut recent_fights: Vec<FightSummary> = own_fights.iter().map(|f| f.summary()).collect();
    recent_fights.truncate(PLAYER_RECENT_FIGHTS_LIMIT);
    let win_streak = recent_fights
        .iter()
        .take_while(|f| f.is_win)
        .count()
        .try_into()
        .unwrap_or(0);

    Ok(Some(PlayerReport {
        user_id: user_row.id,
        username: user_row.username.clone(),
        albion_name: member.albion_name.clone(),
        role: user_row.role.clone(),
        is_officer: member.is_officer,
        linked: member.linked,
        from: range.from.to_rfc3339(),
        to: range.to.to_rfc3339(),
        member,
        weekly,
        recent_fights,
        win_streak,
    }))
}

/// One query per table, all range-filtered. No N+1 anywhere downstream.
async fn load(db: &DatabaseConnection, range: DateRange) -> Result<RawData, AppError> {
    let events = event::Entity::find()
        .filter(event::Column::EventDateUtc.between(range.from, range.to))
        .all(db)
        .await?;
    let event_ids: Vec<i64> = events.iter().map(|row| row.id).collect();

    let participations = if event_ids.is_empty() {
        Vec::new()
    } else {
        event_participation::Entity::find()
            .filter(event_participation::Column::EventId.is_in(event_ids.clone()))
            .all(db)
            .await?
    };

    // Canonical Fights are scoped to the same events as `participations`
    // above, not by their own timestamp column — an event already falls
    // inside `range` by its own date, and every Fight of that event belongs
    // with it regardless of exactly when its segments started.
    let fights = if event_ids.is_empty() {
        Vec::new()
    } else {
        fight::Entity::find()
            .filter(fight::Column::EventId.is_in(event_ids.clone()))
            .all(db)
            .await?
    };
    let fight_ids: Vec<i64> = fights.iter().map(|row| row.id).collect();
    let fight_stats = if fight_ids.is_empty() {
        Vec::new()
    } else {
        fight_stat::Entity::find()
            .filter(fight_stat::Column::FightId.is_in(fight_ids.clone()))
            .all(db)
            .await?
    };

    let fight_battles = if fight_ids.is_empty() {
        Vec::new()
    } else {
        fight_battle::Entity::find()
            .filter(fight_battle::Column::FightId.is_in(fight_ids.clone()))
            .all(db)
            .await?
    };
    let fight_battle_ids: Vec<i64> = fight_battles.iter().map(|fb| fb.battle_id).collect();

    let splits = split::Entity::find()
        .filter(split::Column::CreatedAt.between(range.from, range.to))
        .all(db)
        .await?;
    let split_ids: Vec<i64> = splits.iter().map(|row| row.id).collect();
    let split_participants = if split_ids.is_empty() {
        Vec::new()
    } else {
        split_participant::Entity::find()
            .filter(split_participant::Column::SplitId.is_in(split_ids))
            .all(db)
            .await?
    };

    let mut snapshots = snapshot::Entity::find()
        .filter(snapshot::Column::StartTime.between(range.from, range.to))
        .all(db)
        .await?;
    let existing_snapshot_ids: HashSet<i64> = snapshots.iter().map(|s| s.battle_id).collect();
    let missing_battle_ids: Vec<i64> = fight_battle_ids
        .into_iter()
        .filter(|id| !existing_snapshot_ids.contains(id))
        .collect();
    if !missing_battle_ids.is_empty() {
        let extra_snapshots = snapshot::Entity::find()
            .filter(snapshot::Column::BattleId.is_in(missing_battle_ids))
            .all(db)
            .await?;
        snapshots.extend(extra_snapshots);
    }

    Ok(RawData {
        snapshots,
        event_battles: event_battle::Entity::find()
            .filter(event_battle::Column::BattleStartedAt.between(range.from, range.to))
            .all(db)
            .await?,
        fights,
        fight_stats,
        events,
        participations,
        transactions: transaction::Entity::find()
            .filter(transaction::Column::CreatedAt.between(range.from, range.to))
            .all(db)
            .await?,
        regears: regear::regear_death::Entity::find()
            .filter(regear::regear_death::Column::KilledAt.between(range.from, range.to))
            .all(db)
            .await?,
        splits,
        split_participants,
        siphoned: siphoned::Entity::find()
            .filter(siphoned::Column::OccurredAt.between(range.from, range.to))
            .all(db)
            .await?,
        // Roster tables are small and not time-scoped: a member who did
        // nothing this window still belongs in the roster view.
        users: user::Entity::find().all(db).await?,
        links: albion_link::Entity::find().all(db).await?,
        comps: comp::Entity::find().all(db).await?,
        comp_builds: comp_build::Entity::find().all(db).await?,
        builds: build::Entity::find().all(db).await?,
        // Reporting-only window: regear no longer enforces a per-month cap (it's a
        // request-credit balance now, see `regear::credits`), but "approvals in the last 30
        // days" is still a useful informational figure for `MemberRow.regears_used_this_month`.
        monthly_approvals: regear::regear_death::Entity::find()
            .filter(regear::regear_death::Column::Status.eq("approved"))
            .filter(
                regear::regear_death::Column::DecidedAt
                    .gte(chrono::Utc::now() - chrono::Duration::days(30)),
            )
            .all(db)
            .await?,
        regear_settings: regear::regear_setting::Entity::find().one(db).await?,
        scouts: scouted_comp::Entity::find()
            .filter(scouted_comp::Column::IsArchived.eq(false))
            .all(db)
            .await?,
        scout_links: scouted_comp_battle::Entity::find().all(db).await?,
    })
}

/// A battle snapshot decoded into the parts every tab needs.
struct Fight {
    battle_id: i64,
    started_at: DateTimeWithTimeZone,
    is_win: bool,
    kills: i64,
    deaths: i64,
    kill_fame: i64,
    silver_lost: i64,
    opponent: Option<String>,
    our_players: Vec<BattlePlayer>,
    enemy_players: Vec<BattlePlayer>,
    weapons: std::collections::BTreeMap<String, String>,
    per_player_loss: HashMap<String, i64>,
}

impl Fight {
    /// `(kills - deaths) ± 8 for the outcome, + 1 per 200k kill fame`.
    ///
    /// Hand-tuned rather than principled: it exists to rank fights against each
    /// other for "best" and "worst", not to mean anything on its own.
    fn score(&self) -> i64 {
        let outcome = if self.is_win {
            FIGHT_SCORE_OUTCOME
        } else {
            -FIGHT_SCORE_OUTCOME
        };
        self.kills - self.deaths + outcome + self.kill_fame / FIGHT_SCORE_FAME_UNIT
    }

    fn summary(&self) -> FightSummary {
        FightSummary {
            battle_id: self.battle_id,
            started_at: self.started_at.to_rfc3339(),
            is_win: self.is_win,
            kills: self.kills,
            deaths: self.deaths,
            kill_fame: self.kill_fame,
            opponent: self.opponent.clone(),
            score: self.score(),
        }
    }
}

/// Decodes snapshots into fights, dropping battles our guild was not in.
///
/// A battle without our guild in the line-up has no "us versus them" to
/// measure; counting it would read as a loss and inflate every downside metric.
fn decode_fights(
    snapshots: &[snapshot::Model],
    guild_ctx: &BattleLinkingContext,
) -> Result<Vec<Fight>, AppError> {
    let mut fights = Vec::new();
    for row in snapshots {
        let guilds: Vec<BattleGuildSummary> = parse(&row.guilds_json, "guilds_json")?;
        let Some(ours) = guilds.iter().find(|g| guild_ctx.is_own_guild(&g.id)) else {
            continue;
        };
        let players: Vec<BattlePlayer> = parse(&row.players_json, "players_json")?;
        let kills: Vec<BattleKillEvent> = parse(&row.kills_json, "kills_json")?;
        let losses: BattleLossEstimate = parse(&row.losses_json, "losses_json")?;

        let (our_players, enemy_players): (Vec<_>, Vec<_>) = players
            .into_iter()
            .partition(|p| guild_ctx.is_friendly_guild(&p.guild_id, &p.guild_name));

        let opponent = guilds
            .iter()
            .filter(|g| !guild_ctx.is_friendly_guild(&g.id, &g.name))
            .max_by_key(|g| g.kill_fame)
            .map(|g| g.name.clone());

        fights.push(Fight {
            battle_id: row.battle_id,
            started_at: row.start_time,
            is_win: ours.winner,
            kills: ours.kills,
            deaths: ours.deaths,
            kill_fame: ours.kill_fame,
            silver_lost: losses.total_estimated_loss,
            opponent,
            weapons: weapons_by_player(&kills),
            per_player_loss: losses
                .players
                .iter()
                .map(|p| (p.player_name.to_ascii_lowercase(), p.estimated_loss))
                .collect(),
            our_players,
            enemy_players,
        });
    }
    fights.sort_by_key(|fight| std::cmp::Reverse(fight.started_at));
    Ok(fights)
}

fn parse<T: for<'de> Deserialize<'de>>(raw: &str, column: &str) -> Result<T, AppError> {
    serde_json::from_str(raw)
        .map_err(|err| AppError::Internal(format!("malformed {column} in battle snapshot: {err}")))
}

/// Maps lowercased Albion character names to user ids.
///
/// Two hops, because `albion_links` carries a Discord id rather than a user id:
/// `albion_links.discord_id -> users.discord_id -> users.id`. Names are the
/// join key for anything derived from a snapshot, since the battle payload
/// names players but does not reliably carry their Albion id.
fn link_names_to_users(raw: &RawData) -> HashMap<String, i64> {
    let by_discord: HashMap<&str, i64> = raw
        .users
        .iter()
        .filter_map(|u| u.discord_id.as_deref().map(|d| (d, u.id)))
        .collect();
    raw.links
        .iter()
        .filter_map(|link| {
            by_discord
                .get(link.discord_id.as_str())
                .map(|id| (link.albion_player_name.to_ascii_lowercase(), *id))
        })
        .collect()
}

/// Character names seen in battle that resolve to no linked member.
fn unresolved_players(fights: &[Fight], name_to_user: &HashMap<String, i64>) -> Vec<String> {
    let mut unresolved: Vec<String> = fights
        .iter()
        .flat_map(|f| f.our_players.iter())
        .filter(|p| !name_to_user.contains_key(&p.name.to_ascii_lowercase()))
        .map(|p| p.name.clone())
        .collect();
    unresolved.sort_unstable();
    unresolved.dedup();
    unresolved
}

fn compute_overview(fights: &[Fight], attributed: &HashSet<i64>) -> ReportOverview {
    let wins = fights.iter().filter(|f| f.is_win).count() as i64;
    let total = fights.len() as i64;
    let kills: i64 = fights.iter().map(|f| f.kills).sum();
    let deaths: i64 = fights.iter().map(|f| f.deaths).sum();

    let our_ip: Vec<f64> = fights
        .iter()
        .flat_map(|f| f.our_players.iter().map(|p| p.item_power))
        .collect();
    let enemy_ip: Vec<f64> = fights
        .iter()
        .flat_map(|f| f.enemy_players.iter().map(|p| p.item_power))
        .collect();
    let avg_ours = mean(&our_ip);
    let avg_theirs = mean(&enemy_ip);

    // `fights` is newest-first, so a plain scan gives the current streak.
    let win_streak = fights.iter().take_while(|f| f.is_win).count() as i64;

    let best = fights.iter().max_by_key(|f| f.score()).map(Fight::summary);
    let worst = fights.iter().min_by_key(|f| f.score()).map(Fight::summary);

    ReportOverview {
        fights: total,
        wins,
        losses: total - wins,
        win_rate: ratio_percent(wins, total),
        kills,
        deaths,
        kill_death_ratio: kill_death_ratio(kills, deaths),
        kill_fame: fights.iter().map(|f| f.kill_fame).sum(),
        silver_lost: fights.iter().map(|f| f.silver_lost).sum(),
        avg_item_power: avg_ours,
        enemy_avg_item_power: avg_theirs,
        item_power_delta: avg_ours - avg_theirs,
        win_streak,
        best_fight: best,
        worst_fight: worst,
        attributed_fights: fights
            .iter()
            .filter(|f| attributed.contains(&f.battle_id))
            .count() as i64,
    }
}

fn compute_operations(raw: &RawData, _range: &DateRange) -> ReportOperations {
    const OFFICER_ROLES: [&str; 3] = ["Officer", "Admin", "SuperAdmin"];

    let linked_discord: HashSet<&str> = raw.links.iter().map(|l| l.discord_id.as_str()).collect();
    let officers = raw
        .users
        .iter()
        .filter(|u| OFFICER_ROLES.contains(&u.role.as_str()))
        .count() as i64;
    let unlinked = raw
        .users
        .iter()
        .filter(|u| {
            u.discord_id
                .as_deref()
                .is_none_or(|d| !linked_discord.contains(d))
        })
        .count() as i64;

    // Seats per comp, expanded from build quantities.
    let mut seats_by_comp: HashMap<i64, i64> = HashMap::new();
    let mut role_by_build: HashMap<i64, &str> = HashMap::new();
    for b in &raw.builds {
        role_by_build.insert(b.id, b.role.as_str());
    }
    let mut need_by_comp: HashMap<i64, HashMap<String, i64>> = HashMap::new();
    for row in &raw.comp_builds {
        let quantity = i64::from(row.quantity.max(0));
        *seats_by_comp.entry(row.comp_id).or_insert(0) += quantity;
        if let Some(role) = role_by_build.get(&row.build_id) {
            *need_by_comp
                .entry(row.comp_id)
                .or_default()
                .entry((*role).to_string())
                .or_insert(0) += quantity;
        }
    }

    let mut role_need: HashMap<String, i64> =
        ROLE_KEYS.iter().map(|k| ((*k).to_string(), 0)).collect();
    let mut role_fill: HashMap<String, i64> = role_need.clone();
    let mut slots = 0i64;
    for e in &raw.events {
        // Flash masses carry no comp and contribute no seat expectations.
        let Some(event_comp) = e.comp_id else {
            continue;
        };
        slots += seats_by_comp.get(&event_comp).copied().unwrap_or(0);
        if let Some(needs) = need_by_comp.get(&event_comp) {
            for (role, count) in needs {
                *role_need.entry(role.clone()).or_insert(0) += count;
            }
        }
    }
    for p in &raw.participations {
        if let Some(role) = p
            .primary_build_id
            .and_then(|build_id| role_by_build.get(&build_id))
        {
            *role_fill.entry((*role).to_string()).or_insert(0) += 1;
        }
    }

    let signed_by_user: HashMap<i64, i64> =
        raw.participations
            .iter()
            .fold(HashMap::new(), |mut acc, p| {
                *acc.entry(p.user_id).or_insert(0) += 1;
                acc
            });
    let inactive_members = raw
        .users
        .iter()
        .filter(|u| !signed_by_user.contains_key(&u.id))
        .map(|u| u.username.clone())
        .collect();

    let events_total = raw.events.len() as i64;
    let cta = raw.events.iter().filter(|e| e.call_to_arms).count() as i64;
    let attendance = raw.participations.len() as i64;

    ReportOperations {
        roster: raw.users.len() as i64,
        officers,
        unlinked,
        events_total,
        events_live: count_status(&raw.events, "live"),
        events_scheduled: count_status(&raw.events, "scheduled"),
        events_finished: raw
            .events
            .iter()
            .filter(|e| e.status == "stopped" || e.status == "auto_stopped")
            .count() as i64,
        call_to_arms: cta,
        cta_rate: ratio_percent(cta, events_total),
        attendance,
        slots,
        fill_rate: ratio_percent(attendance, slots),
        role_need,
        role_fill,
        inactive_members,
        regear_weekly_cap: raw
            .regear_settings
            .as_ref()
            .map_or(0, |s| i64::from(s.weekly_request_cap)),
        regear_bonus_cap: raw
            .regear_settings
            .as_ref()
            .map_or(0, |s| i64::from(s.bonus_request_cap)),
    }
}

fn count_status(events: &[event::Model], status: &str) -> i64 {
    events.iter().filter(|e| e.status == status).count() as i64
}

fn split_value_breakdown(s: &split::Model) -> (i64, i64, i64, i64, i64, i64) {
    let gross = to_i64(s.estimated_market_value);
    let bags = to_i64(s.bags_value);
    let repair = to_i64(s.repair_value);
    let loot_after_tax =
        s.estimated_market_value - (s.estimated_market_value * s.market_tax / Decimal::from(100));
    let before_fee_dec = (loot_after_tax - s.repair_value + s.bags_value).max(Decimal::ZERO);
    let computed_net_dec =
        (before_fee_dec - (before_fee_dec * s.fee / Decimal::from(100))).round_dp(2);
    let net_dec = s
        .net_value
        .filter(|v| *v > Decimal::ZERO)
        .unwrap_or(computed_net_dec)
        .max(Decimal::ZERO);
    let tax_dec = (before_fee_dec - net_dec).max(Decimal::ZERO);
    (
        gross,
        bags,
        repair,
        to_i64(before_fee_dec),
        to_i64(tax_dec),
        to_i64(net_dec),
    )
}

/// Silver flow, with the reference implementation's double-count corrected.
///
/// # The bug this fixes
///
/// The reference computed `outflow = regear_paid + bank_paid`. In this schema an
/// approved regear writes a `transactions` row and stores its id on the death,
/// and a completed split writes `transactions` rows tagged with `split_id`. So
/// the bank total **already contains** both: adding regears again counted them
/// twice and understated net silver.
///
/// The bank is therefore the single source of outflow, and regear and split are
/// reported as *slices of* it. The four figures satisfy
/// `total == splits + regear + other` by construction.
fn compute_economy(raw: &RawData, overview: &ReportOverview, fights: &[Fight]) -> ReportEconomy {
    let regear_tx_ids: HashSet<i64> = raw
        .regears
        .iter()
        .filter_map(|r| r.bank_transaction_id)
        .collect();

    let mut bank_pending = 0i64;
    let mut bank_requested = 0i64;
    let mut bank_donated = 0i64;
    let mut bank_expired = 0i64;
    let mut outflow_total = 0i64;
    let mut outflow_splits = 0i64;
    let mut outflow_regear = 0i64;

    for tx in &raw.transactions {
        let amount = to_i64(tx.amount);
        match tx.status.as_str() {
            "pending" => bank_pending += amount,
            "requested" => bank_requested += amount,
            "donated" => bank_donated += amount,
            "expired" => bank_expired += amount,
            "withdrawn" => {
                outflow_total += amount;
                if tx.split_id.is_some() {
                    outflow_splits += amount;
                } else if regear_tx_ids.contains(&tx.id) {
                    outflow_regear += amount;
                }
            }
            _ => {}
        }
    }
    debug_assert!(
        outflow_splits + outflow_regear <= outflow_total,
        "split and regear payouts must be slices of bank outflow, not additions"
    );
    let outflow_other = outflow_total - outflow_splits - outflow_regear;

    let mut split_pending = 0i64;
    let mut split_pending_count = 0i64;
    let mut split_pending_repair_total = 0i64;
    let mut split_pending_tax_total = 0i64;

    let mut split_completed = 0i64;
    let mut split_completed_count = 0i64;
    let mut split_gross_loot = 0i64;
    let mut split_bags_total = 0i64;
    let mut split_repair_total = 0i64;
    let mut split_tax_total = 0i64;
    let mut split_net_distributed = 0i64;
    let mut fee_sum = 0.0_f64;

    for s in &raw.splits {
        let (gross, bags, repair, before_fee, tax, net_dist) = split_value_breakdown(s);
        match s.status.as_str() {
            "pending" | "awaiting_event" => {
                split_pending_count += 1;
                split_pending += before_fee;
                split_pending_repair_total += repair;
                split_pending_tax_total += tax;
            }
            "completed" => {
                split_completed_count += 1;
                split_completed += before_fee;
                split_gross_loot += gross;
                split_bags_total += bags;
                split_repair_total += repair;
                split_tax_total += tax;
                split_net_distributed += net_dist;
                fee_sum += s.fee.to_f64().unwrap_or(0.0);
            }
            _ => {}
        }
    }

    let split_avg_fee_pct = if split_completed > 0 {
        ((split_tax_total as f64 / split_completed as f64) * 1000.0).round() / 10.0
    } else if split_completed_count > 0 {
        ((fee_sum / split_completed_count as f64) * 10.0).round() / 10.0
    } else {
        0.0
    };

    let regear_amount =
        |r: &regear::regear_death::Model| to_i64(r.final_amount.unwrap_or(r.auto_estimate_total));
    let mut regear_open = 0i64;
    let mut regear_pending_count = 0i64;
    let mut regear_approved_total = 0i64;
    let mut regear_approved_count = 0i64;

    for r in &raw.regears {
        let amt = regear_amount(r);
        match r.status.as_str() {
            "available" | "pending" => {
                regear_open += amt;
                regear_pending_count += 1;
            }
            "approved" => {
                regear_approved_total += amt;
                regear_approved_count += 1;
            }
            _ => {}
        }
    }
    // A regear is paid only after its linked bank transaction is withdrawn.
    // `approved` means the credit was created, not that the member received it.
    let regear_paid = outflow_regear;
    let guild_treasury_net =
        split_tax_total + bank_donated + bank_expired - regear_paid - outflow_other;

    // Distinct players, not battle snapshots: a member who fought every battle in
    // the window must not multiply the denominator once per fight they were in.
    let our_player_count: i64 = fights
        .iter()
        .flat_map(|fight| fight.our_players.iter().map(|p| p.id.as_str()))
        .collect::<HashSet<_>>()
        .len()
        .max(1) as i64;
    let fame_per_player = if overview.fights > 0 {
        overview.kill_fame / our_player_count.max(1)
    } else {
        0
    };
    let fame_per_million_lost = if overview.silver_lost > 0 {
        overview.kill_fame * 1_000_000 / overview.silver_lost
    } else {
        overview.kill_fame
    };

    ReportEconomy {
        loot_in: split_completed,
        outflow_total,
        outflow_splits,
        outflow_regear,
        outflow_other,
        net: split_completed - outflow_total,
        bank_pending,
        bank_requested,
        bank_withdrawn: outflow_total,
        bank_donated,
        bank_expired,
        regear_open,
        regear_paid,
        regear_approved_total,
        regear_approved_count,
        regear_pending_count,
        split_pending,
        split_completed,
        split_completed_count,
        split_pending_count,
        split_gross_loot,
        split_bags_total,
        split_repair_total,
        split_tax_total,
        split_net_distributed,
        split_avg_fee_pct,
        split_pending_repair_total,
        split_pending_tax_total,
        guild_treasury_net,
        siphoned_net: raw.siphoned.iter().map(|e| to_i64(e.amount)).sum(),
        fame_per_player,
        fame_per_million_lost,
    }
}

fn compute_members(
    raw: &RawData,
    fights: &[Fight],
    name_to_user: &HashMap<String, i64>,
) -> Vec<MemberRow> {
    const OFFICER_ROLES: [&str; 3] = ["Officer", "Admin", "SuperAdmin"];

    let link_by_discord: HashMap<&str, &albion_link::Model> = raw
        .links
        .iter()
        .map(|l| (l.discord_id.as_str(), l))
        .collect();

    // Per-user combat totals, resolved from snapshots by character name.
    let mut combat: HashMap<i64, (i64, i64, i64, i64, i64, i64)> = HashMap::new();
    for fight in fights {
        for player in &fight.our_players {
            let key = player.name.to_ascii_lowercase();
            let Some(user_id) = name_to_user.get(&key).copied() else {
                continue;
            };
            let entry = combat.entry(user_id).or_insert((0, 0, 0, 0, 0, 0));
            entry.0 += 1; // fights
            entry.1 += player.kills;
            entry.2 += player.deaths;
            entry.3 += player.kill_fame;
            entry.4 += player.death_fame;
            entry.5 += fight.per_player_loss.get(&key).copied().unwrap_or(0);
        }
    }

    let signups: HashMap<i64, i64> = raw.participations.iter().fold(HashMap::new(), |mut a, p| {
        *a.entry(p.user_id).or_insert(0) += 1;
        a
    });
    let events_total = raw.events.len() as i64;

    let split_by_user: HashMap<i64, i64> = raw
        .transactions
        .iter()
        .filter(|tx| tx.split_id.is_some())
        .fold(HashMap::new(), |mut a, tx| {
            *a.entry(tx.to_user_id).or_insert(0) += to_i64(tx.amount);
            a
        });
    let bank_pending_by_user: HashMap<i64, i64> = raw
        .transactions
        .iter()
        .filter(|tx| tx.status == "pending" || tx.status == "requested")
        .fold(HashMap::new(), |mut a, tx| {
            *a.entry(tx.to_user_id).or_insert(0) += to_i64(tx.amount);
            a
        });

    let mut regear_count: HashMap<i64, i64> = HashMap::new();
    let mut regear_silver: HashMap<i64, i64> = HashMap::new();
    for r in &raw.regears {
        let Some(user_id) = r.user_id else { continue };
        *regear_count.entry(user_id).or_insert(0) += 1;
        if r.status == "approved" {
            *regear_silver.entry(user_id).or_insert(0) +=
                to_i64(r.final_amount.unwrap_or(r.auto_estimate_total));
        }
    }

    let monthly_by_user: HashMap<i64, i64> =
        raw.monthly_approvals
            .iter()
            .fold(HashMap::new(), |mut a, r| {
                if let Some(user_id) = r.user_id {
                    *a.entry(user_id).or_insert(0) += 1;
                }
                a
            });

    let siphoned_by_name: HashMap<String, i64> =
        raw.siphoned.iter().fold(HashMap::new(), |mut a, e| {
            *a.entry(e.player_name.to_ascii_lowercase()).or_insert(0) += to_i64(e.amount);
            a
        });

    let mut rows: Vec<MemberRow> = raw
        .users
        .iter()
        .map(|u| {
            let link = u
                .discord_id
                .as_deref()
                .and_then(|d| link_by_discord.get(d).copied());
            let (fights_n, kills, deaths, fame, death_fame, lost) =
                combat.get(&u.id).copied().unwrap_or((0, 0, 0, 0, 0, 0));
            let signed = signups.get(&u.id).copied().unwrap_or(0);
            let siphoned = link
                .map(|l| l.albion_player_name.to_ascii_lowercase())
                .and_then(|name| siphoned_by_name.get(&name).copied())
                .unwrap_or(0);

            MemberRow {
                user_id: u.id,
                username: u.username.clone(),
                albion_name: link.map(|l| l.albion_player_name.clone()),
                role: u.role.clone(),
                is_officer: OFFICER_ROLES.contains(&u.role.as_str()),
                linked: link.is_some(),
                events_signed: signed,
                fill_rate: ratio_percent(signed, events_total),
                fights: fights_n,
                kills,
                deaths,
                kill_death_ratio: kill_death_ratio(kills, deaths),
                kill_fame: fame,
                death_fame,
                silver_lost: lost,
                regears_claimed: regear_count.get(&u.id).copied().unwrap_or(0),
                regears_used_this_month: monthly_by_user.get(&u.id).copied().unwrap_or(0),
                regear_silver: regear_silver.get(&u.id).copied().unwrap_or(0),
                split_earnings: split_by_user.get(&u.id).copied().unwrap_or(0),
                bank_pending: bank_pending_by_user.get(&u.id).copied().unwrap_or(0),
                siphoned,
            }
        })
        .collect();
    rows.sort_by(|a, b| {
        b.kills
            .cmp(&a.kills)
            .then_with(|| a.username.cmp(&b.username))
    });
    rows
}

#[allow(clippy::too_many_lines)]
fn compute_comps(raw: &RawData, matchup_rows: &[MatchupRow]) -> Vec<CompRow> {
    let mut seats: HashMap<i64, i64> = HashMap::new();
    for row in &raw.comp_builds {
        *seats.entry(row.comp_id).or_insert(0) += i64::from(row.quantity.max(0));
    }

    let events_by_comp: HashMap<i64, Vec<i64>> =
        raw.events.iter().fold(HashMap::new(), |mut a, e| {
            if let Some(comp_id) = e.comp_id {
                a.entry(comp_id).or_default().push(e.id);
            }
            a
        });
    let signups_by_event: HashMap<i64, i64> =
        raw.participations.iter().fold(HashMap::new(), |mut a, p| {
            *a.entry(p.event_id).or_insert(0) += 1;
            a
        });
    // Each Fight belongs to at most one event (`fights.event_id`), so
    // grouping by event id here can never split or duplicate a Fight across
    // groups, and every fight in `raw.fights` is already a single distinct
    // row. This is what makes the counting below correct per canonical
    // Fight rather than per raw `event_battles` segment — a real engagement
    // AlbionBB splits into several segments used to double-count it here
    // before Fights existed, the same class of bug `matchups.rs`'s doc
    // comment describes fixing there.
    let fights_by_event: HashMap<i64, Vec<&fight::Model>> =
        raw.fights.iter().fold(HashMap::new(), |mut a, f| {
            if let Some(event_id) = f.event_id {
                a.entry(event_id).or_default().push(f);
            }
            a
        });
    let stats_by_fight: HashMap<i64, &fight_stat::Model> =
        raw.fight_stats.iter().map(|s| (s.fight_id, s)).collect();

    let mut rows: Vec<CompRow> = raw
        .comps
        .iter()
        .map(|c| {
            let event_ids = events_by_comp.get(&c.id).cloned().unwrap_or_default();
            let comp_seats = seats.get(&c.id).copied().unwrap_or(0);
            let signed: i64 = event_ids
                .iter()
                .map(|id| signups_by_event.get(id).copied().unwrap_or(0))
                .sum();
            let capacity = comp_seats * event_ids.len() as i64;

            let comp_fights: Vec<&fight::Model> = event_ids
                .iter()
                .filter_map(|id| fights_by_event.get(id))
                .flatten()
                .copied()
                .collect();
            // A fight whose outcome is still `"unknown"` (never recomputed
            // by `fight_analytics`) is exactly as uninformative as a battle
            // with no association at all in `matchups.rs` — excluded from
            // both wins and losses and from the win_rate denominator, but
            // it still counts toward `fights` (sample size): the engagement
            // itself is real, only its outcome isn't known yet.
            let wins = i64::try_from(
                comp_fights
                    .iter()
                    .filter(|f| f.outcome == "victory")
                    .count(),
            )
            .unwrap_or(i64::MAX);
            let losses =
                i64::try_from(comp_fights.iter().filter(|f| f.outcome == "defeat").count())
                    .unwrap_or(i64::MAX);
            let total = i64::try_from(comp_fights.len()).unwrap_or(i64::MAX);
            // A fight never (re)computed by `fight_analytics` has no
            // `fight_stat` row yet; its kills/deaths contribution is 0, not
            // skipped — its win/loss from `fights.outcome` still counts.
            let kills: i64 = comp_fights
                .iter()
                .filter_map(|f| stats_by_fight.get(&f.id))
                .map(|s| s.friendly_kills)
                .sum();
            let deaths: i64 = comp_fights
                .iter()
                .filter_map(|f| stats_by_fight.get(&f.id))
                .map(|s| s.friendly_deaths)
                .sum();

            CompRow {
                comp_id: c.id,
                name: c.name.clone(),
                seats: comp_seats,
                events: event_ids.len() as i64,
                fights: total,
                wins,
                losses,
                win_rate: ratio_percent(wins, wins + losses),
                kills,
                deaths,
                fill_rate: ratio_percent(signed, capacity),
            }
        })
        .collect();

    // A comp with a proven record outranks one that merely exists: rank by the
    // win rate against scouted opponents first (mirroring `best_counter`'s "win
    // rate, then sample size" ordering) so a comp that's meaningfully better
    // against real opposition isn't buried under one that's merely been fielded
    // more often. Comps with no matchup coverage yet fall back to their event
    // win rate rather than sinking to the bottom outright.
    let matchup_record_by_comp: HashMap<i64, (i64, i64)> =
        matchup_rows.iter().fold(HashMap::new(), |mut acc, m| {
            let entry = acc.entry(m.our_comp_id).or_insert((0, 0));
            entry.0 += m.wins;
            entry.1 += m.battles;
            acc
        });
    let comp_win_rate = |row: &CompRow| -> f64 {
        match matchup_record_by_comp.get(&row.comp_id) {
            Some((wins, battles)) if *battles > 0 => ratio_percent(*wins, *battles),
            _ => row.win_rate,
        }
    };
    rows.sort_by(|a, b| {
        comp_win_rate(b)
            .partial_cmp(&comp_win_rate(a))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.fights.cmp(&a.fights))
            .then_with(|| a.name.cmp(&b.name))
    });
    rows
}

fn compute_enemies(raw: &RawData, matchup_rows: &[MatchupRow]) -> Vec<EnemyRow> {
    let mut rows: Vec<EnemyRow> = raw
        .scouts
        .iter()
        .map(|s| {
            let wins: i64 = matchup_rows
                .iter()
                .filter(|m| m.scouted_comp_id == s.id)
                .map(|m| m.wins)
                .sum();
            let losses: i64 = matchup_rows
                .iter()
                .filter(|m| m.scouted_comp_id == s.id)
                .map(|m| m.losses)
                .sum();
            EnemyRow {
                scouted_comp_id: s.id,
                name: s.name.clone(),
                opponent_guild_name: s.opponent_guild_name.clone(),
                category: s.category.clone(),
                player_count: i64::from(s.player_count),
                wins,
                losses,
                threat_score: i64::from(s.threat_score),
                last_seen: s.saved_at.to_rfc3339(),
                counter_comp_name: best_counter(matchup_rows, s.id)
                    .map(|row| row.our_comp_name.clone()),
            }
        })
        .collect();
    rows.sort_by_key(|row| std::cmp::Reverse(row.threat_score));
    rows
}

/// Weapon distributions for both sides.
///
/// Ours comes from the kill feed, so it shares the same partial-coverage caveat
/// as enemy scouting: only players who killed or died contribute a weapon.
/// Theirs is aggregated across the stored scout histograms.
fn compute_meta(
    raw: &RawData,
    fights: &[Fight],
    _classifier: &RoleClassifier,
) -> (Vec<WeaponShare>, Vec<WeaponShare>) {
    let mut ours: HashMap<String, i64> = HashMap::new();
    for fight in fights {
        for player in &fight.our_players {
            if let Some(weapon) = fight.weapons.get(&player.name) {
                *ours.entry(normalize_item_id(weapon)).or_insert(0) += 1;
            }
        }
    }

    let mut theirs: HashMap<String, i64> = HashMap::new();
    for scout in &raw.scouts {
        let Ok(weapons) = serde_json::from_str::<HashMap<String, i64>>(&scout.weapons_json) else {
            continue;
        };
        for (weapon, count) in weapons {
            *theirs.entry(weapon).or_insert(0) += count;
        }
    }

    (top_weapons(ours), top_weapons(theirs))
}

fn top_weapons(map: HashMap<String, i64>) -> Vec<WeaponShare> {
    let mut rows: Vec<WeaponShare> = map
        .into_iter()
        .map(|(weapon, count)| WeaponShare { weapon, count })
        .collect();
    rows.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.weapon.cmp(&b.weapon)));
    rows.truncate(META_LIMIT);
    rows
}

/// Fights bucketed by UTC hour.
///
/// Bucketed in Rust rather than with `EXTRACT`, which is not portable to the
/// SQLite backend the test suite runs on.
fn compute_hours(fights: &[Fight]) -> Vec<HourBucket> {
    use chrono::Timelike;
    let mut buckets: Vec<HourBucket> = (0..24)
        .map(|hour| HourBucket {
            hour,
            fights: 0,
            wins: 0,
            losses: 0,
        })
        .collect();
    for fight in fights {
        let hour = fight.started_at.with_timezone(&chrono::Utc).hour() as usize;
        let bucket = &mut buckets[hour];
        bucket.fights += 1;
        if fight.is_win {
            bucket.wins += 1;
        } else {
            bucket.losses += 1;
        }
    }
    buckets
}

/// Start of the UTC calendar day containing `dt` (00:00:00 UTC).
fn day_start_utc(dt: DateTimeWithTimeZone) -> DateTimeWithTimeZone {
    let utc = dt.with_timezone(&chrono::Utc);
    utc.date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap_or_default()
        .and_utc()
        .into()
}

/// Start of the Monday-anchored UTC week containing `dt`.
///
/// Every caller routes through this one function, so two timestamps that
/// belong to the same week always produce the same map key regardless of the
/// offset they arrived with — the offset is normalized to UTC before the week
/// boundary is computed.
fn week_start_utc(dt: DateTimeWithTimeZone) -> DateTimeWithTimeZone {
    use chrono::Datelike;
    let utc = dt.with_timezone(&chrono::Utc);
    let days_since_monday = i64::from(utc.weekday().num_days_from_monday());
    let monday = utc.date_naive() - chrono::Duration::days(days_since_monday);
    monday
        .and_hms_opt(0, 0, 0)
        .unwrap_or_default()
        .and_utc()
        .into()
}

/// Periodic activity across the window (daily or weekly).
///
/// Buckets are pre-seeded for every interval between `range.from` and `range.to`
/// before anything is folded in, so a quiet interval renders as a zero rather than
/// a gap — the difference matters when the whole point is to read a trend off
/// the shape of the series. Nothing here re-queries: everything folds from the
/// same bulk load the rest of the report uses, including figures whose date
/// column (`finalized_at`, `withdrawn_at`) can fall slightly outside the load
/// window's own filter column (`created_at`) — those contributions are simply
/// dropped rather than triggering a second query for a handful of edge rows.
fn compute_trends(
    raw: &RawData,
    fights: &[Fight],
    range: &DateRange,
    granularity: &str,
) -> Vec<TrendBucket> {
    let is_daily = granularity.eq_ignore_ascii_case("day");
    let bucket_fn = if is_daily {
        day_start_utc
    } else {
        week_start_utc
    };
    let step = if is_daily {
        chrono::Duration::days(1)
    } else {
        chrono::Duration::weeks(1)
    };

    let start_bucket = bucket_fn(range.from);
    let end_bucket = bucket_fn(range.to);

    let mut order: Vec<DateTimeWithTimeZone> = Vec::new();
    let mut cursor = start_bucket;
    loop {
        order.push(cursor);
        if cursor >= end_bucket {
            break;
        }
        cursor += step;
    }

    let mut buckets: HashMap<DateTimeWithTimeZone, TrendBucket> = order
        .iter()
        .map(|ts| {
            (
                *ts,
                TrendBucket {
                    week_start: ts.to_rfc3339(),
                    fights: 0,
                    wins: 0,
                    losses: 0,
                    kills: 0,
                    deaths: 0,
                    kill_fame: 0,
                    silver_lost: 0,
                    events: 0,
                    attendance: 0,
                    loot_in: 0,
                    gross_loot: 0,
                    bags_in: 0,
                    repair_cost: 0,
                    tax_in: 0,
                    net_distributed: 0,
                    outflow: 0,
                    regear_paid: 0,
                },
            )
        })
        .collect();

    for fight in fights {
        let Some(bucket) = buckets.get_mut(&bucket_fn(fight.started_at)) else {
            continue;
        };
        bucket.fights += 1;
        if fight.is_win {
            bucket.wins += 1;
        } else {
            bucket.losses += 1;
        }
        bucket.kills += fight.kills;
        bucket.deaths += fight.deaths;
        bucket.kill_fame += fight.kill_fame;
        bucket.silver_lost += fight.silver_lost;
    }

    // Participations carry no date of their own; attendance is bucketed by
    // the interval of the event they signed up for.
    let mut event_interval: HashMap<i64, DateTimeWithTimeZone> = HashMap::new();
    for event_row in &raw.events {
        let key = bucket_fn(event_row.event_date_utc);
        event_interval.insert(event_row.id, key);
        if let Some(bucket) = buckets.get_mut(&key) {
            bucket.events += 1;
        }
    }
    for participation in &raw.participations {
        let Some(key) = event_interval.get(&participation.event_id) else {
            continue;
        };
        if let Some(bucket) = buckets.get_mut(key) {
            bucket.attendance += 1;
        }
    }

    for split in &raw.splits {
        if split.status != "completed" {
            continue;
        }
        // A split is created, then completed later — bucket by when it
        // actually paid out, falling back to creation for the rare row
        // completed without that timestamp ever being set.
        let paid_at = split.finalized_at.unwrap_or(split.created_at);
        if let Some(bucket) = buckets.get_mut(&bucket_fn(paid_at)) {
            let (gross, bags, repair, before_fee, tax, net_dist) = split_value_breakdown(split);
            bucket.loot_in += before_fee;
            bucket.gross_loot += gross;
            bucket.bags_in += bags;
            bucket.repair_cost += repair;
            bucket.tax_in += tax;
            bucket.net_distributed += net_dist;
        }
    }

    let regear_tx_ids: HashSet<i64> = raw
        .regears
        .iter()
        .filter_map(|regear| regear.bank_transaction_id)
        .collect();

    for tx in &raw.transactions {
        if tx.status != "withdrawn" {
            continue;
        }
        let Some(withdrawn_at) = tx.withdrawn_at else {
            continue;
        };
        if let Some(bucket) = buckets.get_mut(&bucket_fn(withdrawn_at)) {
            let amount = to_i64(tx.amount);
            bucket.outflow += amount;
            if regear_tx_ids.contains(&tx.id) {
                bucket.regear_paid += amount;
            }
        }
    }

    order
        .into_iter()
        .filter_map(|ts| buckets.remove(&ts))
        .collect()
}

/// Weekly activity for one member, the per-player counterpart to
/// [`compute_trends`].
///
/// Resolves the same way [`compute_members`]'s combat fold does — by
/// matching `target_user_id` against each fight's `our_players` through
/// `name_to_user` — so a week's totals here are this member's own
/// contribution (`BattlePlayer::kills`, not the whole battle's), and summing
/// `weekly` across every week reproduces `MemberRow::kills`/`kill_fame`/
/// `silver_lost` for the same member. `is_win` is a whole-battle outcome, but
/// it applies to every one of our players in that battle, so it is counted
/// as-is for any week this member fought in.
fn compute_member_trend(
    fights: &[Fight],
    name_to_user: &HashMap<String, i64>,
    target_user_id: i64,
    range: &DateRange,
) -> Vec<PlayerTrendBucket> {
    let start_week = week_start_utc(range.from);
    let end_week = week_start_utc(range.to);

    let mut order: Vec<DateTimeWithTimeZone> = Vec::new();
    let mut cursor = start_week;
    loop {
        order.push(cursor);
        if cursor >= end_week {
            break;
        }
        cursor += chrono::Duration::weeks(1);
    }

    let mut buckets: HashMap<DateTimeWithTimeZone, PlayerTrendBucket> = order
        .iter()
        .map(|week| {
            (
                *week,
                PlayerTrendBucket {
                    week_start: week.to_rfc3339(),
                    fights: 0,
                    wins: 0,
                    losses: 0,
                    win_rate: 0.0,
                    kills: 0,
                    deaths: 0,
                    kill_fame: 0,
                    silver_lost: 0,
                },
            )
        })
        .collect();

    for fight in fights {
        let Some(player) = fight.our_players.iter().find(|p| {
            name_to_user.get(&p.name.to_ascii_lowercase()).copied() == Some(target_user_id)
        }) else {
            continue;
        };
        let Some(bucket) = buckets.get_mut(&week_start_utc(fight.started_at)) else {
            continue;
        };
        bucket.fights += 1;
        if fight.is_win {
            bucket.wins += 1;
        } else {
            bucket.losses += 1;
        }
        bucket.kills += player.kills;
        bucket.deaths += player.deaths;
        bucket.kill_fame += player.kill_fame;
        bucket.silver_lost += fight
            .per_player_loss
            .get(&player.name.to_ascii_lowercase())
            .copied()
            .unwrap_or(0);
    }

    for bucket in buckets.values_mut() {
        bucket.win_rate = ratio_percent(bucket.wins, bucket.wins + bucket.losses);
    }

    order
        .into_iter()
        .filter_map(|week| buckets.remove(&week))
        .collect()
}

fn compute_timeline(raw: &RawData, fights: &[Fight]) -> Vec<TimelineEntry> {
    let mut entries: Vec<(DateTimeWithTimeZone, TimelineEntry)> = Vec::new();

    for fight in fights {
        entries.push((
            fight.started_at,
            TimelineEntry {
                at: fight.started_at.to_rfc3339(),
                kind: "battle".to_string(),
                title: format!("Battle #{}", fight.battle_id),
                detail: format!(
                    "{} · {}",
                    if fight.is_win { "Win" } else { "Loss" },
                    fight.opponent.as_deref().unwrap_or("Unknown opponent")
                ),
            },
        ));
    }
    for e in &raw.events {
        entries.push((
            e.event_date_utc,
            TimelineEntry {
                at: e.event_date_utc.to_rfc3339(),
                kind: "event".to_string(),
                title: e.title.clone(),
                detail: e.status.clone(),
            },
        ));
    }
    for s in &raw.scouts {
        entries.push((
            s.saved_at,
            TimelineEntry {
                at: s.saved_at.to_rfc3339(),
                kind: "scout".to_string(),
                title: s.name.clone(),
                detail: format!("{} players observed", s.player_count),
            },
        ));
    }

    entries.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    entries
        .into_iter()
        .take(TIMELINE_LIMIT)
        .map(|(_, entry)| entry)
        .collect()
}

/// Every board, derived from the member rows already computed.
///
/// This replaces the reference implementation's static counters, which were
/// written once and never updated, so newly active members permanently ranked
/// last regardless of what they actually did.
fn compute_leaderboards(members: &[MemberRow]) -> ReportLeaderboards {
    fn board(members: &[MemberRow], value: impl Fn(&MemberRow) -> i64) -> Vec<LeaderboardEntry> {
        let mut rows: Vec<LeaderboardEntry> = members
            .iter()
            .map(|m| LeaderboardEntry {
                user_id: m.user_id,
                username: m.username.clone(),
                value: value(m),
            })
            .filter(|entry| entry.value != 0)
            .collect();
        rows.sort_by_key(|entry| std::cmp::Reverse(entry.value));
        rows
    }

    ReportLeaderboards {
        attendance: board(members, |m| m.events_signed),
        kills: board(members, |m| m.kills),
        deaths: board(members, |m| m.deaths),
        kill_fame: board(members, |m| m.kill_fame),
        death_fame: board(members, |m| m.death_fame),
        silver_lost: board(members, |m| m.silver_lost),
        split_earnings: board(members, |m| m.split_earnings),
        regear_silver: board(members, |m| m.regear_silver),
        siphoned: board(members, |m| m.siphoned),
    }
}

fn mean(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.iter().sum::<f64>() / values.len() as f64
}

/// Silver amounts are whole numbers in practice; a non-representable decimal
/// becomes zero rather than panicking a whole dashboard.
fn to_i64(value: Decimal) -> i64 {
    value.to_i64().unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(id: i64, kills: i64, signed: i64) -> MemberRow {
        MemberRow {
            user_id: id,
            username: format!("user{id}"),
            albion_name: None,
            role: "User".to_string(),
            is_officer: false,
            linked: false,
            events_signed: signed,
            fill_rate: 0.0,
            fights: 0,
            kills,
            deaths: 0,
            kill_death_ratio: 0.0,
            kill_fame: 0,
            death_fame: 0,
            silver_lost: 0,
            regears_claimed: 0,
            regears_used_this_month: 0,
            regear_silver: 0,
            split_earnings: 0,
            bank_pending: 0,
            siphoned: 0,
        }
    }

    #[test]
    fn date_range_defaults_to_a_thirty_day_window() {
        let range = DateRange::resolve(None, None).unwrap();
        let span = range.to - range.from;
        assert_eq!(span.num_days(), DEFAULT_WINDOW_DAYS);
    }

    #[test]
    fn date_range_rejects_an_inverted_window() {
        let err = DateRange::resolve(Some("2026-08-02T00:00:00Z"), Some("2026-08-01T00:00:00Z"))
            .unwrap_err();
        assert!(format!("{err}").contains("must not be after"));
    }

    #[test]
    fn date_range_rejects_garbage() {
        assert!(DateRange::resolve(Some("yesterday"), None).is_err());
    }

    #[test]
    fn leaderboards_drop_members_with_nothing_to_show() {
        let boards = compute_leaderboards(&[member(1, 5, 2), member(2, 0, 0)]);
        assert_eq!(boards.kills.len(), 1);
        assert_eq!(boards.kills[0].user_id, 1);
        assert!(boards.deaths.is_empty());
    }

    #[test]
    fn leaderboards_rank_descending() {
        let boards = compute_leaderboards(&[member(1, 3, 0), member(2, 9, 0), member(3, 6, 0)]);
        let order: Vec<i64> = boards.kills.iter().map(|e| e.user_id).collect();
        assert_eq!(order, vec![2, 3, 1]);
    }

    #[test]
    fn hour_histogram_always_has_24_buckets() {
        let buckets = compute_hours(&[]);
        assert_eq!(buckets.len(), 24);
        assert_eq!(buckets[23].hour, 23);
        assert!(buckets.iter().all(|b| b.fights == 0));
    }

    #[test]
    fn mean_of_nothing_is_zero() {
        assert_eq!(mean(&[]), 0.0);
        assert_eq!(mean(&[1.0, 3.0]), 2.0);
    }

    #[test]
    fn decimal_conversion_is_lossy_but_never_panics() {
        assert_eq!(to_i64(Decimal::new(1_500, 0)), 1_500);
        assert_eq!(to_i64(Decimal::MAX), 0);
    }

    fn ts(raw: &str) -> DateTimeWithTimeZone {
        raw.parse().unwrap()
    }

    fn empty_raw() -> RawData {
        RawData {
            snapshots: Vec::new(),
            events: Vec::new(),
            event_battles: Vec::new(),
            fights: Vec::new(),
            fight_stats: Vec::new(),
            participations: Vec::new(),
            transactions: Vec::new(),
            regears: Vec::new(),
            splits: Vec::new(),
            split_participants: Vec::new(),
            siphoned: Vec::new(),
            users: Vec::new(),
            links: Vec::new(),
            comps: Vec::new(),
            comp_builds: Vec::new(),
            builds: Vec::new(),
            monthly_approvals: Vec::new(),
            regear_settings: None,
            scouts: Vec::new(),
            scout_links: Vec::new(),
        }
    }

    fn fight(started_at: &str, is_win: bool, kills: i64, deaths: i64) -> Fight {
        Fight {
            battle_id: 1,
            started_at: ts(started_at),
            is_win,
            kills,
            deaths,
            kill_fame: 100_000,
            silver_lost: 50_000,
            opponent: None,
            our_players: Vec::new(),
            enemy_players: Vec::new(),
            weapons: std::collections::BTreeMap::new(),
            per_player_loss: HashMap::new(),
        }
    }

    #[test]
    fn week_start_lands_on_monday_midnight_utc() {
        // 2026-08-19 is a Wednesday; its week starts Monday 2026-08-17.
        assert_eq!(
            week_start_utc(ts("2026-08-19T14:30:00Z")).to_rfc3339(),
            ts("2026-08-17T00:00:00+00:00").to_rfc3339(),
        );
    }

    #[test]
    fn week_start_is_idempotent_on_a_monday() {
        let monday = ts("2026-08-17T00:00:00Z");
        assert_eq!(week_start_utc(monday), monday);
    }

    #[test]
    fn week_start_rolls_a_sunday_back_six_days() {
        assert_eq!(
            week_start_utc(ts("2026-08-23T23:59:59Z")).to_rfc3339(),
            ts("2026-08-17T00:00:00+00:00").to_rfc3339(),
        );
    }

    #[test]
    fn week_start_normalizes_a_non_utc_offset() {
        // 2026-08-19T02:00:00+05:00 is 2026-08-18T21:00:00Z, still the same week.
        assert_eq!(
            week_start_utc(ts("2026-08-19T02:00:00+05:00")),
            week_start_utc(ts("2026-08-18T21:00:00Z")),
        );
    }

    #[test]
    fn trends_seed_every_week_in_range_even_when_empty() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let buckets = compute_trends(&empty_raw(), &[], &range, "week");
        // Aug 3 (Mon) .. Aug 17 (Mon) inclusive = 3 weekly buckets.
        assert_eq!(buckets.len(), 3);
        assert!(buckets.iter().all(|b| b.fights == 0 && b.attendance == 0));
    }

    #[test]
    fn trends_seed_every_day_in_range_even_when_empty() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-05T00:00:00Z"),
        };
        let buckets = compute_trends(&empty_raw(), &[], &range, "day");
        // Aug 3, Aug 4, Aug 5 inclusive = 3 daily buckets.
        assert_eq!(buckets.len(), 3);
        assert_eq!(
            buckets[0].week_start,
            ts("2026-08-03T00:00:00+00:00").to_rfc3339()
        );
        assert_eq!(
            buckets[1].week_start,
            ts("2026-08-04T00:00:00+00:00").to_rfc3339()
        );
        assert_eq!(
            buckets[2].week_start,
            ts("2026-08-05T00:00:00+00:00").to_rfc3339()
        );
    }

    #[test]
    fn trends_are_ordered_oldest_first() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let buckets = compute_trends(&empty_raw(), &[], &range, "week");
        let starts: Vec<&str> = buckets.iter().map(|b| b.week_start.as_str()).collect();
        let mut sorted = starts.clone();
        sorted.sort_unstable();
        assert_eq!(starts, sorted);
    }

    #[test]
    fn trends_fold_fights_into_their_week() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let fights = vec![
            fight("2026-08-19T10:00:00Z", true, 5, 1),
            fight("2026-08-20T10:00:00Z", false, 2, 4),
        ];
        let buckets = compute_trends(&empty_raw(), &fights, &range, "week");
        let week_of_19th = buckets
            .iter()
            .find(|b| b.week_start == week_start_utc(ts("2026-08-19T00:00:00Z")).to_rfc3339())
            .unwrap();
        assert_eq!(week_of_19th.fights, 2);
        assert_eq!(week_of_19th.wins, 1);
        assert_eq!(week_of_19th.losses, 1);
        assert_eq!(week_of_19th.kills, 7);
        assert_eq!(week_of_19th.deaths, 5);
    }

    #[test]
    fn trends_drop_a_fight_outside_the_bucketed_range_without_panicking() {
        let range = DateRange {
            from: ts("2026-08-17T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let fights = vec![fight("2026-01-01T00:00:00Z", true, 3, 0)];
        let buckets = compute_trends(&empty_raw(), &fights, &range, "week");
        assert!(buckets.iter().all(|b| b.fights == 0));
    }

    #[test]
    fn trends_bucket_attendance_by_the_events_own_week() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let mut raw = empty_raw();
        raw.events.push(event::Model {
            id: 1,
            title: "Ganks".to_string(),
            description: None,
            call_to_arms: true,
            regear: false,
            event_kind: "organized".to_string(),
            audience: "guild".to_string(),
            min_sets: None,
            comp_id: Some(1),
            player_cap: None,
            created_by: 1,
            event_date_utc: ts("2026-08-19T20:00:00Z"),
            mass_time_utc: Some(ts("2026-08-19T19:30:00Z")),
            start_time_utc: Some(ts("2026-08-19T20:00:00Z")),
            created_at: ts("2026-08-01T00:00:00Z"),
            updated_at: ts("2026-08-01T00:00:00Z"),
            status: "stopped".to_string(),
            started_at: None,
            stopped_at: None,
            auto_stop_deadline: None,
            discord_voice_channel_id: None,
            roster_version: 0,
            link_status: "completed".to_string(),
            link_attempts: 1,
            link_last_error: None,
            link_battles_completed_at: None,
            attendance_xp_status: None,
            caller_user_id: None,
            archived_at: None,
            ping_alliance: false,
            alliance_discord_message_id: None,
            vod_forum_post_enabled: false,
            discord_delivery: "message".to_string(),
            vod_forum_post_status: "not_requested".to_string(),
            vod_forum_thread_id: None,
            source_tenant_id: None,
            source_event_id: None,
            mass_notified_at: None,
            reminder_notified_at: None,
        });
        raw.participations.push(event_participation::Model {
            id: 1,
            event_id: 1,
            user_id: 42,
            primary_build_id: Some(1),
            secondary_build_id: None,
            tertiary_build_id: None,
            created_at: ts("2026-08-01T00:00:00Z"),
            updated_at: ts("2026-08-01T00:00:00Z"),
        });

        let buckets = compute_trends(&raw, &[], &range, "week");
        let week = buckets
            .iter()
            .find(|b| b.week_start == week_start_utc(ts("2026-08-19T00:00:00Z")).to_rfc3339())
            .unwrap();
        assert_eq!(week.events, 1);
        assert_eq!(week.attendance, 1);
    }

    #[test]
    fn trends_bucket_loot_and_outflow_and_ignore_the_rest() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let mut raw = empty_raw();
        // Completed split, paid out inside the window: counted.
        raw.splits.push(split::Model {
            id: 1,
            created_by: 1,
            status: "completed".to_string(),
            estimated_market_value: Decimal::new(100_000, 0),
            fee: Decimal::ZERO,
            market_tax: Decimal::ZERO,
            repair_value: Decimal::new(10_000, 0),
            bags_value: Decimal::new(5_000, 0),
            net_value: None,
            note: None,
            event_id: None,
            island_tab_id: None,
            created_at: ts("2026-08-01T00:00:00Z"),
            updated_at: ts("2026-08-01T00:00:00Z"),
            finalized_at: Some(ts("2026-08-19T00:00:00Z")),
            archived_at: None,
            origin_read_only: false,
            needs_resync: false,
            roster_locked: false,
        });
        // Pending split: ignored regardless of date.
        raw.splits.push(split::Model {
            id: 2,
            created_by: 1,
            status: "pending".to_string(),
            estimated_market_value: Decimal::new(999_999, 0),
            fee: Decimal::ZERO,
            market_tax: Decimal::ZERO,
            repair_value: Decimal::ZERO,
            bags_value: Decimal::ZERO,
            net_value: None,
            note: None,
            event_id: None,
            island_tab_id: None,
            created_at: ts("2026-08-19T00:00:00Z"),
            updated_at: ts("2026-08-19T00:00:00Z"),
            finalized_at: None,
            archived_at: None,
            origin_read_only: false,
            needs_resync: false,
            roster_locked: false,
        });
        // Withdrawn transaction: counted.
        raw.transactions.push(transaction::Model {
            id: 1,
            from_user_id: None,
            to_user_id: 1,
            to_guild_bank: false,
            amount: Decimal::new(42_000, 0),
            status: "withdrawn".to_string(),
            r#type: "split_credit".to_string(),
            split_id: Some(1),
            alliance_distribution_key: None,
            source_alliance_tenant_id: None,
            source_alliance_split_id: None,
            created_at: ts("2026-08-18T00:00:00Z"),
            updated_at: ts("2026-08-18T00:00:00Z"),
            requested_at: Some(ts("2026-08-18T00:00:00Z")),
            withdrawn_at: Some(ts("2026-08-19T00:00:00Z")),
        });
        // Requested but not yet withdrawn: ignored.
        raw.transactions.push(transaction::Model {
            id: 2,
            from_user_id: None,
            to_user_id: 1,
            to_guild_bank: false,
            amount: Decimal::new(7_000, 0),
            status: "requested".to_string(),
            r#type: "split_credit".to_string(),
            split_id: None,
            alliance_distribution_key: None,
            source_alliance_tenant_id: None,
            source_alliance_split_id: None,
            created_at: ts("2026-08-18T00:00:00Z"),
            updated_at: ts("2026-08-18T00:00:00Z"),
            requested_at: Some(ts("2026-08-18T00:00:00Z")),
            withdrawn_at: None,
        });

        let economy = compute_economy(&raw, &compute_overview(&[], &HashSet::new()), &[]);
        assert_eq!(economy.split_completed, 95_000);
        assert_eq!(economy.loot_in, 95_000);
        assert_eq!(economy.split_gross_loot, 100_000);
        assert_eq!(economy.split_repair_total, 10_000);
        assert_eq!(economy.split_bags_total, 5_000);
        assert_eq!(economy.split_tax_total, 0);
        assert_eq!(economy.split_net_distributed, 95_000);
        assert_eq!(economy.split_completed_count, 1);
        assert_eq!(economy.split_pending_count, 1);

        let buckets = compute_trends(&raw, &[], &range, "week");
        let week = buckets
            .iter()
            .find(|b| b.week_start == week_start_utc(ts("2026-08-19T00:00:00Z")).to_rfc3339())
            .unwrap();
        assert_eq!(week.loot_in, 95_000);
        assert_eq!(week.gross_loot, 100_000);
        assert_eq!(week.repair_cost, 10_000);
        assert_eq!(week.bags_in, 5_000);
        assert_eq!(week.tax_in, 0);
        assert_eq!(week.net_distributed, 95_000);
        assert_eq!(week.outflow, 42_000);
    }

    #[test]
    fn economy_and_trends_compute_guild_tax_and_repair_from_splits() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let mut raw = empty_raw();
        // Completed split: 200k market - 30k repair + 10k bags = 180k pre-fee.
        // 20% fee = 36k guild tax, 144k net distributed to members.
        raw.splits.push(split::Model {
            id: 10,
            created_by: 1,
            status: "completed".to_string(),
            estimated_market_value: Decimal::new(200_000, 0),
            fee: Decimal::new(20, 0),
            market_tax: Decimal::ZERO,
            repair_value: Decimal::new(30_000, 0),
            bags_value: Decimal::new(10_000, 0),
            net_value: Some(Decimal::new(144_000, 0)),
            note: None,
            event_id: None,
            island_tab_id: None,
            created_at: ts("2026-08-18T00:00:00Z"),
            updated_at: ts("2026-08-18T00:00:00Z"),
            finalized_at: Some(ts("2026-08-19T00:00:00Z")),
            archived_at: None,
            origin_read_only: false,
            needs_resync: false,
            roster_locked: false,
        });

        let economy = compute_economy(&raw, &compute_overview(&[], &HashSet::new()), &[]);
        assert_eq!(economy.split_gross_loot, 200_000);
        assert_eq!(economy.split_repair_total, 30_000);
        assert_eq!(economy.split_bags_total, 10_000);
        assert_eq!(economy.split_completed, 180_000);
        assert_eq!(economy.split_tax_total, 36_000);
        assert_eq!(economy.split_net_distributed, 144_000);
        assert!((economy.split_avg_fee_pct - 20.0).abs() < f64::EPSILON);
        assert_eq!(economy.guild_treasury_net, 36_000);

        let buckets = compute_trends(&raw, &[], &range, "week");
        let week = buckets
            .iter()
            .find(|b| b.week_start == week_start_utc(ts("2026-08-19T00:00:00Z")).to_rfc3339())
            .unwrap();
        assert_eq!(week.gross_loot, 200_000);
        assert_eq!(week.repair_cost, 30_000);
        assert_eq!(week.bags_in, 10_000);
        assert_eq!(week.loot_in, 180_000);
        assert_eq!(week.tax_in, 36_000);
        assert_eq!(week.net_distributed, 144_000);
    }

    /// A fight with one named `BattlePlayer` on our side, contributing their
    /// own kills/deaths/fame — distinct from the fight-wide totals `fight()`
    /// above fills in, since `compute_member_trend` must read the player's
    /// own contribution, not the battle's.
    fn player_fight(
        started_at: &str,
        is_win: bool,
        player_name: &str,
        player_kills: i64,
        player_deaths: i64,
        player_kill_fame: i64,
        silver_lost: i64,
    ) -> Fight {
        Fight {
            our_players: vec![BattlePlayer {
                id: "1".to_string(),
                name: player_name.to_string(),
                guild_id: "g".to_string(),
                guild_name: "Us".to_string(),
                alliance_name: None,
                alliance_id: None,
                kills: player_kills,
                deaths: player_deaths,
                kill_fame: player_kill_fame,
                death_fame: 0,
                item_power: 1000.0,
                is_friendly: false,
                ..Default::default()
            }],
            per_player_loss: HashMap::from([(player_name.to_ascii_lowercase(), silver_lost)]),
            // The fight-wide totals are deliberately different from the
            // player's own figures above, so a test that accidentally reads
            // fight-wide totals instead of the player's own fails loudly.
            ..fight(started_at, is_win, player_kills + 100, player_deaths + 100)
        }
    }

    fn name_to_user(pairs: &[(&str, i64)]) -> HashMap<String, i64> {
        pairs
            .iter()
            .map(|(name, id)| (name.to_ascii_lowercase(), *id))
            .collect()
    }

    #[test]
    fn member_trend_seeds_every_week_even_when_empty() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let buckets = compute_member_trend(&[], &HashMap::new(), 1, &range);
        // Aug 3 (Mon) .. Aug 17 (Mon) inclusive = 3 weekly buckets.
        assert_eq!(buckets.len(), 3);
        assert!(buckets.iter().all(|b| b.fights == 0 && b.win_rate == 0.0));
    }

    #[test]
    fn member_trend_only_counts_fights_this_member_appears_in() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let fights = vec![
            player_fight("2026-08-19T10:00:00Z", true, "Alice", 3, 1, 100_000, 5_000),
            player_fight("2026-08-19T12:00:00Z", false, "Bob", 1, 2, 50_000, 2_000),
        ];
        let names = name_to_user(&[("Alice", 1), ("Bob", 2)]);
        let buckets = compute_member_trend(&fights, &names, 1, &range);
        let week = buckets
            .iter()
            .find(|b| b.week_start == week_start_utc(ts("2026-08-19T00:00:00Z")).to_rfc3339())
            .unwrap();
        assert_eq!(week.fights, 1);
        assert_eq!(week.wins, 1);
        assert_eq!(week.losses, 0);
    }

    #[test]
    fn member_trend_uses_the_players_own_contribution_not_the_whole_fight() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let fights = vec![player_fight(
            "2026-08-19T10:00:00Z",
            true,
            "Alice",
            3,
            1,
            100_000,
            5_000,
        )];
        let names = name_to_user(&[("Alice", 1)]);
        let buckets = compute_member_trend(&fights, &names, 1, &range);
        let week = buckets
            .iter()
            .find(|b| b.week_start == week_start_utc(ts("2026-08-19T00:00:00Z")).to_rfc3339())
            .unwrap();
        // Not 103/101 — the fight-wide totals `player_fight` deliberately
        // inflates to catch exactly this mistake.
        assert_eq!(week.kills, 3);
        assert_eq!(week.deaths, 1);
        assert_eq!(week.kill_fame, 100_000);
        assert_eq!(week.silver_lost, 5_000);
    }

    #[test]
    fn member_trend_win_rate_matches_wins_over_fights() {
        let range = DateRange {
            from: ts("2026-08-03T00:00:00Z"),
            to: ts("2026-08-20T00:00:00Z"),
        };
        let fights = vec![
            player_fight("2026-08-19T10:00:00Z", true, "Alice", 1, 0, 0, 0),
            player_fight("2026-08-19T12:00:00Z", true, "Alice", 1, 0, 0, 0),
            player_fight("2026-08-19T14:00:00Z", false, "Alice", 0, 1, 0, 0),
        ];
        let names = name_to_user(&[("Alice", 1)]);
        let buckets = compute_member_trend(&fights, &names, 1, &range);
        let week = buckets
            .iter()
            .find(|b| b.week_start == week_start_utc(ts("2026-08-19T00:00:00Z")).to_rfc3339())
            .unwrap();
        assert_eq!(week.fights, 3);
        assert_eq!(week.wins, 2);
        assert_eq!(week.losses, 1);
        assert!((week.win_rate - ratio_percent(2, 3)).abs() < f64::EPSILON);
    }

    /// `compute_comps` real-DB coverage: fights are the canonical unit, not
    /// raw `event_battles`/battle segments. These seed through `load` itself
    /// (not a hand-built `RawData`) so the new `fights`/`fight_stats`
    /// queries in `load` are exercised too, not just `compute_comps`'s
    /// in-memory folding.
    mod compute_comps_tests {
        use sea_orm::{ActiveModelTrait, ActiveValue::Set};

        use super::*;
        use backend_entities::comps::comp_category;
        use backend_entities::events::fight_battle;

        async fn seed_db() -> DatabaseConnection {
            backend_migration::testkit::migrated_sqlite().await
        }

        fn report_range() -> DateRange {
            DateRange {
                from: ts("2026-08-01T00:00:00Z"),
                to: ts("2026-08-20T00:00:00Z"),
            }
        }

        async fn insert_test_user(db: &DatabaseConnection) -> i64 {
            user::ActiveModel {
                username: Set("tester".to_string()),
                email: Set(format!("tester-{}@example.com", uuid::Uuid::new_v4())),
                role: Set("User".to_string()),
                created_at: Set(ts("2026-08-01T00:00:00Z")),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert user")
            .id
        }

        async fn insert_test_comp(db: &DatabaseConnection, name: &str) -> i64 {
            let created_by = insert_test_user(db).await;
            let category_id = comp_category::ActiveModel {
                name: Set("Category".to_string()),
                slug: Set(format!("category-{}", uuid::Uuid::new_v4())),
                created_at: Set(ts("2026-08-01T00:00:00Z")),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert comp category")
            .id;
            comp::ActiveModel {
                name: Set(name.to_string()),
                category_id: Set(category_id),
                version: Set(1),
                created_by: Set(created_by),
                created_at: Set(ts("2026-08-01T00:00:00Z")),
                updated_at: Set(ts("2026-08-01T00:00:00Z")),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert comp")
            .id
        }

        async fn insert_test_event(db: &DatabaseConnection, comp_id: i64) -> i64 {
            let created_by = insert_test_user(db).await;
            event::ActiveModel {
                title: Set("Test Event".to_string()),
                comp_id: Set(Some(comp_id)),
                created_by: Set(created_by),
                event_date_utc: Set(ts("2026-08-10T00:00:00Z")),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert event")
            .id
        }

        /// A raw `event_battles` segment, only to document the pre-Fight
        /// data shape a test is guarding against — `compute_comps` no
        /// longer reads this table at all.
        async fn insert_test_event_battle(db: &DatabaseConnection, event_id: i64, battle_id: i64) {
            event_battle::ActiveModel {
                event_id: Set(event_id),
                albionbb_battle_id: Set(battle_id.to_string()),
                battle_started_at: Set(ts("2026-08-10T00:00:00Z")),
                guild_players_count: Set(0),
                fetched_at: Set(ts("2026-08-10T00:00:00Z")),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert event battle");
        }

        async fn insert_test_fight(db: &DatabaseConnection, event_id: i64, outcome: &str) -> i64 {
            fight::ActiveModel {
                event_id: Set(Some(event_id)),
                started_at: Set(ts("2026-08-10T00:00:00Z")),
                outcome: Set(outcome.to_string()),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert fight")
            .id
        }

        async fn link_test_fight_battle(
            db: &DatabaseConnection,
            fight_id: i64,
            battle_id: i64,
            sequence_number: i32,
        ) {
            fight_battle::ActiveModel {
                fight_id: Set(fight_id),
                battle_id: Set(battle_id),
                sequence_number: Set(sequence_number),
                created_at: Set(ts("2026-08-10T00:00:00Z")),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert fight battle");
        }

        async fn insert_test_fight_stat(
            db: &DatabaseConnection,
            fight_id: i64,
            friendly_kills: i64,
            friendly_deaths: i64,
        ) {
            fight_stat::ActiveModel {
                fight_id: Set(fight_id),
                segment_count: Set(1),
                unique_friendly_players: Set(0),
                unique_enemy_players: Set(0),
                friendly_kills: Set(friendly_kills),
                friendly_deaths: Set(friendly_deaths),
                friendly_kill_fame: Set(0),
                enemy_kills: Set(0),
                enemy_deaths: Set(0),
                enemy_kill_fame: Set(0),
                avg_friendly_item_power: Set(0.0),
                avg_enemy_item_power: Set(0.0),
                friendly_estimated_loss: Set(0),
                enemy_estimated_loss: Set(0),
                computed_at: Set(ts("2026-08-10T00:00:00Z")),
                created_at: Set(ts("2026-08-10T00:00:00Z")),
                updated_at: Set(ts("2026-08-10T00:00:00Z")),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert fight stat");
        }

        fn comp_row(rows: &[CompRow], comp_id: i64) -> &CompRow {
            rows.iter()
                .find(|r| r.comp_id == comp_id)
                .expect("comp row present")
        }

        /// The double-count fix: one event's engagement is ONE Fight split
        /// into TWO `event_battles`/`fight_battles` segments. The old
        /// implementation summed per raw `event_battles` row (2 segments ->
        /// wins counted twice, kills/deaths summed twice); the new one must
        /// count the underlying Fight exactly once.
        #[tokio::test]
        async fn compute_comps_counts_one_fight_once_despite_two_segments() {
            let db = seed_db().await;
            let comp_id = insert_test_comp(&db, "Comp A").await;
            let event_id = insert_test_event(&db, comp_id).await;
            insert_test_event_battle(&db, event_id, 100).await;
            insert_test_event_battle(&db, event_id, 101).await;
            let fight_id = insert_test_fight(&db, event_id, "victory").await;
            link_test_fight_battle(&db, fight_id, 100, 1).await;
            link_test_fight_battle(&db, fight_id, 101, 2).await;
            insert_test_fight_stat(&db, fight_id, 10, 3).await;

            let raw = load(&db, report_range()).await.expect("load");
            let rows = compute_comps(&raw, &[]);

            let row = comp_row(&rows, comp_id);
            assert_eq!(row.fights, 1, "one Fight, not two segments");
            assert_eq!(row.wins, 1);
            assert_eq!(row.losses, 0);
            assert!((row.win_rate - 100.0).abs() < f64::EPSILON);
            assert_eq!(row.kills, 10, "not double-counted across segments");
            assert_eq!(row.deaths, 3);
        }

        /// A Fight whose outcome is still `"unknown"` (never recomputed by
        /// `fight_analytics`) counts toward the sample size (`fights`) but
        /// is excluded from wins, losses, and the `win_rate` denominator.
        #[tokio::test]
        async fn compute_comps_excludes_unknown_outcome_from_win_rate_but_counts_the_fight() {
            let db = seed_db().await;
            let comp_id = insert_test_comp(&db, "Comp B").await;
            let event_id = insert_test_event(&db, comp_id).await;

            let won_fight = insert_test_fight(&db, event_id, "victory").await;
            insert_test_fight_stat(&db, won_fight, 4, 1).await;

            // Never recomputed: no fight_stat row at all for this one.
            insert_test_fight(&db, event_id, "unknown").await;

            let raw = load(&db, report_range()).await.expect("load");
            let rows = compute_comps(&raw, &[]);

            let row = comp_row(&rows, comp_id);
            assert_eq!(row.fights, 2, "both fights count toward sample size");
            assert_eq!(row.wins, 1);
            assert_eq!(row.losses, 0);
            assert!(
                (row.win_rate - 100.0).abs() < f64::EPSILON,
                "unknown outcome excluded from the win_rate denominator"
            );
            assert_eq!(row.kills, 4, "the never-recomputed fight contributes 0");
            assert_eq!(row.deaths, 1);
        }

        /// `"defeat"` is a loss while `"draw"` is not; kills/deaths still fold
        /// in from each fight's `fight_stat` row.
        #[tokio::test]
        async fn compute_comps_does_not_count_draw_as_loss() {
            let db = seed_db().await;
            let comp_id = insert_test_comp(&db, "Comp C").await;
            let event_id = insert_test_event(&db, comp_id).await;

            let defeat = insert_test_fight(&db, event_id, "defeat").await;
            insert_test_fight_stat(&db, defeat, 2, 5).await;
            let draw = insert_test_fight(&db, event_id, "draw").await;
            insert_test_fight_stat(&db, draw, 3, 3).await;

            let raw = load(&db, report_range()).await.expect("load");
            let rows = compute_comps(&raw, &[]);

            let row = comp_row(&rows, comp_id);
            assert_eq!(row.fights, 2);
            assert_eq!(row.wins, 0);
            assert_eq!(row.losses, 1);
            assert!((row.win_rate - 0.0).abs() < f64::EPSILON);
            assert_eq!(row.kills, 5);
            assert_eq!(row.deaths, 8);
        }

        #[tokio::test]
        async fn load_includes_snapshots_for_event_fights_outside_date_range() {
            let db = seed_db().await;
            let comp_id = insert_test_comp(&db, "Late Night Comp").await;
            let event_id = insert_test_event(&db, comp_id).await;
            let fight_id = insert_test_fight(&db, event_id, "victory").await;
            link_test_fight_battle(&db, fight_id, 999, 1).await;

            snapshot::ActiveModel {
                battle_id: Set(999),
                start_time: Set(ts("2026-08-25T02:00:00Z")),
                end_time: Set(None),
                total_players: Set(10),
                total_kills: Set(5),
                total_fame: Set(1000),
                guilds_json: Set("[]".to_string()),
                players_json: Set("[]".to_string()),
                kills_json: Set("[]".to_string()),
                losses_json: Set("{\"total_estimated_loss\": 0, \"players\": []}".to_string()),
                fetched_at: Set(ts("2026-08-25T03:00:00Z")),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert late night snapshot");

            let raw = load(&db, report_range()).await.expect("load");
            assert!(
                raw.snapshots.iter().any(|s| s.battle_id == 999),
                "snapshot for event fight battle crossing range boundary must be included"
            );
        }
    }
}
