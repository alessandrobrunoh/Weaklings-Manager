//! Pure buff arithmetic: which active buffs count for a target and by how much.
//!
//! Every consumer (split weights, XP multiplier, regear) goes through [`resolve`], so stacking
//! and caps are decided in one place.

use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;

use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// What a buff changes.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Target {
    /// Weight of the member in a split; paid by the other participants, never by the guild.
    SplitWeight,
    /// Season XP multiplier.
    XpMultiplier,
    /// Regear credits earned.
    RegearCredits,
    /// Share of a regear the guild covers.
    RegearCoverage,
}

impl Target {
    /// Every target, in display order.
    pub const ALL: [Self; 4] = [
        Self::SplitWeight,
        Self::XpMultiplier,
        Self::RegearCredits,
        Self::RegearCoverage,
    ];

    /// Stable key stored in `buff_definitions.target`.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SplitWeight => "split_weight",
            Self::XpMultiplier => "xp_multiplier",
            Self::RegearCredits => "regear_credits",
            Self::RegearCoverage => "regear_coverage",
        }
    }

    /// The total percent a member can reach on this target, `(min, max)`.
    #[must_use]
    pub fn caps(self) -> (Decimal, Decimal) {
        match self {
            Self::SplitWeight => (Decimal::from(-50), Decimal::from(25)),
            Self::XpMultiplier => (Decimal::from(-100), Decimal::from(400)),
            Self::RegearCredits => (Decimal::from(-100), Decimal::from(100)),
            Self::RegearCoverage => (Decimal::from(-50), Decimal::from(50)),
        }
    }
}

impl fmt::Display for Target {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Target {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::ALL
            .into_iter()
            .find(|target| target.as_str() == s)
            .ok_or_else(|| format!("unknown buff target: {s}"))
    }
}

/// How several assignments of the same definition combine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Stacking {
    /// Values add up (each warn adds its penalty).
    Stack,
    /// Only the strongest counts.
    Max,
    /// One at a time; the most recent counts.
    Unique,
}

impl Stacking {
    /// Stable key stored in `buff_definitions.stacking`.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stack => "stack",
            Self::Max => "max",
            Self::Unique => "unique",
        }
    }
}

impl FromStr for Stacking {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "stack" => Ok(Self::Stack),
            "max" => Ok(Self::Max),
            "unique" => Ok(Self::Unique),
            other => Err(format!("unknown buff stacking: {other}")),
        }
    }
}

/// One active buff on one member, already filtered by time and revocation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ActiveBuff {
    /// Assignment row; `None` for rules computed on the fly (Caller's Cut).
    pub assignment_id: Option<i64>,
    /// Catalog entry.
    pub definition_id: i64,
    /// Display name.
    pub name: String,
    /// Icon name.
    pub icon: Option<String>,
    /// What it changes.
    pub target: Target,
    /// How it combines with other assignments of the same definition.
    pub stacking: Stacking,
    /// Percent; negative for debuffs.
    #[schema(value_type = String, example = "3")]
    pub value_percent: Decimal,
    /// `manual`, `guild_rank`, `pass_reward`, `warn`, `rule` or `legacy`.
    pub source: String,
    /// When it ends, RFC 3339; `None` until revoked.
    pub expires_at: Option<String>,
}

/// The outcome for one target.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct Resolved {
    /// Target resolved.
    pub target: Target,
    /// Sum of the counted buffs after the target's caps.
    #[schema(value_type = String, example = "3")]
    pub total_percent: Decimal,
    /// Whether the caps cut the raw sum.
    pub capped: bool,
    /// The buffs that counted, in a stable order.
    pub counted: Vec<ActiveBuff>,
}

impl Resolved {
    /// `1 + total/100`, never negative.
    #[must_use]
    pub fn factor(&self) -> Decimal {
        factor(self.total_percent)
    }
}

/// `1 + percent/100`, floored at zero.
#[must_use]
pub fn factor(percent: Decimal) -> Decimal {
    (Decimal::ONE + percent / Decimal::from(100)).max(Decimal::ZERO)
}

