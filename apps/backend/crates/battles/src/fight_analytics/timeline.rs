//! Minute-by-minute momentum of one fight: who was winning when.
//!
//! Built from the stored kill feed (`battle_kills`) of every battle in the fight. A kill counts
//! for us when the killer fought on our side and the victim did not, and against us when the
//! victim fought on our side; kills between two other sides are left out. Sides come from
//! `battle_player_stats.is_friendly`, so allies count as ours.
//!
//! The running fame difference (fame we took minus fame we gave) decides who led each minute.
//! The summary turns that curve into the officer's questions: how long did we lead, how big
//! was the best lead and the worst deficit, how often did the lead change, and was the result a
//! comeback, a collapse or one-sided.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, FixedOffset};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::Serialize;
use utoipa::ToSchema;

use backend_core::errors::AppError;
use backend_entities::battles_evidence::{battle_kill, battle_player_stat};
use backend_entities::events::{fight, fight_battle};

/// A swing counts as significant when it reaches this share of all fame exchanged.
const SIGNIFICANT_SWING_SHARE: f64 = 0.2;
/// A fight is one-sided when one side led for at least this share of its minutes.
const ONE_SIDED_SHARE: f64 = 0.75;
/// This many lead changes or more make a back-and-forth fight.
const BACK_AND_FORTH_CHANGES: i64 = 3;

/// One kill, reduced to what the timeline needs.
#[derive(Debug, Clone, Copy)]
pub struct KillPoint {
    pub at: DateTime<FixedOffset>,
    /// `true` when we landed the kill, `false` when we suffered it.
    pub ours: bool,
    pub fame: i64,
}

/// One minute of the fight.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct TimelineMinute {
    /// Minutes since the first kill, starting at 0.
    pub minute: i64,
    /// RFC 3339 start of the minute.
    pub at: String,
    pub our_kills: i64,
    pub our_deaths: i64,
    /// Fame of the enemies we killed this minute.
    pub our_fame: i64,
    /// Fame of our players the enemy killed this minute.
    pub enemy_fame: i64,
    /// Running `our fame - enemy fame` up to the end of this minute.
    pub fame_diff: i64,
    /// Running `our kills - our deaths` up to the end of this minute.
    pub kill_diff: i64,
}

/// Who held the running lead over a stretch of minutes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Lead {
    Ours,
    Theirs,
    Even,
}

/// A stretch of consecutive minutes with the same leader.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct MomentumPhase {
    pub start_minute: i64,
    pub end_minute: i64,
    pub lead: Lead,
    /// Fame swing within the phase (positive in our favour).
    pub fame_swing: i64,
}

/// The shape of the fight in one word.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MomentumVerdict {
    /// No kill between us and an enemy.
    NoData,
    /// We led for most of the fight and finished ahead.
    Dominant,
    /// We were well behind and finished ahead.
    Comeback,
    /// The lead changed hands repeatedly.
    BackAndForth,
    /// We finished ahead without dominating.
    Ahead,
    /// Fame finished level.
    Even,
    /// We finished behind without being outclassed.
    Behind,
    /// We were well ahead and finished behind.
    Collapse,
    /// They led for most of the fight and finished ahead.
    Outclassed,
}

/// The fight's momentum in figures.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct MomentumSummary {
    pub verdict: MomentumVerdict,
    pub minutes: i64,
    pub minutes_leading: i64,
    pub minutes_trailing: i64,
    /// Share of minutes we led, as a percentage. `None` without minutes.
    pub leading_share: Option<f64>,
    /// Best running fame lead (0 if we never led) and the minute it was reached.
    pub peak_lead: i64,
    pub peak_lead_minute: Option<i64>,
    /// Worst running fame deficit as a negative number (0 if we never trailed).
    pub peak_deficit: i64,
    pub peak_deficit_minute: Option<i64>,
    /// How often the running lead passed from one side to the other.
    pub lead_changes: i64,
    pub final_fame_diff: i64,
    pub final_kill_diff: i64,
    /// The minute with the best and the worst net fame for us.
    pub best_minute: Option<i64>,
    pub worst_minute: Option<i64>,
}

/// `GET /api/fight-analytics/{fight_id}/timeline`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FightTimeline {
    pub fight_id: i64,
    /// One entry per minute from the first to the last kill, quiet minutes included.
    pub minutes: Vec<TimelineMinute>,
    pub phases: Vec<MomentumPhase>,
    pub summary: MomentumSummary,
}

fn lead_of(diff: i64) -> Lead {
    match diff.signum() {
        1 => Lead::Ours,
        -1 => Lead::Theirs,
        _ => Lead::Even,
    }
}

