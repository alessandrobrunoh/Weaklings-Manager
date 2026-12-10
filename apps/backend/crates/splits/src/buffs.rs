//! Split-weight buffs: a participant's weight is multiplied by `1 + Σbuffs` before the net is
//! divided, so a buff is always paid by the other participants and never by the guild.
//!
//! While a split is open the buffs are read live (plus Caller's Cut for the event caller). When
//! it is paid they are frozen into `split_participant_buffs`, so a later revoke never rewrites a
//! paid split, and amendments of a completed split keep using the frozen values.

use std::collections::HashMap;

use chrono::{DateTime, FixedOffset, Utc};
use sea_orm::prelude::Decimal;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter,
};
use serde::Serialize;
use utoipa::ToSchema;

use backend_buffs::resolver::{self, ActiveBuff, Resolved, Stacking, Target};
use backend_core::errors::AppError;
use backend_entities::buffs::split_participant_buff;
use backend_entities::splits::split::Model as SplitModel;

/// One buff on a split participant, as the split page and the bot show it.
#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct SplitBuffView {
    pub name: String,
    pub icon: Option<String>,
    /// Percent added to the participant's weight; negative for debuffs.
    #[schema(value_type = String, example = "3")]
    pub percent: Decimal,
    /// `rule` (Caller's Cut), `manual`, `pass_reward`, `guild_rank`, ...
    pub source: String,
}

/// Resolved split-weight buffs per participant.
pub type ParticipantBuffs = HashMap<i64, Resolved>;

/// Buffs for `user_ids` on `split`: frozen when the split is completed, live otherwise.
pub async fn for_split<C: ConnectionTrait>(
    db: &C,
    split: &SplitModel,
    user_ids: &[i64],
) -> Result<ParticipantBuffs, AppError> {
    if split.status == "completed" {
        frozen(db, split.id).await
    } else {
        live(db, split, user_ids).await
    }
}

/// Live buffs: every active `split_weight` assignment plus Caller's Cut for the event caller.
pub async fn live<C: ConnectionTrait>(
    db: &C,
    split: &SplitModel,
    user_ids: &[i64],
) -> Result<ParticipantBuffs, AppError> {
    live_for_event(db, split.event_id, user_ids).await
}

/// Live buffs for a split linked to `event_id` (or to no event), before the split exists: the
/// preview of a new split uses this so it pays exactly what completing the split would.
pub async fn live_for_event<C: ConnectionTrait>(
    db: &C,
    event_id: Option<i64>,
    user_ids: &[i64],
) -> Result<ParticipantBuffs, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut active = backend_buffs::service::active_buffs(db, user_ids, now).await?;
    if let Some(event_id) = event_id
        && let Some(event) = backend_entities::events::event::Entity::find_by_id(event_id)
            .one(db)
            .await?
        && let Some(caller) = event.caller_user_id.or(Some(event.created_by))
        && user_ids.contains(&caller)
        && let Some(cut) = backend_buffs::service::callers_cut(db).await?
    {
        active.entry(caller).or_default().push(cut);
    }
    Ok(active
        .into_iter()
        .map(|(user, buffs)| (user, resolver::resolve(&buffs, Target::SplitWeight)))
        .filter(|(_, resolved)| !resolved.counted.is_empty())
        .collect())
}

/// The snapshot written when the split was paid.
pub async fn frozen<C: ConnectionTrait>(
    db: &C,
    split_id: i64,
) -> Result<ParticipantBuffs, AppError> {
    let rows = split_participant_buff::Entity::find()
        .filter(split_participant_buff::Column::SplitId.eq(split_id))
        .all(db)
        .await?;
    let mut by_user: HashMap<i64, Vec<ActiveBuff>> = HashMap::new();
    for row in rows {
        by_user.entry(row.user_id).or_default().push(ActiveBuff {
            assignment_id: row.assignment_id,
            // Each frozen row counts on its own: stacking was already applied when it was taken.
            definition_id: -row.id,
            name: row.buff_name,
            icon: None,
            target: Target::SplitWeight,
            stacking: Stacking::Stack,
            value_percent: row.percent,
            source: row.source,
            expires_at: None,
        });
    }
    Ok(by_user
        .into_iter()
        .map(|(user, buffs)| (user, resolver::resolve(&buffs, Target::SplitWeight)))
        .collect())
}

