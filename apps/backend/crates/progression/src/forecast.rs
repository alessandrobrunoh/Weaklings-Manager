//! Raw activity for the admin forecast.
//!
//! The backend returns how many *actions* each member did per source, not XP. The admin page
//! prices those actions with the draft rates and curve, so a rate change re-forecasts at once.
//! Achievement XP is a fixed amount per unlock, so it is returned as XP on its own.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Duration, FixedOffset, Utc};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder};
use serde::Serialize;
use utoipa::ToSchema;

use backend_core::errors::AppError;
use backend_entities::progression::{
    ProgressionAccountColumn, ProgressionAccountEntity, ProgressionSeasonColumn,
    ProgressionSeasonEntity, ProgressionXpLedgerColumn, ProgressionXpLedgerEntity,
};
use backend_entities::status::progression::XpSource;
use backend_entities::users::{Column as UserColumn, Entity as UserEntity};
use backend_identity::users::display_name;

use super::models::SeasonView;
use super::service::{find_covering_season, season_view};

/// Default and bounds of the activity window, in days.
pub const DEFAULT_WINDOW_DAYS: i64 = 14;
const MIN_WINDOW_DAYS: i64 = 7;
const MAX_WINDOW_DAYS: i64 = 60;

/// One member's activity in the window.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ForecastMemberActivity {
    pub user_id: i64,
    pub username: String,
    pub current_xp: i64,
    pub current_level: i32,
    /// Source key → number of awards in the window (`admin_adjust` and `achievement` excluded).
    pub actions: BTreeMap<String, i64>,
    /// XP from achievement unlocks in the window.
    pub achievement_xp: i64,
    /// Applied ÷ base XP over the window: captures personal buffs and event multipliers. `1.0`
    /// without data.
    pub effective_multiplier: f64,
}

/// `GET /api/progression/forecast/activity`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ForecastActivityView {
    pub season: SeasonView,
    /// RFC 3339 start of the window (never before the season start).
    pub window_start: String,
    /// Days actually covered by the window.
    pub window_days: f64,
    /// Total length of the season in days.
    pub season_days: f64,
    /// Days already elapsed in the season.
    pub elapsed_days: f64,
    /// Every active member with an account in the season, active or not in the window.
    pub members: Vec<ForecastMemberActivity>,
}

/// Activity per member and source for `season_id` (default: the covering season, else the most
/// recent one) over the last `window_days`.
pub async fn activity(
    db: &DatabaseConnection,
    season_id: Option<i64>,
    window_days: Option<i64>,
) -> Result<ForecastActivityView, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let season = match season_id {
        Some(id) => ProgressionSeasonEntity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("season {id} not found")))?,
        None => match find_covering_season(db, now).await? {
            Some(season) => season,
            None => ProgressionSeasonEntity::find()
                .order_by_desc(ProgressionSeasonColumn::StartsAt)
                .one(db)
                .await?
                .ok_or_else(|| AppError::Validation("no season to forecast yet".into()))?,
        },
    };
    let window = window_days
        .unwrap_or(DEFAULT_WINDOW_DAYS)
        .clamp(MIN_WINDOW_DAYS, MAX_WINDOW_DAYS);
    // A finished season is measured up to its end, not up to now.
    let window_end = now.min(season.ends_at);
    let window_start = (window_end - Duration::days(window)).max(season.starts_at);

    let accounts = ProgressionAccountEntity::find()
        .filter(ProgressionAccountColumn::SeasonId.eq(season.id))
        .all(db)
        .await?;
    let exempt =
        super::exempt::exempt_user_ids(db, &super::service::load_settings(db).await?).await?;
    let user_ids: Vec<i64> = accounts
        .iter()
        .map(|row| row.user_id)
        .filter(|id| !exempt.contains(id))
        .collect();
    let active: HashSet<i64> = if user_ids.is_empty() {
        HashSet::new()
    } else {
        UserEntity::find()
            .filter(UserColumn::Id.is_in(user_ids.clone()))
            .all(db)
            .await?
            .into_iter()
            .filter(|user| user.active && user.blocked_at.is_none())
            .map(|user| user.id)
            .collect()
    };
    let ledger = ProgressionXpLedgerEntity::find()
        .filter(ProgressionXpLedgerColumn::SeasonId.eq(season.id))
        .filter(ProgressionXpLedgerColumn::CreatedAt.gte(window_start))
        .filter(ProgressionXpLedgerColumn::CreatedAt.lte(window_end))
        .filter(ProgressionXpLedgerColumn::Source.ne(XpSource::AdminAdjust.as_str()))
        .all(db)
        .await?;

    #[derive(Default)]
    struct Totals {
        actions: BTreeMap<String, i64>,
        achievement_xp: i64,
        applied: i64,
        base: i64,
    }
    let mut totals: HashMap<i64, Totals> = HashMap::new();
    for row in &ledger {
        let entry = totals.entry(row.user_id).or_default();
        if row.source == XpSource::Achievement.as_str() {
            entry.achievement_xp += row.applied_amount;
            continue;
        }
        *entry.actions.entry(row.source.clone()).or_default() += 1;
        entry.applied += row.applied_amount;
        entry.base += row.base_amount;
    }

    let names = display_name::resolve_by_ids(db, &user_ids).await?;
    let mut members: Vec<ForecastMemberActivity> = accounts
        .iter()
        .filter(|row| active.contains(&row.user_id))
        .map(|row| {
            let totals = totals.remove(&row.user_id).unwrap_or_default();
            #[allow(clippy::cast_precision_loss)]
            let effective_multiplier = if totals.base > 0 {
                totals.applied as f64 / totals.base as f64
            } else {
                1.0
            };
            ForecastMemberActivity {
                user_id: row.user_id,
                username: names
                    .get(&row.user_id)
                    .cloned()
                    .unwrap_or_else(|| "Unknown".into()),
                current_xp: row.xp,
                current_level: row.level,
                actions: totals.actions,
                achievement_xp: totals.achievement_xp,
                effective_multiplier,
            }
        })
        .collect();
    members.sort_by(|a, b| {
        b.current_xp
            .cmp(&a.current_xp)
            .then(a.user_id.cmp(&b.user_id))
    });

    Ok(ForecastActivityView {
        season: season_view(&season),
        window_start: window_start.to_rfc3339(),
        window_days: days_between(window_start, window_end),
        season_days: days_between(season.starts_at, season.ends_at),
        elapsed_days: days_between(
            season.starts_at,
            now.min(season.ends_at).max(season.starts_at),
        ),
        members,
    })
}

