//! Deeper views over the same canonical fights: the Fights, Mass, Opponents (rivals) and
//! Kills & deaths tabs of Intel, plus the teammates and victims of a member's page.
//!
//! Like the rest of [`super`], every figure is read from tables the battle pipeline already
//! normalized (`fights`, `fight_stats`, `battle_player_stats`, `battle_guild_stats`,
//! `battle_kills`, `battle_kill_items`); nothing calls Albion and no snapshot JSON is parsed.
//!
//! - [`build_fights`]: every fight of the period with first blood, healers and tanks lost,
//!   enemy guilds and duration, the win factors and when in a fight the kills happen.
//! - [`build_mass`]: when we mass (weekday × hour), sessions with their length, turnout per
//!   fight, and who shows up (members, inseparable pairs, absent members).
//! - [`build_rivals`]: our record against every enemy guild and alliance met, and how often we
//!   met the five most frequent ones week by week.
//! - [`build_killboard`]: our kills and deaths by day and hour, leaderboards, weapons, item
//!   power gaps, roles, items lost and the richest kills.
//!
//! A kill's side is decided by [`crate::killers::side_of`] against the battle's friendly player
//! keys, so allies count as us, exactly as on the killers ledger.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Timelike, Utc};
use sea_orm::prelude::DateTimeWithTimeZone;
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QuerySelect};
use serde::Serialize;
use utoipa::ToSchema;

use super::{
    Appearances, DataQuality, FightFact, Identity, IntelFightRow, People, PeriodView, RhythmCell,
    SESSION_GAP_MINUTES, Tally, WinFactor, Window, chunks, collect_appearances, comp_names,
    data_quality, earliest_of, fight_row, load_facts, rhythm_of, week_axis, week_start,
    win_factors_of,
};
use crate::comp_analysis::{GroupRecord, RoleCount};
use crate::killers::{KillSide, side_of};
use crate::member_life::{KILLERS_LIMIT, KillerShare, MemberDeaths};
use crate::report::WeaponShare;
use backend_battles::battles::outcome::BattleOutcome;
use backend_battles::battles::roles::{ROLE_UNKNOWN, ROLE_UNOBSERVED, normalize_item_id};
use backend_core::errors::AppError;
use backend_core::ratios::ratio_percent;
use backend_entities::battles_evidence::{
    battle_guild_stat, battle_kill, battle_kill_item, battle_player_stat,
};
use backend_entities::events::fight;

/// Fights listed on the Fights tab.
pub const FIGHTS_LIMIT: usize = 500;
/// Last minute bucket of the kill timing chart; it holds that minute and everything later.
pub const KILL_MINUTE_CAP: i64 = 30;
/// Sessions listed on the Mass tab.
pub const MASS_SESSIONS_LIMIT: usize = 200;
/// Fights on the turnout chart (the latest ones).
pub const TURNOUT_LIMIT: usize = 1000;
/// Pairs of members listed.
pub const PAIRS_LIMIT: usize = 20;
/// Fewest shared fights for a pair to be listed.
pub const PAIR_MIN_FIGHTS: i64 = 3;
/// Enemy guilds listed on the rivals view.
pub const RIVAL_GUILDS_LIMIT: usize = 100;
/// Enemy alliances listed on the rivals view.
pub const RIVAL_ALLIANCES_LIMIT: usize = 30;
/// Guilds on the rival calendar.
pub const CALENDAR_GUILDS: usize = 5;
/// Rows of each killboard leaderboard.
pub const KILL_COUNTS_LIMIT: usize = 15;
/// Weapons listed per killboard weapon card.
pub const KILL_WEAPONS_LIMIT: usize = 12;
/// Weapons listed for the healer kills.
pub const HEALER_WEAPONS_LIMIT: usize = 8;
/// Items listed as lost.
pub const ITEMS_LOST_LIMIT: usize = 20;
/// Kills listed as richest / costliest.
pub const RICH_KILLS_LIMIT: usize = 10;
/// Teammates listed on a member page.
pub const TEAMMATES_LIMIT: usize = 10;
/// Item power gap buckets (killer minus victim), in display order.
pub const IP_BUCKETS: [&str; 8] = [
    "<-200",
    "-200..-100",
    "-100..-50",
    "-50..0",
    "0..50",
    "50..100",
    "100..200",
    "200+",
];

// ---------------------------------------------------------------------------------------------
// Response types
// ---------------------------------------------------------------------------------------------

/// Which side of a fight something happened to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum FightSide {
    Us,
    Them,
}

/// One fight with the details the Fights tab analyses.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FightInsight {
    pub fight: IntelFightRow,
    /// The side of the first stored kill; `None` when no kill was stored.
    pub first_blood: Option<FightSide>,
    /// Our players with the healer role who died.
    pub healers_lost: i64,
    /// Our players with the tank role who died.
    pub tanks_lost: i64,
    /// Enemy players with the healer role we killed.
    pub healers_killed: i64,
    /// Distinct enemy guilds in the fight.
    pub enemy_guilds: i64,
    /// Their names, sorted, so a client can filter on any guild we faced (not just the main
    /// opponent).
    pub enemy_guild_names: Vec<String>,
    /// Distinct enemy alliance names, sorted.
    pub enemy_alliances: Vec<String>,
    /// From the start to the stored end (or the last kill), in minutes; `None` when unknown.
    pub duration_minutes: Option<f64>,
}

/// Kills in one minute after the fights' start, all fights pooled.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct KillMinute {
    /// Minutes since the fight started; [`KILL_MINUTE_CAP`] means that minute or later.
    pub minute: i64,
    pub our_kills: i64,
    pub our_deaths: i64,
}

/// `GET /api/intel/fights`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct IntelFights {
    pub period: PeriodView,
    /// Fights in the period (the list is capped at [`FIGHTS_LIMIT`]).
    pub total: i64,
    /// Newest first.
    pub fights: Vec<FightInsight>,
    pub win_factors: Vec<WinFactor>,
    pub kill_minutes: Vec<KillMinute>,
    pub data_quality: DataQuality,
}

/// One mass session: fights less than [`SESSION_GAP_MINUTES`] apart.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MassSession {
    /// Start of the first fight, RFC 3339.
    pub started_at: String,
    /// Start of the last fight, RFC 3339.
    pub last_fight_at: String,
    pub fights: i64,
    pub wins: i64,
    pub losses: i64,
    pub draws: i64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    pub peak_players: Option<i64>,
    /// Start of the first fight to the end of the last one (its start when no end is stored).
    pub duration_minutes: f64,
    /// Distinct members seen in the session.
    pub members: i64,
}

/// Turnout of one fight.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TurnoutPoint {
    pub fight_id: i64,
    pub started_at: String,
    pub outcome: BattleOutcome,
    pub our_players: Option<i64>,
    pub enemy_players: Option<i64>,
}

/// One member's presence in the period's fights.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MassMember {
    pub user_id: i64,
    pub username: String,
    pub albion_name: Option<String>,
    pub fights: i64,
    /// Sessions the member showed up to.
    pub sessions: i64,
    /// `sessions / session_count` as `0..=100`; `None` without sessions.
    pub session_rate: Option<f64>,
    pub wins: i64,
    pub decided: i64,
    pub win_rate: Option<f64>,
    pub first_seen: Option<String>,
    pub last_seen: Option<String>,
    /// Fights per UTC hour, 24 entries.
    pub hours: Vec<i64>,
    /// Fights per weekday, Monday first, 7 entries.
    pub weekdays: Vec<i64>,
}

/// Two members and the fights they shared.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MassPair {
    pub a_id: i64,
    pub a_name: String,
    pub b_id: i64,
    pub b_name: String,
    /// The shared fights and our record in them.
    #[serde(flatten)]
    pub record: GroupRecord,
}

