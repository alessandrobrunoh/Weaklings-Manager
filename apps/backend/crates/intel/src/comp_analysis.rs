//! How our comps are built and what that does to the result, across every fight of a period.
//!
//! Each question gets one answer:
//! - **by size**: the role mix of our side as the fight grows (1–10, 11–20, 21–30, 31+ players);
//! - **healer share**: our win rate by the share of healers on our side;
//! - **role mix**: our roles against the opponents' roles, all fights pooled;
//! - **weapons**: the weapons we bring and the opponents bring, with the result of those fights;
//! - **role deaths**: how often each of our roles dies per appearance;
//! - **tank count** and **healer edge**: our record by tanks fielded, and by whether our healer
//!   share beat the opponents';
//! - **role mix by outcome**: our mean players per role in victories versus defeats.
//!
//! Pure: the caller hands one [`CompFight`] per canonical fight with its players already merged
//! across segments, so this module is tested without a database.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use utoipa::ToSchema;

use backend_battles::battles::outcome::BattleOutcome;
use backend_battles::battles::roles::ROLE_UNKNOWN;
use backend_core::ratios::ratio_percent;

/// Most weapons listed per side.
pub const WEAPONS_LIMIT: usize = 12;
/// Fewest appearances for a weapon to be listed: one sighting says nothing about a weapon.
pub const WEAPON_MIN_FIGHTS: i64 = 2;

/// Our side's size buckets: `(label, lowest, highest)`, `None` for open-ended.
const SIZE_BUCKETS: [(&str, i64, Option<i64>); 4] = [
    ("1-10", 1, Some(10)),
    ("11-20", 11, Some(20)),
    ("21-30", 21, Some(30)),
    ("31+", 31, None),
];

/// Healer share buckets in percent: `(label, from inclusive, to exclusive)`.
const HEALER_BUCKETS: [(&str, f64, f64); 4] = [
    ("<10", 0.0, 10.0),
    ("10-15", 10.0, 15.0),
    ("15-20", 15.0, 20.0),
    ("20+", 20.0, f64::INFINITY),
];

/// One player in one fight, merged across the fight's segments.
#[derive(Debug, Clone)]
pub struct CompPlayer {
    pub friendly: bool,
    /// `tank`, `healer`, `support`, `dps`... or [`ROLE_UNKNOWN`].
    pub role: String,
    /// Main hand with the tier stripped, when the kill feed showed it.
    pub weapon: Option<String>,
    pub deaths: i64,
}

/// One canonical fight.
#[derive(Debug, Clone)]
pub struct CompFight {
    pub outcome: BattleOutcome,
    pub players: Vec<CompPlayer>,
}

/// How many players of one role.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct RoleCount {
    pub role: String,
    pub count: i64,
}

/// Fights and results of a group of fights.
#[derive(Debug, Clone, Default, PartialEq, Serialize, ToSchema)]
pub struct GroupRecord {
    pub fights: i64,
    pub wins: i64,
    /// Victories, defeats and draws: the win rate's denominator.
    pub decided: i64,
    pub win_rate: Option<f64>,
}

/// Our role mix in fights of one size.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct SizeMix {
    /// `1-10`, `11-20`, `21-30` or `31+` of our players.
    pub bucket: String,
    #[serde(flatten)]
    pub record: GroupRecord,
    /// Our players per role, summed over those fights.
    pub roles: Vec<RoleCount>,
}

/// Our results in fights with a given share of healers.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct HealerShareBucket {
    /// `<10`, `10-15`, `15-20` or `20+` (percent of our players with a known role).
    pub bucket: String,
    #[serde(flatten)]
    pub record: GroupRecord,
}

/// Our side's and the opponents' roles, all fights pooled.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct SidesRoleMix {
    pub ours: Vec<RoleCount>,
    pub theirs: Vec<RoleCount>,
}

/// A weapon on one side and the result of the fights it was in.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct WeaponRecord {
    pub weapon: String,
    pub role: String,
    /// Player appearances (one per player per fight).
    pub appearances: i64,
    pub deaths: i64,
    /// Fights it appeared in, and our record in them.
    #[serde(flatten)]
    pub record: GroupRecord,
}

/// How often one of our roles dies.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct RoleDeaths {
    pub role: String,
    pub appearances: i64,
    pub deaths: i64,
    /// `deaths / appearances`. `None` without appearances.
    pub deaths_per_appearance: Option<f64>,
}