/// Combines the buffs on `target`: stacking inside each definition, sum across definitions, then
/// the target's caps.
#[must_use]
pub fn resolve(buffs: &[ActiveBuff], target: Target) -> Resolved {
    let mut by_definition: BTreeMap<i64, Vec<&ActiveBuff>> = BTreeMap::new();
    for buff in buffs.iter().filter(|buff| buff.target == target) {
        by_definition
            .entry(buff.definition_id)
            .or_default()
            .push(buff);
    }

    let mut counted = Vec::new();
    for group in by_definition.into_values() {
        match group[0].stacking {
            Stacking::Stack => counted.extend(group.into_iter().cloned()),
            Stacking::Max => {
                if let Some(strongest) = group
                    .into_iter()
                    .max_by_key(|buff| (buff.value_percent.abs(), buff.assignment_id))
                {
                    counted.push(strongest.clone());
                }
            }
            Stacking::Unique => {
                if let Some(latest) = group.into_iter().max_by_key(|buff| buff.assignment_id) {
                    counted.push(latest.clone());
                }
            }
        }
    }

    let raw: Decimal = counted.iter().map(|buff| buff.value_percent).sum();
    let (min, max) = target.caps();
    let total_percent = raw.clamp(min, max);
    Resolved {
        target,
        total_percent,
        capped: total_percent != raw,
        counted,
    }
}

/// Resolves every target that has at least one buff.
#[must_use]
pub fn resolve_all(buffs: &[ActiveBuff]) -> Vec<Resolved> {
    Target::ALL
        .into_iter()
        .filter(|target| buffs.iter().any(|buff| buff.target == *target))
        .map(|target| resolve(buffs, target))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn buff(
        id: i64,
        definition_id: i64,
        target: Target,
        stacking: Stacking,
        value: i64,
    ) -> ActiveBuff {
        ActiveBuff {
            assignment_id: Some(id),
            definition_id,
            name: format!("buff {definition_id}"),
            icon: None,
            target,
            stacking,
            value_percent: Decimal::from(value),
            source: "manual".into(),
            expires_at: None,
        }
    }

    #[test]
    fn stack_adds_every_assignment_of_a_definition() {
        let buffs = [
            buff(1, 1, Target::XpMultiplier, Stacking::Stack, -50),
            buff(2, 1, Target::XpMultiplier, Stacking::Stack, -25),
        ];
        let resolved = resolve(&buffs, Target::XpMultiplier);
        assert_eq!(resolved.total_percent, Decimal::from(-75));
        assert_eq!(resolved.counted.len(), 2);
        assert_eq!(resolved.factor(), Decimal::new(25, 2));
    }

    #[test]
    fn max_keeps_only_the_strongest_and_unique_the_latest() {
        let buffs = [
            buff(1, 1, Target::SplitWeight, Stacking::Max, 5),
            buff(2, 1, Target::SplitWeight, Stacking::Max, 8),
            buff(3, 2, Target::SplitWeight, Stacking::Unique, 3),
            buff(4, 2, Target::SplitWeight, Stacking::Unique, 2),
        ];
        let resolved = resolve(&buffs, Target::SplitWeight);
        assert_eq!(resolved.total_percent, Decimal::from(10));
        let ids: Vec<_> = resolved.counted.iter().map(|b| b.assignment_id).collect();
        assert_eq!(ids, vec![Some(2), Some(4)]);
    }

    #[test]
    fn caps_limit_the_total_and_report_it() {
        let buffs = [
            buff(1, 1, Target::SplitWeight, Stacking::Stack, 20),
            buff(2, 2, Target::SplitWeight, Stacking::Stack, 20),
        ];
        let resolved = resolve(&buffs, Target::SplitWeight);
        assert_eq!(resolved.total_percent, Decimal::from(25));
        assert!(resolved.capped);
        let debuffs = [buff(1, 1, Target::XpMultiplier, Stacking::Stack, -150)];
        let resolved = resolve(&debuffs, Target::XpMultiplier);
        assert_eq!(resolved.total_percent, Decimal::from(-100));
        assert_eq!(resolved.factor(), Decimal::ZERO);
    }

    #[test]
    fn other_targets_are_ignored() {
        let buffs = [buff(1, 1, Target::RegearCredits, Stacking::Stack, 20)];
        let resolved = resolve(&buffs, Target::SplitWeight);
        assert_eq!(resolved.total_percent, Decimal::ZERO);
        assert!(resolved.counted.is_empty());
        assert_eq!(resolve_all(&buffs).len(), 1);
    }

    #[test]
    fn targets_round_trip_through_their_keys() {
        for target in Target::ALL {
            assert_eq!(target.as_str().parse::<Target>().unwrap(), target);
        }
        assert!("signup_priority".parse::<Target>().is_err());
    }
}
