//! Resetting a season: everything members earned in it is wiped, so it starts again from zero.
//!
//! A reset deletes the season's accounts (XP and levels), its XP ledger, the claims and delivery
//! records of its level rewards, the inventory items its level and season-end rewards put in
//! inventories, its seasonal achievement unlocks and the event XP still waiting to be paid into
//! it. Buffs its rewards applied are revoked. The rewards themselves (the track and the
//! season-end prizes) stay as configured. Silver already credited to wallets is not taken back.
//!
//! A season that is running restarts now: its `starts_at` moves to the moment of the reset, so
//! seasonal achievement metrics (kills, VODs…) count again from zero instead of unlocking at
//! once from what happened before the reset.

use chrono::{DateTime, FixedOffset, Utc};
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter,
    TransactionTrait,
};
use serde::Serialize;
use utoipa::ToSchema;

use backend_core::errors::AppError;
use backend_entities::achievements::{achievement_definition, user_achievement};
use backend_entities::events::event_completion_xp;
use backend_entities::progression::{
    InventoryItemColumn, InventoryItemEntity, ProgressionAccountColumn, ProgressionAccountEntity,
    ProgressionPassDeliveryColumn, ProgressionPassDeliveryEntity, ProgressionPassRewardColumn,
    ProgressionPassRewardEntity, ProgressionSeasonActiveModel, ProgressionSeasonEntity,
    ProgressionSeasonRewardColumn, ProgressionSeasonRewardEntity, ProgressionXpLedgerColumn,
    ProgressionXpLedgerEntity,
};
use backend_identity::audit::service::AuditService;

use super::inventory::{SOURCE_PASS_LEVEL, SOURCE_SEASON_END};

/// What a season reset removed.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SeasonResetView {
    pub season_id: i64,
    /// Member accounts (XP and level) deleted.
    pub accounts: i64,
    /// XP ledger entries deleted.
    pub xp_entries: i64,
    /// Level reward claims and deliveries deleted.
    pub deliveries: i64,
    /// Inventory items from the season's rewards deleted.
    pub inventory_items: i64,
    /// Seasonal achievement unlocks deleted.
    pub achievements: i64,
    /// Buffs granted by the season's rewards that were revoked.
    pub buffs_revoked: i64,
    /// Whether the season was running and now restarts from the reset.
    pub restarted: bool,
}

fn count(rows: u64) -> i64 {
    i64::try_from(rows).unwrap_or(i64::MAX)
}

/// Wipes what members earned in `season_id`; see the module docs for what goes and what stays.
///
/// # Errors
///
/// `NotFound` for an unknown season; database errors otherwise (nothing is changed then).
pub async fn reset_season(
    db: &DatabaseConnection,
    actor_user_id: i64,
    season_id: i64,
) -> Result<SeasonResetView, AppError> {
    let season = ProgressionSeasonEntity::find_by_id(season_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("season {season_id} not found")))?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let restarted = season.starts_at <= now && now < season.ends_at;

    let txn = db.begin().await?;
    let pass_rewards: Vec<i64> = ProgressionPassRewardEntity::find()
        .filter(ProgressionPassRewardColumn::SeasonId.eq(season_id))
        .all(&txn)
        .await?
        .into_iter()
        .map(|row| row.id)
        .collect();
    let season_rewards: Vec<i64> = ProgressionSeasonRewardEntity::find()
        .filter(ProgressionSeasonRewardColumn::SeasonId.eq(season_id))
        .all(&txn)
        .await?
        .into_iter()
        .map(|row| row.id)
        .collect();

    let reason = format!("Season \"{}\" was reset", season.name);
    let mut buffs_revoked = 0;
    for id in &pass_rewards {
        buffs_revoked += backend_buffs::service::revoke_by_source(
            &txn,
            "pass_reward",
            &id.to_string(),
            Some(actor_user_id),
            &reason,
        )
        .await?;
    }
    for id in &season_rewards {
        buffs_revoked += backend_buffs::service::revoke_by_source(
            &txn,
            "season_reward",
            &id.to_string(),
            Some(actor_user_id),
            &reason,
        )
        .await?;
    }

    let deliveries = if pass_rewards.is_empty() {
        0
    } else {
        ProgressionPassDeliveryEntity::delete_many()
            .filter(ProgressionPassDeliveryColumn::RewardId.is_in(pass_rewards.clone()))
            .exec(&txn)
            .await?
            .rows_affected
    };
    let inventory_items = InventoryItemEntity::delete_many()
        .filter(InventoryItemColumn::SeasonId.eq(season_id))
        .filter(InventoryItemColumn::Source.is_in([SOURCE_PASS_LEVEL, SOURCE_SEASON_END]))
        .exec(&txn)
        .await?
        .rows_affected;

    let seasonal: Vec<i64> = achievement_definition::Entity::find()
        .filter(achievement_definition::Column::Scope.eq("seasonal"))
        .all(&txn)
        .await?
        .into_iter()
        .map(|row| row.id)
        .collect();
    let achievements = if seasonal.is_empty() {
        0
    } else {
        user_achievement::Entity::delete_many()
            .filter(user_achievement::Column::SeasonId.eq(season_id))
            .filter(user_achievement::Column::DefinitionId.is_in(seasonal))
            .exec(&txn)
            .await?
            .rows_affected
    };

    event_completion_xp::Entity::delete_many()
        .filter(event_completion_xp::Column::SeasonId.eq(season_id))
        .filter(event_completion_xp::Column::Status.eq("pending"))
        .exec(&txn)
        .await?;
    let xp_entries = ProgressionXpLedgerEntity::delete_many()
        .filter(ProgressionXpLedgerColumn::SeasonId.eq(season_id))
        .exec(&txn)
        .await?
        .rows_affected;
    let accounts = ProgressionAccountEntity::delete_many()
        .filter(ProgressionAccountColumn::SeasonId.eq(season_id))
        .exec(&txn)
        .await?
        .rows_affected;

    if restarted {
        let mut active: ProgressionSeasonActiveModel = season.clone().into();
        active.starts_at = Set(now);
        active.updated_at = Set(now);
        active.updated_by_user_id = Set(Some(actor_user_id));
        active.update(&txn).await?;
    }
    txn.commit().await?;

    let view = SeasonResetView {
        season_id,
        accounts: count(accounts),
        xp_entries: count(xp_entries),
        deliveries: count(deliveries),
        inventory_items: count(inventory_items),
        achievements: count(achievements),
        buffs_revoked: count(buffs_revoked),
        restarted,
    };
    let _ = AuditService::log(
        db,
        "PROGRESSION_SEASON_RESET",
        Some("PROGRESSION_SEASON"),
        Some(season_id),
        Some(actor_user_id),
        serde_json::to_value(&view).ok(),
    )
    .await;
    Ok(view)
}