/// Everything the comps page reads about how comps are built.
#[derive(Debug, Clone, Default, PartialEq, Serialize, ToSchema)]
pub struct CompAnalysis {
    /// Fights with at least one of our players recorded.
    pub fights: i64,
    pub by_size: Vec<SizeMix>,
    pub healer_share: Vec<HealerShareBucket>,
    pub role_mix: SidesRoleMix,
    /// Our weapons, most appearances first.
    pub our_weapons: Vec<WeaponRecord>,
    /// The opponents' weapons, most appearances first; the record is ours in those fights.
    pub enemy_weapons: Vec<WeaponRecord>,
    pub role_deaths: Vec<RoleDeaths>,
    /// Our record by how many tanks we fielded (`0`, `1`, `2`, `3`, `4+`).
    pub tank_count: Vec<CountBucket>,
    /// Our record when our healer share was above (`more`), level with (`even`, within one
    /// percentage point) or below (`fewer`) the opponents'.
    pub healer_edge: Vec<CountBucket>,
    /// Our mean players per role in victories and in defeats.
    pub role_mix_by_outcome: RoleMixByOutcome,
}

/// A labelled group of fights and our record in them.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct CountBucket {
    pub bucket: String,
    #[serde(flatten)]
    pub record: GroupRecord,
}

/// Mean players of one role per fight.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct RoleAverage {
    pub role: String,
    /// Rounded to one decimal.
    pub avg: f64,
}

/// Our mean role mix in victories versus defeats.
#[derive(Debug, Clone, Default, PartialEq, Serialize, ToSchema)]
pub struct RoleMixByOutcome {
    pub wins: Vec<RoleAverage>,
    pub losses: Vec<RoleAverage>,
}

/// Tank-count buckets; the last one is open-ended.
const TANK_BUCKETS: [&str; 5] = ["0", "1", "2", "3", "4+"];
/// Healer-edge buckets, in display order.
const HEALER_EDGE_BUCKETS: [&str; 3] = ["more", "even", "fewer"];
/// Percentage points within which two healer shares count as even.
const HEALER_EDGE_TOLERANCE: f64 = 1.0;

/// Mean players per role over `fights` fights, unknown excluded, largest first.
#[allow(clippy::cast_precision_loss)]
fn role_averages(counts: HashMap<String, i64>, fights: i64) -> Vec<RoleAverage> {
    if fights == 0 {
        return Vec::new();
    }
    let mut rows: Vec<RoleAverage> = counts
        .into_iter()
        .filter(|(role, count)| *count > 0 && role != ROLE_UNKNOWN)
        .map(|(role, count)| RoleAverage {
            role,
            avg: (count as f64 / fights as f64 * 10.0).round() / 10.0,
        })
        .collect();
    rows.sort_by(|a, b| {
        b.avg
            .partial_cmp(&a.avg)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.role.cmp(&b.role))
    });
    rows
}

/// Share of healers among players with a known role, as a percentage; `None` without any.
#[allow(clippy::cast_precision_loss)]
fn healer_share<'a>(players: impl Iterator<Item = &'a CompPlayer>) -> Option<f64> {
    let (mut known, mut healers) = (0_usize, 0_usize);
    for player in players {
        if player.role != ROLE_UNKNOWN {
            known += 1;
            healers += usize::from(player.role == "healer");
        }
    }
    (known > 0).then(|| healers as f64 / known as f64 * 100.0)
}

impl GroupRecord {
    pub(crate) fn add(&mut self, outcome: BattleOutcome) {
        self.fights += 1;
        match outcome {
            BattleOutcome::Victory => {
                self.wins += 1;
                self.decided += 1;
            }
            BattleOutcome::Defeat | BattleOutcome::Draw => self.decided += 1,
            BattleOutcome::Unknown => {}
        }
        self.win_rate = (self.decided > 0).then(|| ratio_percent(self.wins, self.decided));
    }
}

fn role_counts(counts: HashMap<String, i64>) -> Vec<RoleCount> {
    let mut rows: Vec<RoleCount> = counts
        .into_iter()
        .filter(|(_, count)| *count > 0)
        .map(|(role, count)| RoleCount { role, count })
        .collect();
    // Unknown last, the rest by count.
    rows.sort_by(|a, b| {
        (a.role == ROLE_UNKNOWN)
            .cmp(&(b.role == ROLE_UNKNOWN))
            .then(b.count.cmp(&a.count))
            .then_with(|| a.role.cmp(&b.role))
    });
    rows
}

#[derive(Default)]
struct WeaponAcc {
    roles: HashMap<String, i64>,
    appearances: i64,
    deaths: i64,
    record: GroupRecord,
}

