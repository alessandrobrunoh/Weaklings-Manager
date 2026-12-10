//! Who fought whom in a Fight: three sides, their compositions and the
//! resolved kill feed.
//!
//! Everything here is derived on read from the stored snapshots, so the rules
//! (side assignment, credited killer, weapon roles) live in one place and the
//! frontend renders them instead of re-deriving.

use std::collections::{BTreeMap, HashMap, HashSet};

use backend_battles::battles::evidence::credited_killer;
use backend_battles::battles::models::{BattleGuildSummary, BattleKillEvent};
use backend_battles::battles::roles::{
    ROLE_UNKNOWN, RoleClassifier, main_hand_of, stamp_player_roles,
};
use backend_entities::battles::BattlePlayer;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Which side of a Fight a guild fought on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FightSide {
    /// The tenant's guild, its allies and its alliance.
    Friendly,
    /// The largest non-friendly alliance (or guild without alliance).
    Enemy,
    /// Every other non-friendly group.
    Third,
}

/// How many players of one side played one role.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct FightRoleCount {
    /// Role key: a build role (`tank`, `healer`, `support`, `dps`,
    /// `battle_mount`, `brawler`) or `unknown` when the weapon was never seen
    /// or is not in the role table.
    pub role: String,
    /// Players on that role.
    pub players: i64,
}

/// One side of a Fight with its totals and composition.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct FightSideView {
    /// The side.
    pub side: FightSide,
    /// Groups (alliance, or guild without alliance) on this side, largest first.
    pub groups: Vec<String>,
    /// Guild names on this side, for mapping guild and player rows to a side.
    pub guild_names: Vec<String>,
    /// Distinct players seen on this side.
    pub players: i64,
    /// Kills by this side.
    pub kills: i64,
    /// Deaths of this side.
    pub deaths: i64,
    /// Kill fame earned by this side.
    pub kill_fame: i64,
    /// Composition by role, largest first.
    pub roles: Vec<FightRoleCount>,
}

/// One side of a resolved kill.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct FightKillParticipantView {
    /// Player name.
    pub name: String,
    /// Guild name, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guild_name: Option<String>,
    /// Alliance name, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alliance_name: Option<String>,
    /// Main-hand item id at the time of the kill, when the payload had it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weapon: Option<String>,
    /// Role of that weapon; see [`FightRoleCount::role`].
    pub role: String,
    /// The side this participant fought on.
    pub side: FightSide,
}

/// One kill of the Fight with the killer credited by damage.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct FightKillView {
    /// Upstream kill event id.
    pub event_id: i64,
    /// Battle segment the kill belongs to.
    pub battle_id: i64,
    /// ISO 8601 kill time.
    pub time: String,
    /// The credited killer: the top damage dealer of the killing side, or the
    /// last hit when nobody on that side dealt damage.
    pub killer: FightKillParticipantView,
    /// Name of the player who landed the last hit, when that is not the
    /// credited killer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_hit: Option<String>,
    /// The victim.
    pub victim: FightKillParticipantView,
    /// Victim average item power.
    pub victim_item_power: f64,
    /// Fame awarded for the kill.
    pub total_kill_fame: i64,
}

/// Sides and resolved kills of one Fight.
pub struct FightCombat {
    pub sides: Vec<FightSideView>,
    pub kills: Vec<FightKillView>,
}

/// Grouping key of a guild row: its alliance, else the guild itself.
fn group_of(guild_name: &str, alliance_name: Option<&str>) -> String {
    alliance_name
        .map(str::trim)
        .filter(|alliance| !alliance.is_empty())
        .unwrap_or(guild_name.trim())
        .to_string()
}

fn fold(name: &str) -> String {
    name.trim().to_lowercase()
}

/// Decides the side of every guild and group.
///
/// Friendly guilds come from the tenant's scope (`is_friendly`). The other
/// guilds are grouped by alliance; the group with the most players is the
/// enemy, ties broken by kill fame then name, and the rest are third parties.
struct SideMap {
    by_guild: HashMap<String, FightSide>,
    by_group: HashMap<String, FightSide>,
}

impl SideMap {
    fn new(guilds: &[BattleGuildSummary]) -> Self {
        let mut by_group = HashMap::new();
        let mut hostile = HashMap::<String, (i64, i64)>::new();
        for guild in guilds {
            let group = group_of(&guild.name, guild.alliance_name.as_deref());
            if guild.is_friendly {
                by_group.insert(fold(&group), FightSide::Friendly);
            } else {
                let entry = hostile.entry(group).or_default();
                entry.0 += guild.players;
                entry.1 += guild.kill_fame;
            }
        }
        let enemy = hostile
            .iter()
            .filter(|(group, _)| !by_group.contains_key(&fold(group)))
            .max_by(|(a_name, a), (b_name, b)| a.cmp(b).then_with(|| b_name.cmp(a_name)))
            .map(|(group, _)| fold(group));
        for group in hostile.keys() {
            let key = fold(group);
            by_group.entry(key.clone()).or_insert(if Some(&key) == enemy.as_ref() {
                FightSide::Enemy
            } else {
                FightSide::Third
            });
        }
        let by_guild = guilds
            .iter()
            .map(|guild| {
                let side = if guild.is_friendly {
                    FightSide::Friendly
                } else {
                    by_group
                        .get(&fold(&group_of(&guild.name, guild.alliance_name.as_deref())))
                        .copied()
                        .unwrap_or(FightSide::Third)
                };
                (fold(&guild.name), side)
            })
            .collect();
        Self { by_guild, by_group }
    }