/// Buckets the kills per minute and accumulates the running differences.
#[must_use]
pub fn bucket_minutes(kills: &[KillPoint]) -> Vec<TimelineMinute> {
    let Some(first) = kills.iter().map(|kill| kill.at).min() else {
        return Vec::new();
    };
    let mut by_minute: BTreeMap<i64, (i64, i64, i64, i64)> = BTreeMap::new();
    for kill in kills {
        let minute = (kill.at - first).num_minutes();
        let entry = by_minute.entry(minute).or_default();
        if kill.ours {
            entry.0 += 1;
            entry.2 += kill.fame;
        } else {
            entry.1 += 1;
            entry.3 += kill.fame;
        }
    }
    let last = by_minute.keys().next_back().copied().unwrap_or(0);
    let (mut fame_diff, mut kill_diff) = (0, 0);
    (0..=last)
        .map(|minute| {
            let (our_kills, our_deaths, our_fame, enemy_fame) =
                by_minute.get(&minute).copied().unwrap_or_default();
            fame_diff += our_fame - enemy_fame;
            kill_diff += our_kills - our_deaths;
            TimelineMinute {
                minute,
                at: (first + chrono::Duration::minutes(minute)).to_rfc3339(),
                our_kills,
                our_deaths,
                our_fame,
                enemy_fame,
                fame_diff,
                kill_diff,
            }
        })
        .collect()
}

/// Groups consecutive minutes with the same running leader.
#[must_use]
pub fn phases(minutes: &[TimelineMinute]) -> Vec<MomentumPhase> {
    let mut phases: Vec<MomentumPhase> = Vec::new();
    let mut previous_diff = 0;
    for minute in minutes {
        let lead = lead_of(minute.fame_diff);
        let swing = minute.fame_diff - previous_diff;
        previous_diff = minute.fame_diff;
        match phases.last_mut() {
            Some(phase) if phase.lead == lead => {
                phase.end_minute = minute.minute;
                phase.fame_swing += swing;
            }
            _ => phases.push(MomentumPhase {
                start_minute: minute.minute,
                end_minute: minute.minute,
                lead,
                fame_swing: swing,
            }),
        }
    }
    phases
}

/// Summarises the curve and names its shape.
#[must_use]
pub fn summarize(minutes: &[TimelineMinute]) -> MomentumSummary {
    let count = i64::try_from(minutes.len()).unwrap_or(i64::MAX);
    let minutes_leading = minutes.iter().filter(|m| m.fame_diff > 0).count() as i64;
    let minutes_trailing = minutes.iter().filter(|m| m.fame_diff < 0).count() as i64;
    let peak_lead = minutes
        .iter()
        .max_by_key(|m| m.fame_diff)
        .filter(|m| m.fame_diff > 0);
    let peak_deficit = minutes
        .iter()
        .min_by_key(|m| m.fame_diff)
        .filter(|m| m.fame_diff < 0);
    let net = |m: &&TimelineMinute| m.our_fame - m.enemy_fame;
    let best_minute = minutes.iter().max_by_key(net).filter(|m| net(m) > 0);
    let worst_minute = minutes.iter().min_by_key(net).filter(|m| net(m) < 0);

    let mut lead_changes = 0;
    let mut holder = Lead::Even;
    for minute in minutes {
        let lead = lead_of(minute.fame_diff);
        if lead != Lead::Even {
            if holder != Lead::Even && lead != holder {
                lead_changes += 1;
            }
            holder = lead;
        }
    }

    let last = minutes.last();
    let final_fame_diff = last.map_or(0, |m| m.fame_diff);
    let exchanged: i64 = minutes.iter().map(|m| m.our_fame + m.enemy_fame).sum();
    #[allow(clippy::cast_precision_loss)]
    let significant = |value: i64| {
        exchanged > 0 && value.abs() as f64 >= exchanged as f64 * SIGNIFICANT_SWING_SHARE
    };
    #[allow(clippy::cast_precision_loss)]
    let share = |part: i64| (count > 0).then(|| part as f64 / count as f64);

    let peak_lead_value = peak_lead.map_or(0, |m| m.fame_diff);
    let peak_deficit_value = peak_deficit.map_or(0, |m| m.fame_diff);
    let verdict = if exchanged == 0 {
        MomentumVerdict::NoData
    } else if final_fame_diff > 0 {
        if significant(peak_deficit_value) {
            MomentumVerdict::Comeback
        } else if share(minutes_leading).is_some_and(|s| s >= ONE_SIDED_SHARE) {
            MomentumVerdict::Dominant
        } else if lead_changes >= BACK_AND_FORTH_CHANGES {
            MomentumVerdict::BackAndForth
        } else {
            MomentumVerdict::Ahead
        }
    } else if final_fame_diff < 0 {
        if significant(peak_lead_value) {
            MomentumVerdict::Collapse
        } else if share(minutes_trailing).is_some_and(|s| s >= ONE_SIDED_SHARE) {
            MomentumVerdict::Outclassed
        } else if lead_changes >= BACK_AND_FORTH_CHANGES {
            MomentumVerdict::BackAndForth
        } else {
            MomentumVerdict::Behind
        }
    } else {
        MomentumVerdict::Even
    };

    MomentumSummary {
        verdict,
        minutes: count,
        minutes_leading,
        minutes_trailing,
        leading_share: share(minutes_leading).map(|s| s * 100.0),
        peak_lead: peak_lead_value,
        peak_lead_minute: peak_lead.map(|m| m.minute),
        peak_deficit: peak_deficit_value,
        peak_deficit_minute: peak_deficit.map(|m| m.minute),
        lead_changes,
        final_fame_diff,
        final_kill_diff: last.map_or(0, |m| m.kill_diff),
        best_minute: best_minute.map(|m| m.minute),
        worst_minute: worst_minute.map(|m| m.minute),
    }
}

