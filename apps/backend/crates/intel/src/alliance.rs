//! How much each guild of our side weighs, and whether we do better together.
//!
//! Reads the per-guild tallies (`battle_guild_stats`) of the period's canonical fights. A guild
//! is on our side when the battle marked it friendly, so configured allies count. A fight's
//! segments are merged per guild: players is the largest segment, kills and fame are summed.

use std::collections::HashMap;

use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::Serialize;
use utoipa::ToSchema;

use crate::analytics::PeriodView;
use crate::comp_analysis::GroupRecord;
use backend_battles::battles::outcome::BattleOutcome;
use backend_core::albion_common::FriendlySide;
use backend_core::errors::AppError;
use backend_core::ratios::ratio_percent;
use backend_entities::battles_evidence::battle_guild_stat;

const ID_CHUNK: usize = 500;

/// One guild of our side over the period.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct AllianceGuild {
    pub name: String,
    /// The tenant's own guild (never true for an alliance tenant).
    pub own: bool,
    /// Fights it took part in, and our record in them.
    #[serde(flatten)]
    pub record: GroupRecord,
    /// Average players it brought to those fights.
    pub avg_players: f64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    /// Percent of our side's players over the period. `None` without players.
    pub player_share: Option<f64>,
    /// Percent of our side's kills over the period. `None` without kills.
    pub kill_share: Option<f64>,
}

/// The alliance page: each guild's weight, and our record alone or together.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct IntelAlliance {
    pub period: PeriodView,
    /// Fights with at least one guild of ours on record.
    pub fights: i64,
    /// Our side's guilds, heaviest first.
    pub guilds: Vec<AllianceGuild>,
    /// Fights where a single guild of ours fought.
    pub alone: GroupRecord,
    /// Fights where two or more guilds of ours fought side by side.
    pub together: GroupRecord,
}

/// One guild's tally in one fight (segments already merged).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuildTally {
    /// Guild id, or the lowercased name when Albion gave no id.
    pub key: String,
    pub name: String,
    pub own: bool,
    pub players: i64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
}

/// One fight: its outcome and our side's guilds in it.
#[derive(Debug, Clone)]
pub struct AllianceFight {
    pub outcome: BattleOutcome,
    pub guilds: Vec<GuildTally>,
}

/// What [`analyze`] returns: everything but the period.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AllianceAnalysis {
    pub fights: i64,
    pub guilds: Vec<AllianceGuild>,
    pub alone: GroupRecord,
    pub together: GroupRecord,
}

#[derive(Default)]
struct Acc {
    name: String,
    own: bool,
    record: GroupRecord,
    players: i64,
    kills: i64,
    deaths: i64,
    kill_fame: i64,
}

/// Pure half of [`build`].
#[must_use]
#[allow(clippy::cast_precision_loss)] // player counts are far below 2^52
pub fn analyze(fights: &[AllianceFight]) -> AllianceAnalysis {
    let mut out = AllianceAnalysis::default();
    let mut by_guild: HashMap<&str, Acc> = HashMap::new();
    let (mut players, mut kills) = (0_i64, 0_i64);
    for fight in fights {
        let present: Vec<&GuildTally> = fight.guilds.iter().filter(|g| g.players > 0).collect();
        if present.is_empty() {
            continue;
        }
        out.fights += 1;
        if present.len() > 1 {
            out.together.add(fight.outcome);
        } else {
            out.alone.add(fight.outcome);
        }
        for guild in present {
            let acc = by_guild.entry(guild.key.as_str()).or_default();
            acc.name.clone_from(&guild.name);
            acc.own |= guild.own;
            acc.record.add(fight.outcome);
            acc.players += guild.players;
            acc.kills += guild.kills;
            acc.deaths += guild.deaths;
            acc.kill_fame += guild.kill_fame;
            players += guild.players;
            kills += guild.kills;
        }
    }
    out.guilds = by_guild
        .into_values()
        .map(|acc| AllianceGuild {
            avg_players: (acc.players as f64 / acc.record.fights as f64 * 10.0).round() / 10.0,
            player_share: (players > 0).then(|| ratio_percent(acc.players, players)),
            kill_share: (kills > 0).then(|| ratio_percent(acc.kills, kills)),
            name: acc.name,
            own: acc.own,
            record: acc.record,
            kills: acc.kills,
            deaths: acc.deaths,
            kill_fame: acc.kill_fame,
        })
        .collect();
    out.guilds.sort_by(|a, b| {
        b.player_share
            .unwrap_or(0.0)
            .total_cmp(&a.player_share.unwrap_or(0.0))
            .then(b.record.fights.cmp(&a.record.fights))
            .then_with(|| a.name.cmp(&b.name))
    });
    out
}

