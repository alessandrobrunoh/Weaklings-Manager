//! Who kills us and whom we kill, across the fights of a period.
//!
//! Reads the stored kills (`battle_kills`) of our canonical fights. A side is decided per battle
//! from `battle_player_stats.is_friendly`, so allies count as us. The killer is the credited one
//! (top damage dealer of the killing side), falling back to the last hit for kills stored before
//! the credited columns existed.

use std::collections::{HashMap, HashSet};
use std::hash::BuildHasher;

use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QuerySelect};
use serde::Serialize;
use utoipa::ToSchema;

use crate::analytics::PeriodView;
use crate::member_life::{self, KillerShare};
use crate::report::WeaponShare;
use backend_core::errors::AppError;
use backend_entities::battles_evidence::{battle_kill, battle_player_stat};

/// Most guilds listed per direction.
pub const GUILDS_LIMIT: usize = 10;
const ID_CHUNK: usize = 500;

/// A guild and how many kills it took part in on one side of the ledger.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct GuildKills {
    pub name: String,
    pub kills: i64,
}

/// One direction of the ledger: who killed, with what, from which guilds.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct KillLedger {
    pub kills: i64,
    /// Credited killers, most kills first.
    pub killers: Vec<KillerShare>,
    pub weapons: Vec<WeaponShare>,
    /// The killers' guilds when they kill us; the victims' guilds when we kill.
    pub guilds: Vec<GuildKills>,
}

/// `GET /api/intel/killers`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct IntelKillers {
    pub period: PeriodView,
    /// Kills of our players (and allies).
    pub against_us: KillLedger,
    /// Kills credited to our players (and allies).
    pub by_us: KillLedger,
}

/// Which side a kill falls on, from the battle's friendly player keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KillSide {
    AgainstUs,
    ByUs,
    Neither,
}

/// Sorts a kill into a side. The victim decides first: an ally killed by a friendly-fire edge
/// case is still a loss. A kill of an enemy counts as ours when the credited killer (or the
/// last hit, without one) is friendly.
pub fn side_of<S: BuildHasher>(
    kill: &battle_kill::Model,
    friendly: &HashSet<String, S>,
) -> KillSide {
    if friendly.contains(&kill.victim_player_key) {
        return KillSide::AgainstUs;
    }
    let killer = kill
        .credited_player_key
        .as_deref()
        .unwrap_or(&kill.killer_player_key);
    if friendly.contains(killer) {
        KillSide::ByUs
    } else {
        KillSide::Neither
    }
}

fn guild_counts<'a>(names: impl Iterator<Item = Option<&'a str>>) -> Vec<GuildKills> {
    let mut counts: HashMap<&str, i64> = HashMap::new();
    for name in names.flatten().map(str::trim).filter(|n| !n.is_empty()) {
        *counts.entry(name).or_default() += 1;
    }
    let mut rows: Vec<GuildKills> = counts
        .into_iter()
        .map(|(name, kills)| GuildKills {
            name: name.to_owned(),
            kills,
        })
        .collect();
    rows.sort_by(|a, b| b.kills.cmp(&a.kills).then_with(|| a.name.cmp(&b.name)));
    rows.truncate(GUILDS_LIMIT);
    rows
}

/// Splits `kills` into the two ledgers. `friendly` maps a battle to its friendly player keys.
pub fn ledgers(
    kills: &[battle_kill::Model],
    friendly: &HashMap<i64, HashSet<String>>,
) -> (KillLedger, KillLedger) {
    let empty = HashSet::new();
    let (mut against, mut by): (Vec<battle_kill::Model>, Vec<battle_kill::Model>) =
        (Vec::new(), Vec::new());
    for kill in kills {
        match side_of(kill, friendly.get(&kill.battle_id).unwrap_or(&empty)) {
            KillSide::AgainstUs => against.push(kill.clone()),
            KillSide::ByUs => by.push(kill.clone()),
            KillSide::Neither => {}
        }
    }
    let ledger = |kills: &[battle_kill::Model], guilds: Vec<GuildKills>| {
        let summary = member_life::summarize_deaths(kills);
        KillLedger {
            kills: summary.total,
            killers: summary.killers,
            weapons: summary.weapons,
            guilds,
        }
    };
    let against_guilds = guild_counts(against.iter().map(|k| {
        k.credited_guild_name
            .as_deref()
            .or(k.killer_guild_name.as_deref())
    }));
    let by_guilds = guild_counts(by.iter().map(|k| k.victim_guild_name.as_deref()));
    (ledger(&against, against_guilds), ledger(&by, by_guilds))
}