fn weapon_records(acc: HashMap<String, WeaponAcc>) -> Vec<WeaponRecord> {
    let mut rows: Vec<WeaponRecord> = acc
        .into_iter()
        .filter(|(_, acc)| acc.record.fights >= WEAPON_MIN_FIGHTS)
        .map(|(weapon, acc)| WeaponRecord {
            role: role_counts(acc.roles)
                .into_iter()
                .next()
                .map_or_else(|| ROLE_UNKNOWN.to_owned(), |r| r.role),
            weapon,
            appearances: acc.appearances,
            deaths: acc.deaths,
            record: acc.record,
        })
        .collect();
    rows.sort_by(|a, b| {
        b.appearances
            .cmp(&a.appearances)
            .then_with(|| a.weapon.cmp(&b.weapon))
    });
    rows.truncate(WEAPONS_LIMIT);
    rows
}

/// Adds one fight's weapons on one side: appearances and deaths per player, the fight's result
/// once per weapon.
fn add_weapons<'a>(
    acc: &mut HashMap<String, WeaponAcc>,
    players: impl Iterator<Item = &'a CompPlayer>,
    outcome: BattleOutcome,
) {
    let mut seen: Vec<&str> = Vec::new();
    for player in players {
        let Some(weapon) = player.weapon.as_deref() else {
            continue;
        };
        let entry = acc.entry(weapon.to_owned()).or_default();
        entry.appearances += 1;
        entry.deaths += player.deaths;
        *entry.roles.entry(player.role.clone()).or_default() += 1;
        if !seen.contains(&weapon) {
            seen.push(weapon);
            entry.record.add(outcome);
        }
    }
}