fn guild_key(row: &battle_guild_stat::Model) -> String {
    let id = row.guild_id.trim();
    if id.is_empty() {
        row.guild_name.trim().to_lowercase()
    } else {
        id.to_owned()
    }
}

/// Merges a fight's segment rows per guild.
fn merge_segments(rows: &[&battle_guild_stat::Model], side: &FriendlySide) -> Vec<GuildTally> {
    let mut merged: Vec<GuildTally> = Vec::new();
    for row in rows {
        let key = guild_key(row);
        let index = merged.iter().position(|t| t.key == key).unwrap_or_else(|| {
            merged.push(GuildTally {
                own: side.is_own(&row.guild_id),
                name: row.guild_name.clone(),
                key,
                players: 0,
                kills: 0,
                deaths: 0,
                kill_fame: 0,
            });
            merged.len() - 1
        });
        let tally = &mut merged[index];
        tally.players = tally.players.max(i64::from(row.players));
        tally.kills += i64::from(row.kills);
        tally.deaths += i64::from(row.deaths);
        tally.kill_fame += row.kill_fame;
    }
    merged
}

/// Loads our side's guild rows for `fights` (outcome and battle ids per fight) and analyzes them.
///
/// # Errors
///
/// Returns [`AppError`] when a query fails.
pub async fn build(
    db: &DatabaseConnection,
    period: PeriodView,
    fights: &[(BattleOutcome, Vec<i64>)],
    side: &FriendlySide,
) -> Result<IntelAlliance, AppError> {
    let ids: Vec<i64> = fights
        .iter()
        .flat_map(|(_, ids)| ids.iter().copied())
        .collect();
    let mut rows: HashMap<i64, Vec<battle_guild_stat::Model>> = HashMap::new();
    for chunk in ids.chunks(ID_CHUNK) {
        for row in battle_guild_stat::Entity::find()
            .filter(battle_guild_stat::Column::BattleId.is_in(chunk.to_vec()))
            .filter(battle_guild_stat::Column::IsFriendly.eq(true))
            .all(db)
            .await?
        {
            rows.entry(row.battle_id).or_default().push(row);
        }
    }
    let fights: Vec<AllianceFight> = fights
        .iter()
        .map(|(outcome, battle_ids)| {
            let segment_rows: Vec<&battle_guild_stat::Model> = battle_ids
                .iter()
                .filter_map(|id| rows.get(id))
                .flatten()
                .collect();
            AllianceFight {
                outcome: *outcome,
                guilds: merge_segments(&segment_rows, side),
            }
        })
        .collect();
    let analysis = analyze(&fights);
    Ok(IntelAlliance {
        period,
        fights: analysis.fights,
        guilds: analysis.guilds,
        alone: analysis.alone,
        together: analysis.together,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn g(key: &str, own: bool, players: i64, kills: i64) -> GuildTally {
        GuildTally {
            key: key.to_owned(),
            name: key.to_uppercase(),
            own,
            players,
            kills,
            deaths: 1,
            kill_fame: kills * 100,
        }
    }

    fn fight(outcome: BattleOutcome, guilds: Vec<GuildTally>) -> AllianceFight {
        AllianceFight { outcome, guilds }
    }

    #[test]
    fn splits_alone_and_together_and_weighs_each_guild() {
        let a = analyze(&[
            fight(
                BattleOutcome::Victory,
                vec![g("us", true, 20, 10), g("ally", false, 10, 5)],
            ),
            fight(BattleOutcome::Defeat, vec![g("us", true, 10, 2)]),
            fight(BattleOutcome::Unknown, vec![g("ally", false, 10, 3)]),
            fight(BattleOutcome::Victory, vec![]),
        ]);
        assert_eq!(a.fights, 3);
        assert_eq!((a.together.fights, a.together.wins), (1, 1));
        assert_eq!((a.alone.fights, a.alone.decided, a.alone.wins), (2, 1, 0));

        let us = &a.guilds[0];
        assert_eq!((us.name.as_str(), us.own), ("US", true));
        assert_eq!(us.record.fights, 2);
        assert!((us.avg_players - 15.0).abs() < 1e-9);
        assert!((us.player_share.unwrap() - 60.0).abs() < 1e-9);
        assert!((us.kill_share.unwrap() - 60.0).abs() < 1e-9);
        let ally = &a.guilds[1];
        assert_eq!(ally.record.win_rate, Some(100.0));
        assert_eq!(ally.kill_fame, 800);
    }

    #[test]
    fn a_guild_without_players_is_not_present() {
        let a = analyze(&[fight(
            BattleOutcome::Victory,
            vec![g("us", true, 12, 4), g("ghost", false, 0, 0)],
        )]);
        assert_eq!(a.alone.fights, 1);
        assert_eq!(a.together.fights, 0);
        assert_eq!(a.guilds.len(), 1);
    }
}