/// An active member with no fight in the period.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AbsentMember {
    pub user_id: i64,
    pub username: String,
    pub albion_name: Option<String>,
    pub linked: bool,
}

/// `GET /api/intel/mass`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct IntelMass {
    pub period: PeriodView,
    /// `all` with `intel.report.view`; `self` when the member lists hold only the caller.
    pub scope: String,
    pub rhythm: Vec<RhythmCell>,
    /// Newest first, capped at [`MASS_SESSIONS_LIMIT`].
    pub sessions: Vec<MassSession>,
    pub session_count: i64,
    /// Oldest first, the latest [`TURNOUT_LIMIT`] fights.
    pub turnout: Vec<TurnoutPoint>,
    pub members: Vec<MassMember>,
    /// Most shared fights first; empty for `self`.
    pub pairs: Vec<MassPair>,
    /// Empty for `self`.
    pub absent: Vec<AbsentMember>,
}

/// Our record against one enemy guild over the period.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RivalGuild {
    pub name: String,
    pub alliance: Option<String>,
    /// Fights met and our record in them.
    #[serde(flatten)]
    pub record: GroupRecord,
    /// Fights where it was the main opponent.
    pub main_fights: i64,
    pub losses: i64,
    pub draws: i64,
    /// Their players we killed.
    pub our_kills: i64,
    /// Our players they killed.
    pub their_kills: i64,
    /// Fame we took from them.
    pub kill_fame: i64,
    /// Fame they took from us.
    pub death_fame: i64,
    /// Their mean players per fight met.
    pub avg_players: Option<f64>,
    pub avg_item_power: Option<f64>,
    pub last_met: String,
}

/// Our record against one enemy alliance.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RivalAlliance {
    pub name: String,
    #[serde(flatten)]
    pub record: GroupRecord,
    /// Distinct guilds of the alliance met.
    pub guilds: i64,
    pub our_kills: i64,
    pub their_kills: i64,
    /// Mean players of the alliance per fight met.
    pub avg_players: Option<f64>,
}

/// Fights against the most met guilds in one week.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RivalWeek {
    /// Monday 00:00 UTC, RFC 3339.
    pub week_start: String,
    /// One count per guild of [`RivalCalendar::top`], same order.
    pub counts: Vec<i64>,
}

/// How often we met the most frequent rivals, week by week.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct RivalCalendar {
    pub top: Vec<String>,
    pub weeks: Vec<RivalWeek>,
}

/// `GET /api/intel/rivals`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct IntelRivals {
    pub period: PeriodView,
    /// Most fights met first.
    pub guilds: Vec<RivalGuild>,
    pub alliances: Vec<RivalAlliance>,
    pub calendar: RivalCalendar,
}

/// Kills, deaths and fame of one UTC day.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct KillDay {
    /// `YYYY-MM-DD`.
    pub day: String,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    pub death_fame: i64,
}

/// Kills and deaths in one UTC hour.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct KillHour {
    pub hour: i64,
    pub kills: i64,
    pub deaths: i64,
}

/// One of our players and a count (kills, last hits or deaths) with the fame involved.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct KillCount {
    pub name: String,
    /// The member, when the character is linked.
    pub user_id: Option<i64>,
    pub count: i64,
    pub fame: i64,
}

/// Kills in one item power gap bucket (killer minus victim).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct IpBucket {
    pub bucket: String,
    pub count: i64,
}

/// An item lost on our deaths.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ItemLoss {
    /// Item id without tier and enchantment.
    pub item: String,
    /// Upstream equipment slot (`MainHand`, `Armor`, ...).
    pub slot: String,
    /// Deaths it was lost on.
    pub count: i64,
}

/// One kill worth showing. Enemy player names are `None` without `intel.opponents.view`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RichKill {
    pub fight_id: Option<i64>,
    pub occurred_at: String,
    pub killer: Option<String>,
    pub killer_guild: Option<String>,
    pub victim: Option<String>,
    pub victim_guild: Option<String>,
    pub fame: i64,
    pub killer_item_power: f64,
    pub victim_item_power: f64,
    /// The credited killer's weapon, tier stripped.
    pub weapon: Option<String>,
}

/// `GET /api/intel/killboard`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct IntelKillboard {
    pub period: PeriodView,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    pub death_fame: i64,
    pub avg_victim_ip: Option<f64>,
    pub avg_ip_at_death: Option<f64>,
    /// Days with activity, oldest first.
    pub daily: Vec<KillDay>,
    /// 24 entries.
    pub hourly: Vec<KillHour>,
    pub top_killers: Vec<KillCount>,
    pub last_hits: Vec<KillCount>,
    pub deaths_by_member: Vec<KillCount>,
    /// Our credited killers' weapons.
    pub kills_with: Vec<WeaponShare>,
    /// What our players held when they died.
    pub held_at_death: Vec<WeaponShare>,
    pub ip_gap_at_kill: Vec<IpBucket>,
    pub ip_gap_at_death: Vec<IpBucket>,
    pub victim_roles: Vec<RoleCount>,
    pub death_roles: Vec<RoleCount>,
    pub healer_kills: i64,
    pub healer_kill_weapons: Vec<WeaponShare>,
    pub items_lost: Vec<ItemLoss>,
    pub richest_kills: Vec<RichKill>,
    pub costliest_deaths: Vec<RichKill>,
}

/// A member who shared fights with another.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct Teammate {
    pub user_id: i64,
    pub username: String,
    pub albion_name: Option<String>,
    /// The shared fights and our record in them.
    #[serde(flatten)]
    pub record: GroupRecord,
}

// ---------------------------------------------------------------------------------------------
// Evidence: the battle rows behind a set of fights
// ---------------------------------------------------------------------------------------------

/// One player in one battle: role and main hand (the side lives in `Evidence::friendly`).
#[derive(Debug, Clone, Default)]
struct PlayerLine {
    /// A known role, never `unknown` or `unobserved`.
    role: Option<String>,
    /// Main hand, tier stripped.
    weapon: Option<String>,
}

/// The player lines and kills of a set of fights, loaded once.
#[derive(Debug, Default)]
struct Evidence {
    fight_of_battle: HashMap<i64, i64>,
    /// Battle -> friendly player keys.
    friendly: HashMap<i64, HashSet<String>>,
    /// `(battle, player key)` -> line.
    players: HashMap<(i64, String), PlayerLine>,
    /// Fight -> distinct enemy guild names.
    enemy_guilds: HashMap<i64, HashSet<String>>,
    /// Fight -> distinct enemy alliance names.
    enemy_alliances: HashMap<i64, HashSet<String>>,
    kills: Vec<battle_kill::Model>,
}

/// A set's members, sorted.
fn sorted(set: Option<&HashSet<String>>) -> Vec<String> {
    let mut names: Vec<String> = set.into_iter().flatten().cloned().collect();
    names.sort_unstable();
    names
}

fn known_role(role: Option<&str>) -> Option<String> {
    role.map(str::trim)
        .filter(|role| !role.is_empty() && *role != ROLE_UNKNOWN && *role != ROLE_UNOBSERVED)
        .map(str::to_owned)
}