fn days_between(start: DateTime<FixedOffset>, end: DateTime<FixedOffset>) -> f64 {
    #[allow(clippy::cast_precision_loss)]
    let days = (end - start).num_seconds().max(0) as f64 / 86_400.0;
    (days * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::prelude::Decimal;
    use sea_orm::{ActiveModelTrait, ActiveValue::Set};

    use backend_entities::progression::{
        ProgressionAccountActiveModel, ProgressionSeasonActiveModel, ProgressionXpLedgerActiveModel,
    };

    #[tokio::test]
    async fn counts_actions_per_source_inside_the_window_without_admin_adjusts() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let user = backend_entities::users::ActiveModel {
            username: Set("member".into()),
            email: Set("member@example.test".into()),
            role: Set("User".into()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap()
        .id;
        let now = Utc::now();
        let season = ProgressionSeasonActiveModel {
            name: Set("S".into()),
            starts_at: Set((now - Duration::days(30)).into()),
            ends_at: Set((now + Duration::days(30)).into()),
            is_active: Set(true),
            updated_at: Set(now.into()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap()
        .id;
        ProgressionAccountActiveModel {
            user_id: Set(user),
            season_id: Set(season),
            xp: Set(500),
            level: Set(3),
            xp_multiplier: Set(Decimal::ONE),
            xp_remainder: Set(Decimal::ZERO),
            created_at: Set(now.into()),
            updated_at: Set(now.into()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let rows = [
            ("message", 1, 2, 1),
            ("message", 1, 2, 2),
            ("vod", 40, 80, 3),
            ("admin_adjust", 500, 500, 4),
            ("achievement", 50, 50, 5),
            ("message", 1, 1, 20),
        ];
        for (index, (source, base, applied, days_ago)) in rows.into_iter().enumerate() {
            ProgressionXpLedgerActiveModel {
                user_id: Set(user),
                season_id: Set(season),
                source: Set(source.into()),
                base_amount: Set(base),
                applied_amount: Set(applied),
                multiplier_at_time: Set(Decimal::ONE),
                idempotency_key: Set(format!("k{index}")),
                created_at: Set((now - Duration::days(days_ago)).into()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .unwrap();
        }

        let view = activity(&db, None, Some(14)).await.unwrap();
        assert_eq!(view.members.len(), 1);
        let member = &view.members[0];
        assert_eq!(member.actions.get("message"), Some(&2));
        assert_eq!(member.actions.get("vod"), Some(&1));
        assert!(!member.actions.contains_key("admin_adjust"));
        assert_eq!(member.achievement_xp, 50);
        assert!((member.effective_multiplier - 2.0).abs() < 1e-9);
        assert!((view.window_days - 14.0).abs() < 0.01);
    }
}
