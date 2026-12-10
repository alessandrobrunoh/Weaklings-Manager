//! What a member does outside our fights, and who kills them inside.
//!
//! - **Lifetime statistics** come from `albion_member_stats` (copied daily from Albion's guild
//!   member list): `PvE` per content, gathering per resource, crafting, fishing, farming. They
//!   are lifetime totals, so they ignore the selected period.
//! - **Killed by** reads the stored kills of the fights the member attended and counts the
//!   credited killer (top damage dealer of the killing side, else the last hit).

use std::collections::HashMap;

use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::Serialize;
use utoipa::ToSchema;

use crate::report::WeaponShare;
use backend_battles::battles::roles::normalize_item_id;
use backend_core::errors::AppError;
use backend_entities::albion::albion_member_stats;
use backend_entities::battles_evidence::battle_kill;

/// Most killers listed on a member page.
pub const KILLERS_LIMIT: usize = 8;
/// Most killing weapons listed on a member page.
pub const KILLER_WEAPONS_LIMIT: usize = 6;
const ID_CHUNK: usize = 500;

/// `PvE` fame by kind of content.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct PveFame {
    pub total: i64,
    pub royal: i64,
    pub outlands: i64,
    pub avalon: i64,
    pub hellgate: i64,
    pub corrupted_dungeon: i64,
    pub mists: i64,
}

/// Gathering fame by resource.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct GatheringFame {
    pub total: i64,
    pub fiber: i64,
    pub hide: i64,
    pub ore: i64,
    pub rock: i64,
    pub wood: i64,
}

/// A member's lifetime statistics as Albion reports them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct MemberLifetime {
    pub pve: PveFame,
    pub gathering: GatheringFame,
    pub crafting: i64,
    pub fishing: i64,
    pub farming: i64,
    pub crystal_league: i64,
    /// When Albion last updated the figures.
    pub stats_at: Option<String>,
    /// When this app fetched them.
    pub fetched_at: String,
}

/// The guild's median member for each lifetime figure, to read one member against.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct LifetimeMedians {
    /// Members with stored statistics.
    pub members: i64,
    pub pve: i64,
    pub gathering: i64,
    pub crafting: i64,
    pub fishing: i64,
    pub farming: i64,
}

/// A player who killed the member.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct KillerShare {
    pub name: String,
    pub guild_name: Option<String>,
    /// The weapon they killed the member with most often (tier stripped).
    pub weapon: Option<String>,
    pub kills: i64,
}

/// Who killed a member in the period, and with what.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct MemberDeaths {
    /// Stored kills of the member in the fights they attended.
    pub total: i64,
    /// Most frequent killers first, capped.
    pub killers: Vec<KillerShare>,
    /// Weapons that killed the member, most frequent first, capped.
    pub weapons: Vec<WeaponShare>,
}

impl From<&albion_member_stats::Model> for MemberLifetime {
    fn from(row: &albion_member_stats::Model) -> Self {
        Self {
            pve: PveFame {
                total: row.pve_total,
                royal: row.pve_royal,
                outlands: row.pve_outlands,
                avalon: row.pve_avalon,
                hellgate: row.pve_hellgate,
                corrupted_dungeon: row.pve_corrupted,
                mists: row.pve_mists,
            },
            gathering: GatheringFame {
                total: row.gathering_total,
                fiber: row.gathering_fiber,
                hide: row.gathering_hide,
                ore: row.gathering_ore,
                rock: row.gathering_rock,
                wood: row.gathering_wood,
            },
            crafting: row.crafting,
            fishing: row.fishing,
            farming: row.farming,
            crystal_league: row.crystal_league,
            stats_at: row.stats_at.map(|at| at.to_rfc3339()),
            fetched_at: row.fetched_at.to_rfc3339(),
        }
    }
}

/// Every stored member's statistics, keyed by Albion player id.
pub async fn load_lifetimes(
    db: &DatabaseConnection,
) -> Result<HashMap<String, albion_member_stats::Model>, AppError> {
    Ok(albion_member_stats::Entity::find()
        .all(db)
        .await?
        .into_iter()
        .map(|row| (row.albion_player_id.clone(), row))
        .collect())
}