fn weapon_of(item: Option<&str>) -> Option<String> {
    item.map(normalize_item_id)
        .filter(|weapon| !weapon.is_empty())
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// The Albion id a stored player key carries, if it is not a name fallback.
fn id_of(key: &str) -> Option<&str> {
    (!key.starts_with("name:")).then_some(key)
}

impl Evidence {
    async fn load(db: &DatabaseConnection, facts: &[FightFact]) -> Result<Self, AppError> {
        let mut evidence = Self::default();
        for fact in facts {
            for battle_id in &fact.battle_ids {
                evidence.fight_of_battle.insert(*battle_id, fact.id);
            }
        }
        let battle_ids: Vec<i64> = evidence.fight_of_battle.keys().copied().collect();
        for chunk in chunks(&battle_ids) {
            for row in battle_player_stat::Entity::find()
                .filter(battle_player_stat::Column::BattleId.is_in(chunk.clone()))
                .all(db)
                .await?
            {
                if row.is_friendly {
                    evidence
                        .friendly
                        .entry(row.battle_id)
                        .or_default()
                        .insert(row.player_key.clone());
                } else if let Some(fight_id) = evidence.fight_of_battle.get(&row.battle_id) {
                    if let Some(guild) = non_empty(Some(row.guild_name.as_str())) {
                        evidence
                            .enemy_guilds
                            .entry(*fight_id)
                            .or_default()
                            .insert(guild);
                    }
                    if let Some(alliance) = non_empty(row.alliance_name.as_deref()) {
                        evidence
                            .enemy_alliances
                            .entry(*fight_id)
                            .or_default()
                            .insert(alliance);
                    }
                }
                evidence.players.insert(
                    (row.battle_id, row.player_key),
                    PlayerLine {
                        role: known_role(row.role.as_deref()),
                        weapon: weapon_of(row.main_hand_item_id.as_deref()),
                    },
                );
            }
            evidence.kills.extend(
                battle_kill::Entity::find()
                    .filter(battle_kill::Column::BattleId.is_in(chunk))
                    .all(db)
                    .await?,
            );
        }
        evidence
            .kills
            .sort_by(|a, b| a.occurred_at.cmp(&b.occurred_at).then(a.id.cmp(&b.id)));
        Ok(evidence)
    }

    fn side(&self, kill: &battle_kill::Model) -> KillSide {
        self.friendly
            .get(&kill.battle_id)
            .map_or(KillSide::Neither, |keys| side_of(kill, keys))
    }

    fn line(&self, battle_id: i64, key: &str) -> Option<&PlayerLine> {
        self.players.get(&(battle_id, key.to_owned()))
    }

    /// The victim's known role, or [`ROLE_UNKNOWN`].
    fn victim_role(&self, kill: &battle_kill::Model) -> &str {
        self.line(kill.battle_id, &kill.victim_player_key)
            .and_then(|line| line.role.as_deref())
            .unwrap_or(ROLE_UNKNOWN)
    }

    fn fight_of(&self, kill: &battle_kill::Model) -> Option<i64> {
        self.fight_of_battle.get(&kill.battle_id).copied()
    }
}

/// The stored end of each fight, where there is one.
async fn load_ended_at(
    db: &DatabaseConnection,
    facts: &[FightFact],
) -> Result<HashMap<i64, DateTimeWithTimeZone>, AppError> {
    let ids: Vec<i64> = facts.iter().map(|fact| fact.id).collect();
    let mut ended = HashMap::new();
    for chunk in chunks(&ids) {
        let rows: Vec<(i64, Option<DateTimeWithTimeZone>)> = fight::Entity::find()
            .select_only()
            .column(fight::Column::Id)
            .column(fight::Column::EndedAt)
            .filter(fight::Column::Id.is_in(chunk))
            .into_tuple()
            .all(db)
            .await?;
        for (id, ended_at) in rows {
            if let Some(ended_at) = ended_at {
                ended.insert(id, ended_at);
            }
        }
    }
    Ok(ended)
}

#[allow(clippy::cast_precision_loss)]
fn minutes_between(from: DateTimeWithTimeZone, to: DateTimeWithTimeZone) -> f64 {
    let seconds = (to - from).num_seconds().max(0);
    (seconds as f64 / 60.0 * 10.0).round() / 10.0
}

#[allow(clippy::cast_precision_loss)]
fn mean(sum: f64, count: i64) -> Option<f64> {
    (count > 0).then(|| sum / count as f64)
}

fn count_of(len: usize) -> i64 {
    i64::try_from(len).unwrap_or(i64::MAX)
}

/// Role counts, unknown last, the rest by count.
fn role_counts(counts: HashMap<String, i64>) -> Vec<RoleCount> {
    let mut rows: Vec<RoleCount> = counts
        .into_iter()
        .filter(|(_, count)| *count > 0)
        .map(|(role, count)| RoleCount { role, count })
        .collect();
    rows.sort_by(|a, b| {
        (a.role == ROLE_UNKNOWN)
            .cmp(&(b.role == ROLE_UNKNOWN))
            .then(b.count.cmp(&a.count))
            .then_with(|| a.role.cmp(&b.role))
    });
    rows
}

fn weapon_shares(counts: HashMap<String, i64>, limit: usize) -> Vec<WeaponShare> {
    let mut rows: Vec<WeaponShare> = counts
        .into_iter()
        .map(|(weapon, count)| WeaponShare { weapon, count })
        .collect();
    rows.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.weapon.cmp(&b.weapon)));
    rows.truncate(limit);
    rows
}

// ---------------------------------------------------------------------------------------------
// Fights
// ---------------------------------------------------------------------------------------------

/// What the stored kills say about one fight.
#[derive(Debug, Clone, Default)]
struct FightKills {
    first_blood: Option<FightSide>,
    last_kill_at: Option<DateTimeWithTimeZone>,
    healers_lost: i64,
    tanks_lost: i64,
    healers_killed: i64,
}

/// The minute bucket of a kill `offset_seconds` after the fight's start.
pub fn minute_bucket(offset_seconds: i64) -> i64 {
    (offset_seconds.max(0) / 60).min(KILL_MINUTE_CAP)
}

/// Pools `(minute, side)` kills into one row per minute, `0..=KILL_MINUTE_CAP`.
pub fn kill_minutes(kills: impl IntoIterator<Item = (i64, KillSide)>) -> Vec<KillMinute> {
    let mut rows: Vec<KillMinute> = (0..=KILL_MINUTE_CAP)
        .map(|minute| KillMinute {
            minute,
            ..KillMinute::default()
        })
        .collect();
    for (minute, side) in kills {
        let Some(row) = usize::try_from(minute.clamp(0, KILL_MINUTE_CAP))
            .ok()
            .and_then(|index| rows.get_mut(index))
        else {
            continue;
        };
        match side {
            KillSide::ByUs => row.our_kills += 1,
            KillSide::AgainstUs => row.our_deaths += 1,
            KillSide::Neither => {}
        }
    }
    rows
}