/// Replaces the split's snapshot with `buffs`.
pub async fn snapshot<C: ConnectionTrait>(
    db: &C,
    split_id: i64,
    buffs: &ParticipantBuffs,
) -> Result<(), AppError> {
    split_participant_buff::Entity::delete_many()
        .filter(split_participant_buff::Column::SplitId.eq(split_id))
        .exec(db)
        .await?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    for (user_id, resolved) in buffs {
        for buff in &resolved.counted {
            split_participant_buff::ActiveModel {
                split_id: Set(split_id),
                user_id: Set(*user_id),
                assignment_id: Set(buff.assignment_id),
                buff_name: Set(buff.name.chars().take(60).collect()),
                percent: Set(buff.value_percent),
                source: Set(buff.source.clone()),
                created_at: Set(now),
                ..Default::default()
            }
            .insert(db)
            .await?;
        }
    }
    Ok(())
}

/// `weight × (1 + Σbuffs)` per participant; participants without buffs keep their weight.
pub fn effective_weights(
    weights: &[(i64, Decimal)],
    buffs: &ParticipantBuffs,
) -> Vec<(i64, Decimal)> {
    weights
        .iter()
        .map(|(user, weight)| {
            let factor = buffs.get(user).map_or(Decimal::ONE, Resolved::factor);
            (*user, *weight * factor)
        })
        .collect()
}

/// One participant's payout with the split buffs applied, and what it would be without them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BuffedShare {
    pub user_id: i64,
    /// `weight × (1 + Σbuffs)`.
    pub effective_weight: Decimal,
    /// Share of `net` by effective weight, rounded like the payout.
    pub share: Decimal,
    /// Share of `net` by base weight, as if nobody had a buff.
    pub base_share: Decimal,
}

/// Shares of `net` for every participant, with and without buffs, both computed by
/// [`crate::service::participant_shares`]: the same normalisation and rounding as the payout, so
/// each column adds up to `net` exactly and the preview never differs from the credits by a
/// cent. Ordered by user id.
pub fn buffed_shares(
    net: Decimal,
    weights: &[(i64, Decimal)],
    buffs: &ParticipantBuffs,
) -> Vec<BuffedShare> {
    let net = net.max(Decimal::ZERO);
    let effective = effective_weights(weights, buffs);
    let effective_by_user: HashMap<i64, Decimal> = effective.iter().copied().collect();
    let base: HashMap<i64, Decimal> = crate::service::participant_shares(net, weights)
        .into_iter()
        .collect();
    crate::service::participant_shares(net, &effective)
        .into_iter()
        .map(|(user_id, share)| BuffedShare {
            user_id,
            effective_weight: effective_by_user
                .get(&user_id)
                .copied()
                .unwrap_or(Decimal::ZERO),
            share,
            base_share: base.get(&user_id).copied().unwrap_or(Decimal::ZERO),
        })
        .collect()
}