/// Builds the analysis over `fights`.
#[allow(clippy::cast_precision_loss)]
pub fn analyze(fights: &[CompFight]) -> CompAnalysis {
    let mut by_size: BTreeMap<usize, (GroupRecord, HashMap<String, i64>)> = BTreeMap::new();
    let mut healer: BTreeMap<usize, GroupRecord> = BTreeMap::new();
    let mut ours: HashMap<String, i64> = HashMap::new();
    let mut theirs: HashMap<String, i64> = HashMap::new();
    let mut our_weapons: HashMap<String, WeaponAcc> = HashMap::new();
    let mut enemy_weapons: HashMap<String, WeaponAcc> = HashMap::new();
    let mut deaths: HashMap<String, (i64, i64)> = HashMap::new();
    let mut tanks: BTreeMap<usize, GroupRecord> = BTreeMap::new();
    let mut edge: BTreeMap<usize, GroupRecord> = BTreeMap::new();
    let mut win_roles: HashMap<String, i64> = HashMap::new();
    let mut loss_roles: HashMap<String, i64> = HashMap::new();
    let (mut win_fights, mut loss_fights) = (0_i64, 0_i64);
    let mut counted = 0;

    for fight in fights {
        let friendly: Vec<&CompPlayer> = fight.players.iter().filter(|p| p.friendly).collect();
        if friendly.is_empty() {
            continue;
        }
        counted += 1;
        let size = i64::try_from(friendly.len()).unwrap_or(i64::MAX);
        if let Some(bucket) = SIZE_BUCKETS
            .iter()
            .position(|(_, lo, hi)| size >= *lo && hi.is_none_or(|hi| size <= hi))
        {
            let (record, roles) = by_size.entry(bucket).or_default();
            record.add(fight.outcome);
            for player in &friendly {
                *roles.entry(player.role.clone()).or_default() += 1;
            }
        }

        let known = friendly.iter().filter(|p| p.role != ROLE_UNKNOWN).count();
        if known > 0 {
            let healers = friendly.iter().filter(|p| p.role == "healer").count();
            let share = healers as f64 / known as f64 * 100.0;
            if let Some(bucket) = HEALER_BUCKETS
                .iter()
                .position(|(_, from, to)| share >= *from && share < *to)
            {
                healer.entry(bucket).or_default().add(fight.outcome);
            }
        }

        let tank_count = friendly.iter().filter(|p| p.role == "tank").count();
        tanks
            .entry(tank_count.min(TANK_BUCKETS.len() - 1))
            .or_default()
            .add(fight.outcome);

        if let (Some(our_share), Some(their_share)) = (
            healer_share(friendly.iter().copied()),
            healer_share(fight.players.iter().filter(|p| !p.friendly)),
        ) {
            let bucket = if our_share - their_share > HEALER_EDGE_TOLERANCE {
                0
            } else if their_share - our_share > HEALER_EDGE_TOLERANCE {
                2
            } else {
                1
            };
            edge.entry(bucket).or_default().add(fight.outcome);
        }

        let outcome_roles = match fight.outcome {
            BattleOutcome::Victory => {
                win_fights += 1;
                Some(&mut win_roles)
            }
            BattleOutcome::Defeat => {
                loss_fights += 1;
                Some(&mut loss_roles)
            }
            BattleOutcome::Draw | BattleOutcome::Unknown => None,
        };
        if let Some(roles) = outcome_roles {
            for player in &friendly {
                *roles.entry(player.role.clone()).or_default() += 1;
            }
        }

        for player in &fight.players {
            let tally = if player.friendly {
                &mut ours
            } else {
                &mut theirs
            };
            *tally.entry(player.role.clone()).or_default() += 1;
        }
        for player in &friendly {
            let entry = deaths.entry(player.role.clone()).or_default();
            entry.0 += 1;
            entry.1 += player.deaths;
        }
        add_weapons(&mut our_weapons, friendly.iter().copied(), fight.outcome);
        add_weapons(
            &mut enemy_weapons,
            fight.players.iter().filter(|p| !p.friendly),
            fight.outcome,
        );
    }

    let mut role_deaths: Vec<RoleDeaths> = deaths
        .into_iter()
        .filter(|(role, _)| role != ROLE_UNKNOWN)
        .map(|(role, (appearances, deaths))| RoleDeaths {
            role,
            appearances,
            deaths,
            deaths_per_appearance: (appearances > 0)
                .then(|| (deaths as f64 / appearances as f64 * 100.0).round() / 100.0),
        })
        .collect();
    role_deaths.sort_by(|a, b| {
        b.appearances
            .cmp(&a.appearances)
            .then_with(|| a.role.cmp(&b.role))
    });

    CompAnalysis {
        fights: counted,
        by_size: by_size
            .into_iter()
            .map(|(bucket, (record, roles))| SizeMix {
                bucket: SIZE_BUCKETS[bucket].0.to_owned(),
                record,
                roles: role_counts(roles),
            })
            .collect(),
        healer_share: healer
            .into_iter()
            .map(|(bucket, record)| HealerShareBucket {
                bucket: HEALER_BUCKETS[bucket].0.to_owned(),
                record,
            })
            .collect(),
        role_mix: SidesRoleMix {
            ours: role_counts(ours),
            theirs: role_counts(theirs),
        },
        our_weapons: weapon_records(our_weapons),
        enemy_weapons: weapon_records(enemy_weapons),
        role_deaths,
        tank_count: tanks
            .into_iter()
            .map(|(bucket, record)| CountBucket {
                bucket: TANK_BUCKETS[bucket].to_owned(),
                record,
            })
            .collect(),
        healer_edge: edge
            .into_iter()
            .map(|(bucket, record)| CountBucket {
                bucket: HEALER_EDGE_BUCKETS[bucket].to_owned(),
                record,
            })
            .collect(),
        role_mix_by_outcome: RoleMixByOutcome {
            wins: role_averages(win_roles, win_fights),
            losses: role_averages(loss_roles, loss_fights),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(friendly: bool, role: &str, weapon: Option<&str>, deaths: i64) -> CompPlayer {
        CompPlayer {
            friendly,
            role: role.to_owned(),
            weapon: weapon.map(str::to_owned),
            deaths,
        }
    }

    fn fight(outcome: BattleOutcome, players: Vec<CompPlayer>) -> CompFight {
        CompFight { outcome, players }
    }

    /// `n` of our players: one healer per five, the rest DPS with a claymore.
    fn ours(n: usize) -> Vec<CompPlayer> {
        (0..n)
            .map(|i| {
                if i % 5 == 0 {
                    p(true, "healer", Some("2H_HOLYSTAFF"), 0)
                } else {
                    p(true, "dps", Some("2H_CLAYMORE"), 1)
                }
            })
            .collect()
    }

    #[test]
    fn fights_fall_into_size_buckets_by_our_headcount() {
        let a = analyze(&[
            fight(BattleOutcome::Victory, ours(8)),
            fight(BattleOutcome::Defeat, ours(25)),
            fight(BattleOutcome::Victory, ours(40)),
        ]);
        let buckets: Vec<&str> = a.by_size.iter().map(|b| b.bucket.as_str()).collect();
        assert_eq!(buckets, ["1-10", "21-30", "31+"]);
        assert_eq!(a.by_size[1].record.win_rate, Some(0.0));
        let healers = a.by_size[2]
            .roles
            .iter()
            .find(|r| r.role == "healer")
            .unwrap();
        assert_eq!(healers.count, 8);
    }

    #[test]
    fn healer_share_ignores_players_without_a_known_role() {
        // 2 healers out of 10 known players = 20%, the unknowns do not dilute it.
        let mut players = ours(10);
        players.push(p(true, ROLE_UNKNOWN, None, 0));
        players.push(p(true, ROLE_UNKNOWN, None, 0));
        let a = analyze(&[fight(BattleOutcome::Victory, players)]);
        assert_eq!(a.healer_share.len(), 1);
        assert_eq!(a.healer_share[0].bucket, "20+");
        assert_eq!(a.healer_share[0].record.wins, 1);
    }

    #[test]
    fn weapons_count_each_fight_once_and_need_two_fights() {
        let enemy = |w| p(false, "dps", Some(w), 0);
        let a = analyze(&[
            fight(
                BattleOutcome::Defeat,
                [ours(5), vec![enemy("2H_LONGBOW"), enemy("2H_LONGBOW")]].concat(),
            ),
            fight(
                BattleOutcome::Victory,
                [ours(5), vec![enemy("2H_LONGBOW"), enemy("MAIN_RAPIER")]].concat(),
            ),
        ]);
        let longbow = a
            .enemy_weapons
            .iter()
            .find(|w| w.weapon == "2H_LONGBOW")
            .unwrap();
        assert_eq!(longbow.appearances, 3);
        assert_eq!(longbow.record.fights, 2);
        assert_eq!(longbow.record.win_rate, Some(50.0));
        assert!(a.enemy_weapons.iter().all(|w| w.weapon != "MAIN_RAPIER"));
        let claymore = &a.our_weapons[0];
        assert_eq!(claymore.weapon, "2H_CLAYMORE");
        assert_eq!(claymore.deaths, 8);
    }

    #[test]
    fn role_mix_and_deaths_split_the_sides() {
        let players = [ours(5), vec![p(false, "tank", Some("2H_HAMMER"), 2)]].concat();
        let a = analyze(&[fight(BattleOutcome::Draw, players)]);
        assert_eq!(a.fights, 1);
        assert_eq!(
            a.role_mix.theirs,
            vec![RoleCount {
                role: "tank".into(),
                count: 1
            }]
        );
        assert_eq!(
            a.role_mix.ours[0],
            RoleCount {
                role: "dps".into(),
                count: 4
            }
        );
        let dps = a.role_deaths.iter().find(|r| r.role == "dps").unwrap();
        assert_eq!(dps.deaths_per_appearance, Some(1.0));
        assert!(a.role_deaths.iter().all(|r| r.role != "tank"));
    }

    #[test]
    fn tanks_healer_edge_and_role_means_split_by_result() {
        let tank = |friendly| p(friendly, "tank", Some("MAIN_MACE"), 0);
        let enemy_dps = || p(false, "dps", Some("2H_CLAYMORE"), 0);
        // Win: 1 tank + ours(5) (1 healer of 6 known = 16.7%) against 2 dps (0% healers).
        // Loss: 5 tanks + ours(5) against a lone enemy healer (100%).
        let a = analyze(&[
            fight(
                BattleOutcome::Victory,
                [ours(5), vec![tank(true), enemy_dps(), enemy_dps()]].concat(),
            ),
            fight(
                BattleOutcome::Defeat,
                [
                    ours(5),
                    vec![tank(true), tank(true), tank(true), tank(true), tank(true)],
                    vec![p(false, "healer", Some("2H_HOLYSTAFF"), 0)],
                ]
                .concat(),
            ),
        ]);
        let tanks: Vec<&str> = a.tank_count.iter().map(|b| b.bucket.as_str()).collect();
        assert_eq!(tanks, ["1", "4+"]);
        assert_eq!(a.tank_count[1].record.wins, 0);
        let edge: Vec<&str> = a.healer_edge.iter().map(|b| b.bucket.as_str()).collect();
        assert_eq!(edge, ["more", "fewer"]);
        let win_tanks = a
            .role_mix_by_outcome
            .wins
            .iter()
            .find(|r| r.role == "tank")
            .unwrap();
        assert!((win_tanks.avg - 1.0).abs() < f64::EPSILON);
        let loss_tanks = a
            .role_mix_by_outcome
            .losses
            .iter()
            .find(|r| r.role == "tank")
            .unwrap();
        assert!((loss_tanks.avg - 5.0).abs() < f64::EPSILON);
    }

    #[test]
    fn fights_without_our_players_are_skipped() {
        let a = analyze(&[fight(
            BattleOutcome::Victory,
            vec![p(false, "dps", None, 0)],
        )]);
        assert_eq!(a, CompAnalysis::default());
    }
}