/// Every fight of the period with its kill details, the win factors and the kill timing.
///
/// `participant` keeps only the fights that member took part in (through their linked Albion
/// character), before the list is capped, so every figure describes that subset.
pub async fn build_fights(
    db: &DatabaseConnection,
    window: &Window,
    financials: bool,
    participant: Option<i64>,
) -> Result<IntelFights, AppError> {
    let mut facts = load_facts(db, window, true).await?;
    if let Some(user_id) = participant {
        let people = People::load(db).await?;
        let identity = Identity::new(&people.users, &people.links);
        let appearances = collect_appearances(db, &facts, &identity).await?;
        let attended: HashSet<i64> = appearances
            .by_user
            .get(&user_id)
            .map(|fights| fights.keys().copied().collect())
            .unwrap_or_default();
        facts.retain(|fact| attended.contains(&fact.id));
    }
    let names = comp_names(db, &facts).await?;
    let evidence = Evidence::load(db, &facts).await?;
    let ended = load_ended_at(db, &facts).await?;
    let started: HashMap<i64, DateTimeWithTimeZone> = facts
        .iter()
        .map(|fact| (fact.id, fact.started_at))
        .collect();

    let mut per_fight: HashMap<i64, FightKills> = HashMap::new();
    let mut timing: Vec<(i64, KillSide)> = Vec::new();
    for kill in &evidence.kills {
        let Some(fight_id) = evidence.fight_of(kill) else {
            continue;
        };
        let side = evidence.side(kill);
        let entry = per_fight.entry(fight_id).or_default();
        entry.last_kill_at = Some(
            entry
                .last_kill_at
                .map_or(kill.occurred_at, |at| at.max(kill.occurred_at)),
        );
        let role = evidence.victim_role(kill);
        match side {
            KillSide::AgainstUs => {
                if entry.first_blood.is_none() {
                    entry.first_blood = Some(FightSide::Them);
                }
                entry.healers_lost += i64::from(role == "healer");
                entry.tanks_lost += i64::from(role == "tank");
            }
            KillSide::ByUs => {
                if entry.first_blood.is_none() {
                    entry.first_blood = Some(FightSide::Us);
                }
                entry.healers_killed += i64::from(role == "healer");
            }
            KillSide::Neither => continue,
        }
        if let Some(start) = started.get(&fight_id) {
            timing.push((
                minute_bucket((kill.occurred_at - *start).num_seconds()),
                side,
            ));
        }
    }

    let fights = facts
        .iter()
        .take(FIGHTS_LIMIT)
        .map(|fact| {
            let kills = per_fight.get(&fact.id).cloned().unwrap_or_default();
            let end = ended.get(&fact.id).copied().or(kills.last_kill_at);
            FightInsight {
                fight: fight_row(fact, &names, financials),
                first_blood: kills.first_blood,
                healers_lost: kills.healers_lost,
                tanks_lost: kills.tanks_lost,
                healers_killed: kills.healers_killed,
                enemy_guilds: evidence
                    .enemy_guilds
                    .get(&fact.id)
                    .map_or(0, |guilds| count_of(guilds.len())),
                enemy_guild_names: sorted(evidence.enemy_guilds.get(&fact.id)),
                enemy_alliances: sorted(evidence.enemy_alliances.get(&fact.id)),
                duration_minutes: end.map(|end| minutes_between(fact.started_at, end)),
            }
        })
        .collect();

    Ok(IntelFights {
        period: window.view(earliest_of(&facts)),
        total: count_of(facts.len()),
        fights,
        win_factors: win_factors_of(&facts),
        kill_minutes: kill_minutes(timing),
        data_quality: data_quality(&facts),
    })
}

// ---------------------------------------------------------------------------------------------
// Mass
// ---------------------------------------------------------------------------------------------

/// Groups fights (any order) into sessions, oldest first; each group is oldest first.
///
/// Same rule as the overview's sessions: a fight joins the session when it starts at most
/// [`SESSION_GAP_MINUTES`] after the previous fight's start.
fn group_sessions(facts: &[FightFact]) -> Vec<Vec<&FightFact>> {
    let mut ordered: Vec<&FightFact> = facts.iter().collect();
    ordered.sort_by_key(|fact| (fact.started_at, fact.id));
    let gap = chrono::Duration::minutes(SESSION_GAP_MINUTES);
    let mut groups: Vec<Vec<&FightFact>> = Vec::new();
    for fact in ordered {
        match groups.last_mut() {
            Some(group)
                if group
                    .last()
                    .is_some_and(|last| fact.started_at - last.started_at <= gap) =>
            {
                group.push(fact);
            }
            _ => groups.push(vec![fact]),
        }
    }
    groups
}

/// Every pair of members sharing fights, keyed `(lower id, higher id)`, with our record.
pub fn shared_pairs(
    members_by_fight: &HashMap<i64, Vec<i64>>,
    outcomes: &HashMap<i64, BattleOutcome>,
) -> HashMap<(i64, i64), GroupRecord> {
    let mut pairs: HashMap<(i64, i64), GroupRecord> = HashMap::new();
    for (fight_id, members) in members_by_fight {
        let Some(outcome) = outcomes.get(fight_id).copied() else {
            continue;
        };
        let mut sorted = members.clone();
        sorted.sort_unstable();
        sorted.dedup();
        for (index, a) in sorted.iter().enumerate() {
            for b in &sorted[index + 1..] {
                pairs.entry((*a, *b)).or_default().add(outcome);
            }
        }
    }
    pairs
}

/// The pairs worth listing: at least [`PAIR_MIN_FIGHTS`] shared fights, most first, then the
/// better win rate.
pub fn top_pairs(pairs: HashMap<(i64, i64), GroupRecord>) -> Vec<((i64, i64), GroupRecord)> {
    let mut rows: Vec<((i64, i64), GroupRecord)> = pairs
        .into_iter()
        .filter(|(_, record)| record.fights >= PAIR_MIN_FIGHTS)
        .collect();
    rows.sort_by(|a, b| {
        b.1.fights
            .cmp(&a.1.fights)
            .then(
                b.1.win_rate
                    .unwrap_or(-1.0)
                    .partial_cmp(&a.1.win_rate.unwrap_or(-1.0))
                    .unwrap_or(std::cmp::Ordering::Equal),
            )
            .then(a.0.cmp(&b.0))
    });
    rows.truncate(PAIRS_LIMIT);
    rows
}