/// The upper median of `values` (no averaging, so it is a real member's figure).
fn median(mut values: Vec<i64>) -> i64 {
    values.sort_unstable();
    values.get(values.len() / 2).copied().unwrap_or(0)
}

/// The guild's median for each figure. `None` with no stored member.
pub fn medians<'a>(
    rows: impl IntoIterator<Item = &'a albion_member_stats::Model>,
) -> Option<LifetimeMedians> {
    let rows: Vec<&albion_member_stats::Model> = rows.into_iter().collect();
    if rows.is_empty() {
        return None;
    }
    let of = |pick: fn(&albion_member_stats::Model) -> i64| {
        median(rows.iter().map(|r| pick(r)).collect())
    };
    Some(LifetimeMedians {
        members: i64::try_from(rows.len()).unwrap_or(i64::MAX),
        pve: of(|r| r.pve_total),
        gathering: of(|r| r.gathering_total),
        crafting: of(|r| r.crafting),
        fishing: of(|r| r.fishing),
        farming: of(|r| r.farming),
    })
}

/// The stored kills in `battle_ids` whose victim `is_member` accepts. `is_member` gets the
/// victim's Albion id (when the key holds one) and name.
pub async fn load_deaths(
    db: &DatabaseConnection,
    battle_ids: &[i64],
    is_member: impl Fn(Option<&str>, &str) -> bool,
) -> Result<Vec<battle_kill::Model>, AppError> {
    let mut deaths = Vec::new();
    for chunk in battle_ids.chunks(ID_CHUNK) {
        for kill in battle_kill::Entity::find()
            .filter(battle_kill::Column::BattleId.is_in(chunk.to_vec()))
            .all(db)
            .await?
        {
            let victim_id = (!kill.victim_player_key.starts_with("name:"))
                .then_some(kill.victim_player_key.as_str());
            if is_member(victim_id, &kill.victim_name) {
                deaths.push(kill);
            }
        }
    }
    Ok(deaths)
}

/// Who killed the member and with what. The credited killer counts; kills stored before the
/// credited columns existed fall back to the last hit.
pub fn summarize_deaths(deaths: &[battle_kill::Model]) -> MemberDeaths {
    struct Acc {
        name: String,
        guild_name: Option<String>,
        kills: i64,
        weapons: HashMap<String, i64>,
    }
    let mut killers: HashMap<String, Acc> = HashMap::new();
    let mut weapons: HashMap<String, i64> = HashMap::new();
    for kill in deaths {
        let (name, guild) = match kill.credited_player_name.as_deref() {
            Some(name) if !name.trim().is_empty() => (name, kill.credited_guild_name.clone()),
            _ => (kill.killer_name.as_str(), kill.killer_guild_name.clone()),
        };
        let weapon = kill
            .credited_main_hand_item_id
            .as_deref()
            .map(normalize_item_id)
            .filter(|w| !w.is_empty());
        let acc = killers
            .entry(name.to_ascii_lowercase())
            .or_insert_with(|| Acc {
                name: name.to_owned(),
                guild_name: guild.filter(|g| !g.trim().is_empty()),
                kills: 0,
                weapons: HashMap::new(),
            });
        acc.kills += 1;
        if let Some(weapon) = weapon {
            *acc.weapons.entry(weapon.clone()).or_default() += 1;
            *weapons.entry(weapon).or_default() += 1;
        }
    }

    let mut killers: Vec<KillerShare> = killers
        .into_values()
        .map(|acc| KillerShare {
            weapon: top(acc.weapons)
                .into_iter()
                .next()
                .map(|(weapon, _)| weapon),
            name: acc.name,
            guild_name: acc.guild_name,
            kills: acc.kills,
        })
        .collect();
    killers.sort_by(|a, b| b.kills.cmp(&a.kills).then_with(|| a.name.cmp(&b.name)));
    killers.truncate(KILLERS_LIMIT);

    let mut weapons = top(weapons);
    weapons.truncate(KILLER_WEAPONS_LIMIT);
    MemberDeaths {
        total: i64::try_from(deaths.len()).unwrap_or(i64::MAX),
        killers,
        weapons: weapons
            .into_iter()
            .map(|(weapon, count)| WeaponShare { weapon, count })
            .collect(),
    }
}