/// Display rows for one participant.
pub fn views(buffs: &ParticipantBuffs, user_id: i64) -> Vec<SplitBuffView> {
    buffs
        .get(&user_id)
        .map(|resolved| {
            resolved
                .counted
                .iter()
                .map(|buff| SplitBuffView {
                    name: buff.name.clone(),
                    icon: buff.icon.clone(),
                    percent: buff.value_percent,
                    source: buff.source.clone(),
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service::participant_shares;

    fn cut(percent: i64) -> Resolved {
        resolver::resolve(
            &[ActiveBuff {
                assignment_id: None,
                definition_id: 1,
                name: "Caller's Cut".into(),
                icon: None,
                target: Target::SplitWeight,
                stacking: Stacking::Unique,
                value_percent: Decimal::from(percent),
                source: "rule".into(),
                expires_at: None,
            }],
            Target::SplitWeight,
        )
    }

    #[test]
    fn callers_cut_is_paid_by_the_other_participants() {
        // 20 participants at weight 100, net 10,000,000, the caller (user 1) with +3%.
        let weights: Vec<(i64, Decimal)> =
            (1..=20).map(|user| (user, Decimal::from(100))).collect();
        let buffs: ParticipantBuffs = HashMap::from([(1, cut(3))]);
        let net = Decimal::from(10_000_000);
        let shares = participant_shares(net, &effective_weights(&weights, &buffs));
        let total: Decimal = shares.iter().map(|(_, share)| *share).sum();
        assert_eq!(total, net, "the guild pays nothing extra");
        let caller = shares.iter().find(|(user, _)| *user == 1).unwrap().1;
        let other = shares.iter().find(|(user, _)| *user == 2).unwrap().1;
        assert_eq!(caller.round(), Decimal::from(514_229));
        assert_eq!(other.round(), Decimal::from(499_251));
    }

    #[test]
    fn caller_with_one_percent_gets_a_larger_share_paid_by_the_others() {
        // Five participants at one full share each, net 1,000,000, the caller (user 1) +1%.
        let weights: Vec<(i64, Decimal)> =
            (1..=5).map(|user| (user, Decimal::from(100))).collect();
        let buffs: ParticipantBuffs = HashMap::from([(1, cut(1))]);
        let net = Decimal::from(1_000_000);

        let shares = buffed_shares(net, &weights, &buffs);

        let caller = shares[0];
        assert_eq!(caller.user_id, 1);
        assert_eq!(caller.effective_weight, Decimal::from(101));
        // 101 / 501 of the net instead of 100 / 500: 20.16% instead of 20%.
        assert_eq!(caller.share, "201596.81".parse::<Decimal>().unwrap());
        assert_eq!(caller.base_share, Decimal::from(200_000));
        for other in &shares[1..4] {
            assert_eq!(other.effective_weight, Decimal::from(100));
            assert_eq!(other.share, "199600.80".parse::<Decimal>().unwrap());
        }
        // The rounding remainder lands on the highest user id; no silver is lost or created.
        assert_eq!(shares[4].share, "199600.79".parse::<Decimal>().unwrap());
        let total: Decimal = shares.iter().map(|share| share.share).sum();
        assert_eq!(total, net, "buffed shares add up to the net exactly");
        let base_total: Decimal = shares.iter().map(|share| share.base_share).sum();
        assert_eq!(base_total, net);
        let delta: Decimal = shares
            .iter()
            .map(|share| share.share - share.base_share)
            .sum();
        assert_eq!(delta, Decimal::ZERO, "the buff is zero-sum: the guild pays nothing");
    }

    #[test]
    fn buffed_shares_match_the_payout_split() {
        // Odd net and uneven weights: the preview must equal what completing the split credits.
        let weights = vec![
            (3, Decimal::from(50)),
            (1, Decimal::from(100)),
            (2, Decimal::from(100)),
        ];
        let buffs: ParticipantBuffs = HashMap::from([(1, cut(1))]);
        let net = "1000.01".parse::<Decimal>().unwrap();

        let shares = buffed_shares(net, &weights, &buffs);
        let payout = participant_shares(net, &effective_weights(&weights, &buffs));

        let preview: Vec<(i64, Decimal)> = shares.iter().map(|s| (s.user_id, s.share)).collect();
        assert_eq!(preview, payout);
        assert!(shares.iter().all(|share| share.share >= Decimal::ZERO));
        assert_eq!(shares.iter().map(|share| share.share).sum::<Decimal>(), net);
        // The caller's cut of 1% moves silver from users 2 and 3 to user 1.
        assert!(shares[0].share > shares[0].base_share);
        assert!(shares[1].share < shares[1].base_share);
        assert!(shares[2].share < shares[2].base_share);
    }

    #[test]
    fn buffed_shares_without_a_positive_net_pay_nothing() {
        let weights = vec![(1, Decimal::from(100)), (2, Decimal::from(100))];
        let buffs: ParticipantBuffs = HashMap::from([(1, cut(1))]);
        let shares = buffed_shares(Decimal::from(-5), &weights, &buffs);
        assert!(shares.iter().all(|share| share.share.is_zero() && share.base_share.is_zero()));
    }

    #[test]
    fn participants_without_buffs_keep_their_weight() {
        let weights = vec![(1, Decimal::from(50)), (2, Decimal::from(100))];
        let effective = effective_weights(&weights, &HashMap::new());
        assert_eq!(effective, weights);
    }
}