/// When we mass, how long, how many of us, and who shows up.
#[allow(clippy::too_many_lines)]
pub async fn build_mass(
    db: &DatabaseConnection,
    window: &Window,
    only_user: Option<i64>,
) -> Result<IntelMass, AppError> {
    let facts = load_facts(db, window, false).await?;
    let people = People::load(db).await?;
    let identity = Identity::new(&people.users, &people.links);
    let appearances = collect_appearances(db, &facts, &identity).await?;
    let ended = load_ended_at(db, &facts).await?;
    let facts_by_id: HashMap<i64, &FightFact> = facts.iter().map(|fact| (fact.id, fact)).collect();

    let mut members_by_fight: HashMap<i64, Vec<i64>> = HashMap::new();
    for (user_id, fights) in &appearances.by_user {
        for fight_id in fights.keys() {
            members_by_fight
                .entry(*fight_id)
                .or_default()
                .push(*user_id);
        }
    }

    let groups = group_sessions(&facts);
    let session_count = count_of(groups.len());
    let mut session_of_fight: HashMap<i64, usize> = HashMap::new();
    for (index, group) in groups.iter().enumerate() {
        for fact in group {
            session_of_fight.insert(fact.id, index);
        }
    }
    let sessions: Vec<MassSession> = groups
        .iter()
        .rev()
        .take(MASS_SESSIONS_LIMIT)
        .filter_map(|group| {
            let first = group.first()?;
            let last = group.last()?;
            let mut tally = Tally::default();
            let mut members: HashSet<i64> = HashSet::new();
            let mut end = first.started_at;
            for fact in group {
                tally.add(fact);
                end = end.max(ended.get(&fact.id).copied().unwrap_or(fact.started_at));
                if let Some(ids) = members_by_fight.get(&fact.id) {
                    members.extend(ids.iter().copied());
                }
            }
            Some(MassSession {
                started_at: first.started_at.to_rfc3339(),
                last_fight_at: last.started_at.to_rfc3339(),
                fights: tally.fights,
                wins: tally.wins,
                losses: tally.losses,
                draws: tally.draws,
                kills: tally.kills,
                deaths: tally.deaths,
                kill_fame: tally.kill_fame,
                peak_players: group
                    .iter()
                    .filter_map(|fact| fact.stats.map(|s| s.players))
                    .max(),
                duration_minutes: minutes_between(first.started_at, end),
                members: count_of(members.len()),
            })
        })
        .collect();

    let mut turnout: Vec<TurnoutPoint> = facts
        .iter()
        .take(TURNOUT_LIMIT)
        .map(|fact| TurnoutPoint {
            fight_id: fact.id,
            started_at: fact.started_at.to_rfc3339(),
            outcome: fact.outcome,
            our_players: fact.stats.map(|s| s.players),
            enemy_players: fact.stats.map(|s| s.enemy_players),
        })
        .collect();
    turnout.reverse();

    let mut members: Vec<MassMember> = people
        .users
        .iter()
        .filter(|account| only_user.is_none_or(|id| account.id == id))
        .filter_map(|account| {
            let fights = appearances.by_user.get(&account.id);
            let attended: Vec<&FightFact> = fights
                .into_iter()
                .flat_map(|lines| lines.keys())
                .filter_map(|id| facts_by_id.get(id).copied())
                .collect();
            if only_user.is_none() && attended.is_empty() {
                return None;
            }
            let mut record = GroupRecord::default();
            let mut hours = vec![0_i64; 24];
            let mut weekdays = vec![0_i64; 7];
            let mut sessions: HashSet<usize> = HashSet::new();
            for fact in &attended {
                record.add(fact.outcome);
                let at = fact.started_at.with_timezone(&Utc);
                if let Some(slot) = usize::try_from(at.hour())
                    .ok()
                    .and_then(|h| hours.get_mut(h))
                {
                    *slot += 1;
                }
                if let Some(slot) = usize::try_from(at.weekday().num_days_from_monday())
                    .ok()
                    .and_then(|d| weekdays.get_mut(d))
                {
                    *slot += 1;
                }
                if let Some(index) = session_of_fight.get(&fact.id) {
                    sessions.insert(*index);
                }
            }
            let sessions = count_of(sessions.len());
            let link = people.link_of(account);
            Some(MassMember {
                user_id: account.id,
                username: account.username.clone(),
                albion_name: link.map(|l| l.albion_player_name.clone()),
                fights: record.fights,
                sessions,
                session_rate: (session_count > 0).then(|| ratio_percent(sessions, session_count)),
                wins: record.wins,
                decided: record.decided,
                win_rate: record.win_rate,
                first_seen: attended
                    .iter()
                    .map(|fact| fact.started_at)
                    .min()
                    .map(|at| at.to_rfc3339()),
                last_seen: attended
                    .iter()
                    .map(|fact| fact.started_at)
                    .max()
                    .map(|at| at.to_rfc3339()),
                hours,
                weekdays,
            })
        })
        .collect();
    members.sort_by(|a, b| {
        b.fights
            .cmp(&a.fights)
            .then_with(|| a.username.cmp(&b.username))
    });

    let (scope, pairs, absent) = if only_user.is_some() {
        ("self", Vec::new(), Vec::new())
    } else {
        let usernames: HashMap<i64, &str> = people
            .users
            .iter()
            .map(|u| (u.id, u.username.as_str()))
            .collect();
        let outcomes: HashMap<i64, BattleOutcome> =
            facts.iter().map(|fact| (fact.id, fact.outcome)).collect();
        let pairs = top_pairs(shared_pairs(&members_by_fight, &outcomes))
            .into_iter()
            .map(|((a, b), record)| MassPair {
                a_id: a,
                a_name: usernames.get(&a).copied().unwrap_or_default().to_owned(),
                b_id: b,
                b_name: usernames.get(&b).copied().unwrap_or_default().to_owned(),
                record,
            })
            .collect();
        let mut absent: Vec<AbsentMember> = people
            .users
            .iter()
            .filter(|account| account.active && !appearances.by_user.contains_key(&account.id))
            .map(|account| {
                let link = people.link_of(account);
                AbsentMember {
                    user_id: account.id,
                    username: account.username.clone(),
                    albion_name: link.map(|l| l.albion_player_name.clone()),
                    linked: link.is_some(),
                }
            })
            .collect();
        absent.sort_by(|a, b| a.username.cmp(&b.username));
        ("all", pairs, absent)
    };

    Ok(IntelMass {
        period: window.view(earliest_of(&facts)),
        scope: scope.to_owned(),
        rhythm: rhythm_of(&facts),
        sessions,
        session_count,
        turnout,
        members,
        pairs,
        absent,
    })
}

// ---------------------------------------------------------------------------------------------
// Rivals
// ---------------------------------------------------------------------------------------------

/// One enemy guild in one fight, merged across the fight's segments.
#[derive(Debug, Clone, Default)]
struct GuildInFight {
    alliance: Option<String>,
    /// Largest player count of any segment.
    players: i64,
    ip_sum: f64,
    ip_weight: f64,
}

#[derive(Debug, Default)]
struct RivalAcc {
    alliance: Option<String>,
    record: GroupRecord,
    losses: i64,
    draws: i64,
    main_fights: i64,
    our_kills: i64,
    their_kills: i64,
    kill_fame: i64,
    death_fame: i64,
    players_sum: i64,
    ip_sum: f64,
    ip_weight: f64,
    last_met: Option<DateTimeWithTimeZone>,
}

#[derive(Debug, Default)]
struct AllianceAcc {
    record: GroupRecord,
    guilds: HashSet<String>,
    players_sum: i64,
}

