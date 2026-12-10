//! Daily copy of the guild members' lifetime statistics into `albion_member_stats`.
//!
//! Albion attaches `LifetimeStatistics` (`PvE`, gathering, crafting, fishing, farming, Crystal
//! League) to every entry of `/guilds/<id>/members`. One call per guild per day keeps the
//! Production view of the roster current without touching the per-battle request budget.

use chrono::{DateTime, Duration, FixedOffset, Utc};
use sea_orm::sea_query::{Expr, Func, OnConflict};
use sea_orm::{DatabaseConnection, EntityTrait, QuerySelect, Set};

use backend_core::errors::AppError;
use backend_entities::albion::albion_member_stats::{self, Column, Entity};

use super::client::{AlbionApiClient, AlbionMemberLifetime, AlbionRegionFame};

/// Minimum time between two fetches. A little under a day, so a worker that ticks hourly
/// refreshes once a day without drifting later every day.
pub const REFRESH_EVERY: Duration = Duration::hours(20);

/// Whether the stored copy is old enough to fetch again. `None` (nothing stored) is due.
#[must_use]
pub fn is_due(last_fetched: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    last_fetched.is_none_or(|at| now - at >= REFRESH_EVERY)
}

/// When the stored copy was last fetched, if there is one.
///
/// # Errors
///
/// Database failure.
pub async fn last_fetched(db: &DatabaseConnection) -> Result<Option<DateTime<Utc>>, AppError> {
    let latest: Option<Option<DateTime<FixedOffset>>> = Entity::find()
        .select_only()
        .expr(Func::max(Expr::col(Column::FetchedAt)))
        .into_tuple()
        .one(db)
        .await?;
    Ok(latest.flatten().map(|at| at.with_timezone(&Utc)))
}

/// Fetches the guild's members and stores their lifetime statistics. Returns how many were
/// stored. Members who left the guild keep their last copy.
///
/// # Errors
///
/// Upstream or database failure.
pub async fn refresh(
    db: &DatabaseConnection,
    client: &AlbionApiClient,
    guild_id: &str,
    now: DateTime<Utc>,
) -> Result<usize, AppError> {
    let members = client.get_guild_member_lifetimes(guild_id).await?;
    let rows: Vec<albion_member_stats::ActiveModel> =
        members.iter().map(|member| row_of(member, now)).collect();
    let stored = rows.len();
    if rows.is_empty() {
        return Ok(0);
    }
    let updated = [
        Column::Name,
        Column::KillFame,
        Column::DeathFame,
        Column::PveTotal,
        Column::PveRoyal,
        Column::PveOutlands,
        Column::PveAvalon,
        Column::PveHellgate,
        Column::PveCorrupted,
        Column::PveMists,
        Column::GatheringTotal,
        Column::GatheringFiber,
        Column::GatheringHide,
        Column::GatheringOre,
        Column::GatheringRock,
        Column::GatheringWood,
        Column::Crafting,
        Column::Fishing,
        Column::Farming,
        Column::CrystalLeague,
        Column::StatsAt,
        Column::FetchedAt,
    ];
    Entity::insert_many(rows)
        .on_conflict(
            OnConflict::column(Column::AlbionPlayerId)
                .update_columns(updated)
                .to_owned(),
        )
        .exec(db)
        .await?;
    Ok(stored)
}

/// Fame figures arrive as JSON numbers that may be floats or `null`.
#[allow(clippy::cast_possible_truncation)]
fn fame(value: Option<f64>) -> i64 {
    value.filter(|v| v.is_finite() && *v > 0.0).map_or(0, |v| v.round() as i64)
}

fn total(region: Option<&AlbionRegionFame>) -> i64 {
    fame(region.and_then(|r| r.total))
}