/// Loads the kills of `battle_ids` and builds both ledgers.
pub async fn build(
    db: &DatabaseConnection,
    period: PeriodView,
    battle_ids: &[i64],
) -> Result<IntelKillers, AppError> {
    let mut friendly: HashMap<i64, HashSet<String>> = HashMap::new();
    let mut kills = Vec::new();
    for chunk in battle_ids.chunks(ID_CHUNK) {
        let rows: Vec<(i64, String)> = battle_player_stat::Entity::find()
            .select_only()
            .column(battle_player_stat::Column::BattleId)
            .column(battle_player_stat::Column::PlayerKey)
            .filter(battle_player_stat::Column::BattleId.is_in(chunk.to_vec()))
            .filter(battle_player_stat::Column::IsFriendly.eq(true))
            .into_tuple()
            .all(db)
            .await?;
        for (battle_id, key) in rows {
            friendly.entry(battle_id).or_default().insert(key);
        }
        kills.extend(
            battle_kill::Entity::find()
                .filter(battle_kill::Column::BattleId.is_in(chunk.to_vec()))
                .all(db)
                .await?,
        );
    }
    let (against_us, by_us) = ledgers(&kills, &friendly);
    Ok(IntelKillers {
        period,
        against_us,
        by_us,
    })
}

#[cfg(test)]
mod tests {
    use chrono::Utc;

    use super::*;

    fn kill(
        battle: i64,
        killer: &str,
        credited: Option<&str>,
        victim: &str,
        victim_guild: &str,
    ) -> battle_kill::Model {
        battle_kill::Model {
            id: 1,
            battle_id: battle,
            source_event_id: 1,
            occurred_at: Utc::now().fixed_offset(),
            killer_player_key: killer.to_lowercase(),
            killer_name: killer.to_owned(),
            killer_guild_id: None,
            killer_guild_name: Some("LastHitters".to_owned()),
            victim_player_key: victim.to_lowercase(),
            victim_name: victim.to_owned(),
            victim_guild_id: None,
            victim_guild_name: Some(victim_guild.to_owned()),
            killer_item_power: 0.0,
            victim_item_power: 0.0,
            total_kill_fame: 0,
            created_at: Utc::now().fixed_offset(),
            credited_player_key: credited.map(str::to_lowercase),
            credited_player_name: credited.map(str::to_owned),
            credited_guild_name: credited.map(|_| "Nemesis".to_owned()),
            credited_alliance_name: None,
            credited_main_hand_item_id: credited.map(|_| "T8_2H_CLAYMORE".to_owned()),
        }
    }

    fn friendly(keys: &[&str]) -> HashMap<i64, HashSet<String>> {
        HashMap::from([(1, keys.iter().map(|k| (*k).to_owned()).collect())])
    }

    #[test]
    fn the_victim_decides_a_loss_and_the_credited_killer_a_win() {
        let us = friendly(&["me", "healer"]);
        // Healer got the last hit but Brute (enemy) did the damage: still against us.
        assert_eq!(
            side_of(
                &kill(1, "Healer", Some("Brute"), "Me", "Weaklings"),
                &us[&1]
            ),
            KillSide::AgainstUs
        );
        // Our healer took the last hit on an enemy that Me carried: ours.
        assert_eq!(
            side_of(&kill(1, "Stranger", Some("Me"), "Foe", "Nemesis"), &us[&1]),
            KillSide::ByUs
        );
        // Two strangers: neither.
        assert_eq!(
            side_of(&kill(1, "A", None, "B", "X"), &us[&1]),
            KillSide::Neither
        );
    }

    #[test]
    fn ledgers_group_killers_and_guilds_per_direction() {
        let us = friendly(&["me", "you"]);
        let kills = [
            kill(1, "X", Some("Brute"), "Me", "Weaklings"),
            kill(1, "X", Some("Brute"), "You", "Weaklings"),
            kill(1, "Me", None, "Foe", "Nemesis"),
            kill(2, "Me", None, "Foe", "Nemesis"),
        ];
        let (against, by) = ledgers(&kills, &us);
        assert_eq!(against.kills, 2);
        assert_eq!(against.killers[0].name, "Brute");
        assert_eq!(
            against.guilds,
            vec![GuildKills {
                name: "Nemesis".into(),
                kills: 2
            }]
        );
        assert_eq!(against.weapons[0].weapon, "2H_CLAYMORE");
        // Battle 2 has no friendly roster, so its kill is on neither side.
        assert_eq!(by.kills, 1);
        assert_eq!(by.killers[0].name, "Me");
        assert_eq!(by.guilds[0].name, "Nemesis");
    }
}