/// Our record against every enemy guild and alliance met over the period.
#[allow(clippy::too_many_lines)]
pub async fn build_rivals(
    db: &DatabaseConnection,
    window: &Window,
) -> Result<IntelRivals, AppError> {
    let facts = load_facts(db, window, true).await?;
    let evidence = Evidence::load(db, &facts).await?;
    let battle_ids: Vec<i64> = evidence.fight_of_battle.keys().copied().collect();

    let mut per_fight: HashMap<i64, HashMap<String, GuildInFight>> = HashMap::new();
    for chunk in chunks(&battle_ids) {
        for row in battle_guild_stat::Entity::find()
            .filter(battle_guild_stat::Column::BattleId.is_in(chunk))
            .filter(battle_guild_stat::Column::IsFriendly.eq(false))
            .all(db)
            .await?
        {
            let (Some(fight_id), Some(name)) = (
                evidence.fight_of_battle.get(&row.battle_id),
                non_empty(Some(row.guild_name.as_str())),
            ) else {
                continue;
            };
            let entry = per_fight
                .entry(*fight_id)
                .or_default()
                .entry(name)
                .or_default();
            let players = i64::from(row.players);
            entry.players = entry.players.max(players);
            if let Some(alliance) = non_empty(row.alliance_name.as_deref()) {
                entry.alliance = Some(alliance);
            }
            if row.avg_item_power > 0.0 && players > 0 {
                #[allow(clippy::cast_precision_loss)]
                let weight = players as f64;
                entry.ip_sum += row.avg_item_power * weight;
                entry.ip_weight += weight;
            }
        }
    }

    let mut guilds: HashMap<String, RivalAcc> = HashMap::new();
    let mut alliances: HashMap<String, AllianceAcc> = HashMap::new();
    for fact in &facts {
        let Some(met) = per_fight.get(&fact.id) else {
            continue;
        };
        let mut alliance_players: HashMap<&str, (i64, Vec<&str>)> = HashMap::new();
        for (name, line) in met {
            let acc = guilds.entry(name.clone()).or_default();
            acc.record.add(fact.outcome);
            acc.losses += i64::from(fact.outcome == BattleOutcome::Defeat);
            acc.draws += i64::from(fact.outcome == BattleOutcome::Draw);
            acc.main_fights += i64::from(fact.opponent.as_deref() == Some(name.as_str()));
            acc.players_sum += line.players;
            acc.ip_sum += line.ip_sum;
            acc.ip_weight += line.ip_weight;
            acc.last_met = Some(
                acc.last_met
                    .map_or(fact.started_at, |at| at.max(fact.started_at)),
            );
            if line.alliance.is_some() {
                acc.alliance.clone_from(&line.alliance);
            }
            if let Some(alliance) = line.alliance.as_deref() {
                let entry = alliance_players.entry(alliance).or_default();
                entry.0 += line.players;
                entry.1.push(name.as_str());
            }
        }
        for (alliance, (players, names)) in alliance_players {
            let acc = alliances.entry(alliance.to_owned()).or_default();
            acc.record.add(fact.outcome);
            acc.players_sum += players;
            acc.guilds.extend(names.into_iter().map(str::to_owned));
        }
    }

    for kill in &evidence.kills {
        match evidence.side(kill) {
            KillSide::ByUs => {
                if let Some(acc) = non_empty(kill.victim_guild_name.as_deref())
                    .and_then(|name| guilds.get_mut(&name))
                {
                    acc.our_kills += 1;
                    acc.kill_fame += kill.total_kill_fame;
                }
            }
            KillSide::AgainstUs => {
                let guild = non_empty(kill.credited_guild_name.as_deref())
                    .or_else(|| non_empty(kill.killer_guild_name.as_deref()));
                if let Some(acc) = guild.and_then(|name| guilds.get_mut(&name)) {
                    acc.their_kills += 1;
                    acc.death_fame += kill.total_kill_fame;
                }
            }
            KillSide::Neither => {}
        }
    }

    #[allow(clippy::cast_precision_loss)]
    let avg = |sum: i64, fights: i64| (fights > 0).then(|| sum as f64 / fights as f64);

    let mut alliance_rows: Vec<RivalAlliance> = alliances
        .into_iter()
        .map(|(name, acc)| {
            let (our_kills, their_kills) = guilds
                .values()
                .filter(|guild| guild.alliance.as_deref() == Some(name.as_str()))
                .fold((0, 0), |(ours, theirs), guild| {
                    (ours + guild.our_kills, theirs + guild.their_kills)
                });
            RivalAlliance {
                avg_players: avg(acc.players_sum, acc.record.fights),
                guilds: count_of(acc.guilds.len()),
                record: acc.record,
                name,
                our_kills,
                their_kills,
            }
        })
        .collect();
    alliance_rows.sort_by(|a, b| {
        b.record
            .fights
            .cmp(&a.record.fights)
            .then_with(|| a.name.cmp(&b.name))
    });
    alliance_rows.truncate(RIVAL_ALLIANCES_LIMIT);

    let mut guild_rows: Vec<RivalGuild> = guilds
        .into_iter()
        .map(|(name, acc)| RivalGuild {
            avg_players: avg(acc.players_sum, acc.record.fights),
            avg_item_power: (acc.ip_weight > 0.0).then(|| acc.ip_sum / acc.ip_weight),
            last_met: acc.last_met.map(|at| at.to_rfc3339()).unwrap_or_default(),
            name,
            alliance: acc.alliance,
            record: acc.record,
            main_fights: acc.main_fights,
            losses: acc.losses,
            draws: acc.draws,
            our_kills: acc.our_kills,
            their_kills: acc.their_kills,
            kill_fame: acc.kill_fame,
            death_fame: acc.death_fame,
        })
        .collect();
    guild_rows.sort_by(|a, b| {
        b.record
            .fights
            .cmp(&a.record.fights)
            .then(b.main_fights.cmp(&a.main_fights))
            .then_with(|| a.name.cmp(&b.name))
    });
    guild_rows.truncate(RIVAL_GUILDS_LIMIT);

    let top: Vec<String> = guild_rows
        .iter()
        .take(CALENDAR_GUILDS)
        .map(|guild| guild.name.clone())
        .collect();
    let mut by_week: HashMap<i64, Vec<i64>> = HashMap::new();
    for fact in &facts {
        let Some(met) = per_fight.get(&fact.id) else {
            continue;
        };
        for (index, name) in top.iter().enumerate() {
            if met.contains_key(name) {
                let counts = by_week
                    .entry(week_start(fact.started_at).timestamp())
                    .or_insert_with(|| vec![0; top.len()]);
                if let Some(count) = counts.get_mut(index) {
                    *count += 1;
                }
            }
        }
    }
    let weeks = if top.is_empty() {
        Vec::new()
    } else {
        week_axis(window, earliest_of(&facts))
            .into_iter()
            .map(|start| RivalWeek {
                week_start: start.to_rfc3339(),
                counts: by_week
                    .get(&start.timestamp())
                    .cloned()
                    .unwrap_or_else(|| vec![0; top.len()]),
            })
            .collect()
    };

    Ok(IntelRivals {
        period: window.view(earliest_of(&facts)),
        guilds: guild_rows,
        alliances: alliance_rows,
        calendar: RivalCalendar { top, weeks },
    })
}

// ---------------------------------------------------------------------------------------------
// Killboard
// ---------------------------------------------------------------------------------------------

/// Index into [`IP_BUCKETS`] for an item power gap (killer minus victim).
pub fn ip_bucket(gap: f64) -> usize {
    const EDGES: [f64; 7] = [-200.0, -100.0, -50.0, 0.0, 50.0, 100.0, 200.0];
    EDGES.iter().take_while(|edge| gap >= **edge).count()
}

/// Every [`IP_BUCKETS`] row, filled from `gaps`.
pub fn ip_buckets(gaps: impl IntoIterator<Item = f64>) -> Vec<IpBucket> {
    let mut counts = [0_i64; IP_BUCKETS.len()];
    for gap in gaps {
        if let Some(count) = counts.get_mut(ip_bucket(gap)) {
            *count += 1;
        }
    }
    IP_BUCKETS
        .iter()
        .zip(counts)
        .map(|(bucket, count)| IpBucket {
            bucket: (*bucket).to_owned(),
            count,
        })
        .collect()
}

/// The killer minus the victim item power, when both are known.
fn ip_gap(kill: &battle_kill::Model) -> Option<f64> {
    (kill.killer_item_power > 0.0 && kill.victim_item_power > 0.0)
        .then_some(kill.killer_item_power - kill.victim_item_power)
}

/// The credited killer's name and key, else the last hit's.
fn credited(kill: &battle_kill::Model) -> (&str, &str) {
    match (
        kill.credited_player_name.as_deref(),
        kill.credited_player_key.as_deref(),
    ) {
        (Some(name), Some(key)) if !name.trim().is_empty() => (name, key),
        _ => (kill.killer_name.as_str(), kill.killer_player_key.as_str()),
    }
}

fn credited_guild(kill: &battle_kill::Model) -> Option<String> {
    non_empty(kill.credited_guild_name.as_deref())
        .or_else(|| non_empty(kill.killer_guild_name.as_deref()))
}

/// Leaderboard accumulator keyed by lowercased name.
#[derive(Default)]
struct Counter(HashMap<String, KillCount>);

impl Counter {
    fn add(&mut self, name: &str, user_id: Option<i64>, fame: i64) {
        let entry = self
            .0
            .entry(name.to_ascii_lowercase())
            .or_insert_with(|| KillCount {
                name: name.to_owned(),
                user_id,
                count: 0,
                fame: 0,
            });
        entry.count += 1;
        entry.fame += fame;
        if entry.user_id.is_none() {
            entry.user_id = user_id;
        }
    }

    fn top(self, limit: usize) -> Vec<KillCount> {
        let mut rows: Vec<KillCount> = self.0.into_values().collect();
        rows.sort_by(|a, b| {
            b.count
                .cmp(&a.count)
                .then(b.fame.cmp(&a.fame))
                .then_with(|| a.name.cmp(&b.name))
        });
        rows.truncate(limit);
        rows
    }
}

