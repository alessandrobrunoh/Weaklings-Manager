//! Per-member attendance and combat figures over a period, for the members directory.
//!
//! The members list (`GET /api/users?stats=true`) shows, next to each member, how often they
//! came to events and fights and how they fought. The figures follow the Intel roster
//! (`GET /api/intel/roster`) so both pages agree:
//!
//! - **Fights** are the canonical `fights` that started inside the period. A member took part in
//!   a fight when one of its segments (`fight_battles`) has a friendly `battle_player_stats` row
//!   for their linked Albion character (matched on the Albion id when the row has one, else on
//!   the character name). Attendance is measured against the fights that have a computed rollup
//!   (`fight_stats`), the Intel roster's base.
//! - **Events** are the events scheduled inside the period, cancelled ones excluded; a member
//!   attended one when they signed up for it (`event_participations`), the same rule as the
//!   member's own profile metrics.
//!
//! This crate cannot depend on Intel (Intel depends on it), so the aggregation is a small,
//! column-restricted copy of the roster's: no snapshot JSON is parsed.

use std::collections::{HashMap, HashSet};

use chrono::Duration;
use sea_orm::prelude::DateTimeWithTimeZone;
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QuerySelect};
use serde::Serialize;
use utoipa::ToSchema;

use backend_core::errors::AppError;
use backend_core::ratios::{kill_death_ratio, ratio_percent};
use backend_entities::albion::albion_link;
use backend_entities::battles_evidence::battle_player_stat;
use backend_entities::events::{event, event_participation, fight, fight_battle};
use backend_entities::fight_analytics::fight_stat;
use backend_entities::users as user;

/// Period used when the caller names none, as on the Intel pages.
const DEFAULT_PERIOD: &str = "30d";
/// Window length, in days, for a custom range that omits `from`.
const DEFAULT_CUSTOM_DAYS: i64 = 30;
/// Ids per `IN (...)` list; keeps well under every backend's bind-variable ceiling.
const ID_CHUNK: usize = 500;
/// Event status that never counts toward attendance.
const EVENT_CANCELLED: &str = "cancelled";

/// The inclusive time window the figures are computed over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ActivityPeriod {
    /// `None` means "since the beginning" (`period=all`).
    pub from: Option<DateTimeWithTimeZone>,
    pub to: DateTimeWithTimeZone,
}