/// The row stored for one member.
#[must_use]
pub fn row_of(member: &AlbionMemberLifetime, now: DateTime<Utc>) -> albion_member_stats::ActiveModel {
    let stats = member.lifetime_statistics.clone().unwrap_or_default();
    let pve = stats.pve.unwrap_or_default();
    let gathering = stats.gathering.unwrap_or_default();
    let stats_at = stats
        .timestamp
        .as_deref()
        .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok());
    albion_member_stats::ActiveModel {
        albion_player_id: Set(member.id.clone()),
        name: Set(member.name.clone()),
        kill_fame: Set(fame(member.kill_fame)),
        death_fame: Set(fame(member.death_fame)),
        pve_total: Set(fame(pve.total)),
        pve_royal: Set(fame(pve.royal)),
        pve_outlands: Set(fame(pve.outlands)),
        pve_avalon: Set(fame(pve.avalon)),
        pve_hellgate: Set(fame(pve.hellgate)),
        pve_corrupted: Set(fame(pve.corrupted_dungeon)),
        pve_mists: Set(fame(pve.mists)),
        gathering_total: Set(total(gathering.all.as_ref())),
        gathering_fiber: Set(total(gathering.fiber.as_ref())),
        gathering_hide: Set(total(gathering.hide.as_ref())),
        gathering_ore: Set(total(gathering.ore.as_ref())),
        gathering_rock: Set(total(gathering.rock.as_ref())),
        gathering_wood: Set(total(gathering.wood.as_ref())),
        crafting: Set(total(stats.crafting.as_ref())),
        fishing: Set(fame(stats.fishing_fame)),
        farming: Set(fame(stats.farming_fame)),
        crystal_league: Set(fame(stats.crystal_league)),
        stats_at: Set(stats_at),
        fetched_at: Set(now.fixed_offset()),
    }
}

#[cfg(test)]
mod tests {
    use sea_orm::ActiveValue;

    use super::*;

    fn value<T: Clone + Into<sea_orm::Value>>(field: &ActiveValue<T>) -> T {
        match field {
            ActiveValue::Set(v) | ActiveValue::Unchanged(v) => v.clone(),
            ActiveValue::NotSet => panic!("field not set"),
        }
    }

    #[test]
    fn a_member_entry_maps_every_lifetime_figure() {
        let member: AlbionMemberLifetime = serde_json::from_value(serde_json::json!({
            "Id": "abc",
            "Name": "Kay",
            "KillFame": 1_200_000,
            "DeathFame": 300_000.4,
            "LifetimeStatistics": {
                "PvE": { "Total": 900, "Royal": 100, "Outlands": 400, "Avalon": 200,
                         "Hellgate": 50, "CorruptedDungeon": 100, "Mists": 50 },
                "Gathering": {
                    "Fiber": { "Total": 10, "Royal": 10, "Outlands": 0, "Avalon": 0 },
                    "Hide": { "Total": 20 }, "Ore": { "Total": 30 },
                    "Rock": { "Total": 40 }, "Wood": { "Total": 50 },
                    "All": { "Total": 150, "Royal": 10, "Outlands": 140, "Avalon": 0 }
                },
                "Crafting": { "Total": 7000, "Royal": 7000, "Outlands": 0, "Avalon": 0 },
                "CrystalLeague": 0,
                "FishingFame": 12,
                "FarmingFame": 34,
                "Timestamp": "2026-12-08T10:20:30.123Z"
            }
        }))
        .unwrap();
        let now = Utc::now();
        let row = row_of(&member, now);
        assert_eq!(value(&row.albion_player_id), "abc");
        assert_eq!(value(&row.kill_fame), 1_200_000);
        assert_eq!(value(&row.death_fame), 300_000);
        assert_eq!(value(&row.pve_total), 900);
        assert_eq!(value(&row.pve_corrupted), 100);
        assert_eq!(value(&row.gathering_total), 150);
        assert_eq!(value(&row.gathering_wood), 50);
        assert_eq!(value(&row.crafting), 7000);
        assert_eq!(value(&row.fishing), 12);
        assert_eq!(value(&row.farming), 34);
        assert!(value(&row.stats_at).is_some());
    }

    #[test]
    fn missing_or_null_statistics_read_as_zero() {
        let member: AlbionMemberLifetime = serde_json::from_value(serde_json::json!({
            "Id": "x", "Name": "New", "KillFame": null,
            "LifetimeStatistics": { "PvE": null, "Gathering": { "All": null }, "Timestamp": null }
        }))
        .unwrap();
        let row = row_of(&member, Utc::now());
        assert_eq!(value(&row.kill_fame), 0);
        assert_eq!(value(&row.pve_total), 0);
        assert_eq!(value(&row.gathering_total), 0);
        assert_eq!(value(&row.stats_at), None);
    }

    #[test]
    fn a_copy_is_due_after_twenty_hours_or_when_absent() {
        let now = Utc::now();
        assert!(is_due(None, now));
        assert!(!is_due(Some(now - Duration::hours(19)), now));
        assert!(is_due(Some(now - REFRESH_EVERY), now));
    }
}