/// Our kills and deaths over the period. Enemy player names are withheld unless
/// `show_enemy_names` (the caller holds `intel.opponents.view`).
#[allow(clippy::too_many_lines)]
pub async fn build_killboard(
    db: &DatabaseConnection,
    window: &Window,
    show_enemy_names: bool,
) -> Result<IntelKillboard, AppError> {
    let facts = load_facts(db, window, false).await?;
    let people = People::load(db).await?;
    let identity = Identity::new(&people.users, &people.links);
    let evidence = Evidence::load(db, &facts).await?;

    let mut by_us: Vec<&battle_kill::Model> = Vec::new();
    let mut against_us: Vec<&battle_kill::Model> = Vec::new();
    for kill in &evidence.kills {
        match evidence.side(kill) {
            KillSide::ByUs => by_us.push(kill),
            KillSide::AgainstUs => against_us.push(kill),
            KillSide::Neither => {}
        }
    }

    // Victim equipment of our deaths: the main hand they held, and what was lost.
    let death_ids: Vec<i64> = against_us.iter().map(|kill| kill.id).collect();
    let mut items_by_kill: HashMap<i64, Vec<battle_kill_item::Model>> = HashMap::new();
    for chunk in chunks(&death_ids) {
        for item in battle_kill_item::Entity::find()
            .filter(battle_kill_item::Column::KillId.is_in(chunk))
            .all(db)
            .await?
        {
            items_by_kill.entry(item.kill_id).or_default().push(item);
        }
    }

    let resolve = |key: &str, name: &str| identity.resolve(id_of(key), name);

    let mut daily: BTreeMap<String, KillDay> = BTreeMap::new();
    let mut hourly: Vec<KillHour> = (0..24)
        .map(|hour| KillHour {
            hour,
            ..KillHour::default()
        })
        .collect();
    let mut add_time = |kill: &battle_kill::Model, ours: bool| {
        let at = kill.occurred_at.with_timezone(&Utc);
        let day = at.format("%Y-%m-%d").to_string();
        let entry = daily.entry(day.clone()).or_insert_with(|| KillDay {
            day,
            ..KillDay::default()
        });
        if let Some(hour) = usize::try_from(at.hour())
            .ok()
            .and_then(|h| hourly.get_mut(h))
        {
            if ours {
                hour.kills += 1;
            } else {
                hour.deaths += 1;
            }
        }
        if ours {
            entry.kills += 1;
            entry.kill_fame += kill.total_kill_fame;
        } else {
            entry.deaths += 1;
            entry.death_fame += kill.total_kill_fame;
        }
    };

    let mut top_killers = Counter::default();
    let mut last_hits = Counter::default();
    let mut kills_with: HashMap<String, i64> = HashMap::new();
    let mut victim_roles: HashMap<String, i64> = HashMap::new();
    let mut healer_weapons: HashMap<String, i64> = HashMap::new();
    let (mut healer_kills, mut kill_fame) = (0_i64, 0_i64);
    let (mut victim_ip_sum, mut victim_ip_count) = (0.0_f64, 0_i64);
    for &kill in &by_us {
        add_time(kill, true);
        kill_fame += kill.total_kill_fame;
        let (name, key) = credited(kill);
        top_killers.add(name, resolve(key, name), kill.total_kill_fame);
        if evidence
            .friendly
            .get(&kill.battle_id)
            .is_some_and(|keys| keys.contains(&kill.killer_player_key))
        {
            last_hits.add(
                &kill.killer_name,
                resolve(&kill.killer_player_key, &kill.killer_name),
                kill.total_kill_fame,
            );
        }
        let weapon = weapon_of(kill.credited_main_hand_item_id.as_deref());
        if let Some(weapon) = &weapon {
            *kills_with.entry(weapon.clone()).or_default() += 1;
        }
        let role = evidence.victim_role(kill);
        *victim_roles.entry(role.to_owned()).or_default() += 1;
        if role == "healer" {
            healer_kills += 1;
            if let Some(weapon) = weapon {
                *healer_weapons.entry(weapon).or_default() += 1;
            }
        }
        if kill.victim_item_power > 0.0 {
            victim_ip_sum += kill.victim_item_power;
            victim_ip_count += 1;
        }
    }

    let mut deaths_by_member = Counter::default();
    let mut held: HashMap<String, i64> = HashMap::new();
    let mut death_roles: HashMap<String, i64> = HashMap::new();
    let mut lost: HashMap<(String, String), i64> = HashMap::new();
    let mut death_fame = 0_i64;
    let (mut death_ip_sum, mut death_ip_count) = (0.0_f64, 0_i64);
    for &kill in &against_us {
        add_time(kill, false);
        death_fame += kill.total_kill_fame;
        deaths_by_member.add(
            &kill.victim_name,
            resolve(&kill.victim_player_key, &kill.victim_name),
            kill.total_kill_fame,
        );
        let items = items_by_kill.get(&kill.id);
        let main_hand = items
            .and_then(|items| items.iter().find(|item| item.slot == "MainHand"))
            .and_then(|item| weapon_of(Some(item.item_type_id.as_str())))
            .or_else(|| {
                evidence
                    .line(kill.battle_id, &kill.victim_player_key)
                    .and_then(|line| line.weapon.clone())
            });
        if let Some(weapon) = main_hand {
            *held.entry(weapon).or_default() += 1;
        }
        *death_roles
            .entry(evidence.victim_role(kill).to_owned())
            .or_default() += 1;
        let mut seen: HashSet<(String, String)> = HashSet::new();
        for item in items.into_iter().flatten() {
            let id = normalize_item_id(&item.item_type_id);
            if id.is_empty() {
                continue;
            }
            let key = (id, item.slot.clone());
            if seen.insert(key.clone()) {
                *lost.entry(key).or_default() += 1;
            }
        }
        if kill.victim_item_power > 0.0 {
            death_ip_sum += kill.victim_item_power;
            death_ip_count += 1;
        }
    }

    let mut items_lost: Vec<ItemLoss> = lost
        .into_iter()
        .map(|((item, slot), count)| ItemLoss { item, slot, count })
        .collect();
    items_lost.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.item.cmp(&b.item))
            .then_with(|| a.slot.cmp(&b.slot))
    });
    items_lost.truncate(ITEMS_LOST_LIMIT);

    let rich = |kills: &[&battle_kill::Model], ours: bool| -> Vec<RichKill> {
        let mut sorted: Vec<&&battle_kill::Model> = kills.iter().collect();
        sorted.sort_by(|a, b| {
            b.total_kill_fame
                .cmp(&a.total_kill_fame)
                .then(b.occurred_at.cmp(&a.occurred_at))
        });
        sorted
            .into_iter()
            .take(RICH_KILLS_LIMIT)
            .map(|kill| {
                let (killer, _) = credited(kill);
                let killer_visible = ours || show_enemy_names;
                let victim_visible = !ours || show_enemy_names;
                RichKill {
                    fight_id: evidence.fight_of(kill),
                    occurred_at: kill.occurred_at.to_rfc3339(),
                    killer: killer_visible.then(|| killer.to_owned()),
                    killer_guild: credited_guild(kill),
                    victim: victim_visible.then(|| kill.victim_name.clone()),
                    victim_guild: non_empty(kill.victim_guild_name.as_deref()),
                    fame: kill.total_kill_fame,
                    killer_item_power: kill.killer_item_power,
                    victim_item_power: kill.victim_item_power,
                    weapon: weapon_of(kill.credited_main_hand_item_id.as_deref()),
                }
            })
            .collect()
    };

    Ok(IntelKillboard {
        period: window.view(earliest_of(&facts)),
        kills: count_of(by_us.len()),
        deaths: count_of(against_us.len()),
        kill_fame,
        death_fame,
        avg_victim_ip: mean(victim_ip_sum, victim_ip_count),
        avg_ip_at_death: mean(death_ip_sum, death_ip_count),
        daily: daily.into_values().collect(),
        hourly,
        top_killers: top_killers.top(KILL_COUNTS_LIMIT),
        last_hits: last_hits.top(KILL_COUNTS_LIMIT),
        deaths_by_member: deaths_by_member.top(KILL_COUNTS_LIMIT),
        kills_with: weapon_shares(kills_with, KILL_WEAPONS_LIMIT),
        held_at_death: weapon_shares(held, KILL_WEAPONS_LIMIT),
        ip_gap_at_kill: ip_buckets(by_us.iter().filter_map(|kill| ip_gap(kill))),
        ip_gap_at_death: ip_buckets(against_us.iter().filter_map(|kill| ip_gap(kill))),
        victim_roles: role_counts(victim_roles),
        death_roles: role_counts(death_roles),
        healer_kills,
        healer_kill_weapons: weapon_shares(healer_weapons, HEALER_WEAPONS_LIMIT),
        items_lost,
        richest_kills: rich(by_us.as_slice(), true),
        costliest_deaths: rich(against_us.as_slice(), false),
    })
}