/// Loads a fight's kills and builds its timeline.
///
/// # Errors
///
/// `AppError::NotFound` when the fight does not exist; database errors otherwise.
pub async fn get_fight_timeline(
    db: &DatabaseConnection,
    fight_id: i64,
) -> Result<FightTimeline, AppError> {
    fight::Entity::find_by_id(fight_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("fight {fight_id} not found")))?;
    let battle_ids: Vec<i64> = fight_battle::Entity::find()
        .filter(fight_battle::Column::FightId.eq(fight_id))
        .all(db)
        .await?
        .into_iter()
        .map(|segment| segment.battle_id)
        .collect();

    let mut friendly: HashMap<i64, HashSet<String>> = HashMap::new();
    let mut kills = Vec::new();
    if !battle_ids.is_empty() {
        for row in battle_player_stat::Entity::find()
            .filter(battle_player_stat::Column::BattleId.is_in(battle_ids.clone()))
            .filter(battle_player_stat::Column::IsFriendly.eq(true))
            .all(db)
            .await?
        {
            friendly
                .entry(row.battle_id)
                .or_default()
                .insert(row.player_key);
        }
        for kill in battle_kill::Entity::find()
            .filter(battle_kill::Column::BattleId.is_in(battle_ids))
            .all(db)
            .await?
        {
            let ours = friendly.get(&kill.battle_id);
            let is_ours = |key: &str| ours.is_some_and(|keys| keys.contains(key));
            let (killer_ours, victim_ours) = (
                is_ours(&kill.killer_player_key),
                is_ours(&kill.victim_player_key),
            );
            if killer_ours == victim_ours {
                continue;
            }
            kills.push(KillPoint {
                at: kill.occurred_at,
                ours: killer_ours,
                fame: kill.total_kill_fame,
            });
        }
    }

    let minutes = bucket_minutes(&kills);
    Ok(FightTimeline {
        fight_id,
        phases: phases(&minutes),
        summary: summarize(&minutes),
        minutes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kill(minute: i64, ours: bool, fame: i64) -> KillPoint {
        let start: DateTime<FixedOffset> = "2026-11-29T20:00:00Z".parse().unwrap();
        KillPoint {
            at: start + chrono::Duration::minutes(minute) + chrono::Duration::seconds(5),
            ours,
            fame,
        }
    }

    #[test]
    fn minutes_are_contiguous_and_accumulate() {
        let minutes = bucket_minutes(&[kill(0, true, 100), kill(2, false, 300)]);
        assert_eq!(minutes.len(), 3, "the quiet minute 1 is kept");
        assert_eq!(minutes[1].fame_diff, 100);
        assert_eq!((minutes[2].fame_diff, minutes[2].kill_diff), (-200, 0));
        assert_eq!(minutes[2].enemy_fame, 300);
    }

    #[test]
    fn a_comeback_is_named_and_measured() {
        let minutes = bucket_minutes(&[
            kill(0, false, 500),
            kill(1, false, 500),
            kill(3, true, 400),
            kill(4, true, 900),
        ]);
        let summary = summarize(&minutes);
        assert_eq!(summary.verdict, MomentumVerdict::Comeback);
        assert_eq!(
            (summary.peak_deficit, summary.peak_deficit_minute),
            (-1000, Some(1))
        );
        assert_eq!(summary.final_fame_diff, 300);
        assert_eq!(summary.lead_changes, 1);
        assert_eq!(summary.best_minute, Some(4));

        let phases = phases(&minutes);
        assert_eq!(phases.len(), 2);
        assert_eq!((phases[0].lead, phases[0].end_minute), (Lead::Theirs, 3));
        assert_eq!((phases[1].lead, phases[1].fame_swing), (Lead::Ours, 900));
    }

    #[test]
    fn one_sided_fights_and_collapses() {
        let dominant = summarize(&bucket_minutes(&[
            kill(0, true, 300),
            kill(1, true, 300),
            kill(2, false, 50),
            kill(3, true, 300),
        ]));
        assert_eq!(dominant.verdict, MomentumVerdict::Dominant);
        assert_eq!(dominant.leading_share, Some(100.0));

        let collapse = summarize(&bucket_minutes(&[
            kill(0, true, 800),
            kill(1, false, 500),
            kill(2, false, 600),
        ]));
        assert_eq!(collapse.verdict, MomentumVerdict::Collapse);
        assert_eq!(collapse.peak_lead, 800);
    }

    #[test]
    fn no_kills_means_no_data() {
        let summary = summarize(&bucket_minutes(&[]));
        assert_eq!(summary.verdict, MomentumVerdict::NoData);
        assert_eq!(summary.leading_share, None);
    }
}