    fn side(&self, guild_name: Option<&str>, alliance_name: Option<&str>) -> FightSide {
        if let Some(side) = guild_name.and_then(|guild| self.by_guild.get(&fold(guild))) {
            return *side;
        }
        alliance_name
            .and_then(|alliance| self.by_group.get(&fold(alliance)))
            .copied()
            .unwrap_or(FightSide::Third)
    }
}

/// Builds the sides and the resolved kill feed, and stamps each player's role.
///
/// `kills` pairs every kill with its battle id; duplicates across segments
/// are dropped by event id.
pub fn build_combat(
    guilds: &[BattleGuildSummary],
    players: &mut [BattlePlayer],
    kills: &[(i64, BattleKillEvent)],
    classifier: &RoleClassifier,
) -> FightCombat {
    let sides = SideMap::new(guilds);
    stamp_player_roles(players, kills.iter().map(|(_, kill)| kill), classifier);
    let role_of = |weapon: Option<&str>| weapon.map_or(ROLE_UNKNOWN, |item| classifier.role_key(item));

    #[derive(Default)]
    struct Tally {
        groups: BTreeMap<String, i64>,
        guild_names: Vec<String>,
        players: i64,
        kills: i64,
        deaths: i64,
        kill_fame: i64,
        roles: BTreeMap<String, i64>,
    }
    let mut tallies = BTreeMap::<FightSide, Tally>::new();
    for guild in guilds {
        let side = sides.side(Some(&guild.name), guild.alliance_name.as_deref());
        let tally = tallies.entry(side).or_default();
        *tally
            .groups
            .entry(group_of(&guild.name, guild.alliance_name.as_deref()))
            .or_default() += guild.players;
        tally.guild_names.push(guild.name.clone());
        tally.kills += guild.kills;
        tally.deaths += guild.deaths;
        tally.kill_fame += guild.kill_fame;
    }
    for player in players.iter() {
        let side = sides.side(Some(&player.guild_name), player.alliance_name.as_deref());
        let tally = tallies.entry(side).or_default();
        tally.players += 1;
        let role = player.role.clone().unwrap_or_else(|| ROLE_UNKNOWN.to_string());
        *tally.roles.entry(role).or_default() += 1;
    }

    let side_views = tallies
        .into_iter()
        .map(|(side, tally)| {
            let mut groups = tally.groups.into_iter().collect::<Vec<_>>();
            groups.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            let mut roles = tally
                .roles
                .into_iter()
                .map(|(role, players)| FightRoleCount { role, players })
                .collect::<Vec<_>>();
            roles.sort_by(|a, b| b.players.cmp(&a.players).then_with(|| a.role.cmp(&b.role)));
            let mut guild_names = tally.guild_names;
            guild_names.sort();
            guild_names.dedup();
            FightSideView {
                side,
                groups: groups.into_iter().map(|(name, _)| name).collect(),
                guild_names,
                players: tally.players,
                kills: tally.kills,
                deaths: tally.deaths,
                kill_fame: tally.kill_fame,
                roles,
            }
        })
        .collect();

    let mut seen = HashSet::new();
    let mut feed = kills
        .iter()
        .filter(|(_, kill)| seen.insert(kill.event_id))
        .map(|(battle_id, kill)| {
            let credited = credited_killer(kill);
            let last_hit = (fold(&credited.name) != fold(&kill.killer.name))
                .then(|| kill.killer.name.clone());
            let killer_role = role_of(credited.main_hand_item_id.as_deref());
            let victim_weapon = main_hand_of(&kill.raw, "Victim");
            let victim_role = role_of(victim_weapon.as_deref());
            FightKillView {
                event_id: kill.event_id,
                battle_id: *battle_id,
                time: kill.time.clone(),
                killer: FightKillParticipantView {
                    side: sides.side(credited.guild_name.as_deref(), credited.alliance_name.as_deref()),
                    name: credited.name,
                    guild_name: credited.guild_name,
                    alliance_name: credited.alliance_name,
                    weapon: credited.main_hand_item_id,
                    role: killer_role.to_string(),
                },
                last_hit,
                victim: FightKillParticipantView {
                    side: sides.side(
                        kill.victim.guild_name.as_deref(),
                        kill.victim.alliance_name.as_deref(),
                    ),
                    name: kill.victim.name.clone(),
                    guild_name: kill.victim.guild_name.clone(),
                    alliance_name: kill.victim.alliance_name.clone(),
                    weapon: victim_weapon,
                    role: victim_role.to_string(),
                },
                victim_item_power: kill.victim_item_power,
                total_kill_fame: kill.total_kill_fame,
            }
        })
        .collect::<Vec<_>>();
    feed.sort_by(|a, b| a.time.cmp(&b.time).then_with(|| a.event_id.cmp(&b.event_id)));

    FightCombat {
        sides: side_views,
        kills: feed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_battles::battles::models::BattleKillParticipant;
    use serde_json::json;

    fn guild(name: &str, alliance: Option<&str>, players: i64, friendly: bool) -> BattleGuildSummary {
        BattleGuildSummary {
            id: String::new(),
            name: name.to_string(),
            alliance_name: alliance.map(str::to_string),
            alliance_id: None,
            players,
            kills: players,
            deaths: 1,
            kill_fame: players * 1000,
            winner: false,
            average_item_power: 0.0,
            is_friendly: friendly,
            is_own: friendly,
        }
    }

    fn player(name: &str, guild: &str, weapon: Option<&str>) -> BattlePlayer {
        BattlePlayer {
            id: String::new(),
            name: name.to_string(),
            guild_id: String::new(),
            guild_name: guild.to_string(),
            alliance_name: None,
            alliance_id: None,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
            death_fame: 0,
            item_power: 0.0,
            is_friendly: false,
            damage_done: 0.0,
            healing_done: 0.0,
            assists: 0,
            main_weapon: weapon.map(str::to_string),
            role: None,
        }
    }

    fn participant(name: &str, guild: &str) -> BattleKillParticipant {
        BattleKillParticipant {
            id: String::new(),
            name: name.to_string(),
            guild_id: None,
            guild_name: Some(guild.to_string()),
            alliance_name: None,
            alliance_id: None,
            is_friendly: false,
        }
    }

    #[test]
    fn largest_hostile_alliance_is_the_enemy_and_the_rest_third() {
        let guilds = [
            guild("Weaklings", None, 20, true),
            guild("Big A", Some("BIG"), 15, false),
            guild("Big B", Some("BIG"), 10, false),
            guild("Solo", None, 18, false),
        ];
        let combat = build_combat(&guilds, &mut [], &[], &RoleClassifier::default());
        let side_of = |side| combat.sides.iter().find(|view| view.side == side).unwrap();
        assert_eq!(side_of(FightSide::Enemy).groups, vec!["BIG"]);
        assert_eq!(side_of(FightSide::Enemy).guild_names, vec!["Big A", "Big B"]);
        assert_eq!(side_of(FightSide::Third).groups, vec!["Solo"]);
        assert_eq!(side_of(FightSide::Friendly).kills, 20);
    }

    #[test]
    fn players_get_roles_and_sides_count_them() {
        let guilds = [guild("Weaklings", None, 3, true), guild("Foe", None, 1, false)];
        let mut players = [
            player("Tank", "Weaklings", Some("T8_2H_HAMMER@3")),
            player("Heal", "Weaklings", None),
            player("Mystery", "Weaklings", Some("T8_MAIN_NOT_A_WEAPON")),
            player("Foe", "Foe", Some("T8_2H_FIRESTAFF")),
        ];
        let kill = BattleKillEvent {
            event_id: 1,
            time: "2026-12-01T20:00:00Z".to_string(),
            killer: participant("Heal", "Weaklings"),
            victim: participant("Foe", "Foe"),
            killer_item_power: 0.0,
            victim_item_power: 1400.0,
            total_kill_fame: 100,
            raw: json!({"Killer": {"Equipment": {"MainHand": {"Type": "T8_MAIN_HOLYSTAFF"}}}}),
        };
        let combat = build_combat(&guilds, &mut players, &[(7, kill)], &RoleClassifier::default());
        let roles = players.iter().map(|p| p.role.clone().unwrap()).collect::<Vec<_>>();
        assert_eq!(roles, ["tank", "healer", "unknown", "dps"]);
        let friendly = combat.sides.iter().find(|view| view.side == FightSide::Friendly).unwrap();
        assert_eq!(friendly.players, 3);
        assert_eq!(friendly.roles.len(), 3);
        let resolved = &combat.kills[0];
        assert_eq!(resolved.battle_id, 7);
        assert_eq!(resolved.killer.side, FightSide::Friendly);
        assert_eq!(resolved.killer.role, "healer");
        assert_eq!(resolved.victim.side, FightSide::Enemy);
        assert_eq!(resolved.last_hit, None);
    }
}