// ---------------------------------------------------------------------------------------------
// Member page additions
// ---------------------------------------------------------------------------------------------

/// The members who shared the most attended fights with `user_id`, with our record together.
pub(super) fn teammates(
    user_id: i64,
    appearances: &Appearances,
    facts_by_id: &HashMap<i64, &FightFact>,
    people: &People,
) -> Vec<Teammate> {
    let Some(mine) = appearances.by_user.get(&user_id) else {
        return Vec::new();
    };
    let mut shared: HashMap<i64, GroupRecord> = HashMap::new();
    for (other, fights) in &appearances.by_user {
        if *other == user_id {
            continue;
        }
        for fight_id in fights.keys().filter(|id| mine.contains_key(id)) {
            if let Some(fact) = facts_by_id.get(fight_id) {
                shared.entry(*other).or_default().add(fact.outcome);
            }
        }
    }
    let mut rows: Vec<Teammate> = people
        .users
        .iter()
        .filter_map(|account| {
            let record = shared.remove(&account.id)?;
            Some(Teammate {
                user_id: account.id,
                username: account.username.clone(),
                albion_name: people
                    .link_of(account)
                    .map(|link| link.albion_player_name.clone()),
                record,
            })
        })
        .collect();
    rows.sort_by(|a, b| {
        b.record
            .fights
            .cmp(&a.record.fights)
            .then_with(|| a.username.cmp(&b.username))
    });
    rows.truncate(TEAMMATES_LIMIT);
    rows
}

/// Whom the member killed in `battle_ids`: kills credited to them (the last hit when a kill
/// has no credited killer), grouped by victim; `weapons` are the member's killing weapons.
pub(super) async fn load_victims(
    db: &DatabaseConnection,
    battle_ids: &[i64],
    is_member: impl Fn(Option<&str>, &str) -> bool,
) -> Result<MemberDeaths, AppError> {
    let mut kills = Vec::new();
    for chunk in chunks(battle_ids) {
        for kill in battle_kill::Entity::find()
            .filter(battle_kill::Column::BattleId.is_in(chunk))
            .all(db)
            .await?
        {
            let (name, key) = credited(&kill);
            if is_member(id_of(key), name) {
                kills.push(kill);
            }
        }
    }
    Ok(summarize_victims(&kills))
}

/// Groups a member's kills by victim, most killed first.
pub fn summarize_victims(kills: &[battle_kill::Model]) -> MemberDeaths {
    let mut victims: HashMap<String, KillerShare> = HashMap::new();
    let mut weapons: HashMap<String, i64> = HashMap::new();
    for kill in kills {
        let entry = victims
            .entry(kill.victim_name.to_ascii_lowercase())
            .or_insert_with(|| KillerShare {
                name: kill.victim_name.clone(),
                guild_name: non_empty(kill.victim_guild_name.as_deref()),
                weapon: None,
                kills: 0,
            });
        entry.kills += 1;
        if let Some(weapon) = weapon_of(kill.credited_main_hand_item_id.as_deref()) {
            *weapons.entry(weapon).or_default() += 1;
        }
    }
    let mut rows: Vec<KillerShare> = victims.into_values().collect();
    rows.sort_by(|a, b| b.kills.cmp(&a.kills).then_with(|| a.name.cmp(&b.name)));
    rows.truncate(KILLERS_LIMIT);
    MemberDeaths {
        total: count_of(kills.len()),
        killers: rows,
        weapons: weapon_shares(weapons, crate::member_life::KILLER_WEAPONS_LIMIT),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ip_gaps_fall_into_the_eight_buckets() {
        assert_eq!(ip_bucket(-500.0), 0);
        assert_eq!(ip_bucket(-200.0), 1);
        assert_eq!(ip_bucket(-120.0), 1);
        assert_eq!(ip_bucket(-60.0), 2);
        assert_eq!(ip_bucket(-1.0), 3);
        assert_eq!(ip_bucket(0.0), 4);
        assert_eq!(ip_bucket(75.0), 5);
        assert_eq!(ip_bucket(150.0), 6);
        assert_eq!(ip_bucket(200.0), 7);
        let buckets = ip_buckets([10.0, 20.0, -300.0]);
        assert_eq!(buckets.len(), IP_BUCKETS.len());
        assert_eq!(buckets[0].count, 1);
        assert_eq!(buckets[4].count, 2);
        assert_eq!(buckets[7].bucket, "200+");
    }

    #[test]
    fn kill_minutes_cap_late_kills_and_split_sides() {
        assert_eq!(minute_bucket(-30), 0);
        assert_eq!(minute_bucket(59), 0);
        assert_eq!(minute_bucket(61), 1);
        assert_eq!(minute_bucket(3600), KILL_MINUTE_CAP);
        let rows = kill_minutes([
            (0, KillSide::ByUs),
            (0, KillSide::AgainstUs),
            (KILL_MINUTE_CAP, KillSide::ByUs),
            (2, KillSide::Neither),
        ]);
        assert_eq!(rows.len(), 31);
        assert_eq!((rows[0].our_kills, rows[0].our_deaths), (1, 1));
        assert_eq!(rows[30].our_kills, 1);
        assert_eq!(
            rows[2],
            KillMinute {
                minute: 2,
                our_kills: 0,
                our_deaths: 0
            }
        );
    }

    #[test]
    fn pairs_count_shared_fights_once_and_need_three() {
        let members = HashMap::from([
            (1, vec![10, 20, 30]),
            (2, vec![10, 20]),
            (3, vec![20, 10, 10]),
            (4, vec![10, 30]),
        ]);
        let outcomes = HashMap::from([
            (1, BattleOutcome::Victory),
            (2, BattleOutcome::Defeat),
            (3, BattleOutcome::Victory),
            (4, BattleOutcome::Unknown),
        ]);
        let pairs = shared_pairs(&members, &outcomes);
        let both = &pairs[&(10, 20)];
        assert_eq!(both.fights, 3);
        assert_eq!(both.wins, 2);
        assert_eq!(both.decided, 3);
        assert_eq!(pairs[&(10, 30)].fights, 2);
        let top = top_pairs(pairs);
        assert_eq!(top.len(), 1);
        assert_eq!(top[0].0, (10, 20));
    }
}