impl ActivityPeriod {
    /// Resolves `period` (`7d`, `30d` default, `90d`, `all`) or a custom `from`/`to` (RFC 3339)
    /// against the current time, with the Intel period rules.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Validation`] for an unknown period, a malformed timestamp or a
    /// `from` after `to`.
    pub fn resolve(
        period: Option<&str>,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<Self, AppError> {
        Self::resolve_at(chrono::Utc::now().into(), period, from, to)
    }

    /// [`Self::resolve`] against an explicit `now` (the testable seam).
    ///
    /// # Errors
    ///
    /// See [`Self::resolve`].
    pub fn resolve_at(
        now: DateTimeWithTimeZone,
        period: Option<&str>,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<Self, AppError> {
        let from = from.map(str::trim).filter(|value| !value.is_empty());
        let to = to.map(str::trim).filter(|value| !value.is_empty());
        if from.is_some() || to.is_some() {
            let to = match to {
                Some(raw) => parse_rfc3339(raw, "to")?,
                None => now,
            };
            let from = match from {
                Some(raw) => parse_rfc3339(raw, "from")?,
                None => to - Duration::days(DEFAULT_CUSTOM_DAYS),
            };
            if from > to {
                return Err(AppError::Validation(
                    "`from` must not be after `to`".to_string(),
                ));
            }
            return Ok(Self {
                from: Some(from),
                to,
            });
        }
        let days = match period
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(DEFAULT_PERIOD)
        {
            "7d" => 7,
            "30d" => 30,
            "90d" => 90,
            "all" => {
                return Ok(Self {
                    from: None,
                    to: now,
                });
            }
            other => {
                return Err(AppError::Validation(format!(
                    "unknown period '{other}'; expected 7d, 30d, 90d or all"
                )));
            }
        };
        Ok(Self {
            from: Some(now - Duration::days(days)),
            to: now,
        })
    }

    fn contains(&self, at: DateTimeWithTimeZone) -> bool {
        at <= self.to && self.from.is_none_or(|from| at >= from)
    }
}

fn parse_rfc3339(raw: &str, field: &str) -> Result<DateTimeWithTimeZone, AppError> {
    raw.parse()
        .map_err(|_| AppError::Validation(format!("`{field}` must be an RFC 3339 timestamp")))
}

/// One member's attendance and combat record over the requested period.
///
/// Rates are `None` when their denominator is empty, so "no events in the period" never reads
/// as "0% attendance".
#[derive(Debug, Clone, Default, PartialEq, Serialize, ToSchema)]
pub struct MemberActivity {
    /// Events scheduled in the period, cancelled ones excluded.
    pub events_total: i64,
    /// Of those, the events the member signed up for.
    pub events_attended: i64,
    /// `events_attended / events_total` as a percentage `0..=100`.
    pub event_attendance_rate: Option<f64>,
    /// Fights in the period with a computed rollup: the attendance base, as on the Intel roster.
    pub fights_total: i64,
    /// Fights the member took part in.
    pub fights: i64,
    /// `fights / fights_total` as a percentage `0..=100`.
    pub fight_attendance_rate: Option<f64>,
    pub kills: i64,
    pub deaths: i64,
    /// Kill/death ratio; equals `kills` without deaths. `None` without fights.
    pub kd_ratio: Option<f64>,
    /// Fame earned from kills.
    pub kill_fame: i64,
    /// Mean item power across the member's observed battle lines.
    pub avg_item_power: Option<f64>,
    /// Start of the member's latest fight in the period, RFC 3339.
    pub last_fight_at: Option<String>,
}

/// Resolves a battle character to a member through the Albion link: the Albion id when the row
/// carries one, else the lowercased character name.
struct Identity {
    by_albion_id: HashMap<String, i64>,
    by_name: HashMap<String, i64>,
}

impl Identity {
    fn new(users: &[user::Model], links: &[albion_link::Model]) -> Self {
        let by_discord: HashMap<&str, i64> = users
            .iter()
            .filter_map(|u| u.discord_id.as_deref().map(|discord| (discord, u.id)))
            .collect();
        let mut by_albion_id = HashMap::new();
        let mut by_name = HashMap::new();
        for link in links {
            if let Some(user_id) = by_discord.get(link.discord_id.as_str()) {
                by_albion_id.insert(link.albion_player_id.clone(), *user_id);
                by_name.insert(link.albion_player_name.to_ascii_lowercase(), *user_id);
            }
        }
        Self {
            by_albion_id,
            by_name,
        }
    }

    fn is_empty(&self) -> bool {
        self.by_albion_id.is_empty() && self.by_name.is_empty()
    }

    fn resolve(&self, player_id: Option<&str>, name: &str) -> Option<i64> {
        player_id
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .and_then(|id| self.by_albion_id.get(id).copied())
            .or_else(|| self.by_name.get(&name.to_ascii_lowercase()).copied())
    }
}

/// Running figures for one member.
#[derive(Default)]
struct Acc {
    fights: HashSet<i64>,
    kills: i64,
    deaths: i64,
    kill_fame: i64,
    ip_sum: f64,
    ip_count: i64,
    last_fight: Option<DateTimeWithTimeZone>,
    events: i64,
}

/// One friendly battle line, restricted to the columns the figures need.
type PlayerLine = (i64, Option<String>, String, i32, i32, i64, f64);

/// Computes [`MemberActivity`] for every given member over `period`, keyed by `users.id`.
///
/// One query per table, then folded in memory; never a query per member.
///
/// # Errors
///
/// Returns [`AppError::Database`] when a query fails.
pub async fn load_activity(
    db: &DatabaseConnection,
    period: &ActivityPeriod,
    members: &[user::Model],
) -> Result<HashMap<i64, MemberActivity>, AppError> {
    let mut acc: HashMap<i64, Acc> = members.iter().map(|m| (m.id, Acc::default())).collect();
    if acc.is_empty() {
        return Ok(HashMap::new());
    }

    let events_total = add_event_attendance(db, period, &mut acc).await?;
    let fights_total = add_fights(db, period, members, &mut acc).await?;

    Ok(acc
        .into_iter()
        .map(|(user_id, acc)| (user_id, finish(&acc, events_total, fights_total)))
        .collect())
}

fn finish(acc: &Acc, events_total: i64, fights_total: i64) -> MemberActivity {
    let fights = i64::try_from(acc.fights.len()).unwrap_or(i64::MAX);
    #[allow(clippy::cast_precision_loss)]
    let avg_item_power = (acc.ip_count > 0).then(|| acc.ip_sum / acc.ip_count as f64);
    MemberActivity {
        events_total,
        events_attended: acc.events,
        event_attendance_rate: (events_total > 0).then(|| ratio_percent(acc.events, events_total)),
        fights_total,
        fights,
        fight_attendance_rate: (fights_total > 0).then(|| ratio_percent(fights, fights_total)),
        kills: acc.kills,
        deaths: acc.deaths,
        kd_ratio: (fights > 0).then(|| kill_death_ratio(acc.kills, acc.deaths)),
        kill_fame: acc.kill_fame,
        avg_item_power,
        last_fight_at: acc.last_fight.map(|at| at.to_rfc3339()),
    }
}

/// Counts each member's sign-ups to the period's events; returns how many events there were.
async fn add_event_attendance(
    db: &DatabaseConnection,
    period: &ActivityPeriod,
    acc: &mut HashMap<i64, Acc>,
) -> Result<i64, AppError> {
    let mut find = event::Entity::find()
        .select_only()
        .column(event::Column::Id)
        .filter(event::Column::EventDateUtc.lte(period.to))
        .filter(event::Column::Status.ne(EVENT_CANCELLED));
    if let Some(from) = period.from {
        find = find.filter(event::Column::EventDateUtc.gte(from));
    }
    let event_ids: Vec<i64> = find.into_tuple::<i64>().all(db).await?;
    for chunk in event_ids.chunks(ID_CHUNK) {
        let rows: Vec<(i64, i64)> = event_participation::Entity::find()
            .select_only()
            .column(event_participation::Column::EventId)
            .column(event_participation::Column::UserId)
            .filter(event_participation::Column::EventId.is_in(chunk.to_vec()))
            .into_tuple()
            .all(db)
            .await?;
        // One sign-up per event and member, even if a row was duplicated.
        let unique: HashSet<(i64, i64)> = rows.into_iter().collect();
        for (_, user_id) in unique {
            if let Some(entry) = acc.get_mut(&user_id) {
                entry.events += 1;
            }
        }
    }
    Ok(i64::try_from(event_ids.len()).unwrap_or(i64::MAX))
}

/// The Albion links of `members`, looked up by Discord id.
async fn links_of(
    db: &DatabaseConnection,
    members: &[user::Model],
) -> Result<Vec<albion_link::Model>, AppError> {
    let discord_ids: Vec<String> = members
        .iter()
        .filter_map(|m| m.discord_id.clone())
        .collect();
    let mut links = Vec::new();
    for chunk in discord_ids.chunks(ID_CHUNK) {
        links.extend(
            albion_link::Entity::find()
                .filter(albion_link::Column::DiscordId.is_in(chunk.to_vec()))
                .all(db)
                .await?,
        );
    }
    Ok(links)
}

/// Folds every friendly battle line of the period's fights into the members' figures; returns
/// how many of those fights have a computed rollup (the attendance base).
async fn add_fights(
    db: &DatabaseConnection,
    period: &ActivityPeriod,
    members: &[user::Model],
    acc: &mut HashMap<i64, Acc>,
) -> Result<i64, AppError> {
    let mut find = fight::Entity::find()
        .select_only()
        .column(fight::Column::Id)
        .column(fight::Column::StartedAt)
        .filter(fight::Column::StartedAt.lte(period.to));
    if let Some(from) = period.from {
        find = find.filter(fight::Column::StartedAt.gte(from));
    }
    let fights: Vec<(i64, DateTimeWithTimeZone)> = find.into_tuple().all(db).await?;
    if fights.is_empty() {
        return Ok(0);
    }
    let started: HashMap<i64, DateTimeWithTimeZone> = fights.iter().copied().collect();
    let fight_ids: Vec<i64> = fights.iter().map(|(id, _)| *id).collect();

    let mut with_stats = 0_i64;
    let mut fight_of_battle: HashMap<i64, i64> = HashMap::new();
    for chunk in fight_ids.chunks(ID_CHUNK) {
        let rolled: Vec<i64> = fight_stat::Entity::find()
            .select_only()
            .column(fight_stat::Column::FightId)
            .filter(fight_stat::Column::FightId.is_in(chunk.to_vec()))
            .into_tuple()
            .all(db)
            .await?;
        with_stats +=
            i64::try_from(rolled.into_iter().collect::<HashSet<_>>().len()).unwrap_or(i64::MAX);
        let segments: Vec<(i64, i64)> = fight_battle::Entity::find()
            .select_only()
            .column(fight_battle::Column::FightId)
            .column(fight_battle::Column::BattleId)
            .filter(fight_battle::Column::FightId.is_in(chunk.to_vec()))
            .into_tuple()
            .all(db)
            .await?;
        for (fight_id, battle_id) in segments {
            fight_of_battle.insert(battle_id, fight_id);
        }
    }

    let member_links = links_of(db, members).await?;
    let identity = Identity::new(members, &member_links);
    if identity.is_empty() {
        return Ok(with_stats);
    }

    let battle_ids: Vec<i64> = fight_of_battle.keys().copied().collect();
    for chunk in battle_ids.chunks(ID_CHUNK) {
        let lines: Vec<PlayerLine> = battle_player_stat::Entity::find()
            .select_only()
            .column(battle_player_stat::Column::BattleId)
            .column(battle_player_stat::Column::PlayerId)
            .column(battle_player_stat::Column::PlayerName)
            .column(battle_player_stat::Column::Kills)
            .column(battle_player_stat::Column::Deaths)
            .column(battle_player_stat::Column::KillFame)
            .column(battle_player_stat::Column::ItemPower)
            .filter(battle_player_stat::Column::BattleId.is_in(chunk.to_vec()))
            .filter(battle_player_stat::Column::IsFriendly.eq(true))
            .into_tuple()
            .all(db)
            .await?;
        for (battle_id, player_id, name, kills, deaths, kill_fame, item_power) in lines {
            let Some(fight_id) = fight_of_battle.get(&battle_id).copied() else {
                continue;
            };
            let Some(user_id) = identity.resolve(player_id.as_deref(), &name) else {
                continue;
            };
            let Some(entry) = acc.get_mut(&user_id) else {
                continue;
            };
            entry.fights.insert(fight_id);
            entry.kills += i64::from(kills);
            entry.deaths += i64::from(deaths);
            entry.kill_fame += kill_fame;
            if item_power > 0.0 {
                entry.ip_sum += item_power;
                entry.ip_count += 1;
            }
            if let Some(at) = started
                .get(&fight_id)
                .copied()
                .filter(|at| period.contains(*at))
            {
                entry.last_fight = Some(entry.last_fight.map_or(at, |last| last.max(at)));
            }
        }
    }
    Ok(with_stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{ActiveModelTrait, Set};

    fn at(raw: &str) -> DateTimeWithTimeZone {
        raw.parse().expect("timestamp")
    }

    #[test]
    fn periods_follow_the_intel_rules() {
        let now = at("2026-12-17T12:00:00Z");
        let default = ActivityPeriod::resolve_at(now, None, None, None).unwrap();
        assert_eq!(default.from, Some(now - Duration::days(30)));
        assert_eq!(default.to, now);
        let all = ActivityPeriod::resolve_at(now, Some("all"), None, None).unwrap();
        assert_eq!(all.from, None);
        let custom =
            ActivityPeriod::resolve_at(now, Some("7d"), Some("2026-12-01T00:00:00Z"), None)
                .unwrap();
        assert_eq!(custom.from, Some(at("2026-12-01T00:00:00Z")));
        assert!(ActivityPeriod::resolve_at(now, Some("1y"), None, None).is_err());
        assert!(
            ActivityPeriod::resolve_at(
                now,
                None,
                Some("2026-12-10T00:00:00Z"),
                Some("2026-12-01T00:00:00Z")
            )
            .is_err()
        );
    }

    async fn member(db: &DatabaseConnection, name: &str, discord: &str) -> user::Model {
        user::ActiveModel {
            username: Set(name.to_string()),
            email: Set(format!("{name}@example.test")),
            role: Set("Member".to_string()),
            discord_id: Set(Some(discord.to_string())),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert user")
    }

    async fn link(db: &DatabaseConnection, discord: &str, albion_id: &str, name: &str) {
        albion_link::ActiveModel {
            discord_id: Set(discord.to_string()),
            albion_player_id: Set(albion_id.to_string()),
            albion_player_name: Set(name.to_string()),
            linked_at: Set(chrono::Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert link");
    }

    async fn seed_fight(
        db: &DatabaseConnection,
        started_at: &str,
        battle_id: i64,
        lines: &[(&str, i32, i32, i64, f64)],
    ) -> i64 {
        let now: DateTimeWithTimeZone = chrono::Utc::now().into();
        let fight = fight::ActiveModel {
            event_id: Set(None),
            started_at: Set(at(started_at)),
            ended_at: Set(None),
            grouping_method: Set("auto".to_string()),
            grouping_confidence: Set(1.0),
            grouping_version: Set("v1".to_string()),
            needs_review: Set(false),
            created_at: Set(now),
            updated_at: Set(now),
            outcome: Set("victory".to_string()),
            outcome_method: Set(None),
            analytics_computed_at: Set(None),
            analytics_stale: Set(false),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert fight");
        fight_battle::ActiveModel {
            fight_id: Set(fight.id),
            battle_id: Set(battle_id),
            sequence_number: Set(1),
            created_at: Set(now),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert segment");
        for (name, kills, deaths, fame, ip) in lines {
            battle_player_stat::ActiveModel {
                battle_id: Set(battle_id),
                player_key: Set(format!("name:{}", name.to_lowercase())),
                player_id: Set(None),
                player_name: Set((*name).to_string()),
                identity_source: Set("name_only".to_string()),
                guild_id: Set("g1".to_string()),
                guild_name: Set("Weaklings".to_string()),
                alliance_name: Set(None),
                is_friendly: Set(true),
                kills: Set(*kills),
                deaths: Set(*deaths),
                kill_fame: Set(*fame),
                death_fame: Set(0),
                item_power: Set(*ip),
                main_hand_item_id: Set(None),
                role: Set(None),
                role_confidence: Set(None),
                created_at: Set(now),
                damage_done: Set(0.0),
                healing_done: Set(0.0),
                assists: Set(0),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert line");
        }
        fight.id
    }

    #[tokio::test]
    async fn activity_counts_fights_inside_the_period_through_the_albion_link() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let kay = member(&db, "kay", "d1").await;
        let bob = member(&db, "bob", "d2").await;
        link(&db, "d1", "a1", "Kay").await;

        seed_fight(
            &db,
            "2026-12-10T20:00:00Z",
            101,
            &[("kay", 3, 1, 900, 1400.0)],
        )
        .await;
        seed_fight(
            &db,
            "2026-12-12T20:00:00Z",
            102,
            &[("Kay", 1, 0, 100, 1300.0)],
        )
        .await;
        // Outside the window: ignored.
        seed_fight(&db, "2026-10-01T20:00:00Z", 103, &[("Kay", 9, 9, 9, 9.0)]).await;

        let period =
            ActivityPeriod::resolve_at(at("2026-12-17T00:00:00Z"), Some("30d"), None, None)
                .unwrap();
        let activity = load_activity(&db, &period, &[kay.clone(), bob.clone()])
            .await
            .expect("activity");

        let kay = &activity[&kay.id];
        assert_eq!(kay.fights, 2);
        assert_eq!(kay.kills, 4);
        assert_eq!(kay.deaths, 1);
        assert_eq!(kay.kill_fame, 1000);
        assert_eq!(kay.kd_ratio, Some(4.0));
        assert_eq!(kay.avg_item_power, Some(1350.0));
        assert_eq!(
            kay.last_fight_at.as_deref(),
            Some(at("2026-12-12T20:00:00Z").to_rfc3339().as_str())
        );
        // No rollups were computed, so attendance has no base.
        assert_eq!(kay.fights_total, 0);
        assert_eq!(kay.fight_attendance_rate, None);

        let bob = &activity[&bob.id];
        assert_eq!(bob.fights, 0);
        assert_eq!(bob.kd_ratio, None);
        assert_eq!(bob.events_total, 0);
        assert_eq!(bob.event_attendance_rate, None);
    }
}