fn top(counts: HashMap<String, i64>) -> Vec<(String, i64)> {
    let mut rows: Vec<(String, i64)> = counts.into_iter().collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    rows
}

#[cfg(test)]
mod tests {
    use chrono::Utc;

    use super::*;

    fn stats(id: &str, pve: i64, gathering: i64) -> albion_member_stats::Model {
        albion_member_stats::Model {
            albion_player_id: id.to_owned(),
            name: id.to_owned(),
            kill_fame: 0,
            death_fame: 0,
            pve_total: pve,
            pve_royal: 0,
            pve_outlands: pve,
            pve_avalon: 0,
            pve_hellgate: 0,
            pve_corrupted: 0,
            pve_mists: 0,
            gathering_total: gathering,
            gathering_fiber: 0,
            gathering_hide: 0,
            gathering_ore: gathering,
            gathering_rock: 0,
            gathering_wood: 0,
            crafting: 0,
            fishing: 0,
            farming: 0,
            crystal_league: 0,
            stats_at: None,
            fetched_at: Utc::now().fixed_offset(),
        }
    }

    fn kill(credited: Option<(&str, &str)>, last_hit: &str) -> battle_kill::Model {
        battle_kill::Model {
            id: 1,
            battle_id: 1,
            source_event_id: 1,
            occurred_at: Utc::now().fixed_offset(),
            killer_player_key: last_hit.to_lowercase(),
            killer_name: last_hit.to_owned(),
            killer_guild_id: None,
            killer_guild_name: Some("Healers Inc".to_owned()),
            victim_player_key: "me".to_owned(),
            victim_name: "Me".to_owned(),
            victim_guild_id: None,
            victim_guild_name: None,
            killer_item_power: 0.0,
            victim_item_power: 0.0,
            total_kill_fame: 0,
            created_at: Utc::now().fixed_offset(),
            credited_player_key: credited.map(|(name, _)| name.to_lowercase()),
            credited_player_name: credited.map(|(name, _)| name.to_owned()),
            credited_guild_name: credited.map(|_| "Nemesis".to_owned()),
            credited_alliance_name: None,
            credited_main_hand_item_id: credited.map(|(_, weapon)| weapon.to_owned()),
        }
    }

    #[test]
    fn medians_pick_the_middle_member() {
        let rows = [stats("a", 10, 0), stats("b", 30, 5), stats("c", 20, 100)];
        let m = medians(rows.iter()).unwrap();
        assert_eq!(m.members, 3);
        assert_eq!(m.pve, 20);
        assert_eq!(m.gathering, 5);
        assert!(medians(std::iter::empty()).is_none());
    }

    #[test]
    fn deaths_credit_the_top_damage_dealer_not_the_last_hit() {
        let deaths = [
            kill(Some(("Brute", "T8_2H_CLAYMORE@2")), "Healer"),
            kill(Some(("Brute", "T6_2H_CLAYMORE")), "Healer"),
            kill(Some(("Sniper", "T8_2H_LONGBOW")), "Sniper"),
        ];
        let summary = summarize_deaths(&deaths);
        assert_eq!(summary.total, 3);
        assert_eq!(summary.killers[0].name, "Brute");
        assert_eq!(summary.killers[0].kills, 2);
        assert_eq!(summary.killers[0].guild_name.as_deref(), Some("Nemesis"));
        assert_eq!(summary.killers[0].weapon.as_deref(), Some("2H_CLAYMORE"));
        assert!(summary.killers.iter().all(|k| k.name != "Healer"));
        assert_eq!(summary.weapons[0].weapon, "2H_CLAYMORE");
        assert_eq!(summary.weapons[0].count, 2);
    }

    #[test]
    fn kills_without_a_credited_killer_fall_back_to_the_last_hit() {
        let summary = summarize_deaths(&[kill(None, "Ganker")]);
        assert_eq!(summary.killers[0].name, "Ganker");
        assert_eq!(
            summary.killers[0].guild_name.as_deref(),
            Some("Healers Inc")
        );
        assert_eq!(summary.killers[0].weapon, None);
        assert!(summary.weapons.is_empty());
    }
}
