//! Split service logic module.
//!
//! Provides the loot-split workflow: a request that includes its participants upfront (starting
//! in `"pending"` status), officer-driven participant adjustments, and officer-driven closing of
//! the split into `"completed"` (generates Guild Bank transactions), `"not_completed"`, or
//! `"lost"`. Request/response types live in `models.rs`; the status enum lives in `status.rs`.

use std::collections::{HashMap, HashSet};
use std::str::FromStr;

use sea_orm::prelude::Decimal;
use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, ConnectionTrait, DatabaseConnection,
    DatabaseTransaction, EntityTrait, PaginatorTrait, QueryFilter, QueryOrder, QuerySelect,
    TransactionTrait,
};

use backend_bank::service::{TYPE_MANUAL, TYPE_SPLIT_CREDIT};
use backend_core::errors::AppError;
use backend_core::pagination::{PaginatedData, PaginationParams, SortOrder, resolve_sort_key};
use backend_entities::admin::Entity as GuildSettingsEntity;
use backend_entities::albion::albion_link::Entity as AlbionLinkEntity;
use backend_entities::audit::Model as AuditRow;
use backend_entities::bank::{
    ActiveModel as TransactionActiveModel, Column as TransactionColumn, Entity as TransactionEntity,
};
use backend_entities::events::event::{Column as EventColumn, Entity as EventEntity};
use backend_entities::events::event_participation::{
    Column as EventParticipationColumn, Entity as EventParticipationEntity,
};
use backend_entities::status::bank::TransactionStatus;
use backend_entities::users::{Column as UserColumn, Entity as UserEntity};
use backend_identity::audit::service::AuditService;
use backend_runtime::sync::{LegacyLinks, assert_split_writable};

use super::alliance_distribution::distribution_batch_exists;
use super::city::{SplitIslandCity, SplitLocationKind};
use super::models::{
    BatchFailure, CompleteSplitsBatchResult, CreateIslandRequest, CreateIslandTabRequest,
    CreateSplitRequest, MatchedParticipant, SplitDetail, SplitFilters, SplitIslandTabView,
    SplitIslandView, SplitKpiSummary, SplitParticipantView, SplitSummary, SplitTabOpenSplit,
    UpdateIslandRequest, UpdateIslandTabRequest, UpdateSplitRequest, UpsertParticipantRequest,
};
use backend_entities::splits::split::{
    ActiveModel as SplitActiveModel, Column as SplitColumn, Entity as SplitEntity,
    Model as SplitModel,
};
use backend_entities::splits::split_bag::{
    ActiveModel as SplitBagActiveModel, Column as SplitBagColumn, Entity as SplitBagEntity,
};
use backend_entities::splits::split_island::{
    ActiveModel as IslandActiveModel, Column as IslandColumn, Entity as IslandEntity,
    Model as IslandModel,
};
use backend_entities::splits::split_island_tab::{
    ActiveModel as TabActiveModel, Column as TabColumn, Entity as TabEntity, Model as TabModel,
};
use backend_entities::splits::split_participant::{
    ActiveModel as ParticipantActiveModel, Column as ParticipantColumn, Entity as ParticipantEntity,
};
use backend_entities::status::splits::{SplitStatus, allows};

/// Parses a split model's stored status string into a [`SplitStatus`].
///
/// The stored value is always one written by this service, so a parse failure indicates
/// database corruption rather than a user-facing condition.
fn parse_status(split: &SplitModel) -> Result<SplitStatus, AppError> {
    SplitStatus::from_str(&split.status)
        .map_err(|_| AppError::Internal(format!("Unknown split status: {}", split.status)))
}

fn merge_credit_status(left: TransactionStatus, right: TransactionStatus) -> TransactionStatus {
    use TransactionStatus::{Pending, Requested};
    if matches!(left, Pending) || matches!(right, Pending) {
        Pending
    } else if matches!(left, Requested) || matches!(right, Requested) {
        Requested
    } else {
        left
    }
}

fn sum_bags(amounts: &[Decimal]) -> Decimal {
    amounts.iter().copied().sum()
}

/// Resolves the bag list to persist.
///
/// A non-empty `bags` slice wins and `bags_value` is ignored. Otherwise a positive
/// `bags_value` becomes a single bag (legacy clients). Zero amounts are dropped.
fn resolve_bag_amounts(bags: &[Decimal], bags_value: Decimal) -> Result<Vec<Decimal>, AppError> {
    if bags.iter().any(|amount| *amount < Decimal::ZERO) {
        return Err(AppError::Validation(
            "bags value must not be negative".to_string(),
        ));
    }
    if !bags.is_empty() {
        return Ok(bags
            .iter()
            .copied()
            .filter(|amount| *amount > Decimal::ZERO)
            .collect());
    }
    if bags_value < Decimal::ZERO {
        return Err(AppError::Validation(
            "bags value must not be negative".to_string(),
        ));
    }
    if bags_value > Decimal::ZERO {
        Ok(vec![bags_value])
    } else {
        Ok(vec![])
    }
}

async fn load_bag_amounts(
    db: &DatabaseConnection,
    split_id: i64,
) -> Result<Vec<Decimal>, AppError> {
    let rows = SplitBagEntity::find()
        .filter(SplitBagColumn::SplitId.eq(split_id))
        .order_by_asc(SplitBagColumn::Id)
        .all(db)
        .await?;
    Ok(rows.into_iter().map(|row| row.amount).collect())
}

async fn replace_bags<C: ConnectionTrait>(
    db: &C,
    split_id: i64,
    amounts: &[Decimal],
) -> Result<(), AppError> {
    SplitBagEntity::delete_many()
        .filter(SplitBagColumn::SplitId.eq(split_id))
        .exec(db)
        .await?;
    for amount in amounts {
        SplitBagActiveModel {
            split_id: Set(split_id),
            amount: Set(*amount),
            ..Default::default()
        }
        .insert(db)
        .await?;
    }
    Ok(())
}

/// Stored `(user_id, weight)` pairs of a split's roster.
async fn stored_roster(
    db: &DatabaseConnection,
    split_id: i64,
) -> Result<Vec<(i64, Decimal)>, AppError> {
    Ok(ParticipantEntity::find()
        .filter(ParticipantColumn::SplitId.eq(split_id))
        .all(db)
        .await?
        .into_iter()
        .map(|participant| (participant.user_id, participant.weight))
        .collect())
}

/// Whether a requested roster differs from the stored one in membership or weight.
fn roster_differs(stored: &[(i64, Decimal)], requested: &[UpsertParticipantRequest]) -> bool {
    let mut stored = stored.to_vec();
    let mut requested: Vec<(i64, Decimal)> = requested
        .iter()
        .map(|participant| (participant.user_id, participant.weight))
        .collect();
    stored.sort_by_key(|(user_id, _)| *user_id);
    requested.sort_by_key(|(user_id, _)| *user_id);
    stored != requested
}

async fn replace_split_participants<C: ConnectionTrait>(
    db: &C,
    split_id: i64,
    participants: &[UpsertParticipantRequest],
) -> Result<(), AppError> {
    ParticipantEntity::delete_many()
        .filter(ParticipantColumn::SplitId.eq(split_id))
        .exec(db)
        .await?;
    for participant in participants {
        ParticipantActiveModel {
            split_id: Set(split_id),
            user_id: Set(participant.user_id),
            weight: Set(participant.weight),
            ..Default::default()
        }
        .insert(db)
        .await?;
    }
    Ok(())
}

async fn insert_split_credit<C: ConnectionTrait>(
    db: &C,
    split_id: i64,
    user_id: i64,
    amount: Decimal,
) -> Result<(), AppError> {
    let now = chrono::Utc::now().into();
    let (status, withdrawn_at) = if amount < Decimal::ZERO {
        // Clawbacks are settled immediately so they hit the member's balance
        // and never appear as withdrawable credits.
        (TransactionStatus::Withdrawn, Some(now))
    } else {
        (TransactionStatus::Pending, None)
    };
    TransactionActiveModel {
        from_user_id: Set(None),
        to_user_id: Set(user_id),
        amount: Set(amount),
        status: Set(status.to_string()),
        r#type: Set(TYPE_SPLIT_CREDIT.to_string()),
        split_id: Set(Some(split_id)),
        withdrawn_at: Set(withdrawn_at),
        updated_at: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await?;
    Ok(())
}

/// Reconciles `split_credit` rows for a completed split so each participant's net credit matches
/// their current target share.
///
/// Open (`Pending`, `Rejected`, `Requested`) credit rows for a participant on this split are
/// consolidated into a single row and adjusted in place first so the participant sees one
/// updated credit for the split instead of multiple fragmented delta rows. Already-settled
/// (`Withdrawn` / `Donated`) rows are never modified; a negative `Withdrawn` clawback row is
/// only inserted when a participant has already settled more than their new target share.
async fn reconcile_completed_split_credits<C: ConnectionTrait>(
    db: &C,
    split_id: i64,
    _officer_user_id: i64,
) -> Result<(), AppError> {
    let split = SplitEntity::find_by_id(split_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::Internal("completed split disappeared".to_string()))?;
    let participants = ParticipantEntity::find()
        .filter(ParticipantColumn::SplitId.eq(split_id))
        .all(db)
        .await?;
    if participants.is_empty() {
        return Err(AppError::Validation(
            "cannot amend a completed split with no participants".to_string(),
        ));
    }
    let net_value = calculate_net_value(
        split.estimated_market_value,
        split.market_tax,
        split.fee,
        split.repair_value,
        split.bags_value,
    );
    if net_value <= Decimal::ZERO {
        return Err(AppError::Validation(
            "split net value must be positive to amend".to_string(),
        ));
    }
    // Amendments keep the buffs frozen when the split was paid.
    let participant_ids: Vec<i64> = participants.iter().map(|p| p.user_id).collect();
    let buffs = crate::buffs::for_split(db, &split, &participant_ids).await?;
    let now = chrono::Utc::now().into();
    let mut active: SplitActiveModel = split.into();
    active.net_value = Set(Some(net_value));
    active.updated_at = Set(now);
    active.update(db).await?;

    let weights: Vec<(i64, Decimal)> = participants
        .iter()
        .map(|participant| (participant.user_id, participant.weight))
        .collect();
    let targets = participant_shares(
        net_value,
        &crate::buffs::effective_weights(&weights, &buffs),
    );
    // Manual adjustments may reference a split for context, but they are not part of its credit
    // ledger: reconcile must never merge, rewrite or delete them.
    let transactions = TransactionEntity::find()
        .filter(TransactionColumn::SplitId.eq(split_id))
        .filter(TransactionColumn::Type.ne(TYPE_MANUAL))
        .order_by_asc(TransactionColumn::Id)
        .all(db)
        .await?;

    let mut rows_by_user: HashMap<i64, Vec<backend_entities::bank::Model>> = HashMap::new();
    for tx in transactions {
        rows_by_user.entry(tx.to_user_id).or_default().push(tx);
    }

    let mut users: HashSet<i64> = rows_by_user.keys().copied().collect();
    users.extend(targets.iter().map(|(user_id, _)| *user_id));
    let target_by_user: HashMap<i64, Decimal> = targets.into_iter().collect();

    for user_id in users {
        let target = target_by_user
            .get(&user_id)
            .copied()
            .unwrap_or(Decimal::ZERO);
        let user_rows = rows_by_user.remove(&user_id).unwrap_or_default();

        let mut open_rows = Vec::new();
        let mut positive_settled_total = Decimal::ZERO;
        let mut existing_clawbacks = Vec::new();

        for row in user_rows {
            let status =
                TransactionStatus::from_str(&row.status).unwrap_or(TransactionStatus::Pending);
            match status {
                TransactionStatus::Pending
                | TransactionStatus::Rejected
                | TransactionStatus::Requested => {
                    open_rows.push(row);
                }
                TransactionStatus::Withdrawn if row.amount < Decimal::ZERO => {
                    existing_clawbacks.push(row);
                }
                TransactionStatus::Withdrawn
                | TransactionStatus::Donated
                | TransactionStatus::Expired => {
                    positive_settled_total += row.amount;
                }
            }
        }

        let desired_unsettled = (target - positive_settled_total).round_dp(2);

        if desired_unsettled > Decimal::ZERO {
            // Remove any stale clawback rows for this split if the user now has a positive remaining share
            if !existing_clawbacks.is_empty() {
                let clawback_ids: Vec<i64> = existing_clawbacks.iter().map(|r| r.id).collect();
                TransactionEntity::delete_many()
                    .filter(TransactionColumn::Id.is_in(clawback_ids))
                    .exec(db)
                    .await?;
            }

            if let Some(first_open) = open_rows.first() {
                let open_sum: Decimal = open_rows.iter().map(|r| r.amount).sum();
                let extra_open_ids: Vec<i64> = open_rows.iter().skip(1).map(|r| r.id).collect();
                if !extra_open_ids.is_empty() {
                    TransactionEntity::delete_many()
                        .filter(TransactionColumn::Id.is_in(extra_open_ids))
                        .exec(db)
                        .await?;
                }
                if first_open.amount != desired_unsettled || open_rows.len() > 1 {
                    let mut active_tx: TransactionActiveModel = first_open.clone().into();
                    active_tx.amount = Set(desired_unsettled);
                    if open_sum != desired_unsettled
                        && first_open.status == TransactionStatus::Rejected.to_string()
                    {
                        active_tx.status = Set(TransactionStatus::Pending.to_string());
                    }
                    active_tx.updated_at = Set(now);
                    active_tx.update(db).await?;
                }
            } else {
                insert_split_credit(db, split_id, user_id, desired_unsettled).await?;
            }
        } else {
            // desired_unsettled <= 0: remove any open unpaid rows first
            if !open_rows.is_empty() {
                let open_ids: Vec<i64> = open_rows.iter().map(|r| r.id).collect();
                TransactionEntity::delete_many()
                    .filter(TransactionColumn::Id.is_in(open_ids))
                    .exec(db)
                    .await?;
            }

            // If desired_unsettled < 0, the user has already settled (Withdrawn/Donated) more than
            // their new target share, so we need a net clawback equal to `desired_unsettled`.
            let current_clawback_sum: Decimal = existing_clawbacks.iter().map(|r| r.amount).sum();
            let clawback_delta = (desired_unsettled - current_clawback_sum).round_dp(2);
            if clawback_delta != Decimal::ZERO {
                if desired_unsettled == Decimal::ZERO && !existing_clawbacks.is_empty() {
                    let clawback_ids: Vec<i64> = existing_clawbacks.iter().map(|r| r.id).collect();
                    TransactionEntity::delete_many()
                        .filter(TransactionColumn::Id.is_in(clawback_ids))
                        .exec(db)
                        .await?;
                } else if let Some(first_cb) = existing_clawbacks.first() {
                    let extra_cb_ids: Vec<i64> =
                        existing_clawbacks.iter().skip(1).map(|r| r.id).collect();
                    if !extra_cb_ids.is_empty() {
                        TransactionEntity::delete_many()
                            .filter(TransactionColumn::Id.is_in(extra_cb_ids))
                            .exec(db)
                            .await?;
                    }
                    let mut active_cb: TransactionActiveModel = first_cb.clone().into();
                    active_cb.amount = Set(desired_unsettled);
                    active_cb.updated_at = Set(now);
                    active_cb.update(db).await?;
                } else {
                    insert_split_credit(db, split_id, user_id, desired_unsettled).await?;
                }
            }
        }
    }
    Ok(())
}

/// Resolves list-splits `sort`/`order` against the whitelist.
///
/// Default is `created_at` descending. An unknown `sort` is a validation error
/// so a typo cannot silently fall back.
fn resolve_split_list_sort(
    sort: Option<&str>,
    order: Option<&str>,
) -> Result<(SplitColumn, SortOrder), AppError> {
    let column = resolve_sort_key(
        sort,
        &[
            ("created_at", SplitColumn::CreatedAt),
            ("status", SplitColumn::Status),
            ("note", SplitColumn::Note),
        ],
        SplitColumn::CreatedAt,
    )?;
    Ok((column, SortOrder::from_query(order)))
}

/// Ensures an optional event link points to a real event.
async fn validate_event_link(
    db: &DatabaseConnection,
    event_id: Option<i64>,
) -> Result<(), AppError> {
    let Some(event_id) = event_id else {
        return Ok(());
    };

    let event = EventEntity::find_by_id(event_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
    if event.is_flash() {
        return Err(AppError::Conflict(
            "flash masses do not support loot splits".to_string(),
        ));
    }
    // A link to another tenant's event has no comp and no roster of its own: the roster, and the
    // split drawn from it, live on the owning event.
    if event.source_tenant_id.is_some() && event.comp_id.is_none() {
        return Err(AppError::Conflict(
            "this event is owned by another tenant; create its split there".to_string(),
        ));
    }
    Ok(())
}

/// Fallback fee percentage used when guild settings are unavailable.
const DEFAULT_SPLIT_FEE_PERCENT: i32 = 15;

/// Fallback Albion market tax percentage used when guild settings are unavailable.
const DEFAULT_MARKET_TAX_PERCENT: i32 = 6;

/// Default weight assigned to split participants imported from a linked event.
///
/// One full share (100), matching the frontend's even-share default. Events only record who
/// signed up, not how the loot should be weighted, so imported participants receive this
/// baseline. Officers can still tune weights afterwards via `add_or_update_participant`.
fn imported_event_participant_weight() -> Decimal {
    Decimal::from(100u32)
}

pub fn event_has_ended(status: &str) -> bool {
    matches!(status, "stopped" | "auto_stopped")
}

/// Where a split linked to an event belongs: waiting for it while the event can still run,
/// pending once the event ended or was cancelled.
/// Whether an event in `event_status` no longer holds its linked splits: it ended or was cancelled.
fn event_releases_split(event_status: &str) -> bool {
    event_has_ended(event_status) || event_status == "cancelled"
}

fn status_for_event(event_status: &str) -> SplitStatus {
    if event_releases_split(event_status) {
        SplitStatus::Pending
    } else {
        SplitStatus::AwaitingEvent
    }
}

fn default_split_fee() -> Decimal {
    Decimal::from(DEFAULT_SPLIT_FEE_PERCENT)
}

fn default_market_tax() -> Decimal {
    Decimal::from(DEFAULT_MARKET_TAX_PERCENT)
}

/// The guild's default `(fee, market_tax)` percentages for new splits.
///
/// Falls back to the product defaults when the settings row is missing. Every path that creates
/// a split without explicit values must use this, or the row silently takes the column defaults
/// (a 20% fee and no market tax) instead of what the guild configured.
///
/// # Errors
///
/// Returns `AppError::Database` if the settings lookup fails.
pub async fn guild_split_defaults<C: ConnectionTrait>(
    db: &C,
) -> Result<(Decimal, Decimal), AppError> {
    let settings = GuildSettingsEntity::find_by_id(1).one(db).await?;
    Ok(settings.map_or_else(
        || (default_split_fee(), default_market_tax()),
        |settings| (settings.default_split_fee, settings.market_tax_percent),
    ))
}

/// The guild's `(city, hideout)` fee percentages, falling back to the default fee.
///
/// # Errors
///
/// Returns `AppError::Database` if the settings lookup fails.
pub async fn guild_location_fees<C: ConnectionTrait>(
    db: &C,
) -> Result<(Decimal, Decimal), AppError> {
    let settings = GuildSettingsEntity::find_by_id(1).one(db).await?;
    Ok(settings.map_or_else(
        || (default_split_fee(), default_split_fee()),
        |settings| (settings.city_split_fee, settings.hideout_split_fee),
    ))
}

/// The guild fee of a split stored in `tab`: the fee of its location kind.
async fn fee_for_tab<C: ConnectionTrait>(db: &C, tab: &TabModel) -> Result<Decimal, AppError> {
    let kind = IslandEntity::find_by_id(tab.island_id)
        .one(db)
        .await?
        .map_or(SplitLocationKind::City, |island| {
            SplitLocationKind::from_stored(&island.kind)
        });
    let (city_fee, hideout_fee) = guild_location_fees(db).await?;
    Ok(match kind {
        SplitLocationKind::City => city_fee,
        SplitLocationKind::Hideout => hideout_fee,
    })
}

/// The `(fee, market_tax)` a new split stores: the values sent, or the guild settings for the
/// ones left out (a split stored in a tab pays the fee of the tab's location kind). Both are
/// validated. The routes drop the sent values for callers without `splits.fees.edit`.
async fn resolve_new_split_fees<C: ConnectionTrait>(
    db: &C,
    fee: Option<Decimal>,
    market_tax: Option<Decimal>,
    tab: Option<&TabModel>,
) -> Result<(Decimal, Decimal), AppError> {
    let (fee, market_tax) = match (fee, market_tax) {
        (Some(fee), Some(market_tax)) => (fee, market_tax),
        (fee, market_tax) => {
            let (default_fee, default_tax) = guild_split_defaults(db).await?;
            let location_fee = match tab {
                Some(tab) if fee.is_none() => fee_for_tab(db, tab).await?,
                _ => default_fee,
            };
            (
                fee.unwrap_or(location_fee),
                market_tax.unwrap_or(default_tax),
            )
        }
    };
    validate_fee(fee)?;
    validate_market_tax(market_tax)?;
    Ok((fee, market_tax))
}

/// Statuses whose loot is still waiting in its tab.
fn open_statuses() -> [String; 2] {
    [
        SplitStatus::Pending.to_string(),
        SplitStatus::AwaitingEvent.to_string(),
    ]
}

/// Marks a tab occupied because a split was stored in it. No-op when it already is.
async fn occupy_tab<C: ConnectionTrait>(db: &C, tab_id: i64) -> Result<(), AppError> {
    TabEntity::update_many()
        .filter(TabColumn::Id.eq(tab_id))
        .filter(TabColumn::Occupied.eq(false))
        .set(TabActiveModel {
            occupied: Set(true),
            status_changed_at: Set(Some(chrono::Utc::now().into())),
            status_changed_by: Set(None),
            ..Default::default()
        })
        .exec(db)
        .await?;
    Ok(())
}

/// Frees a tab once no open split is stored in it any more. A tab occupied by hand with no split
/// in it is freed too: the split that just left was the last thing known to be there.
async fn release_tab_if_idle<C: ConnectionTrait>(db: &C, tab_id: i64) -> Result<(), AppError> {
    let still_open = SplitEntity::find()
        .filter(SplitColumn::IslandTabId.eq(tab_id))
        .filter(SplitColumn::Status.is_in(open_statuses()))
        .filter(SplitColumn::ArchivedAt.is_null())
        .count(db)
        .await?;
    if still_open > 0 {
        return Ok(());
    }
    TabEntity::update_many()
        .filter(TabColumn::Id.eq(tab_id))
        .filter(TabColumn::Occupied.eq(true))
        .set(TabActiveModel {
            occupied: Set(false),
            status_changed_at: Set(Some(chrono::Utc::now().into())),
            status_changed_by: Set(None),
            ..Default::default()
        })
        .exec(db)
        .await?;
    Ok(())
}

fn validate_market_tax(market_tax: Decimal) -> Result<(), AppError> {
    if !(Decimal::ZERO..=Decimal::from(100)).contains(&market_tax) {
        return Err(AppError::Validation(
            "market tax must be between 0 and 100".to_string(),
        ));
    }
    Ok(())
}

fn validate_fee(fee: Decimal) -> Result<(), AppError> {
    if !(Decimal::ZERO..=Decimal::from(100)).contains(&fee) {
        return Err(AppError::Validation(
            "fee must be between 0 and 100".to_string(),
        ));
    }
    Ok(())
}

/// Net value shared by the participants:
/// `(loot × (1 − market_tax) − repairs + bags) × (1 − fee)`, rounded to the cent.
///
/// The market tax is what the seller account pays when it sells the loot on the Albion market,
/// so it applies to the loot value only; repairs and bags never go through the market. Splits
/// created before the tax existed store `market_tax = 0` and keep their old result.
pub fn calculate_net_value(
    estimated_market_value: Decimal,
    market_tax: Decimal,
    fee: Decimal,
    repair_value: Decimal,
    bags_value: Decimal,
) -> Decimal {
    let hundred = Decimal::from(100);
    let loot_after_tax = estimated_market_value - (estimated_market_value * market_tax / hundred);
    let value_before_fee = loot_after_tax - repair_value + bags_value;
    (value_before_fee - (value_before_fee * fee / hundred)).round_dp(2)
}

/// The splits of an event that event-driven roster repair may touch: still waiting, not archived,
/// and not a published copy. Completed, closed and archived splits are never re-synced.
async fn waiting_writable_splits<C: ConnectionTrait>(
    db: &C,
    event_id: i64,
) -> Result<Vec<SplitModel>, AppError> {
    Ok(SplitEntity::find()
        .filter(SplitColumn::EventId.eq(event_id))
        .filter(SplitColumn::OriginReadOnly.eq(false))
        .filter(SplitColumn::ArchivedAt.is_null())
        .filter(SplitColumn::Status.is_in([
            SplitStatus::Pending.to_string(),
            SplitStatus::AwaitingEvent.to_string(),
        ]))
        .all(db)
        .await?)
}

/// Weight-proportional shares, computed in `user_id` order so the result never depends on the
/// order the rows came back from the database.
///
/// Every share is rounded to the cent and capped by what is still unallocated, so no share is
/// negative and the shares sum to exactly `net_value`. The last participant (by `user_id`)
/// receives the remainder.
pub fn participant_shares(net_value: Decimal, weights: &[(i64, Decimal)]) -> Vec<(i64, Decimal)> {
    if weights.is_empty() {
        return Vec::new();
    }
    let mut ordered = weights.to_vec();
    ordered.sort_by_key(|(user_id, _)| *user_id);
    let total_weight: Decimal = ordered.iter().map(|(_, weight)| *weight).sum();
    if total_weight <= Decimal::ZERO {
        return ordered
            .iter()
            .map(|(user_id, _)| (*user_id, Decimal::ZERO))
            .collect();
    }
    let mut running_total = Decimal::ZERO;
    let last_index = ordered.len() - 1;
    ordered
        .iter()
        .enumerate()
        .map(|(index, (user_id, weight))| {
            let unallocated = (net_value - running_total).max(Decimal::ZERO);
            let share = if index == last_index {
                unallocated
            } else {
                let share = (net_value * *weight / total_weight)
                    .round_dp(2)
                    .min(unallocated);
                running_total += share;
                share
            };
            (*user_id, share)
        })
        .collect()
}

/// Writes one audit row for a split action inside `txn`, so it commits or rolls back together
/// with the change it describes.
pub(super) async fn split_audit_in<C: ConnectionTrait>(
    txn: &C,
    action: &str,
    split_id: i64,
    actor_user_id: i64,
    details: Option<serde_json::Value>,
) -> Result<AuditRow, AppError> {
    AuditService::record_in(
        txn,
        action,
        Some("SPLIT"),
        Some(split_id),
        Some(actor_user_id),
        details,
    )
    .await
}

/// Best-effort Discord echo of an audit row, sent after its transaction committed.
pub(super) async fn echo_audit_row(db: &DatabaseConnection, row: &AuditRow) {
    AuditService::announce(
        db,
        row,
        &row.action,
        row.entity_type.as_deref(),
        row.entity_id,
        row.user_id,
        row.details.clone(),
    )
    .await;
}

fn validate_participant_list(participants: &[UpsertParticipantRequest]) -> Result<(), AppError> {
    if participants.is_empty() {
        return Err(AppError::Validation(
            "a split must keep at least one participant".to_string(),
        ));
    }
    if participants
        .iter()
        .any(|participant| participant.weight <= Decimal::ZERO)
    {
        return Err(AppError::Validation("weight must be positive".to_string()));
    }
    let mut seen = HashSet::with_capacity(participants.len());
    if !participants
        .iter()
        .all(|participant| seen.insert(participant.user_id))
    {
        return Err(AppError::Validation(
            "participants must not contain duplicate user ids".to_string(),
        ));
    }
    Ok(())
}

/// Resolves the user ids of every player signed up to `event_id`.
///
/// Returns an empty `Vec` when the event has no sign-ups yet; callers must decide how to
/// react (e.g. refusing to wipe a split's roster when linking an empty event).
async fn event_participant_ids<C>(db: &C, event_id: i64) -> Result<Vec<i64>, AppError>
where
    C: ConnectionTrait,
{
    let participations = EventParticipationEntity::find()
        .filter(EventParticipationColumn::EventId.eq(event_id))
        .all(db)
        .await?;
    Ok(participations.into_iter().map(|p| p.user_id).collect())
}

/// Resolves the event title for a linked split summary.
#[derive(Clone, Default)]
struct SplitLocation {
    island_id: Option<i64>,
    island_name: Option<String>,
    island_city: Option<String>,
    island_kind: Option<SplitLocationKind>,
    island_tab_id: Option<i64>,
    island_tab_name: Option<String>,
}

fn empty_location(island_tab_id: Option<i64>) -> SplitLocation {
    SplitLocation {
        island_tab_id,
        ..SplitLocation::default()
    }
}

/// The stored city of a location, `None` for a hideout (stored as an empty string).
fn stored_city(island: &IslandModel) -> Option<String> {
    (!island.city.is_empty()).then(|| island.city.clone())
}

async fn event_titles_by_id(
    db: &DatabaseConnection,
    event_ids: Vec<i64>,
) -> Result<HashMap<i64, String>, AppError> {
    if event_ids.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(EventEntity::find()
        .filter(EventColumn::Id.is_in(event_ids))
        .all(db)
        .await?
        .into_iter()
        .map(|event| (event.id, event.title))
        .collect())
}

async fn split_locations_by_tab_id(
    db: &DatabaseConnection,
    tab_ids: Vec<i64>,
) -> Result<HashMap<i64, SplitLocation>, AppError> {
    if tab_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let tabs = TabEntity::find()
        .filter(TabColumn::Id.is_in(tab_ids))
        .all(db)
        .await?;
    let island_ids = tabs.iter().map(|tab| tab.island_id).collect::<HashSet<_>>();
    let islands = if island_ids.is_empty() {
        HashMap::new()
    } else {
        IslandEntity::find()
            .filter(IslandColumn::Id.is_in(island_ids.into_iter().collect::<Vec<_>>()))
            .all(db)
            .await?
            .into_iter()
            .map(|island| (island.id, island))
            .collect::<HashMap<_, _>>()
    };
    Ok(tabs
        .into_iter()
        .map(|tab| {
            let island = islands.get(&tab.island_id);
            (
                tab.id,
                SplitLocation {
                    island_id: Some(tab.island_id),
                    island_name: island.map(|island| island.name.clone()),
                    island_city: island.and_then(stored_city),
                    island_kind: island.map(|island| SplitLocationKind::from_stored(&island.kind)),
                    island_tab_id: Some(tab.id),
                    island_tab_name: Some(tab.name),
                },
            )
        })
        .collect())
}

fn assemble_summary(
    split: SplitModel,
    created_by_username: String,
    participant_count: u64,
    event_title: Option<String>,
    location: SplitLocation,
) -> Result<SplitSummary, AppError> {
    Ok(SplitSummary {
        id: split.id,
        created_by_username,
        created_by_id: split.created_by,
        status: parse_status(&split)?,
        estimated_market_value: split.estimated_market_value,
        fee: split.fee,
        market_tax: split.market_tax,
        repair_value: split.repair_value,
        bags_value: split.bags_value,
        net_value: split.net_value,
        note: split.note,
        event_id: split.event_id,
        event_title,
        island_id: location.island_id,
        island_name: location.island_name,
        island_city: location.island_city,
        island_kind: location.island_kind,
        island_tab_id: location.island_tab_id,
        island_tab_name: location.island_tab_name,
        created_at: split.created_at.to_rfc3339(),
        finalized_at: split.finalized_at.map(|dt| dt.to_rfc3339()),
        participant_count,
        updated_at: split.updated_at.to_rfc3339(),
        archived_at: split.archived_at.map(|dt| dt.to_rfc3339()),
        origin_read_only: split.origin_read_only,
    })
}

fn parse_city(raw: &str) -> Result<SplitIslandCity, AppError> {
    SplitIslandCity::from_str(raw.trim()).map_err(AppError::Validation)
}

/// The stored `(city, zone)` of a location: a city island needs a known city and has no zone; a
/// hideout stores an empty city and an optional trimmed zone.
fn resolve_location(
    kind: SplitLocationKind,
    city: Option<&str>,
    zone: Option<&str>,
) -> Result<(String, Option<String>), AppError> {
    match kind {
        SplitLocationKind::City => {
            let raw = city
                .filter(|city| !city.trim().is_empty())
                .ok_or_else(|| AppError::Validation("a city island needs a city".to_string()))?;
            Ok((parse_city(raw)?.to_string(), None))
        }
        SplitLocationKind::Hideout => {
            let zone = zone
                .map(str::trim)
                .filter(|zone| !zone.is_empty())
                .map(|zone| zone.chars().take(80).collect());
            Ok((String::new(), zone))
        }
    }
}

fn location_taken_message(name: &str, city: &str) -> String {
    if city.is_empty() {
        format!("hideout {name} already exists")
    } else {
        format!("island {name} already exists in {city}")
    }
}

fn trim_required_name(raw: &str, field: &str) -> Result<String, AppError> {
    let name = raw.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation(format!("{field} is required")));
    }
    Ok(name)
}

/// Confirms `island_tab_id` points at a real catalog tab.
///
/// # Errors
///
/// Returns [`AppError::NotFound`] when the tab does not exist.
pub async fn require_island_tab(
    db: &DatabaseConnection,
    island_tab_id: i64,
) -> Result<TabModel, AppError> {
    TabEntity::find_by_id(island_tab_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("island tab {island_tab_id} not found")))
}

async fn island_name_taken(
    db: &DatabaseConnection,
    city: &str,
    name: &str,
    except_id: Option<i64>,
) -> Result<bool, AppError> {
    let islands = IslandEntity::find()
        .filter(IslandColumn::City.eq(city))
        .all(db)
        .await?;
    Ok(islands
        .iter()
        .any(|island| except_id != Some(island.id) && island.name.eq_ignore_ascii_case(name)))
}

async fn tab_name_taken(
    db: &DatabaseConnection,
    island_id: i64,
    name: &str,
    except_id: Option<i64>,
) -> Result<bool, AppError> {
    let tabs = TabEntity::find()
        .filter(TabColumn::IslandId.eq(island_id))
        .all(db)
        .await?;
    Ok(tabs
        .iter()
        .any(|tab| except_id != Some(tab.id) && tab.name.eq_ignore_ascii_case(name)))
}

async fn tab_is_referenced(db: &DatabaseConnection, tab_id: i64) -> Result<bool, AppError> {
    Ok(SplitEntity::find()
        .filter(SplitColumn::IslandTabId.eq(tab_id))
        .count(db)
        .await?
        > 0)
}

/// What the Tabs page shows next to each tab: its open splits and who flipped it by hand.
#[derive(Default)]
struct TabExtras {
    open_splits: HashMap<i64, Vec<SplitTabOpenSplit>>,
    usernames: HashMap<i64, String>,
}

async fn load_tab_extras(
    db: &DatabaseConnection,
    tabs: &[TabModel],
) -> Result<TabExtras, AppError> {
    if tabs.is_empty() {
        return Ok(TabExtras::default());
    }
    let tab_ids: Vec<i64> = tabs.iter().map(|tab| tab.id).collect();
    let splits = SplitEntity::find()
        .filter(SplitColumn::IslandTabId.is_in(tab_ids))
        .filter(SplitColumn::Status.is_in(open_statuses()))
        .filter(SplitColumn::ArchivedAt.is_null())
        .order_by_asc(SplitColumn::CreatedAt)
        .all(db)
        .await?;
    let titles = event_titles_by_id(
        db,
        splits.iter().filter_map(|split| split.event_id).collect(),
    )
    .await?;
    let mut open_splits: HashMap<i64, Vec<SplitTabOpenSplit>> = HashMap::new();
    for split in splits {
        let Some(tab_id) = split.island_tab_id else {
            continue;
        };
        open_splits
            .entry(tab_id)
            .or_default()
            .push(SplitTabOpenSplit {
                id: split.id,
                note: split.note,
                event_title: split.event_id.and_then(|id| titles.get(&id).cloned()),
                estimated_market_value: split.estimated_market_value,
            });
    }
    let user_ids: Vec<i64> = tabs
        .iter()
        .filter_map(|tab| tab.status_changed_by)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let usernames = if user_ids.is_empty() {
        HashMap::new()
    } else {
        UserEntity::find()
            .filter(UserColumn::Id.is_in(user_ids))
            .all(db)
            .await?
            .into_iter()
            .map(|user| (user.id, user.username))
            .collect()
    };
    Ok(TabExtras {
        open_splits,
        usernames,
    })
}

fn to_island_view(island: IslandModel, tabs: Vec<TabModel>, extras: &TabExtras) -> SplitIslandView {
    let kind = SplitLocationKind::from_stored(&island.kind);
    let city = stored_city(&island).and_then(|city| SplitIslandCity::from_str(&city).ok());
    let mut tabs = tabs;
    tabs.sort_by(|a, b| {
        a.sort_order
            .cmp(&b.sort_order)
            .then_with(|| a.name.cmp(&b.name))
    });
    SplitIslandView {
        id: island.id,
        name: island.name,
        kind,
        city,
        zone: island.zone,
        source_guild_tenant_id: None,
        source_guild_name: None,
        tabs: tabs
            .into_iter()
            .map(|tab| SplitIslandTabView {
                id: tab.id,
                open_splits: extras.open_splits.get(&tab.id).cloned().unwrap_or_default(),
                status_changed_by_username: tab
                    .status_changed_by
                    .and_then(|id| extras.usernames.get(&id).cloned()),
                status_changed_at: tab.status_changed_at.map(|at| at.to_rfc3339()),
                occupied: tab.occupied,
                name: tab.name,
                sort_order: tab.sort_order,
            })
            .collect(),
    }
}

async fn load_island_view(
    db: &DatabaseConnection,
    island: IslandModel,
) -> Result<SplitIslandView, AppError> {
    let tabs = TabEntity::find()
        .filter(TabColumn::IslandId.eq(island.id))
        .all(db)
        .await?;
    let extras = load_tab_extras(db, &tabs).await?;
    Ok(to_island_view(island, tabs, &extras))
}

/// Result of the best-effort split roster sync that runs when an event stops.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SplitSyncState {
    /// Every split of the event was reconciled with the event roster.
    Synced,
    /// The sync failed and was rolled back; the splits carry `needs_resync`.
    NeedsResync,
}

/// Service for executing business logic operations related to loot splits.
pub struct SplitService {
    tenant_kind: String,
    /// Control handle that lets a rejected write name the origin of a copy.
    origin_scope: Option<OriginScope>,
}

/// Where the service's tenant lives, for decorating `ReadOnlyCopy` errors.
struct OriginScope {
    control: DatabaseConnection,
    tenant_id: String,
}

const SHARED_SPLIT_READ_ONLY: &str = "shared alliance splits are read-only";

impl SplitService {
    /// Creates a guild-tenant service (mutations allowed on owned splits).
    #[must_use]
    pub fn new() -> Self {
        Self::for_tenant("guild")
    }

    /// Bind the service to a tenant kind (`guild` or `alliance`).
    #[must_use]
    pub fn for_tenant(kind: impl Into<String>) -> Self {
        Self {
            tenant_kind: kind.into(),
            origin_scope: None,
        }
    }

    /// Lets a rejected write on a copy carry the origin tenant and split (403 +
    /// `origin`). Without it the verdict is identical but the origin is not resolved.
    #[must_use]
    pub fn with_origin_scope(mut self, control: &DatabaseConnection, tenant_id: &str) -> Self {
        self.origin_scope = Some(OriginScope {
            control: control.clone(),
            tenant_id: tenant_id.to_owned(),
        });
        self
    }

    /// A completed alliance split whose payout batch exists is final: corrections are made with a
    /// separate adjustment split (owner decision, R9 / Q2).
    async fn ensure_amendable(&self, split: &SplitModel) -> Result<(), AppError> {
        if self.tenant_kind != "alliance" || parse_status(split)? != SplitStatus::Completed {
            return Ok(());
        }
        let Some(scope) = &self.origin_scope else {
            return Ok(());
        };
        if distribution_batch_exists(&scope.control, &scope.tenant_id, split.id).await? {
            return Err(AppError::ConflictWithCode {
                code: "completed_alliance_split_immutable",
                message: format!(
                    "split {} was completed and distributed to the member guilds; record a correction as a new split",
                    split.id
                ),
            });
        }
        Ok(())
    }

    /// Copies are read-only (the sync guard); alliance tenants keep their own rule that
    /// shared splits are never edited in place.
    async fn deny_mutation(&self, split: &SplitModel) -> Result<(), AppError> {
        let legacy = self.origin_scope.as_ref().map(|scope| LegacyLinks {
            control: &scope.control,
            tenant_id: &scope.tenant_id,
        });
        assert_split_writable(legacy, split.id, split.origin_read_only).await?;
        if self.tenant_kind == "alliance" {
            return Err(AppError::Forbidden(SHARED_SPLIT_READ_ONLY.to_owned()));
        }
        Ok(())
    }

    /// Reject complete/withdraw-style mutations on a published copy or alliance tenant.
    ///
    /// # Errors
    ///
    /// * [`AppError::NotFound`] if the split does not exist.
    /// * [`AppError::ReadOnlyCopy`] when the split is a published copy.
    /// * [`AppError::Forbidden`] when the tenant is an alliance.
    pub async fn assert_mutable(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
    ) -> Result<(), AppError> {
        let split = SplitEntity::find_by_id(split_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Split {split_id} not found")))?;
        self.deny_mutation(&split).await
    }

    pub async fn to_summary(
        &self,
        db: &DatabaseConnection,
        split: SplitModel,
    ) -> Result<SplitSummary, AppError> {
        self.to_summaries(db, vec![split])
            .await?
            .pop()
            .ok_or_else(|| AppError::Internal("split summary vanished".into()))
    }

    /// Hydrates list-row summaries with a constant number of queries.
    pub async fn to_summaries(
        &self,
        db: &DatabaseConnection,
        splits: Vec<SplitModel>,
    ) -> Result<Vec<SplitSummary>, AppError> {
        if splits.is_empty() {
            return Ok(Vec::new());
        }

        let creator_ids = splits
            .iter()
            .map(|split| split.created_by)
            .collect::<Vec<_>>();
        let names = backend_identity::users::display_name::resolve_by_ids(db, &creator_ids).await?;

        let split_ids = splits.iter().map(|split| split.id).collect::<Vec<_>>();
        let mut participant_counts = HashMap::<i64, u64>::new();
        for split_id in ParticipantEntity::find()
            .filter(ParticipantColumn::SplitId.is_in(split_ids))
            .select_only()
            .column(ParticipantColumn::SplitId)
            .into_tuple::<i64>()
            .all(db)
            .await?
        {
            *participant_counts.entry(split_id).or_insert(0) += 1;
        }

        let event_titles = event_titles_by_id(
            db,
            splits.iter().filter_map(|split| split.event_id).collect(),
        )
        .await?;
        let locations = split_locations_by_tab_id(
            db,
            splits
                .iter()
                .filter_map(|split| split.island_tab_id)
                .collect(),
        )
        .await?;

        splits
            .into_iter()
            .map(|split| {
                let created_by_username = names
                    .get(&split.created_by)
                    .cloned()
                    .unwrap_or_else(|| "Unknown".to_string());
                let participant_count = participant_counts.get(&split.id).copied().unwrap_or(0);
                let event_title = split
                    .event_id
                    .and_then(|event_id| event_titles.get(&event_id).cloned());
                let location = split
                    .island_tab_id
                    .and_then(|tab_id| locations.get(&tab_id).cloned())
                    .unwrap_or_else(|| empty_location(split.island_tab_id));
                assemble_summary(
                    split,
                    created_by_username,
                    participant_count,
                    event_title,
                    location,
                )
            })
            .collect()
    }

    async fn to_detail(
        &self,
        db: &DatabaseConnection,
        split: SplitModel,
    ) -> Result<SplitDetail, AppError> {
        let participants = ParticipantEntity::find()
            .filter(ParticipantColumn::SplitId.eq(split.id))
            .all(db)
            .await?;

        let participant_user_ids: Vec<i64> = participants.iter().map(|p| p.user_id).collect();
        let participant_users = UserEntity::find()
            .filter(UserColumn::Id.is_in(participant_user_ids))
            .all(db)
            .await?;
        let discord_ids: std::collections::HashMap<i64, Option<String>> = participant_users
            .into_iter()
            .map(|u| (u.id, u.discord_id))
            .collect();

        let net_value = split.net_value;
        let is_completed = parse_status(&split)? == SplitStatus::Completed;
        let buff_ids: Vec<i64> = participants.iter().map(|p| p.user_id).collect();
        let buffs = crate::buffs::for_split(db, &split, &buff_ids).await?;
        let base_weights: Vec<(i64, Decimal)> =
            participants.iter().map(|p| (p.user_id, p.weight)).collect();
        // Shares with and without buffs, rounded exactly like the payout. While the split is open
        // the net is not stored yet, so the buff effect uses the net completing it would pay.
        let preview_net = net_value.unwrap_or_else(|| {
            calculate_net_value(
                split.estimated_market_value,
                split.market_tax,
                split.fee,
                split.repair_value,
                split.bags_value,
            )
        });
        let shares: std::collections::HashMap<i64, crate::buffs::BuffedShare> =
            crate::buffs::buffed_shares(preview_net, &base_weights, &buffs)
                .into_iter()
                .map(|share| (share.user_id, share))
                .collect();

        // Once completed, the authoritative share is the net of every ledger row for this split
        // (original credits plus later amendment deltas). Status prefers still-open rows.
        let generated_credits: std::collections::HashMap<i64, (Decimal, TransactionStatus)> =
            if is_completed {
                let transactions = TransactionEntity::find()
                    .filter(TransactionColumn::SplitId.eq(split.id))
                    .filter(TransactionColumn::Type.ne(TYPE_MANUAL))
                    .all(db)
                    .await?;
                let mut credits = std::collections::HashMap::new();
                for transaction in transactions {
                    let status =
                        TransactionStatus::from_str(&transaction.status).map_err(|_| {
                            AppError::Internal(format!(
                                "Unknown transaction status: {}",
                                transaction.status
                            ))
                        })?;
                    credits
                        .entry(transaction.to_user_id)
                        .and_modify(|(amount, existing_status)| {
                            *amount += transaction.amount;
                            *existing_status = merge_credit_status(*existing_status, status);
                        })
                        .or_insert((transaction.amount, status));
                }
                credits
            } else {
                std::collections::HashMap::new()
            };

        let participant_ids: Vec<i64> = participants.iter().map(|p| p.user_id).collect();
        let names =
            backend_identity::users::display_name::resolve_by_ids(db, &participant_ids).await?;

        let mut views = Vec::with_capacity(participants.len());
        for p in participants {
            let username = names
                .get(&p.user_id)
                .cloned()
                .unwrap_or_else(|| "Unknown".to_string());
            let credit = generated_credits.get(&p.user_id);
            let computed = shares.get(&p.user_id).copied();
            let effective_weight = computed.map_or(p.weight, |share| share.effective_weight);
            // Credits are authoritative once paid; a stored net without credits (legacy rows)
            // falls back to the payout formula. Open splits leave the amount to the client.
            let share_amount = credit.map(|(amount, _)| *amount).or_else(|| {
                net_value.and_then(|_| computed.map(|share| share.share))
            });
            // Share minus what the participant would get with no buffs on anyone; on an open
            // split both come from the net completing it would pay.
            let buff_delta = match computed {
                Some(share) if !buffs.is_empty() && preview_net > Decimal::ZERO => {
                    Some(share_amount.unwrap_or(share.share) - share.base_share)
                }
                _ => None,
            };
            views.push(SplitParticipantView {
                user_id: p.user_id,
                discord_id: discord_ids.get(&p.user_id).cloned().flatten(),
                username,
                weight: p.weight,
                effective_weight,
                buffs: crate::buffs::views(&buffs, p.user_id),
                buff_delta,
                share_amount,
                credit_status: credit.map(|(_, status)| *status),
            });
        }

        let bags = load_bag_amounts(db, split.id).await?;
        let summary = self.to_summary(db, split).await?;

        Ok(SplitDetail {
            summary,
            participants: views,
            bags,
        })
    }

    /// What [`Self::create_split`] followed by [`Self::complete_split`] would pay for `req`, now:
    /// the fee and market tax the split would store, the net, and every participant's share with
    /// their live split buffs (Caller's Cut for the caller of the linked event included). It uses
    /// the same fee resolution, buff resolution and share rounding as the payout, so the create
    /// page shows exactly what will be credited. Nothing is written.
    ///
    /// `fees_editable` is echoed back for the client; the caller strips the request's fees first
    /// when it is false.
    ///
    /// # Errors
    ///
    /// * Returns `AppError::Validation` for a non-positive weight, a duplicate user id, negative
    ///   amounts, or a fee or market tax outside 0–100.
    /// * Returns `AppError::NotFound` for an unknown tab or event.
    pub async fn preview_split(
        &self,
        db: &DatabaseConnection,
        req: &CreateSplitRequest,
        fees_editable: bool,
    ) -> Result<super::models::SplitPreview, AppError> {
        validate_event_link(db, req.event_id).await?;
        let tab = match req.island_tab_id {
            Some(tab_id) => Some(require_island_tab(db, tab_id).await?),
            None => None,
        };
        let (fee, market_tax) =
            resolve_new_split_fees(db, req.fee, req.market_tax, tab.as_ref()).await?;
        if req.estimated_market_value < Decimal::ZERO {
            return Err(AppError::Validation(
                "estimated market value must not be negative".to_string(),
            ));
        }
        if req.repair_value < Decimal::ZERO {
            return Err(AppError::Validation(
                "repair value must not be negative".to_string(),
            ));
        }
        let bags = resolve_bag_amounts(&req.bags, req.bags_value)?;
        if req.participants.iter().any(|p| p.weight <= Decimal::ZERO) {
            return Err(AppError::Validation("weight must be positive".to_string()));
        }
        let mut seen = HashSet::with_capacity(req.participants.len());
        if !req.participants.iter().all(|p| seen.insert(p.user_id)) {
            return Err(AppError::Validation(
                "participants must not contain duplicate user ids".to_string(),
            ));
        }

        let net_value = calculate_net_value(
            req.estimated_market_value,
            market_tax,
            fee,
            req.repair_value,
            sum_bags(&bags),
        )
        .max(Decimal::ZERO);
        let requested: Vec<(i64, Decimal)> = req
            .participants
            .iter()
            .map(|p| (p.user_id, p.weight))
            .collect();
        // Creating a split linked to an event syncs its roster to the event's sign-ups (see
        // `sync_participants_from_event`): requested members keep their weight, others are
        // dropped, sign-ups not requested join at the imported weight. Preview the same roster.
        let weights: Vec<(i64, Decimal)> = match req.event_id {
            Some(event_id) => {
                let requested_by_user: HashMap<i64, Decimal> = requested.iter().copied().collect();
                event_participant_ids(db, event_id)
                    .await?
                    .into_iter()
                    .map(|user_id| {
                        let weight = requested_by_user
                            .get(&user_id)
                            .copied()
                            .unwrap_or_else(imported_event_participant_weight);
                        (user_id, weight)
                    })
                    .collect()
            }
            None => requested,
        };
        let user_ids: Vec<i64> = weights.iter().map(|(user_id, _)| *user_id).collect();
        let buffs = crate::buffs::live_for_event(db, req.event_id, &user_ids).await?;
        let weight_by_user: HashMap<i64, Decimal> = weights.iter().copied().collect();
        let participants = crate::buffs::buffed_shares(net_value, &weights, &buffs)
            .into_iter()
            .map(|share| super::models::SplitPreviewParticipant {
                user_id: share.user_id,
                weight: weight_by_user
                    .get(&share.user_id)
                    .copied()
                    .unwrap_or(Decimal::ZERO),
                effective_weight: share.effective_weight,
                buffs: crate::buffs::views(&buffs, share.user_id),
                share_amount: share.share,
                buff_delta: (!buffs.is_empty() && net_value > Decimal::ZERO)
                    .then(|| share.share - share.base_share),
            })
            .collect();
        Ok(super::models::SplitPreview {
            fee,
            market_tax,
            net_value,
            fees_editable,
            participants,
        })
    }

    /// Requests a new split together with its participants. Starts in [`SplitStatus::Pending`],
    /// awaiting an officer to close it via [`Self::complete_split`], [`Self::mark_not_completed`],
    /// or [`Self::mark_lost`].
    ///
    /// # Errors
    ///
    /// * Returns `AppError::Validation` if `participants` is empty, contains a duplicate user id,
    ///   or a non-positive weight.
    /// * Returns `AppError::Database` if the insert fails.
    pub async fn create_split(
        &self,
        db: &DatabaseConnection,
        creator_id: i64,
        req: CreateSplitRequest,
    ) -> Result<SplitDetail, AppError> {
        if self.tenant_kind == "alliance" {
            return Err(AppError::Forbidden(SHARED_SPLIT_READ_ONLY.to_owned()));
        }
        validate_event_link(db, req.event_id).await?;

        // When no participants are provided but an event is linked, the split's roster is
        // seeded from the event's sign-ups. Each imported participant starts with the
        // baseline event weight.
        let mut participants = req.participants;
        if participants.is_empty()
            && let Some(event_id) = req.event_id
        {
            participants = event_participant_ids(db, event_id)
                .await?
                .into_iter()
                .map(|user_id| UpsertParticipantRequest {
                    user_id,
                    weight: imported_event_participant_weight(),
                })
                .collect();
        }

        if participants.is_empty() && req.event_id.is_none() {
            return Err(AppError::Validation(
                "a split must be requested with at least one participant".to_string(),
            ));
        }
        let tab = match req.island_tab_id {
            Some(tab_id) => Some(require_island_tab(db, tab_id).await?),
            None => None,
        };
        let (fee, market_tax) =
            resolve_new_split_fees(db, req.fee, req.market_tax, tab.as_ref()).await?;
        if req.estimated_market_value < Decimal::ZERO {
            return Err(AppError::Validation(
                "estimated market value must not be negative".to_string(),
            ));
        }
        if req.repair_value < Decimal::ZERO {
            return Err(AppError::Validation(
                "repair value must not be negative".to_string(),
            ));
        }
        let bags = resolve_bag_amounts(&req.bags, req.bags_value)?;
        if participants.iter().any(|p| p.weight <= Decimal::ZERO) {
            return Err(AppError::Validation("weight must be positive".to_string()));
        }
        let mut seen = HashSet::with_capacity(participants.len());
        if !participants.iter().all(|p| seen.insert(p.user_id)) {
            return Err(AppError::Validation(
                "participants must not contain duplicate user ids".to_string(),
            ));
        }

        let event_status = if let Some(event_id) = req.event_id {
            Some(
                EventEntity::find_by_id(event_id)
                    .one(db)
                    .await?
                    .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?
                    .status,
            )
        } else {
            None
        };
        let initial_status = event_status
            .as_deref()
            .map_or(SplitStatus::Pending, status_for_event);

        let txn = db.begin().await?;

        let active = SplitActiveModel {
            created_by: Set(creator_id),
            status: Set(initial_status.to_string()),
            estimated_market_value: Set(req.estimated_market_value),
            fee: Set(fee),
            market_tax: Set(market_tax),
            repair_value: Set(req.repair_value),
            bags_value: Set(sum_bags(&bags)),
            net_value: Set(None),
            note: Set(req.note),
            event_id: Set(req.event_id),
            island_tab_id: Set(req.island_tab_id),
            ..Default::default()
        };
        let inserted = active.insert(&txn).await?;
        replace_bags(&txn, inserted.id, &bags).await?;
        if let Some(tab_id) = req.island_tab_id {
            occupy_tab(&txn, tab_id).await?;
        }

        for participant in &participants {
            let active = ParticipantActiveModel {
                split_id: Set(inserted.id),
                user_id: Set(participant.user_id),
                weight: Set(participant.weight),
                ..Default::default()
            };
            active.insert(&txn).await?;
        }

        if let Some(event_id) = req.event_id {
            self.sync_participants_from_event(&txn, inserted.id, event_id)
                .await?;
        }

        txn.commit().await?;

        self.to_detail(db, inserted).await
    }

    async fn load_with_status(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        action: &str,
    ) -> Result<SplitModel, AppError> {
        let split = SplitEntity::find_by_id(split_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Split {split_id} not found")))?;
        self.deny_mutation(&split).await?;
        if split.archived_at.is_some() {
            return Err(AppError::Conflict(format!("split {split_id} is archived")));
        }
        let status = parse_status(&split)?;
        if !allows(action, status) {
            return Err(AppError::Validation(format!(
                "cannot {action} a split that is {status}"
            )));
        }
        Ok(split)
    }

    /// Closes a waiting split (pending or awaiting its event) with a terminal, non-completing
    /// status (`"not_completed"` or `"lost"`) — no Guild Bank transactions are generated.
    async fn close_split(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        status: SplitStatus,
        actor_user_id: i64,
    ) -> Result<SplitDetail, AppError> {
        let (action, audit_action) = if status == SplitStatus::Lost {
            ("lost", "SPLIT_LOST")
        } else {
            ("not_completed", "SPLIT_NOT_COMPLETED")
        };
        self.load_with_status(db, split_id, action).await?;

        let txn = db.begin().await?;

        // Re-check the status as part of the write itself: a concurrent close/complete could have
        // moved the split out of its waiting status between the read above and here. A losing
        // request gets a clean conflict instead of silently overwriting the other outcome.
        let now = chrono::Utc::now().into();
        let flip = SplitEntity::update_many()
            .filter(SplitColumn::Id.eq(split_id))
            .filter(SplitColumn::Status.is_in([
                SplitStatus::Pending.to_string(),
                SplitStatus::AwaitingEvent.to_string(),
            ]))
            .set(SplitActiveModel {
                status: Set(status.to_string()),
                updated_at: Set(now),
                ..Default::default()
            })
            .exec(&txn)
            .await?;

        if flip.rows_affected != 1 {
            return Err(AppError::Conflict(format!(
                "split {split_id} is no longer waiting and cannot be closed"
            )));
        }

        let updated = SplitEntity::find_by_id(split_id)
            .one(&txn)
            .await?
            .ok_or_else(|| AppError::Internal("closed split disappeared".to_string()))?;
        if let Some(tab_id) = updated.island_tab_id {
            release_tab_if_idle(&txn, tab_id).await?;
        }
        let audit = split_audit_in(&txn, audit_action, split_id, actor_user_id, None).await?;

        txn.commit().await?;
        echo_audit_row(db, &audit).await;

        self.to_detail(db, updated).await
    }

    /// Marks a waiting split as not completed (e.g. the distribution didn't happen). Terminal.
    ///
    /// # Errors
    ///
    /// * Returns `AppError::NotFound` if the split does not exist.
    /// * Returns `AppError::Validation` if the split is already closed.
    pub async fn mark_not_completed(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        actor_user_id: i64,
    ) -> Result<SplitDetail, AppError> {
        self.close_split(db, split_id, SplitStatus::NotCompleted, actor_user_id)
            .await
    }

    /// Marks a waiting split as lost — the loot was never recovered. Terminal.
    ///
    /// # Errors
    ///
    /// * Returns `AppError::NotFound` if the split does not exist.
    /// * Returns `AppError::Validation` if the split is already closed.
    pub async fn mark_lost(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        actor_user_id: i64,
    ) -> Result<SplitDetail, AppError> {
        self.close_split(db, split_id, SplitStatus::Lost, actor_user_id)
            .await
    }

    async fn load_editable(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        action: &str,
        allow_completed: bool,
    ) -> Result<SplitModel, AppError> {
        let split = SplitEntity::find_by_id(split_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Split {split_id} not found")))?;
        self.deny_mutation(&split).await?;
        let status = parse_status(&split)?;
        if split.archived_at.is_some() {
            return Err(AppError::Conflict(format!("split {split_id} is archived")));
        }
        let editable = if allow_completed {
            allows("update", status)
        } else {
            allows("complete", status)
        };
        if !editable {
            return Err(AppError::Validation(format!(
                "cannot {action} a split that is not editable"
            )));
        }
        Ok(split)
    }

    /// Updates mutable split values while the split is still editable.
    ///
    /// Linking a **new** event (`event_id` set to a different id than the split already has)
    /// synchronizes the roster with that event's sign-ups. Saving the same event again does
    /// not restore people an officer already removed. Participants already in the split keep
    /// their weights; sign-ups not yet in the split are added with
    /// [`imported_event_participant_weight`].
    ///
    /// # Errors
    ///
    /// * Returns `AppError::Validation` if the split is not pending, or the linked event has
    ///   no participants to import.
    pub async fn update_split(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        req: UpdateSplitRequest,
    ) -> Result<SplitDetail, AppError> {
        let split = self.load_editable(db, split_id, "update", true).await?;
        self.ensure_amendable(&split).await?;
        let previous_event_id = split.event_id;
        let status = parse_status(&split)?;
        let completed = status == SplitStatus::Completed;
        let unlinking = matches!(req.event_id, Some(None)) && status == SplitStatus::AwaitingEvent;
        if completed && req.event_id.is_some() {
            return Err(AppError::Validation(
                "cannot change the linked event on a completed split".to_string(),
            ));
        }
        if let Some(participants) = &req.participants {
            validate_participant_list(participants)?;
        }
        let mut active: SplitActiveModel = split.clone().into();

        active.updated_at = Set(chrono::Utc::now().into());
        if let Some(participants) = &req.participants {
            let stored = stored_roster(db, split_id).await?;
            if roster_differs(&stored, participants) {
                // A hand-edited roster is authoritative: event sync no longer imports sign-ups into it.
                active.roster_locked = Set(true);
            }
        }
        if unlinking {
            // Nothing left to wait for: the split is payable again.
            active.status = Set(SplitStatus::Pending.to_string());
        }

        if let Some(value) = req.estimated_market_value {
            if value < Decimal::ZERO {
                return Err(AppError::Validation(
                    "estimated market value must not be negative".to_string(),
                ));
            }
            active.estimated_market_value = Set(value);
        }
        if let Some(value) = req.repair_value {
            if value < Decimal::ZERO {
                return Err(AppError::Validation(
                    "repair value must not be negative".to_string(),
                ));
            }
            active.repair_value = Set(value);
        }
        let next_bags = if let Some(bags) = req.bags {
            Some(resolve_bag_amounts(&bags, Decimal::ZERO)?)
        } else if let Some(value) = req.bags_value {
            Some(resolve_bag_amounts(&[], value)?)
        } else {
            None
        };
        if let Some(amounts) = &next_bags {
            active.bags_value = Set(sum_bags(amounts));
        }
        if let Some(fee) = req.fee {
            validate_fee(fee)?;
            active.fee = Set(fee);
        }
        if let Some(market_tax) = req.market_tax {
            validate_market_tax(market_tax)?;
            active.market_tax = Set(market_tax);
        }
        if let Some(note) = req.note {
            let trimmed = note.trim().to_string();
            active.note = Set((!trimmed.is_empty()).then_some(trimmed));
        }

        let linked_event_id = req.event_id;
        let newly_linked_event_id = match linked_event_id {
            Some(Some(event_id)) if previous_event_id != Some(event_id) => Some(event_id),
            _ => None,
        };

        if let Some(Some(event_id)) = linked_event_id {
            validate_event_link(db, Some(event_id)).await?;
        }

        let previous_tab_id = split.island_tab_id;
        let moved_tab_id = req
            .island_tab_id
            .filter(|tab_id| previous_tab_id != Some(*tab_id));
        if let Some(tab_id) = moved_tab_id {
            let tab = require_island_tab(db, tab_id).await?;
            active.island_tab_id = Set(Some(tab_id));
            // The fee follows the new location unless this request sets it, and never changes on
            // a completed split, whose payout is already computed from it.
            if req.fee.is_none() && !completed {
                active.fee = Set(fee_for_tab(db, &tab).await?);
            }
        }

        let txn = db.begin().await?;

        if let Some(tab_id) = moved_tab_id
            && !completed
        {
            occupy_tab(&txn, tab_id).await?;
        }

        if let Some(amounts) = &next_bags {
            replace_bags(&txn, split_id, amounts).await?;
        }

        if let Some(participants) = &req.participants {
            replace_split_participants(&txn, split_id, participants).await?;
        }

        if let Some(event_id_opt) = linked_event_id {
            active.event_id = Set(event_id_opt);
        }

        let mut updated = active.update(&txn).await?;

        if let Some(event_id) = newly_linked_event_id {
            self.sync_participants_from_event(&txn, updated.id, event_id)
                .await?;
            let event_status = EventEntity::find_by_id(event_id)
                .one(&txn)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?
                .status;
            let mut linked: SplitActiveModel = updated.into();
            linked.status = Set(status_for_event(&event_status).to_string());
            linked.updated_at = Set(chrono::Utc::now().into());
            updated = linked.update(&txn).await?;
        }

        if moved_tab_id.is_some()
            && let Some(previous) = previous_tab_id
        {
            release_tab_if_idle(&txn, previous).await?;
        }

        if completed {
            reconcile_completed_split_credits(&txn, split_id, split.created_by).await?;
            updated = SplitEntity::find_by_id(split_id)
                .one(&txn)
                .await?
                .ok_or_else(|| AppError::Internal("amended split disappeared".to_string()))?;
        }

        txn.commit().await?;

        if newly_linked_event_id.is_some() {
            // Re-read after the participant sync so the returned detail reflects the new roster.
            return self.get_split(db, updated.id).await;
        }

        self.to_detail(db, updated).await
    }

    /// Synchronizes a split's roster with the participants of a linked event.
    ///
    /// Implemented as a set reconciliation over user ids:
    /// - participants present in the split but absent from the event are deleted;
    /// - participants present in the event but absent from the split are inserted with
    ///   [`imported_event_participant_weight`];
    /// - participants in both keep their existing weight untouched.
    ///
    /// An empty event roster is valid: it clears the linked split roster, which will remain
    /// uncompletable until the event has participants.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Validation` if the linked event has no participants.
    async fn sync_participants_from_event<C>(
        &self,
        db: &C,
        split_id: i64,
        event_id: i64,
    ) -> Result<(), AppError>
    where
        C: ConnectionTrait,
    {
        let split = SplitEntity::find_by_id(split_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Split {split_id} not found")))?;
        // Completed and closed splits are a record of what was paid; a hand-edited roster is the
        // officer's choice; a published copy follows its origin.
        if !parse_status(&split)?.is_waiting()
            || split.roster_locked
            || split.origin_read_only
            || split.archived_at.is_some()
        {
            return Ok(());
        }
        let event_user_ids = event_participant_ids(db, event_id).await?;
        let event_user_set: HashSet<i64> = event_user_ids.into_iter().collect();

        let existing = ParticipantEntity::find()
            .filter(ParticipantColumn::SplitId.eq(split_id))
            .all(db)
            .await?;
        let existing_user_set: HashSet<i64> = existing.iter().map(|p| p.user_id).collect();

        let to_remove: Vec<i64> = existing_user_set
            .difference(&event_user_set)
            .copied()
            .collect();
        if !to_remove.is_empty() {
            ParticipantEntity::delete_many()
                .filter(ParticipantColumn::SplitId.eq(split_id))
                .filter(ParticipantColumn::UserId.is_in(to_remove))
                .exec(db)
                .await?;
        }

        let to_add: Vec<i64> = event_user_set
            .difference(&existing_user_set)
            .copied()
            .collect();
        for user_id in to_add {
            let active = ParticipantActiveModel {
                split_id: Set(split_id),
                user_id: Set(user_id),
                weight: Set(imported_event_participant_weight()),
                ..Default::default()
            };
            active.insert(db).await?;
        }

        Ok(())
    }

    /// Synchronizes every split linked to an event and aligns its waiting state with the event.
    ///
    /// Generic over the connection so the event transition core can run it on its own
    /// transaction. A successful pass clears `needs_resync` on every split it visited.
    pub async fn sync_event_participants<C>(&self, db: &C, event_id: i64) -> Result<(), AppError>
    where
        C: ConnectionTrait,
    {
        for split in waiting_writable_splits(db, event_id).await? {
            self.sync_participants_from_event(db, split.id, event_id)
                .await?;
        }
        // Status follows the event for every waiting, writable split, archived ones included, so
        // unarchiving a split later never shows a status the event no longer implies.
        self.recompute_awaiting_for_event(db, event_id).await?;
        // Terminal, archived and published splits are not repaired, so a flag left on them is stale.
        SplitEntity::update_many()
            .filter(SplitColumn::EventId.eq(event_id))
            .filter(SplitColumn::NeedsResync.eq(true))
            .col_expr(SplitColumn::NeedsResync, Expr::value(false))
            .exec(db)
            .await?;
        Ok(())
    }

    /// Moves every waiting split of the event to the status the event now implies: a cancelled
    /// or ended event releases its awaiting splits to `pending`, an uncancelled one re-awaits.
    /// Runs inside the event transition, so the split state follows the event in the same
    /// transaction.
    pub async fn recompute_awaiting_for_event<C>(
        &self,
        db: &C,
        event_id: i64,
    ) -> Result<(), AppError>
    where
        C: ConnectionTrait,
    {
        let event = EventEntity::find_by_id(event_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let desired = status_for_event(&event.status).to_string();
        SplitEntity::update_many()
            .filter(SplitColumn::EventId.eq(event_id))
            .filter(SplitColumn::OriginReadOnly.eq(false))
            .filter(SplitColumn::Status.is_in([
                SplitStatus::Pending.to_string(),
                SplitStatus::AwaitingEvent.to_string(),
            ]))
            .filter(SplitColumn::Status.ne(desired.clone()))
            .col_expr(SplitColumn::Status, Expr::value(desired))
            .col_expr(SplitColumn::UpdatedAt, Expr::value(chrono::Utc::now()))
            .exec(db)
            .await?;
        Ok(())
    }

    /// Runs [`Self::sync_event_participants`] inside a SAVEPOINT of the caller's transaction.
    ///
    /// The event transition core calls this while stopping an event: a failing split sync is
    /// rolled back to the savepoint, logged, and recorded as `needs_resync` on the event's
    /// splits, but never fails (or rolls back) the surrounding transition. On PostgreSQL the
    /// savepoint is what keeps the outer transaction usable after a failed statement.
    ///
    /// # Errors
    ///
    /// Only when the savepoint itself cannot be opened or released, which means the outer
    /// transaction is no longer usable either.
    pub async fn sync_event_participants_isolated(
        &self,
        txn: &DatabaseTransaction,
        event_id: i64,
    ) -> Result<SplitSyncState, AppError> {
        let savepoint = txn.begin().await?;
        match self.sync_event_participants(&savepoint, event_id).await {
            Ok(()) => {
                savepoint.commit().await?;
                Ok(SplitSyncState::Synced)
            }
            Err(error) => {
                savepoint.rollback().await?;
                tracing::warn!(
                    event_id,
                    error = %error,
                    "split roster sync failed; the event transition is kept and the splits are marked needs_resync"
                );
                if let Err(mark_error) = self.mark_needs_resync(txn, event_id).await {
                    tracing::error!(
                        event_id,
                        error = %mark_error,
                        "could not record needs_resync on the splits of the event"
                    );
                }
                Ok(SplitSyncState::NeedsResync)
            }
        }
    }

    /// Whether any split of the event is waiting for a roster resync.
    pub async fn event_has_stale_splits<C>(&self, db: &C, event_id: i64) -> Result<bool, AppError>
    where
        C: ConnectionTrait,
    {
        Ok(SplitEntity::find()
            .filter(SplitColumn::EventId.eq(event_id))
            .filter(SplitColumn::NeedsResync.eq(true))
            .one(db)
            .await?
            .is_some())
    }

    /// Flags the waiting, writable splits of the event as stale after a failed repair pass.
    /// Terminal and published splits are never repaired, so they are never flagged.
    async fn mark_needs_resync<C>(&self, db: &C, event_id: i64) -> Result<(), AppError>
    where
        C: ConnectionTrait,
    {
        let ids: Vec<i64> = waiting_writable_splits(db, event_id)
            .await?
            .into_iter()
            .map(|split| split.id)
            .collect();
        if ids.is_empty() {
            return Ok(());
        }
        SplitEntity::update_many()
            .filter(SplitColumn::Id.is_in(ids))
            .col_expr(SplitColumn::NeedsResync, Expr::value(true))
            .exec(db)
            .await?;
        Ok(())
    }

    /// Archives a split so it disappears from default lists without deleting the row.
    ///
    /// `DELETE /api/splits/{id}` calls this so existing clients keep working. Unlike the
    /// previous hard-delete, this is allowed in any status: completed credits stay in the
    /// Guild Bank, the split just stops showing up.
    ///
    /// # Errors
    ///
    /// * Returns `AppError::NotFound` if the split does not exist.
    pub async fn delete_split(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        actor_user_id: i64,
    ) -> Result<(), AppError> {
        self.archive_split(db, split_id, actor_user_id).await?;
        Ok(())
    }

    /// Archives one split. Idempotent if already archived.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::NotFound`] when the split does not exist.
    pub async fn archive_split(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        actor_user_id: i64,
    ) -> Result<SplitDetail, AppError> {
        self.set_archived(db, split_id, actor_user_id, true).await
    }

    /// Restores an archived split to the active list.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::NotFound`] when the split does not exist.
    pub async fn unarchive_split(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        actor_user_id: i64,
    ) -> Result<SplitDetail, AppError> {
        self.set_archived(db, split_id, actor_user_id, false).await
    }

    /// Sets or clears `archived_at` and records the audit row in the same transaction.
    async fn set_archived(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        actor_user_id: i64,
        archived: bool,
    ) -> Result<SplitDetail, AppError> {
        let split = SplitEntity::find_by_id(split_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Split {split_id} not found")))?;
        self.deny_mutation(&split).await?;
        let now: chrono::DateTime<chrono::FixedOffset> = chrono::Utc::now().into();
        let txn = db.begin().await?;
        let tab_id = split.island_tab_id;
        let open = matches!(
            parse_status(&split)?,
            SplitStatus::Pending | SplitStatus::AwaitingEvent
        );
        let mut active: SplitActiveModel = split.into();
        active.archived_at = Set(archived.then_some(now));
        active.updated_at = Set(now);
        active.update(&txn).await?;
        if let Some(tab_id) = tab_id {
            if archived {
                release_tab_if_idle(&txn, tab_id).await?;
            } else if open {
                occupy_tab(&txn, tab_id).await?;
            }
        }
        let audit_action = if archived {
            "SPLIT_ARCHIVED"
        } else {
            "SPLIT_UNARCHIVED"
        };
        let audit = split_audit_in(&txn, audit_action, split_id, actor_user_id, None).await?;
        txn.commit().await?;
        echo_audit_row(db, &audit).await;
        self.get_split(db, split_id).await
    }

    /// Guild-wide KPI totals for the splits list page.
    ///
    /// Aggregates every split, not the current list page, so the cards stay
    /// honest when the table is filtered or paginated.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` if a query fails.
    pub async fn kpi_summary(&self, db: &DatabaseConnection) -> Result<SplitKpiSummary, AppError> {
        let splits = SplitEntity::find()
            .filter(SplitColumn::ArchivedAt.is_null())
            .all(db)
            .await?;
        let mut pending_count = 0_u64;
        let mut completed_count = 0_u64;
        let mut total_net_distributed = Decimal::ZERO;
        let mut total_estimated_volume = Decimal::ZERO;
        for split in &splits {
            total_estimated_volume += split.estimated_market_value;
            match parse_status(split)? {
                SplitStatus::Pending | SplitStatus::AwaitingEvent => pending_count += 1,
                SplitStatus::Completed => {
                    completed_count += 1;
                    total_net_distributed += split.net_value.unwrap_or(calculate_net_value(
                        split.estimated_market_value,
                        split.market_tax,
                        split.fee,
                        split.repair_value,
                        split.bags_value,
                    ));
                }
                SplitStatus::NotCompleted | SplitStatus::Lost => {}
            }
        }
        let total_participants = ParticipantEntity::find()
            .select_only()
            .column(ParticipantColumn::UserId)
            .distinct()
            .into_tuple::<i64>()
            .all(db)
            .await?
            .len() as u64;
        let (default_split_fee, default_market_tax) = guild_split_defaults(db).await?;
        let (city_split_fee, hideout_split_fee) = guild_location_fees(db).await?;
        Ok(SplitKpiSummary {
            pending_count,
            completed_count,
            total_net_distributed,
            total_estimated_volume,
            total_participants,
            default_split_fee,
            default_market_tax,
            city_split_fee,
            hideout_split_fee,
        })
    }

    /// Fetches a split's full detail by id.
    ///
    /// # Errors
    ///
    /// Returns `AppError::NotFound` if the split does not exist.
    pub async fn get_split(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
    ) -> Result<SplitDetail, AppError> {
        let split = SplitEntity::find_by_id(split_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Split {split_id} not found")))?;
        self.to_detail(db, split).await
    }

    /// Lists paginated and filtered splits from the database.
    ///
    /// Defaults to `created_at desc`. Use [`Self::list_splits_sorted`] to pick
    /// a column.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` if the query fails.
    pub async fn list_splits(
        &self,
        db: &DatabaseConnection,
        pagination: &PaginationParams,
        filters: &SplitFilters,
    ) -> Result<PaginatedData<SplitSummary>, AppError> {
        self.list_splits_sorted(db, pagination, filters, None, None)
            .await
    }

    /// Lists paginated splits with an explicit sort column and direction.
    ///
    /// Allowed `sort` keys: `created_at` (default), `status`, `note`. Unknown
    /// keys are a validation error. `order` is `asc` or `desc` (default desc).
    ///
    /// # Errors
    ///
    /// * [`AppError::Validation`] when `sort` is not in the whitelist.
    /// * [`AppError::Database`] if the query fails.
    pub async fn list_splits_sorted(
        &self,
        db: &DatabaseConnection,
        pagination: &PaginationParams,
        filters: &SplitFilters,
        sort: Option<&str>,
        order: Option<&str>,
    ) -> Result<PaginatedData<SplitSummary>, AppError> {
        let (sort_column, sort_order) = resolve_split_list_sort(sort, order)?;
        let mut query = SplitEntity::find();
        query = if filters.archived.unwrap_or(false) {
            query.filter(SplitColumn::ArchivedAt.is_not_null())
        } else {
            query.filter(SplitColumn::ArchivedAt.is_null())
        };
        if let Some(status) = filters.status {
            query = query.filter(SplitColumn::Status.eq(status.to_string()));
        }
        if let Some(event_id) = filters.event_id {
            query = query.filter(SplitColumn::EventId.eq(event_id));
        }
        if let Some(island_id) = filters.island_id {
            let tab_ids = TabEntity::find()
                .filter(TabColumn::IslandId.eq(island_id))
                .all(db)
                .await?
                .into_iter()
                .map(|tab| tab.id)
                .collect::<Vec<_>>();
            query = query.filter(SplitColumn::IslandTabId.is_in(tab_ids));
        }

        if let Some(search) = filters.search.as_deref().filter(|s| !s.trim().is_empty()) {
            let pattern = format!("%{}%", search.trim());

            let note_cond = sea_orm::sea_query::Expr::expr(sea_orm::sea_query::Func::lower(
                sea_orm::sea_query::Expr::col(SplitColumn::Note),
            ))
            .like(pattern.to_lowercase());

            let user_subquery = sea_orm::sea_query::Query::select()
                .column(UserColumn::Id)
                .from(UserEntity)
                .and_where(
                    sea_orm::sea_query::Expr::expr(sea_orm::sea_query::Func::lower(
                        sea_orm::sea_query::Expr::col(UserColumn::Username),
                    ))
                    .like(pattern.to_lowercase()),
                )
                .to_owned();

            let creator_cond = SplitColumn::CreatedBy.in_subquery(user_subquery);

            query = query.filter(sea_orm::Condition::any().add(note_cond).add(creator_cond));
        }

        if let Some(date_from) = &filters.date_from
            && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(date_from)
        {
            query = query.filter(SplitColumn::CreatedAt.gte(dt));
        }

        if let Some(date_to) = &filters.date_to
            && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(date_to)
        {
            query = query.filter(SplitColumn::CreatedAt.lte(dt));
        }

        let query = match sort_order {
            SortOrder::Asc => query
                .order_by_asc(sort_column)
                .order_by_asc(SplitColumn::Id),
            SortOrder::Desc => query
                .order_by_desc(sort_column)
                .order_by_desc(SplitColumn::Id),
        };

        let limit = pagination.limit();
        let page = pagination.offset_page();

        let paginator = query.paginate(db, limit);
        let total_items = paginator.num_items().await?;
        let total_pages = paginator.num_pages().await?;
        let models = paginator.fetch_page(page).await?;

        let items = self.to_summaries(db, models).await?;

        Ok(PaginatedData::new(
            items,
            total_items,
            total_pages,
            page + 1,
            limit,
        ))
    }

    /// Lists every island in the catalog, tabs nested and ordered.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Database`] if the query fails.
    pub async fn list_islands(
        &self,
        db: &DatabaseConnection,
    ) -> Result<Vec<SplitIslandView>, AppError> {
        let islands = IslandEntity::find()
            .order_by_asc(IslandColumn::City)
            .order_by_asc(IslandColumn::Name)
            .all(db)
            .await?;
        // One tabs read for the whole list instead of one per island.
        let island_ids: Vec<i64> = islands.iter().map(|island| island.id).collect();
        let mut tabs_by_island: HashMap<i64, Vec<TabModel>> = HashMap::new();
        let mut extras = TabExtras::default();
        if !island_ids.is_empty() {
            let tabs = TabEntity::find()
                .filter(TabColumn::IslandId.is_in(island_ids))
                .order_by_asc(TabColumn::Id)
                .all(db)
                .await?;
            extras = load_tab_extras(db, &tabs).await?;
            for tab in tabs {
                tabs_by_island.entry(tab.island_id).or_default().push(tab);
            }
        }
        Ok(islands
            .into_iter()
            .map(|island| {
                let tabs = tabs_by_island.remove(&island.id).unwrap_or_default();
                to_island_view(island, tabs, &extras)
            })
            .collect())
    }

    /// Marks a tab free or occupied by hand and returns its location.
    ///
    /// A free tab can still hold open splits (the loot was sold and the payout is pending): they
    /// stay where they are, and the tab is occupied again only when a split is stored in it.
    ///
    /// # Errors
    ///
    /// `NotFound` if the location or tab is missing; `Forbidden` on an alliance catalog.
    pub async fn set_tab_occupancy(
        &self,
        db: &DatabaseConnection,
        island_id: i64,
        tab_id: i64,
        occupied: bool,
        actor_user_id: i64,
    ) -> Result<SplitIslandView, AppError> {
        self.ensure_island_catalog_mutable()?;
        let island = IslandEntity::find_by_id(island_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island {island_id} not found")))?;
        let tab = TabEntity::find_by_id(tab_id)
            .one(db)
            .await?
            .filter(|tab| tab.island_id == island.id)
            .ok_or_else(|| {
                AppError::NotFound(format!(
                    "island tab {tab_id} not found on island {island_id}"
                ))
            })?;
        if tab.occupied != occupied {
            let mut active: TabActiveModel = tab.into();
            active.occupied = Set(occupied);
            active.status_changed_at = Set(Some(chrono::Utc::now().into()));
            active.status_changed_by = Set(Some(actor_user_id));
            active.update(db).await?;
        }
        load_island_view(db, island).await
    }

    fn ensure_island_catalog_mutable(&self) -> Result<(), AppError> {
        if self.tenant_kind == "alliance" {
            return Err(AppError::Forbidden(
                "alliance island catalogs are synchronized from member guilds".to_owned(),
            ));
        }
        Ok(())
    }

    /// Creates an island together with at least one named tab.
    ///
    /// # Errors
    ///
    /// `Validation` for empty name, unknown city, zero tabs, or duplicate names.
    pub async fn create_island(
        &self,
        db: &DatabaseConnection,
        req: CreateIslandRequest,
    ) -> Result<SplitIslandView, AppError> {
        self.ensure_island_catalog_mutable()?;
        let name = trim_required_name(&req.name, "name")?;
        let (city, zone) = resolve_location(req.kind, req.city.as_deref(), req.zone.as_deref())?;
        let mut tab_names = Vec::new();
        for raw in &req.tabs {
            let tab_name = trim_required_name(raw, "tab name")?;
            if tab_names
                .iter()
                .any(|existing: &String| existing.eq_ignore_ascii_case(&tab_name))
            {
                return Err(AppError::Validation(format!(
                    "duplicate tab name on island: {tab_name}"
                )));
            }
            tab_names.push(tab_name);
        }
        if tab_names.is_empty() {
            return Err(AppError::Validation(
                "an island must be created with at least one tab".to_string(),
            ));
        }
        if island_name_taken(db, &city, &name, None).await? {
            return Err(AppError::Validation(location_taken_message(&name, &city)));
        }

        let txn = db.begin().await?;
        let island = IslandActiveModel {
            name: Set(name),
            city: Set(city),
            kind: Set(req.kind.as_str().to_owned()),
            zone: Set(zone),
            ..Default::default()
        }
        .insert(&txn)
        .await?;

        for (index, tab_name) in tab_names.into_iter().enumerate() {
            TabActiveModel {
                island_id: Set(island.id),
                name: Set(tab_name),
                sort_order: Set(i32::try_from(index).unwrap_or(i32::MAX)),
                ..Default::default()
            }
            .insert(&txn)
            .await?;
        }
        txn.commit().await?;

        load_island_view(db, island).await
    }

    /// Renames an island or moves it to another city.
    ///
    /// # Errors
    ///
    /// `NotFound` if the island is missing; `Validation` for empty name, unknown city, or clash.
    pub async fn update_island(
        &self,
        db: &DatabaseConnection,
        island_id: i64,
        req: UpdateIslandRequest,
    ) -> Result<SplitIslandView, AppError> {
        self.ensure_island_catalog_mutable()?;
        let island = IslandEntity::find_by_id(island_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island {island_id} not found")))?;

        let mut active: IslandActiveModel = island.clone().into();
        let next_name = if let Some(name) = req.name {
            Some(trim_required_name(&name, "name")?)
        } else {
            None
        };
        let kind = req
            .kind
            .unwrap_or_else(|| SplitLocationKind::from_stored(&island.kind));
        let city_input = req.city.as_deref().or_else(|| {
            (kind == SplitLocationKind::City && !island.city.is_empty())
                .then_some(island.city.as_str())
        });
        let zone_input = req.zone.as_deref().or(island.zone.as_deref());
        let (next_city, next_zone) = resolve_location(kind, city_input, zone_input)?;

        let check_name = next_name.as_deref().unwrap_or(&island.name);
        if island_name_taken(db, &next_city, check_name, Some(island.id)).await? {
            return Err(AppError::Validation(location_taken_message(
                check_name, &next_city,
            )));
        }

        if let Some(name) = next_name {
            active.name = Set(name);
        }
        active.kind = Set(kind.as_str().to_owned());
        active.city = Set(next_city);
        active.zone = Set(next_zone);
        let updated = active.update(db).await?;
        load_island_view(db, updated).await
    }

    /// Deletes an island and its tabs when none of the tabs are referenced by a split.
    ///
    /// # Errors
    ///
    /// `NotFound` if missing; `Validation` if a tab is still used by a split.
    pub async fn delete_island(
        &self,
        db: &DatabaseConnection,
        island_id: i64,
    ) -> Result<(), AppError> {
        self.ensure_island_catalog_mutable()?;
        let island = IslandEntity::find_by_id(island_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island {island_id} not found")))?;
        let tabs = TabEntity::find()
            .filter(TabColumn::IslandId.eq(island.id))
            .all(db)
            .await?;
        for tab in &tabs {
            if tab_is_referenced(db, tab.id).await? {
                return Err(AppError::Validation(
                    "cannot delete an island while a split still uses one of its tabs".to_string(),
                ));
            }
        }
        IslandEntity::delete_by_id(island.id).exec(db).await?;
        Ok(())
    }

    /// Adds a named tab to an existing island.
    ///
    /// # Errors
    ///
    /// `NotFound` if the island is missing; `Validation` for empty or duplicate names.
    pub async fn add_island_tab(
        &self,
        db: &DatabaseConnection,
        island_id: i64,
        req: CreateIslandTabRequest,
    ) -> Result<SplitIslandView, AppError> {
        self.ensure_island_catalog_mutable()?;
        let island = IslandEntity::find_by_id(island_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island {island_id} not found")))?;
        let name = trim_required_name(&req.name, "tab name")?;
        if tab_name_taken(db, island.id, &name, None).await? {
            return Err(AppError::Validation(format!(
                "tab {name} already exists on this island"
            )));
        }
        let sort_order = if let Some(order) = req.sort_order {
            order
        } else {
            let existing = TabEntity::find()
                .filter(TabColumn::IslandId.eq(island.id))
                .all(db)
                .await?;
            existing
                .iter()
                .map(|tab| tab.sort_order)
                .max()
                .unwrap_or(-1)
                .saturating_add(1)
        };
        TabActiveModel {
            island_id: Set(island.id),
            name: Set(name),
            sort_order: Set(sort_order),
            ..Default::default()
        }
        .insert(db)
        .await?;
        load_island_view(db, island).await
    }

    /// Renames or reorders a tab.
    ///
    /// # Errors
    ///
    /// `NotFound` if the island or tab is missing; `Validation` for empty or duplicate names.
    pub async fn update_island_tab(
        &self,
        db: &DatabaseConnection,
        island_id: i64,
        tab_id: i64,
        req: UpdateIslandTabRequest,
    ) -> Result<SplitIslandView, AppError> {
        self.ensure_island_catalog_mutable()?;
        let island = IslandEntity::find_by_id(island_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island {island_id} not found")))?;
        let tab = TabEntity::find_by_id(tab_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island tab {tab_id} not found")))?;
        if tab.island_id != island.id {
            return Err(AppError::NotFound(format!(
                "island tab {tab_id} not found on island {island_id}"
            )));
        }
        let mut active: TabActiveModel = tab.clone().into();
        if let Some(name) = req.name {
            let name = trim_required_name(&name, "tab name")?;
            if tab_name_taken(db, island.id, &name, Some(tab.id)).await? {
                return Err(AppError::Validation(format!(
                    "tab {name} already exists on this island"
                )));
            }
            active.name = Set(name);
        }
        if let Some(sort_order) = req.sort_order {
            active.sort_order = Set(sort_order);
        }
        active.update(db).await?;
        load_island_view(db, island).await
    }

    /// Deletes a tab that is not the island's last tab and is not used by a split.
    ///
    /// # Errors
    ///
    /// `NotFound` if missing; `Validation` if it is the last tab or still referenced.
    pub async fn delete_island_tab(
        &self,
        db: &DatabaseConnection,
        island_id: i64,
        tab_id: i64,
    ) -> Result<SplitIslandView, AppError> {
        self.ensure_island_catalog_mutable()?;
        let island = IslandEntity::find_by_id(island_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island {island_id} not found")))?;
        let tab = TabEntity::find_by_id(tab_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("island tab {tab_id} not found")))?;
        if tab.island_id != island.id {
            return Err(AppError::NotFound(format!(
                "island tab {tab_id} not found on island {island_id}"
            )));
        }
        let tab_count = TabEntity::find()
            .filter(TabColumn::IslandId.eq(island.id))
            .count(db)
            .await?;
        if tab_count <= 1 {
            return Err(AppError::Validation(
                "cannot delete the last tab; delete the island instead".to_string(),
            ));
        }
        if tab_is_referenced(db, tab.id).await? {
            return Err(AppError::Validation(
                "cannot delete a tab while a split still uses it".to_string(),
            ));
        }
        TabEntity::delete_by_id(tab.id).exec(db).await?;
        load_island_view(db, island).await
    }

    /// Adds a new participant to a pending split, or updates their weight if already present.
    ///
    /// # Errors
    ///
    /// * Returns `AppError::NotFound` if the split does not exist.
    /// * Returns `AppError::Validation` if the split is not pending, or the weight is not positive.
    pub async fn add_or_update_participant(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        req: UpsertParticipantRequest,
    ) -> Result<SplitDetail, AppError> {
        let split = self.load_editable(db, split_id, "modify", true).await?;
        self.ensure_amendable(&split).await?;
        let completed = parse_status(&split)? == SplitStatus::Completed;

        if req.weight <= Decimal::ZERO {
            return Err(AppError::Validation("weight must be positive".to_string()));
        }

        let txn = db.begin().await?;
        let existing = ParticipantEntity::find()
            .filter(ParticipantColumn::SplitId.eq(split_id))
            .filter(ParticipantColumn::UserId.eq(req.user_id))
            .one(&txn)
            .await?;

        let changed = if let Some(existing) = existing {
            if existing.weight == req.weight {
                false
            } else {
                let mut active: ParticipantActiveModel = existing.into();
                active.weight = Set(req.weight);
                active.update(&txn).await?;
                true
            }
        } else {
            let active = ParticipantActiveModel {
                split_id: Set(split_id),
                user_id: Set(req.user_id),
                weight: Set(req.weight),
                ..Default::default()
            };
            active.insert(&txn).await?;
            true
        };
        if !changed {
            // Re-saving an unchanged participant is not an edit, so the roster stays unlocked.
            txn.commit().await?;
            return self.get_split(db, split_id).await;
        }

        let mut split_active: SplitActiveModel = split.into();
        split_active.updated_at = Set(chrono::Utc::now().into());
        split_active.roster_locked = Set(true);
        let split = split_active.update(&txn).await?;
        if completed {
            reconcile_completed_split_credits(&txn, split_id, split.created_by).await?;
        }
        txn.commit().await?;
        self.get_split(db, split_id).await
    }

    /// Removes a participant from a pending split.
    ///
    /// # Errors
    ///
    /// * Returns `AppError::NotFound` if the split does not exist.
    /// * Returns `AppError::Validation` if the split is not pending.
    pub async fn remove_participant(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        user_id: i64,
    ) -> Result<SplitDetail, AppError> {
        let split = self.load_editable(db, split_id, "modify", true).await?;
        self.ensure_amendable(&split).await?;
        let completed = parse_status(&split)? == SplitStatus::Completed;
        if completed {
            let remaining = ParticipantEntity::find()
                .filter(ParticipantColumn::SplitId.eq(split_id))
                .count(db)
                .await?;
            if remaining <= 1 {
                return Err(AppError::Validation(
                    "cannot amend a completed split with no participants".to_string(),
                ));
            }
        }

        let txn = db.begin().await?;
        let removed = ParticipantEntity::delete_many()
            .filter(ParticipantColumn::SplitId.eq(split_id))
            .filter(ParticipantColumn::UserId.eq(user_id))
            .exec(&txn)
            .await?;
        if removed.rows_affected == 0 {
            // Removing someone who is not on the roster changes nothing and does not lock it.
            txn.commit().await?;
            return self.get_split(db, split_id).await;
        }

        let mut split_active: SplitActiveModel = split.into();
        split_active.updated_at = Set(chrono::Utc::now().into());
        split_active.roster_locked = Set(true);
        let split = split_active.update(&txn).await?;
        if completed {
            reconcile_completed_split_credits(&txn, split_id, split.created_by).await?;
        }
        txn.commit().await?;
        self.get_split(db, split_id).await
    }

    /// Completes several splits in one action.
    ///
    /// Each split is completed independently and failures are collected rather
    /// than aborting: settling a night's splits should not lose the ones that
    /// worked because a later one was already paid out or had no participants.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Validation` if no split ids were supplied.
    pub async fn complete_splits_batch(
        &self,
        db: &DatabaseConnection,
        split_ids: &[i64],
        officer_user_id: i64,
    ) -> Result<CompleteSplitsBatchResult, AppError> {
        if split_ids.is_empty() {
            return Err(AppError::Validation(
                "must provide at least one split id".to_string(),
            ));
        }

        let mut completed = Vec::new();
        let mut failed = Vec::new();
        let mut total_distributed = Decimal::ZERO;

        for split_id in split_ids {
            match self.complete_split(db, *split_id, officer_user_id).await {
                Ok(detail) => {
                    total_distributed += detail.summary.net_value.unwrap_or(Decimal::ZERO);
                    completed.push(*split_id);
                }
                Err(err) => failed.push(BatchFailure {
                    split_id: *split_id,
                    reason: err.to_string(),
                }),
            }
        }

        Ok(CompleteSplitsBatchResult {
            completed,
            failed,
            total_distributed,
        })
    }

    /// Completes a pending split: computes the net value and atomically generates one Guild Bank
    /// transaction per participant.
    ///
    /// # Errors
    ///
    /// * Returns `AppError::Validation` if the split is not pending, has no participants, or the
    ///   net value is not positive.
    /// * Returns `AppError::Database` if the transaction fails.
    pub async fn complete_split(
        &self,
        db: &DatabaseConnection,
        split_id: i64,
        officer_user_id: i64,
    ) -> Result<SplitDetail, AppError> {
        let split = self.load_editable(db, split_id, "complete", false).await?;

        if let Some(event_id) = split.event_id {
            let event = EventEntity::find_by_id(event_id)
                .one(db)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
            if !event_releases_split(&event.status) {
                return Err(AppError::Conflict(format!(
                    "split {split_id} is awaiting event {event_id} to finish"
                )));
            }
        }

        let Some(tab_id) = split.island_tab_id else {
            return Err(AppError::Validation(
                "store the split in a tab before completing it".to_string(),
            ));
        };

        let participants = ParticipantEntity::find()
            .filter(ParticipantColumn::SplitId.eq(split_id))
            .all(db)
            .await?;

        if participants.is_empty() {
            return Err(AppError::Validation(
                "cannot complete a split with no participants".to_string(),
            ));
        }

        let net_value = calculate_net_value(
            split.estimated_market_value,
            split.market_tax,
            split.fee,
            split.repair_value,
            split.bags_value,
        );
        if net_value <= Decimal::ZERO {
            return Err(AppError::Validation(
                "split net value must be positive to complete".to_string(),
            ));
        }

        let weights: Vec<(i64, Decimal)> = participants
            .iter()
            .map(|participant| (participant.user_id, participant.weight))
            .collect();
        // Split buffs multiply the weight, so the bonus comes out of the other shares and the
        // net (and the guild fee) never changes.
        let participant_ids: Vec<i64> = participants.iter().map(|p| p.user_id).collect();
        let buffs = crate::buffs::live(db, &split, &participant_ids).await?;
        let shares = participant_shares(
            net_value,
            &crate::buffs::effective_weights(&weights, &buffs),
        );

        let txn = db.begin().await?;

        // Guard the status flip with a conditional update, checked before any payout is
        // generated: a concurrent completion (or close) between the read above and here loses the
        // race here instead of both racers generating a full set of participant transactions.
        let now = chrono::Utc::now().into();
        let flip = SplitEntity::update_many()
            .filter(SplitColumn::Id.eq(split_id))
            .filter(SplitColumn::Status.is_in([
                SplitStatus::Pending.to_string(),
                SplitStatus::AwaitingEvent.to_string(),
            ]))
            .set(SplitActiveModel {
                status: Set(SplitStatus::Completed.to_string()),
                net_value: Set(Some(net_value)),
                finalized_at: Set(Some(now)),
                updated_at: Set(now),
                ..Default::default()
            })
            .exec(&txn)
            .await?;

        if flip.rows_affected != 1 {
            return Err(AppError::Conflict(format!(
                "split {split_id} is no longer pending and cannot be completed"
            )));
        }
        crate::buffs::snapshot(&txn, split_id, &buffs).await?;
        release_tab_if_idle(&txn, tab_id).await?;

        let mut audit_rows = Vec::with_capacity(shares.len() + 1);
        for (user_id, share) in shares {
            let inserted_tx = TransactionActiveModel {
                from_user_id: Set(None),
                to_user_id: Set(user_id),
                amount: Set(share),
                status: Set(TransactionStatus::Pending.to_string()),
                r#type: Set(TYPE_SPLIT_CREDIT.to_string()),
                split_id: Set(Some(split_id)),
                ..Default::default()
            }
            .insert(&txn)
            .await?;
            audit_rows.push(
                AuditService::record_in(
                    &txn,
                    "TRANSACTION_CREATED",
                    Some("TRANSACTION"),
                    Some(inserted_tx.id),
                    Some(officer_user_id),
                    Some(serde_json::json!({
                        "split_id": split_id,
                        "amount": share,
                        "type": TYPE_SPLIT_CREDIT,
                        "target_user_id": user_id
                    })),
                )
                .await?,
            );
        }
        audit_rows.push(
            split_audit_in(
                &txn,
                "SPLIT_COMPLETED",
                split_id,
                officer_user_id,
                Some(serde_json::json!({
                    "net_value": net_value,
                    "participants": participants.len(),
                })),
            )
            .await?,
        );

        let updated_split = SplitEntity::find_by_id(split_id)
            .one(&txn)
            .await?
            .ok_or_else(|| AppError::Internal("completed split disappeared".to_string()))?;

        txn.commit().await?;
        for row in &audit_rows {
            echo_audit_row(db, row).await;
        }

        let recipients: Vec<i64> = participants
            .iter()
            .map(|participant| participant.user_id)
            .filter(|user_id| *user_id != officer_user_id)
            .collect();
        if !recipients.is_empty() {
            backend_identity::notifications::notify_best_effort(
                db,
                backend_identity::notifications::NotifySpec {
                    kind: backend_identity::notifications::NotificationKind::SplitCredited,
                    user_ids: &recipients,
                    title: "Loot split credited".into(),
                    body: format!(
                        "Your share from split #{split_id} was credited to the guild bank."
                    ),
                    link_path: Some(format!("/splits/{split_id}")),
                    source_type: "split",
                    source_id: split_id,
                    created_by_user_id: Some(officer_user_id),
                },
            )
            .await;
        }

        self.to_detail(db, updated_split).await
    }

    /// Matches a list of raw candidate names (e.g. OCR'd from a screenshot) against known,
    /// already-linked Albion Online players, resolving each match to a `users.id`.
    ///
    /// Matching is case-insensitive against each user's linked Albion Online character name
    /// (`albion_links.albion_player_name`). Only names that resolve all the way to an existing
    /// `users` row are returned — unmatched names, or names linked to a Discord account that
    /// has never logged into this app (so has no `discord_id` on its `users` row), are silently
    /// dropped rather than surfaced as an error. Results are deduplicated by `user_id`.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` if the underlying queries fail.
    pub async fn match_participants(
        &self,
        db: &DatabaseConnection,
        names: &[String],
    ) -> Result<Vec<MatchedParticipant>, AppError> {
        if names.is_empty() {
            return Ok(vec![]);
        }

        let links = AlbionLinkEntity::find().all(db).await?;

        let mut seen = HashSet::new();
        let mut out = Vec::new();

        for name in names {
            let needle = name.trim().to_lowercase();
            if needle.is_empty() {
                continue;
            }

            let Some(link) = links
                .iter()
                .find(|l| l.albion_player_name.to_lowercase() == needle)
            else {
                continue;
            };

            let user = UserEntity::find()
                .filter(UserColumn::DiscordId.eq(&link.discord_id))
                .one(db)
                .await?;

            if let Some(user) = user
                && seen.insert(user.id)
            {
                out.push(MatchedParticipant {
                    user_id: user.id,
                    username: user.username,
                    matched_name: link.albion_player_name.clone(),
                });
            }
        }

        Ok(out)
    }
}

impl Default for SplitService {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_entities::users::ActiveModel as UserActiveModel;

    async fn seed_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    async fn insert_user(db: &DatabaseConnection, username: &str, email: &str) -> i64 {
        let user = UserActiveModel {
            username: Set(username.to_string()),
            email: Set(email.to_string()),
            role: Set("User".to_string()),
            ..Default::default()
        };
        user.insert(db).await.expect("Failed to insert user").id
    }

    #[tokio::test]
    async fn flash_mass_cannot_be_linked_to_a_loot_split() {
        let db = seed_db().await;
        let creator = insert_user(&db, "flash", "flash@example.com").await;
        let flash = backend_entities::events::event::ActiveModel {
            title: Set("Flash mass".to_string()),
            event_kind: Set(backend_entities::events::event::KIND_FLASH.to_string()),
            comp_id: Set(None),
            created_by: Set(creator),
            event_date_utc: Set(chrono::Utc::now().into()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("insert flash event");

        assert!(matches!(
            validate_event_link(&db, Some(flash.id)).await,
            Err(AppError::Conflict(message)) if message.contains("flash masses")
        ));
    }

    async fn insert_user_with_discord_id(
        db: &DatabaseConnection,
        username: &str,
        email: &str,
        discord_id: &str,
    ) -> i64 {
        let user = UserActiveModel {
            username: Set(username.to_string()),
            email: Set(email.to_string()),
            role: Set("User".to_string()),
            discord_id: Set(Some(discord_id.to_string())),
            ..Default::default()
        };
        user.insert(db).await.expect("Failed to insert user").id
    }

    async fn insert_albion_link(
        db: &DatabaseConnection,
        discord_id: &str,
        player_id: &str,
        player_name: &str,
    ) {
        use backend_entities::albion::albion_link::ActiveModel as AlbionLinkActiveModel;

        let link = AlbionLinkActiveModel {
            discord_id: Set(discord_id.to_string()),
            albion_player_id: Set(player_id.to_string()),
            albion_player_name: Set(player_name.to_string()),
            linked_at: Set(chrono::Utc::now().into()),
            ..Default::default()
        };
        link.insert(db).await.expect("Failed to insert albion link");
    }

    fn request(
        market: &str,
        repair: &str,
        bags: &str,
        participants: Vec<UpsertParticipantRequest>,
    ) -> CreateSplitRequest {
        CreateSplitRequest {
            estimated_market_value: market.parse().unwrap(),
            fee: Some(Decimal::ZERO),
            market_tax: Some(Decimal::ZERO),
            repair_value: repair.parse().unwrap(),
            bags_value: bags.parse().unwrap(),
            bags: Vec::new(),
            note: None,
            event_id: None,
            island_tab_id: None,
            participants,
        }
    }

    fn located(mut req: CreateSplitRequest, island_tab_id: i64) -> CreateSplitRequest {
        req.island_tab_id = Some(island_tab_id);
        req
    }

    async fn seed_tab(db: &DatabaseConnection) -> i64 {
        let island = SplitService::new()
            .create_island(
                db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .expect("island");
        island.tabs[0].id
    }

    /// Stores an existing split in a fresh tab so it can be completed.
    async fn store_in_tab(db: &DatabaseConnection, split_id: i64) {
        let tab_id = seed_tab(db).await;
        let mut split: SplitActiveModel = SplitEntity::find_by_id(split_id)
            .one(db)
            .await
            .unwrap()
            .expect("split row")
            .into();
        split.island_tab_id = Set(Some(tab_id));
        split.update(db).await.unwrap();
    }

    async fn roster_locked(db: &DatabaseConnection, split_id: i64) -> bool {
        SplitEntity::find_by_id(split_id)
            .one(db)
            .await
            .unwrap()
            .expect("split row")
            .roster_locked
    }

    #[tokio::test]
    async fn roster_lock_is_set_only_by_a_real_roster_change() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let created = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        let id = created.summary.id;
        assert!(!roster_locked(&db, id).await);

        // Re-saving the same weight, as the frontend does for an unchanged row, is a no-op.
        service
            .add_or_update_participant(
                &db,
                id,
                UpsertParticipantRequest {
                    user_id: alice,
                    weight: Decimal::ONE,
                },
            )
            .await
            .unwrap();
        assert!(!roster_locked(&db, id).await);

        // Removing someone who is not on the roster changes nothing either.
        service.remove_participant(&db, id, bob).await.unwrap();
        assert!(!roster_locked(&db, id).await);

        // A weight change is a real edit and locks the roster.
        service
            .add_or_update_participant(
                &db,
                id,
                UpsertParticipantRequest {
                    user_id: alice,
                    weight: Decimal::TWO,
                },
            )
            .await
            .unwrap();
        assert!(roster_locked(&db, id).await);
    }

    #[tokio::test]
    async fn update_split_with_an_unchanged_roster_does_not_lock_it() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let id = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap()
            .summary
            .id;
        let same_roster = || UpdateSplitRequest {
            estimated_market_value: None,
            fee: None,
            market_tax: None,
            repair_value: None,
            bags_value: None,
            bags: None,
            note: None,
            event_id: None,
            island_tab_id: None,
            participants: Some(vec![UpsertParticipantRequest {
                user_id: alice,
                weight: Decimal::ONE,
            }]),
        };
        service.update_split(&db, id, same_roster()).await.unwrap();
        assert!(!roster_locked(&db, id).await);

        let mut changed = same_roster();
        changed.participants = Some(vec![UpsertParticipantRequest {
            user_id: alice,
            weight: Decimal::from(3),
        }]);
        service.update_split(&db, id, changed).await.unwrap();
        assert!(roster_locked(&db, id).await);
    }

    #[tokio::test]
    async fn archiving_a_split_hides_it_without_removing_the_row() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let created = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        let id = created.summary.id;
        service.archive_split(&db, id, 1).await.unwrap();
        assert!(
            SplitEntity::find_by_id(id)
                .one(&db)
                .await
                .unwrap()
                .expect("row remains")
                .archived_at
                .is_some()
        );
        let active = service
            .list_splits(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &SplitFilters::default(),
            )
            .await
            .unwrap();
        assert!(active.items.iter().all(|item| item.id != id));
        let archived = service
            .list_splits(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &SplitFilters {
                    archived: Some(true),
                    ..SplitFilters::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(archived.items.len(), 1);
        assert_eq!(archived.items[0].id, id);
        service.unarchive_split(&db, id, 1).await.unwrap();
        let restored = service.get_split(&db, id).await.unwrap();
        assert!(restored.summary.archived_at.is_none());
    }

    #[tokio::test]
    async fn test_create_split_requires_at_least_one_participant() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;

        let service = SplitService::new();
        let result = service
            .create_split(&db, admin, request("50.00", "0.00", "0.00", vec![]))
            .await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn create_and_update_split_persists_individual_bags() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let mut req = located(
            request(
                "100.00",
                "0.00",
                "0.00",
                vec![UpsertParticipantRequest {
                    user_id: alice,
                    weight: Decimal::ONE,
                }],
            ),
            tab_id,
        );
        req.bags = vec!["150000".parse().unwrap(), "80000".parse().unwrap()];
        let created = service.create_split(&db, admin, req).await.unwrap();
        assert_eq!(
            created.bags,
            vec!["150000".parse().unwrap(), "80000".parse().unwrap()]
        );
        assert_eq!(created.summary.bags_value, "230000".parse().unwrap());

        let updated = service
            .update_split(
                &db,
                created.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: Some(vec!["50000".parse().unwrap()]),
                    note: None,
                    event_id: None,
                    island_tab_id: None,
                    participants: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(updated.bags, vec!["50000".parse().unwrap()]);
        assert_eq!(updated.summary.bags_value, "50000".parse().unwrap());

        let cleared = service
            .update_split(
                &db,
                created.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: Some(vec![]),
                    note: None,
                    event_id: None,
                    island_tab_id: None,
                    participants: None,
                },
            )
            .await
            .unwrap();
        assert!(cleared.bags.is_empty());
        assert_eq!(cleared.summary.bags_value, Decimal::ZERO);
    }

    #[tokio::test]
    async fn test_create_split_rejects_duplicate_participants() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;

        let service = SplitService::new();
        let result = service
            .create_split(
                &db,
                admin,
                request(
                    "50.00",
                    "0.00",
                    "0.00",
                    vec![
                        UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        },
                        UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::from(2),
                        },
                    ],
                ),
            )
            .await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn test_create_split_starts_pending_with_participants() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;

        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();

        assert_eq!(split.summary.status, SplitStatus::Pending);
        assert_eq!(split.participants.len(), 1);
    }

    #[tokio::test]
    async fn test_create_split_accepts_decimal_weights() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;

        let split = SplitService::new()
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: "12.33".parse().unwrap(),
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();

        assert_eq!(
            split.participants[0].weight,
            "12.33".parse::<Decimal>().unwrap()
        );
    }

    #[tokio::test]
    async fn test_create_split_defaults_fee_and_market_tax_from_guild_settings() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let mut req = request(
            "100.00",
            "0.00",
            "10.00",
            vec![UpsertParticipantRequest {
                user_id: alice,
                weight: Decimal::ONE,
            }],
        );
        req.fee = None;
        req.market_tax = None;

        let split = SplitService::new()
            .create_split(&db, admin, located(req, tab_id))
            .await
            .unwrap();

        // A guild created after the market tax landed starts at 15% fee + 6% tax.
        assert_eq!(split.summary.fee, Decimal::from(15));
        assert_eq!(split.summary.market_tax, Decimal::from(6));
        let completed = SplitService::new()
            .complete_split(&db, split.summary.id, admin)
            .await
            .unwrap();
        // (100 × 0.94 + 10 bags) × 0.85: the bags are not taxed.
        assert_eq!(
            completed.summary.net_value,
            Some("88.40".parse::<Decimal>().unwrap())
        );
    }

    #[test]
    fn net_value_without_market_tax_is_unchanged() {
        let old_formula = |market: Decimal, fee: Decimal, repair: Decimal, bags: Decimal| {
            let before = market - repair + bags;
            (before - before * fee / Decimal::from(100)).round_dp(2)
        };
        let market: Decimal = "1234567.89".parse().unwrap();
        let fee: Decimal = "20".parse().unwrap();
        let repair: Decimal = "1000".parse().unwrap();
        let bags: Decimal = "55555.55".parse().unwrap();
        assert_eq!(
            calculate_net_value(market, Decimal::ZERO, fee, repair, bags),
            old_formula(market, fee, repair, bags)
        );
    }

    #[test]
    fn market_tax_applies_to_the_loot_value_only() {
        let net = calculate_net_value(
            Decimal::from(100_000_000),
            Decimal::from(6),
            Decimal::from(15),
            Decimal::from(5_000_000),
            Decimal::from(10_000_000),
        );
        // (100M × 0.94 − 5M + 10M) × 0.85
        assert_eq!(net, Decimal::from(84_150_000));
    }

    #[tokio::test]
    async fn test_update_split_changes_fee() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let split = SplitService::new()
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();

        let updated = SplitService::new()
            .update_split(
                &db,
                split.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: Some("12.50".parse().unwrap()),
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: None,
                    note: None,
                    event_id: None,
                    island_tab_id: None,
                    participants: None,
                },
            )
            .await
            .unwrap();

        assert_eq!(updated.summary.fee, "12.50".parse().unwrap());
    }

    fn move_to_tab(tab_id: i64) -> UpdateSplitRequest {
        UpdateSplitRequest {
            estimated_market_value: None,
            fee: None,
            market_tax: None,
            repair_value: None,
            bags_value: None,
            bags: None,
            note: None,
            event_id: None,
            island_tab_id: Some(tab_id),
            participants: None,
        }
    }

    async fn tab_occupied(db: &DatabaseConnection, tab_id: i64) -> bool {
        TabEntity::find_by_id(tab_id)
            .one(db)
            .await
            .unwrap()
            .expect("tab row")
            .occupied
    }

    async fn seed_hideout_tab(db: &DatabaseConnection) -> i64 {
        let hideout = SplitService::new()
            .create_island(
                db,
                CreateIslandRequest {
                    name: "Nest".to_string(),
                    kind: SplitLocationKind::Hideout,
                    city: Some("lymhurst".to_string()),
                    zone: Some("  Deepwood Gorge ".to_string()),
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .expect("hideout");
        assert_eq!(hideout.kind, SplitLocationKind::Hideout);
        assert_eq!(hideout.city, None, "a hideout has no city");
        assert_eq!(hideout.zone.as_deref(), Some("Deepwood Gorge"));
        hideout.tabs[0].id
    }

    async fn set_location_fees(db: &DatabaseConnection, city: &str, hideout: &str) {
        db.execute_unprepared(&format!(
            "UPDATE guild_settings SET city_split_fee = {city}, hideout_split_fee = {hideout} \
             WHERE id = 1"
        ))
        .await
        .unwrap();
    }

    fn one_participant(user_id: i64) -> Vec<UpsertParticipantRequest> {
        vec![UpsertParticipantRequest {
            user_id,
            weight: Decimal::ONE,
        }]
    }

    #[tokio::test]
    async fn a_split_without_a_tab_can_be_requested_but_not_completed() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();

        let split = service
            .create_split(
                &db,
                admin,
                request("100.00", "0.00", "0.00", one_participant(alice)),
            )
            .await
            .expect("a tab is optional when requesting");
        assert_eq!(split.summary.island_tab_id, None);

        let refused = service.complete_split(&db, split.summary.id, admin).await;
        assert!(matches!(refused, Err(AppError::Validation(_))));

        service
            .update_split(&db, split.summary.id, move_to_tab(tab_id))
            .await
            .unwrap();
        let completed = service
            .complete_split(&db, split.summary.id, admin)
            .await
            .expect("completes once stored in a tab");
        assert_eq!(completed.summary.status, SplitStatus::Completed);
    }

    #[tokio::test]
    async fn a_tab_is_occupied_while_it_holds_an_open_split() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let other_tab = seed_hideout_tab(&db).await;
        let service = SplitService::new();
        assert!(!tab_occupied(&db, tab_id).await);

        let first = service
            .create_split(
                &db,
                admin,
                located(
                    request("100.00", "0.00", "0.00", one_participant(alice)),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        let second = service
            .create_split(
                &db,
                admin,
                located(
                    request("50.00", "0.00", "0.00", one_participant(alice)),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        assert!(tab_occupied(&db, tab_id).await);

        service
            .complete_split(&db, first.summary.id, admin)
            .await
            .unwrap();
        assert!(
            tab_occupied(&db, tab_id).await,
            "the second split is still there"
        );

        service
            .update_split(&db, second.summary.id, move_to_tab(other_tab))
            .await
            .unwrap();
        assert!(
            !tab_occupied(&db, tab_id).await,
            "its last split moved away"
        );
        assert!(tab_occupied(&db, other_tab).await);

        service
            .mark_lost(&db, second.summary.id, admin)
            .await
            .unwrap();
        assert!(!tab_occupied(&db, other_tab).await);
    }

    #[tokio::test]
    async fn a_tab_can_be_freed_and_occupied_by_hand() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request("100.00", "0.00", "0.00", one_participant(alice)),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        let island_id = split.summary.island_id.expect("located");

        let freed = service
            .set_tab_occupancy(&db, island_id, tab_id, false, admin)
            .await
            .unwrap();
        let tab = &freed.tabs[0];
        assert!(!tab.occupied);
        assert_eq!(tab.status_changed_by_username.as_deref(), Some("admin"));
        assert_eq!(
            tab.open_splits.len(),
            1,
            "freeing keeps the split where it is"
        );

        let occupied = service
            .set_tab_occupancy(&db, island_id, tab_id, true, admin)
            .await
            .unwrap();
        assert!(occupied.tabs[0].occupied);
    }

    #[tokio::test]
    async fn the_fee_follows_the_location_kind_of_the_tab() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let city_tab = seed_tab(&db).await;
        let hideout_tab = seed_hideout_tab(&db).await;
        set_location_fees(&db, "15", "8").await;
        let service = SplitService::new();

        let mut in_hideout = located(
            request("100.00", "0.00", "0.00", one_participant(alice)),
            hideout_tab,
        );
        in_hideout.fee = None;
        let split = service.create_split(&db, admin, in_hideout).await.unwrap();
        assert_eq!(split.summary.fee, Decimal::from(8));
        assert_eq!(split.summary.island_kind, Some(SplitLocationKind::Hideout));

        let moved = service
            .update_split(&db, split.summary.id, move_to_tab(city_tab))
            .await
            .unwrap();
        assert_eq!(moved.summary.fee, Decimal::from(15));

        let mut explicit = move_to_tab(hideout_tab);
        explicit.fee = Some(Decimal::from(20));
        let kept = service
            .update_split(&db, split.summary.id, explicit)
            .await
            .unwrap();
        assert_eq!(kept.summary.fee, Decimal::from(20), "an explicit fee wins");
    }

    #[tokio::test]
    async fn test_complete_split_distributes_exact_net_value_with_rounding() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let carol = insert_user(&db, "carol", "carol@example.com").await;
        let tab_id = seed_tab(&db).await;

        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![alice, bob, carol]
                            .into_iter()
                            .map(|user_id| UpsertParticipantRequest {
                                user_id,
                                weight: Decimal::ONE,
                            })
                            .collect(),
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        assert!(
            split
                .participants
                .iter()
                .all(|participant| participant.credit_status.is_none())
        );

        let completed = service
            .complete_split(&db, split.summary.id, admin)
            .await
            .unwrap();
        assert_eq!(completed.summary.status, SplitStatus::Completed);
        assert!(
            completed.participants.iter().all(|participant| {
                participant.credit_status == Some(TransactionStatus::Pending)
            })
        );

        let total: Decimal = completed
            .participants
            .iter()
            .map(|p| p.share_amount.unwrap())
            .sum();
        assert_eq!(total, "100.00".parse::<Decimal>().unwrap());
    }

    #[tokio::test]
    async fn test_complete_split_twice_fails() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;

        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();

        service
            .complete_split(&db, split.summary.id, admin)
            .await
            .unwrap();
        let second = service.complete_split(&db, split.summary.id, admin).await;
        assert!(second.is_err());
    }

    #[test]
    fn participant_shares_give_remainder_to_the_last_person() {
        let shares = participant_shares(
            "100.00".parse().unwrap(),
            &[(1, Decimal::ONE), (2, Decimal::ONE), (3, Decimal::ONE)],
        );
        assert_eq!(
            shares,
            vec![
                (1, "33.33".parse().unwrap()),
                (2, "33.33".parse().unwrap()),
                (3, "33.34".parse().unwrap()),
            ]
        );
    }

    #[tokio::test]
    async fn amending_a_completed_split_updates_open_credits_in_place() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let carol = insert_user(&db, "carol", "carol@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![alice, bob]
                            .into_iter()
                            .map(|user_id| UpsertParticipantRequest {
                                user_id,
                                weight: Decimal::ONE,
                            })
                            .collect(),
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        service
            .complete_split(&db, split.summary.id, admin)
            .await
            .unwrap();
        let original = TransactionEntity::find()
            .filter(TransactionColumn::SplitId.eq(split.summary.id))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(original.len(), 2);
        let original_ids: HashSet<i64> = original.iter().map(|tx| tx.id).collect();

        let updated = service
            .update_split(
                &db,
                split.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: None,
                    note: None,
                    event_id: None,
                    island_tab_id: None,
                    participants: Some(vec![
                        UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        },
                        UpsertParticipantRequest {
                            user_id: bob,
                            weight: Decimal::ONE,
                        },
                        UpsertParticipantRequest {
                            user_id: carol,
                            weight: Decimal::ONE,
                        },
                    ]),
                },
            )
            .await
            .unwrap();

        let credits = TransactionEntity::find()
            .filter(TransactionColumn::SplitId.eq(split.summary.id))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credits.len(), 3);
        assert!(
            original_ids
                .iter()
                .all(|id| credits.iter().any(|tx| tx.id == *id))
        );

        let mut net: HashMap<i64, Decimal> = HashMap::new();
        for tx in &credits {
            *net.entry(tx.to_user_id).or_insert(Decimal::ZERO) += tx.amount;
        }
        assert_eq!(net.get(&alice).copied().unwrap(), "33.33".parse().unwrap());
        assert_eq!(net.get(&bob).copied().unwrap(), "33.33".parse().unwrap());
        assert_eq!(net.get(&carol).copied().unwrap(), "33.34".parse().unwrap());
        assert_eq!(updated.participants.len(), 3);
    }

    #[tokio::test]
    async fn amending_a_completed_split_does_not_clobber_manual_transactions_linked_to_it() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let participants = |users: &[i64]| -> Vec<UpsertParticipantRequest> {
            users
                .iter()
                .map(|user_id| UpsertParticipantRequest {
                    user_id: *user_id,
                    weight: Decimal::ONE,
                })
                .collect()
        };
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request("100.00", "0.00", "0.00", participants(&[alice, bob])),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        service
            .complete_split(&db, split.summary.id, admin)
            .await
            .unwrap();
        // An administrator records a manual bonus for alice and references the split for context,
        // both as an open row and as an already-paid one.
        let mut manual_ids = Vec::new();
        for status in [TransactionStatus::Pending, TransactionStatus::Withdrawn] {
            let row = TransactionActiveModel {
                to_user_id: Set(alice),
                amount: Set("9.00".parse().unwrap()),
                status: Set(status.to_string()),
                r#type: Set(backend_bank::service::TYPE_MANUAL.to_string()),
                split_id: Set(Some(split.summary.id)),
                ..Default::default()
            }
            .insert(&db)
            .await
            .unwrap();
            manual_ids.push(row.id);
        }

        // Amend: alice's share drops from 50 to 33.33 (a third participant joins).
        let carol = insert_user(&db, "carol", "carol@example.com").await;
        service
            .update_split(
                &db,
                split.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: None,
                    note: None,
                    event_id: None,
                    island_tab_id: None,
                    participants: Some(participants(&[alice, bob, carol])),
                },
            )
            .await
            .unwrap();

        for id in manual_ids {
            let row = TransactionEntity::find_by_id(id)
                .one(&db)
                .await
                .unwrap()
                .expect("manual row must survive the amend");
            assert_eq!(row.amount, "9.00".parse::<Decimal>().unwrap());
            assert_eq!(row.r#type, backend_bank::service::TYPE_MANUAL);
        }
        let credit = TransactionEntity::find()
            .filter(TransactionColumn::SplitId.eq(split.summary.id))
            .filter(TransactionColumn::ToUserId.eq(alice))
            .filter(TransactionColumn::Type.eq(TYPE_SPLIT_CREDIT))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credit.len(), 1);
        assert_eq!(credit[0].amount, "33.33".parse::<Decimal>().unwrap());
    }

    #[tokio::test]
    async fn removing_a_completed_split_participant_removes_unpaid_row_or_posts_clawback_if_withdrawn()
     {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![alice, bob]
                            .into_iter()
                            .map(|user_id| UpsertParticipantRequest {
                                user_id,
                                weight: Decimal::ONE,
                            })
                            .collect(),
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        service
            .complete_split(&db, split.summary.id, admin)
            .await
            .unwrap();

        service
            .remove_participant(&db, split.summary.id, bob)
            .await
            .unwrap();

        let credits = TransactionEntity::find()
            .filter(TransactionColumn::SplitId.eq(split.summary.id))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credits.len(), 1);
        assert_eq!(credits[0].to_user_id, alice);
        assert_eq!(credits[0].amount, "100.00".parse::<Decimal>().unwrap());

        let bank = backend_bank::service::BankService::new();
        let bob_balance = bank.get_balance(&db, bob).await.unwrap();
        assert_eq!(bob_balance.pending_total, Decimal::ZERO);
        let alice_balance = bank.get_balance(&db, alice).await.unwrap();
        assert_eq!(alice_balance.pending_total, "100.00".parse().unwrap());
    }

    #[tokio::test]
    async fn test_mark_not_completed_is_terminal() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;

        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();

        let closed = service
            .mark_not_completed(&db, split.summary.id, 1)
            .await
            .unwrap();
        assert_eq!(closed.summary.status, SplitStatus::NotCompleted);

        let complete_result = service.complete_split(&db, split.summary.id, admin).await;
        assert!(complete_result.is_err());
    }

    #[tokio::test]
    async fn test_mark_lost_is_terminal() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;

        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();

        let closed = service.mark_lost(&db, split.summary.id, 1).await.unwrap();
        assert_eq!(closed.summary.status, SplitStatus::Lost);

        let complete_result = service.complete_split(&db, split.summary.id, admin).await;
        assert!(complete_result.is_err());
    }

    #[tokio::test]
    async fn test_match_participants_matches_linked_case_insensitively() {
        let db = seed_db().await;
        let alice_id = insert_user_with_discord_id(&db, "alice", "alice@example.com", "111").await;
        insert_albion_link(&db, "111", "player-1", "AliceInAlbion").await;

        let service = SplitService::new();
        let matched = service
            .match_participants(
                &db,
                &["aliceinalbion".to_string(), "NoSuchPlayer".to_string()],
            )
            .await
            .unwrap();

        assert_eq!(matched.len(), 1);
        assert_eq!(matched[0].user_id, alice_id);
        assert_eq!(matched[0].matched_name, "AliceInAlbion");
    }

    #[tokio::test]
    async fn test_match_participants_skips_links_with_no_matching_user() {
        let db = seed_db().await;
        insert_albion_link(&db, "222", "player-2", "GhostPlayer").await;

        let service = SplitService::new();
        let matched = service
            .match_participants(&db, &["GhostPlayer".to_string()])
            .await
            .unwrap();

        assert!(matched.is_empty());
    }

    #[tokio::test]
    async fn test_match_participants_dedupes_by_user_id() {
        let db = seed_db().await;
        let bob_id = insert_user_with_discord_id(&db, "bob", "bob@example.com", "333").await;
        insert_albion_link(&db, "333", "player-3", "Bobby").await;

        let service = SplitService::new();
        let matched = service
            .match_participants(&db, &["Bobby".to_string(), "bobby".to_string()])
            .await
            .unwrap();

        assert_eq!(matched.len(), 1);
        assert_eq!(matched[0].user_id, bob_id);
    }

    /// The island list is read on every split screen load; its statement count must not grow
    /// with the number of islands.
    #[tokio::test]
    async fn island_list_query_count_does_not_grow_with_islands() {
        let counted = backend_core::testkit::queries::CountedDb::sqlite_memory().await;
        backend_migration::testkit::apply_tenant_schema(&counted.connection()).await;
        let db = counted.connection();
        let service = SplitService::new();
        let cities = [
            "lymhurst",
            "bridgewatch",
            "martlock",
            "caerleon",
            "thetford",
        ];
        let mut created = 0;
        let mut statements_per_list = Vec::new();
        for target in [2usize, 12] {
            while created < target {
                service
                    .create_island(
                        &db,
                        CreateIslandRequest {
                            name: format!("island {created}"),
                            kind: Default::default(),
                            city: Some(cities[created % cities.len()].to_string()),
                            zone: None,
                            tabs: vec!["Loot".to_string(), "Silver".to_string()],
                        },
                    )
                    .await
                    .unwrap();
                created += 1;
            }
            let before = counted.statements();
            let listed = service.list_islands(&db).await.unwrap();
            statements_per_list.push(counted.statements() - before);
            assert_eq!(listed.len(), target);
            assert!(listed.iter().all(|island| island.tabs.len() == 2));
        }
        assert!(statements_per_list[0] > 0, "the counter must see the reads");
        assert_eq!(
            statements_per_list[0], statements_per_list[1],
            "statements per island list: {statements_per_list:?}"
        );
    }

    #[tokio::test]
    async fn create_island_with_tabs_returns_nested_view() {
        let db = seed_db().await;
        let service = SplitService::new();
        let island = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string(), "Silver".to_string()],
                },
            )
            .await
            .unwrap();

        assert_eq!(island.name, "x");
        assert_eq!(island.city, Some(SplitIslandCity::Lymhurst));
        assert_eq!(island.tabs.len(), 2);
        assert_eq!(island.tabs[0].name, "Loot");
        assert_eq!(island.tabs[1].name, "Silver");

        let listed = service.list_islands(&db).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].tabs.len(), 2);
    }

    #[tokio::test]
    async fn create_island_rejects_unknown_city() {
        let db = seed_db().await;
        let err = SplitService::new()
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("narnia".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn create_island_requires_at_least_one_tab() {
        let db = seed_db().await;
        let err = SplitService::new()
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec![],
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn create_island_rejects_duplicate_name_in_same_city() {
        let db = seed_db().await;
        let service = SplitService::new();
        let req = CreateIslandRequest {
            name: "x".to_string(),
            kind: Default::default(),
            city: Some("lymhurst".to_string()),
            zone: None,
            tabs: vec!["Loot".to_string()],
        };
        service.create_island(&db, req.clone()).await.unwrap();
        let err = service.create_island(&db, req).await.unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn add_tab_rejects_duplicate_name_on_island() {
        let db = seed_db().await;
        let service = SplitService::new();
        let island = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let err = service
            .add_island_tab(
                &db,
                island.id,
                CreateIslandTabRequest {
                    name: "loot".to_string(),
                    sort_order: None,
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn delete_last_tab_is_rejected() {
        let db = seed_db().await;
        let service = SplitService::new();
        let island = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let err = service
            .delete_island_tab(&db, island.id, island.tabs[0].id)
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn create_split_rejects_unknown_tab() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let err = SplitService::new()
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    999,
                ),
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[tokio::test]
    async fn create_split_summary_includes_island_and_tab_labels() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let split = SplitService::new()
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        assert_eq!(split.summary.created_by_id, admin);
        assert_eq!(
            serde_json::to_value(&split.summary).unwrap()["created_by_id"],
            admin
        );
        assert_eq!(split.summary.island_tab_id, Some(tab_id));
        assert_eq!(split.summary.island_name.as_deref(), Some("x"));
        assert_eq!(split.summary.island_city.as_deref(), Some("lymhurst"));
        assert_eq!(split.summary.island_tab_name.as_deref(), Some("Loot"));
    }

    #[tokio::test]
    async fn list_splits_filters_by_island_id() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let service = SplitService::new();
        let first = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "alpha".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let second = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "beta".to_string(),
                    kind: Default::default(),
                    city: Some("bridgewatch".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let participant = vec![UpsertParticipantRequest {
            user_id: alice,
            weight: Decimal::ONE,
        }];
        service
            .create_split(
                &db,
                admin,
                located(
                    request("10.00", "0.00", "0.00", participant.clone()),
                    first.tabs[0].id,
                ),
            )
            .await
            .unwrap();
        service
            .create_split(
                &db,
                admin,
                located(
                    request("20.00", "0.00", "0.00", participant),
                    second.tabs[0].id,
                ),
            )
            .await
            .unwrap();

        let listed = service
            .list_splits(
                &db,
                &PaginationParams {
                    page: None,
                    limit: Some(10),
                },
                &SplitFilters {
                    status: None,
                    event_id: None,
                    island_id: Some(first.id),
                    search: None,
                    date_from: None,
                    date_to: None,
                    archived: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(listed.items.len(), 1);
        assert_eq!(listed.items[0].island_id, Some(first.id));
    }

    #[tokio::test]
    async fn kpi_summary_counts_all_splits_not_the_current_page() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let service = SplitService::new();
        let island = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "kpi".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "10.00",
                        "0.00",
                        "0.00",
                        vec![
                            UpsertParticipantRequest {
                                user_id: alice,
                                weight: Decimal::ONE,
                            },
                            UpsertParticipantRequest {
                                user_id: bob,
                                weight: Decimal::ONE,
                            },
                        ],
                    ),
                    island.tabs[0].id,
                ),
            )
            .await
            .unwrap();
        let completed = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "20.00",
                        "1.00",
                        "2.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    island.tabs[0].id,
                ),
            )
            .await
            .unwrap();
        SplitActiveModel {
            id: Set(completed.summary.id),
            status: Set(SplitStatus::Completed.to_string()),
            net_value: Set(Some("21.00".parse().unwrap())),
            ..Default::default()
        }
        .update(&db)
        .await
        .unwrap();

        let kpi = service.kpi_summary(&db).await.unwrap();
        assert_eq!(kpi.pending_count, 1);
        assert_eq!(kpi.completed_count, 1);
        assert_eq!(kpi.total_participants, 2);
        assert_eq!(kpi.total_net_distributed, "21.00".parse().unwrap());
        assert_eq!(kpi.total_estimated_volume, "30.00".parse().unwrap());
    }

    #[tokio::test]
    async fn legacy_split_without_location_still_lists() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        SplitActiveModel {
            created_by: Set(admin),
            status: Set(SplitStatus::Pending.to_string()),
            estimated_market_value: Set("10".parse().unwrap()),
            repair_value: Set(Decimal::ZERO),
            bags_value: Set(Decimal::ZERO),
            note: Set(Some("legacy".to_string())),
            event_id: Set(None),
            island_tab_id: Set(None),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();

        let listed = SplitService::new()
            .list_splits(
                &db,
                &PaginationParams {
                    page: None,
                    limit: Some(10),
                },
                &SplitFilters {
                    status: None,
                    event_id: None,
                    island_id: None,
                    search: None,
                    date_from: None,
                    date_to: None,
                    archived: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(listed.items.len(), 1);
        assert_eq!(listed.items[0].island_tab_id, None);
    }

    #[test]
    fn list_splits_rejects_unknown_sort_column() {
        let error = resolve_split_list_sort(Some("fame"), None).unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("fame")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[test]
    fn list_splits_default_sort_is_created_at_desc() {
        let (column, order) = resolve_split_list_sort(None, None).unwrap();
        assert!(matches!(column, SplitColumn::CreatedAt));
        assert_eq!(order, SortOrder::Desc);
        let (column, order) = resolve_split_list_sort(Some("NOTE"), Some("asc")).unwrap();
        assert!(matches!(column, SplitColumn::Note));
        assert_eq!(order, SortOrder::Asc);
    }

    #[tokio::test]
    async fn list_splits_sorts_by_note() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let participant = vec![UpsertParticipantRequest {
            user_id: alice,
            weight: Decimal::ONE,
        }];
        let mut zebra = located(
            request("10.00", "0.00", "0.00", participant.clone()),
            tab_id,
        );
        zebra.note = Some("Zebra".to_string());
        service.create_split(&db, admin, zebra).await.unwrap();
        let mut alpha = located(request("20.00", "0.00", "0.00", participant), tab_id);
        alpha.note = Some("Alpha".to_string());
        service.create_split(&db, admin, alpha).await.unwrap();

        let listed = service
            .list_splits_sorted(
                &db,
                &PaginationParams {
                    page: None,
                    limit: Some(10),
                },
                &SplitFilters::default(),
                Some("note"),
                Some("asc"),
            )
            .await
            .unwrap();
        let notes: Vec<_> = listed
            .items
            .iter()
            .map(|split| split.note.as_deref().unwrap_or(""))
            .collect();
        assert_eq!(notes, vec!["Alpha", "Zebra"]);
    }

    #[tokio::test]
    async fn list_splits_sorted_rejects_unknown_column() {
        let db = seed_db().await;
        let error = SplitService::new()
            .list_splits_sorted(
                &db,
                &PaginationParams {
                    page: None,
                    limit: Some(10),
                },
                &SplitFilters::default(),
                Some("fame"),
                None,
            )
            .await
            .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("fame")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn update_pending_split_relocates_tab() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let service = SplitService::new();
        let island = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string(), "Silver".to_string()],
                },
            )
            .await
            .unwrap();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    island.tabs[0].id,
                ),
            )
            .await
            .unwrap();
        let updated = service
            .update_split(
                &db,
                split.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: None,
                    note: None,
                    event_id: None,
                    island_tab_id: Some(island.tabs[1].id),
                    participants: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(updated.summary.island_tab_id, Some(island.tabs[1].id));
        assert_eq!(updated.summary.island_tab_name.as_deref(), Some("Silver"));
    }

    #[tokio::test]
    async fn update_completed_split_allows_relocation_without_new_credits() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let service = SplitService::new();
        let island = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string(), "Silver".to_string()],
                },
            )
            .await
            .unwrap();
        let split = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    island.tabs[0].id,
                ),
            )
            .await
            .unwrap();
        service
            .complete_split(&db, split.summary.id, admin)
            .await
            .unwrap();
        let updated = service
            .update_split(
                &db,
                split.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: None,
                    note: None,
                    event_id: None,
                    island_tab_id: Some(island.tabs[1].id),
                    participants: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(updated.summary.island_tab_id, Some(island.tabs[1].id));
        let credits = TransactionEntity::find()
            .filter(TransactionColumn::SplitId.eq(split.summary.id))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credits.len(), 1);
        assert_eq!(credits[0].amount, "50.00".parse::<Decimal>().unwrap());
    }

    #[tokio::test]
    async fn delete_tab_used_by_split_is_rejected() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let service = SplitService::new();
        let island = service
            .create_island(
                &db,
                CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string(), "Silver".to_string()],
                },
            )
            .await
            .unwrap();
        service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "50.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    island.tabs[0].id,
                ),
            )
            .await
            .unwrap();
        let err = service
            .delete_island_tab(&db, island.id, island.tabs[0].id)
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn updating_a_linked_split_does_not_restore_removed_participants() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let extra = insert_user(&db, "extra", "extra@example.com").await;
        let category = backend_entities::comps::comp_category::ActiveModel {
            name: Set("test".to_string()),
            slug: Set("test".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let comp = backend_entities::comps::comp::ActiveModel {
            name: Set("test comp".to_string()),
            category_id: Set(category.id),
            created_by: Set(creator),
            version: Set(1),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let event = backend_entities::events::event::ActiveModel {
            title: Set("loot event".to_string()),
            comp_id: Set(Some(comp.id)),
            created_by: Set(creator),
            event_date_utc: Set(chrono::Utc::now().into()),
            status: Set("stopped".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        for user_id in [first, extra] {
            backend_entities::events::event_participation::ActiveModel {
                event_id: Set(event.id),
                user_id: Set(user_id),
                ..Default::default()
            }
            .insert(&db)
            .await
            .unwrap();
        }
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let split = service
            .create_split(
                &db,
                creator,
                located(
                    CreateSplitRequest {
                        estimated_market_value: "100".parse().unwrap(),
                        fee: Some(Decimal::ZERO),
                        market_tax: Some(Decimal::ZERO),
                        repair_value: Decimal::ZERO,
                        bags_value: Decimal::ZERO,
                        bags: Vec::new(),
                        note: None,
                        event_id: Some(event.id),
                        island_tab_id: Some(tab_id),
                        participants: vec![],
                    },
                    tab_id,
                ),
            )
            .await
            .unwrap();
        assert_eq!(split.participants.len(), 2);
        assert!(
            split
                .participants
                .iter()
                .all(|participant| participant.weight == Decimal::new(100, 0))
        );
        service
            .remove_participant(&db, split.summary.id, extra)
            .await
            .unwrap();

        let updated = service
            .update_split(
                &db,
                split.summary.id,
                UpdateSplitRequest {
                    estimated_market_value: Some("120".parse().unwrap()),
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: None,
                    note: None,
                    event_id: Some(Some(event.id)),
                    island_tab_id: None,
                    participants: None,
                },
            )
            .await
            .unwrap();
        let remaining: Vec<i64> = updated.participants.iter().map(|p| p.user_id).collect();
        assert_eq!(remaining, vec![first]);
    }

    #[tokio::test]
    async fn linked_split_waits_for_event_and_syncs_late_participants() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let late = insert_user(&db, "late", "late@example.com").await;
        let category = backend_entities::comps::comp_category::ActiveModel {
            name: Set("test".to_string()),
            slug: Set("test".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let comp = backend_entities::comps::comp::ActiveModel {
            name: Set("test comp".to_string()),
            category_id: Set(category.id),
            created_by: Set(creator),
            version: Set(1),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();

        let event = backend_entities::events::event::ActiveModel {
            title: Set("scheduled event".to_string()),
            comp_id: Set(Some(comp.id)),
            created_by: Set(creator),
            event_date_utc: Set(chrono::Utc::now().into()),
            status: Set("scheduled".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        backend_entities::events::event_participation::ActiveModel {
            event_id: Set(event.id),
            user_id: Set(first),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();

        let split = SplitActiveModel {
            created_by: Set(creator),
            status: Set(SplitStatus::AwaitingEvent.to_string()),
            estimated_market_value: Set("100".parse().unwrap()),
            fee: Set(Decimal::ZERO),
            repair_value: Set(Decimal::ZERO),
            bags_value: Set(Decimal::ZERO),
            event_id: Set(Some(event.id)),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        ParticipantActiveModel {
            split_id: Set(split.id),
            user_id: Set(first),
            weight: Set(Decimal::ONE),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();

        backend_entities::events::event_participation::ActiveModel {
            event_id: Set(event.id),
            user_id: Set(late),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let service = SplitService::new();
        service
            .sync_event_participants(&db, event.id)
            .await
            .unwrap();
        let detail = service.get_split(&db, split.id).await.unwrap();
        assert_eq!(detail.summary.status, SplitStatus::AwaitingEvent);
        assert_eq!(detail.participants.len(), 2);

        let error = service
            .complete_split(&db, split.id, creator)
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::Conflict(message) if message.contains("awaiting event")));
    }

    #[tokio::test]
    async fn isolated_event_sync_rolls_back_to_a_savepoint_and_flags_the_split() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let kept = insert_user(&db, "kept", "kept@example.com").await;
        let stale = insert_user(&db, "stale", "stale@example.com").await;
        let late = insert_user(&db, "late", "late@example.com").await;
        let category = backend_entities::comps::comp_category::ActiveModel {
            name: Set("test".to_string()),
            slug: Set("test".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let comp = backend_entities::comps::comp::ActiveModel {
            name: Set("test comp".to_string()),
            category_id: Set(category.id),
            created_by: Set(creator),
            version: Set(1),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let event = backend_entities::events::event::ActiveModel {
            title: Set("stopped event".to_string()),
            comp_id: Set(Some(comp.id)),
            created_by: Set(creator),
            event_date_utc: Set(chrono::Utc::now().into()),
            status: Set("stopped".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        for user_id in [kept, late] {
            backend_entities::events::event_participation::ActiveModel {
                event_id: Set(event.id),
                user_id: Set(user_id),
                ..Default::default()
            }
            .insert(&db)
            .await
            .unwrap();
        }
        let split = SplitActiveModel {
            created_by: Set(creator),
            status: Set(SplitStatus::AwaitingEvent.to_string()),
            estimated_market_value: Set("100".parse().unwrap()),
            fee: Set(Decimal::ZERO),
            repair_value: Set(Decimal::ZERO),
            bags_value: Set(Decimal::ZERO),
            event_id: Set(Some(event.id)),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        for user_id in [kept, stale] {
            ParticipantActiveModel {
                split_id: Set(split.id),
                user_id: Set(user_id),
                weight: Set(Decimal::ONE),
                ..Default::default()
            }
            .insert(&db)
            .await
            .unwrap();
        }
        let roster = |db: DatabaseConnection| async move {
            let mut ids: Vec<i64> = ParticipantEntity::find()
                .filter(ParticipantColumn::SplitId.eq(split.id))
                .all(&db)
                .await
                .unwrap()
                .into_iter()
                .map(|row| row.user_id)
                .collect();
            ids.sort_unstable();
            ids
        };
        let mut before = vec![kept, stale];
        before.sort_unstable();
        let mut after = vec![kept, late];
        after.sort_unstable();

        // Reconciliation deletes `stale` first and fails inserting `late`.
        db.execute_unprepared(
            "CREATE TRIGGER fail_insert BEFORE INSERT ON split_participants \
             BEGIN SELECT RAISE(ABORT, 'injected'); END",
        )
        .await
        .unwrap();
        let service = SplitService::new();
        let txn = db.begin().await.unwrap();
        let state = service
            .sync_event_participants_isolated(&txn, event.id)
            .await
            .unwrap();
        txn.commit().await.unwrap();
        assert_eq!(state, SplitSyncState::NeedsResync);
        assert_eq!(roster(db.clone()).await, before, "partial sync rolled back");
        let flagged = SplitEntity::find_by_id(split.id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert!(flagged.needs_resync);
        assert_eq!(flagged.status, "awaiting_event");
        assert!(service.event_has_stale_splits(&db, event.id).await.unwrap());

        // A later successful pass reconciles, follows the event, and clears the flag.
        db.execute_unprepared("DROP TRIGGER fail_insert")
            .await
            .unwrap();
        let txn = db.begin().await.unwrap();
        let state = service
            .sync_event_participants_isolated(&txn, event.id)
            .await
            .unwrap();
        txn.commit().await.unwrap();
        assert_eq!(state, SplitSyncState::Synced);
        assert_eq!(roster(db.clone()).await, after);
        let fixed = SplitEntity::find_by_id(split.id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert!(!fixed.needs_resync);
        assert_eq!(fixed.status, "pending");
        assert!(!service.event_has_stale_splits(&db, event.id).await.unwrap());
    }

    #[tokio::test]
    async fn completing_linked_split_is_allowed_after_event_stops() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let participant = insert_user(&db, "participant", "participant@example.com").await;
        let category = backend_entities::comps::comp_category::ActiveModel {
            name: Set("test".to_string()),
            slug: Set("test".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let comp = backend_entities::comps::comp::ActiveModel {
            name: Set("test comp".to_string()),
            category_id: Set(category.id),
            created_by: Set(creator),
            version: Set(1),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let event = backend_entities::events::event::ActiveModel {
            title: Set("stopped event".to_string()),
            comp_id: Set(Some(comp.id)),
            created_by: Set(creator),
            event_date_utc: Set(chrono::Utc::now().into()),
            status: Set("stopped".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        let split = SplitActiveModel {
            created_by: Set(creator),
            status: Set(SplitStatus::AwaitingEvent.to_string()),
            estimated_market_value: Set("100".parse().unwrap()),
            fee: Set(Decimal::ZERO),
            repair_value: Set(Decimal::ZERO),
            bags_value: Set(Decimal::ZERO),
            event_id: Set(Some(event.id)),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        ParticipantActiveModel {
            split_id: Set(split.id),
            user_id: Set(participant),
            weight: Set(Decimal::ONE),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        store_in_tab(&db, split.id).await;

        let completed = SplitService::new()
            .complete_split(&db, split.id, creator)
            .await
            .unwrap();
        assert_eq!(completed.summary.status, SplitStatus::Completed);
    }

    async fn mark_origin_read_only(db: &DatabaseConnection, split_id: i64) {
        let split = SplitEntity::find_by_id(split_id)
            .one(db)
            .await
            .unwrap()
            .expect("split");
        let mut active: SplitActiveModel = split.into();
        active.origin_read_only = Set(true);
        active.update(db).await.expect("mark read-only");
    }

    fn bags_update(amounts: Vec<&str>) -> UpdateSplitRequest {
        UpdateSplitRequest {
            estimated_market_value: None,
            fee: None,
            market_tax: None,
            repair_value: None,
            bags_value: None,
            bags: Some(
                amounts
                    .into_iter()
                    .map(|amount| amount.parse().unwrap())
                    .collect(),
            ),
            note: None,
            event_id: None,
            island_tab_id: None,
            participants: None,
        }
    }

    #[tokio::test]
    async fn origin_read_only_split_cannot_be_completed_or_have_bags_edited() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let service = SplitService::new();
        let created = service
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "10.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        mark_origin_read_only(&db, created.summary.id).await;

        let complete_err = service
            .complete_split(&db, created.summary.id, admin)
            .await
            .expect_err("complete forbidden");
        match complete_err {
            AppError::ReadOnlyCopy(origin) => {
                assert_eq!(origin.kind, backend_core::sync_origin::SyncKind::Split);
            }
            other => panic!("expected read-only copy, got {other:?}"),
        }

        let bags_err = service
            .update_split(&db, created.summary.id, bags_update(vec!["50.00"]))
            .await
            .expect_err("bags forbidden");
        assert!(matches!(bags_err, AppError::ReadOnlyCopy(_)));

        // The actor is the split creator (and can be granted global split
        // permissions at the route layer); ownership must not override origin.
        for result in [
            service
                .archive_split(&db, created.summary.id, 1)
                .await
                .map(|_| ()),
            service
                .unarchive_split(&db, created.summary.id, 1)
                .await
                .map(|_| ()),
            service
                .remove_participant(&db, created.summary.id, alice)
                .await
                .map(|_| ()),
            service
                .mark_not_completed(&db, created.summary.id, 1)
                .await
                .map(|_| ()),
            service
                .mark_lost(&db, created.summary.id, 1)
                .await
                .map(|_| ()),
        ] {
            assert!(matches!(result, Err(AppError::ReadOnlyCopy(_))));
        }

        let detail = service.get_split(&db, created.summary.id).await.unwrap();
        assert!(detail.summary.origin_read_only);
        assert_eq!(detail.summary.status, SplitStatus::Pending);
    }

    #[tokio::test]
    async fn alliance_tenant_cannot_mutate_a_split_even_without_the_flag() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tab_id = seed_tab(&db).await;
        let created = SplitService::new()
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "100.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .unwrap();
        let alliance = SplitService::for_tenant("alliance");
        let err = alliance
            .complete_split(&db, created.summary.id, admin)
            .await
            .expect_err("alliance complete");
        match err {
            AppError::Forbidden(msg) => assert!(msg.contains("read-only")),
            other => panic!("expected forbidden, got {other:?}"),
        }
        let create_err = alliance
            .create_split(
                &db,
                admin,
                located(
                    request(
                        "10.00",
                        "0.00",
                        "0.00",
                        vec![UpsertParticipantRequest {
                            user_id: alice,
                            weight: Decimal::ONE,
                        }],
                    ),
                    tab_id,
                ),
            )
            .await
            .expect_err("alliance create");
        match create_err {
            AppError::Forbidden(_) => {}
            other => panic!("expected forbidden, got {other:?}"),
        }
        let readable = alliance.get_split(&db, created.summary.id).await.unwrap();
        assert_eq!(readable.summary.status, SplitStatus::Pending);
    }

    /// A comp and an event in `status` with one signed-up player; returns the event id.
    async fn event_with_signup(
        db: &DatabaseConnection,
        creator: i64,
        tag: &str,
        status: &str,
        player: i64,
    ) -> i64 {
        let category = backend_entities::comps::comp_category::ActiveModel {
            name: Set(format!("category {tag}")),
            slug: Set(format!("category-{tag}")),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        let comp = backend_entities::comps::comp::ActiveModel {
            name: Set(format!("comp {tag}")),
            category_id: Set(category.id),
            created_by: Set(creator),
            version: Set(1),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        let event = backend_entities::events::event::ActiveModel {
            title: Set(format!("event {tag}")),
            comp_id: Set(Some(comp.id)),
            created_by: Set(creator),
            event_date_utc: Set(chrono::Utc::now().into()),
            status: Set(status.to_string()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        signup(db, event.id, player).await;
        event.id
    }

    async fn signup(db: &DatabaseConnection, event_id: i64, user_id: i64) {
        backend_entities::events::event_participation::ActiveModel {
            event_id: Set(event_id),
            user_id: Set(user_id),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
    }

    /// A split linked to `event_id` with the given status and roster (weight one each).
    async fn linked_split(
        db: &DatabaseConnection,
        creator: i64,
        event_id: Option<i64>,
        status: SplitStatus,
        roster: &[i64],
    ) -> i64 {
        let split = SplitActiveModel {
            created_by: Set(creator),
            status: Set(status.to_string()),
            estimated_market_value: Set("100".parse().unwrap()),
            fee: Set(Decimal::ZERO),
            repair_value: Set(Decimal::ZERO),
            bags_value: Set(Decimal::ZERO),
            event_id: Set(event_id),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        for user_id in roster {
            ParticipantActiveModel {
                split_id: Set(split.id),
                user_id: Set(*user_id),
                weight: Set(Decimal::ONE),
                ..Default::default()
            }
            .insert(db)
            .await
            .unwrap();
        }
        split.id
    }

    async fn roster_of(db: &DatabaseConnection, split_id: i64) -> Vec<i64> {
        let mut ids: Vec<i64> = ParticipantEntity::find()
            .filter(ParticipantColumn::SplitId.eq(split_id))
            .all(db)
            .await
            .unwrap()
            .into_iter()
            .map(|participant| participant.user_id)
            .collect();
        ids.sort_unstable();
        ids
    }

    async fn split_row(db: &DatabaseConnection, id: i64) -> SplitModel {
        SplitEntity::find_by_id(id).one(db).await.unwrap().unwrap()
    }

    async fn audit_actions(db: &DatabaseConnection, action: &str) -> Vec<Option<i64>> {
        backend_entities::audit::Entity::find()
            .filter(backend_entities::audit::Column::Action.eq(action))
            .all(db)
            .await
            .unwrap()
            .into_iter()
            .map(|row| row.entity_id)
            .collect()
    }

    #[tokio::test]
    async fn event_sync_leaves_closed_locked_and_published_splits_alone() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let late = insert_user(&db, "late", "late@example.com").await;
        let event = event_with_signup(&db, creator, "roster", "stopped", first).await;
        signup(&db, event, late).await;

        let open = linked_split(&db, creator, Some(event), SplitStatus::Pending, &[first]).await;
        let locked = linked_split(&db, creator, Some(event), SplitStatus::Pending, &[first]).await;
        SplitEntity::update_many()
            .filter(SplitColumn::Id.eq(locked))
            .col_expr(SplitColumn::RosterLocked, Expr::value(true))
            .exec(&db)
            .await
            .unwrap();
        let completed =
            linked_split(&db, creator, Some(event), SplitStatus::Completed, &[first]).await;
        let published = linked_split(
            &db,
            creator,
            Some(event),
            SplitStatus::AwaitingEvent,
            &[first],
        )
        .await;
        SplitEntity::update_many()
            .filter(SplitColumn::Id.eq(published))
            .col_expr(SplitColumn::OriginReadOnly, Expr::value(true))
            .exec(&db)
            .await
            .unwrap();

        SplitService::new()
            .sync_event_participants(&db, event)
            .await
            .unwrap();

        assert_eq!(roster_of(&db, open).await, vec![first, late]);
        assert_eq!(roster_of(&db, locked).await, vec![first]);
        assert_eq!(split_row(&db, locked).await.status, "pending");
        assert_eq!(roster_of(&db, completed).await, vec![first]);
        assert_eq!(split_row(&db, completed).await.status, "completed");
        assert_eq!(roster_of(&db, published).await, vec![first]);
        assert_eq!(split_row(&db, published).await.status, "awaiting_event");
    }

    #[tokio::test]
    async fn failed_repair_flags_only_waiting_writable_splits() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let event = event_with_signup(&db, creator, "flags", "stopped", first).await;
        let open = linked_split(&db, creator, Some(event), SplitStatus::Pending, &[first]).await;
        let completed =
            linked_split(&db, creator, Some(event), SplitStatus::Completed, &[first]).await;
        let published =
            linked_split(&db, creator, Some(event), SplitStatus::Pending, &[first]).await;
        SplitEntity::update_many()
            .filter(SplitColumn::Id.eq(published))
            .col_expr(SplitColumn::OriginReadOnly, Expr::value(true))
            .exec(&db)
            .await
            .unwrap();

        SplitService::new()
            .mark_needs_resync(&db, event)
            .await
            .unwrap();

        assert!(split_row(&db, open).await.needs_resync);
        assert!(!split_row(&db, completed).await.needs_resync);
        assert!(!split_row(&db, published).await.needs_resync);
    }

    #[tokio::test]
    async fn closing_an_awaiting_split_is_allowed_and_audited() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let event = event_with_signup(&db, creator, "close", "scheduled", first).await;
        let split = linked_split(
            &db,
            creator,
            Some(event),
            SplitStatus::AwaitingEvent,
            &[first],
        )
        .await;

        let closed = SplitService::new()
            .mark_not_completed(&db, split, creator)
            .await
            .unwrap();

        assert_eq!(closed.summary.status, SplitStatus::NotCompleted);
        assert_eq!(
            audit_actions(&db, "SPLIT_NOT_COMPLETED").await,
            vec![Some(split)]
        );
    }

    #[tokio::test]
    async fn unlinking_an_awaiting_split_makes_it_payable_again() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let event = event_with_signup(&db, creator, "unlink", "scheduled", first).await;
        let split = linked_split(
            &db,
            creator,
            Some(event),
            SplitStatus::AwaitingEvent,
            &[first],
        )
        .await;

        SplitService::new()
            .update_split(
                &db,
                split,
                UpdateSplitRequest {
                    estimated_market_value: None,
                    fee: None,
                    market_tax: None,
                    repair_value: None,
                    bags_value: None,
                    bags: None,
                    note: None,
                    event_id: Some(None),
                    island_tab_id: None,
                    participants: None,
                },
            )
            .await
            .unwrap();

        let row = split_row(&db, split).await;
        assert_eq!(row.status, "pending");
        assert_eq!(row.event_id, None);
    }

    #[tokio::test]
    async fn split_lifecycle_actions_write_their_audit_rows() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let split = linked_split(&db, creator, None, SplitStatus::Pending, &[first]).await;
        store_in_tab(&db, split).await;
        let service = SplitService::new();

        service.archive_split(&db, split, creator).await.unwrap();
        service.unarchive_split(&db, split, creator).await.unwrap();
        assert_eq!(
            audit_actions(&db, "SPLIT_ARCHIVED").await,
            vec![Some(split)]
        );
        assert_eq!(
            audit_actions(&db, "SPLIT_UNARCHIVED").await,
            vec![Some(split)]
        );

        service.complete_split(&db, split, creator).await.unwrap();
        assert_eq!(
            audit_actions(&db, "SPLIT_COMPLETED").await,
            vec![Some(split)]
        );
        assert_eq!(audit_actions(&db, "TRANSACTION_CREATED").await.len(), 1);
    }

    #[tokio::test]
    async fn completed_alliance_split_with_a_distribution_batch_is_final() {
        let db = seed_db().await;
        let control = seed_db().await;
        control
            .execute_unprepared(
                "CREATE TABLE alliance_split_distribution_batches (\
                    id TEXT PRIMARY KEY, alliance_tenant_id TEXT NOT NULL, split_id BIGINT NOT NULL)",
            )
            .await
            .unwrap();
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let distributed =
            linked_split(&db, creator, None, SplitStatus::Completed, &[creator]).await;
        let plain = linked_split(&db, creator, None, SplitStatus::Completed, &[creator]).await;
        control
            .execute_unprepared(&format!(
                "INSERT INTO alliance_split_distribution_batches (id, alliance_tenant_id, split_id) \
                 VALUES ('batch-1', 'alliance-a', {distributed})"
            ))
            .await
            .unwrap();
        let service =
            SplitService::for_tenant("alliance").with_origin_scope(&control, "alliance-a");

        let err = service
            .ensure_amendable(&split_row(&db, distributed).await)
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            AppError::ConflictWithCode {
                code: "completed_alliance_split_immutable",
                ..
            }
        ));
        service
            .ensure_amendable(&split_row(&db, plain).await)
            .await
            .unwrap();
    }

    #[test]
    fn participant_shares_do_not_depend_on_row_order_and_sum_to_net() {
        let net = Decimal::new(10000, 2);
        let forward = vec![(1, Decimal::ONE), (2, Decimal::ONE), (3, Decimal::ONE)];
        let backward: Vec<_> = forward.iter().rev().copied().collect();

        let shares = participant_shares(net, &forward);

        assert_eq!(shares, participant_shares(net, &backward));
        let total: Decimal = shares.iter().map(|(_, share)| *share).sum();
        assert_eq!(total, net);
        // The rounding remainder lands on the highest user id.
        assert_eq!(
            shares,
            vec![
                (1, Decimal::new(3333, 2)),
                (2, Decimal::new(3333, 2)),
                (3, Decimal::new(3334, 2)),
            ]
        );
    }

    #[test]
    fn participant_shares_are_never_negative_and_sum_to_net() {
        let net = Decimal::new(10, 2);
        let weights = vec![
            (1, Decimal::ONE),
            (2, Decimal::ONE),
            (3, Decimal::new(1, 3)),
        ];

        let shares = participant_shares(net, &weights);

        assert!(shares.iter().all(|(_, share)| *share >= Decimal::ZERO));
        let total: Decimal = shares.iter().map(|(_, share)| *share).sum();
        assert_eq!(total, net);
    }

    #[tokio::test]
    async fn completing_a_split_whose_event_was_cancelled_is_allowed() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let event = event_with_signup(&db, creator, "cancelled", "cancelled", first).await;
        let split = linked_split(&db, creator, Some(event), SplitStatus::Pending, &[first]).await;
        store_in_tab(&db, split).await;

        let completed = SplitService::new()
            .complete_split(&db, split, creator)
            .await
            .unwrap();

        assert_eq!(completed.summary.status, SplitStatus::Completed);
    }

    #[tokio::test]
    async fn archived_splits_are_not_re_synced_but_follow_their_event_status() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let late = insert_user(&db, "late", "late@example.com").await;
        let event = event_with_signup(&db, creator, "archived", "stopped", first).await;
        signup(&db, event, late).await;
        let archived = linked_split(
            &db,
            creator,
            Some(event),
            SplitStatus::AwaitingEvent,
            &[first],
        )
        .await;
        SplitEntity::update_many()
            .filter(SplitColumn::Id.eq(archived))
            .col_expr(SplitColumn::ArchivedAt, Expr::value(chrono::Utc::now()))
            .exec(&db)
            .await
            .unwrap();

        SplitService::new()
            .sync_event_participants(&db, event)
            .await
            .unwrap();

        assert_eq!(roster_of(&db, archived).await, vec![first]);
        assert_eq!(split_row(&db, archived).await.status, "pending");
    }

    #[tokio::test]
    async fn failed_repair_never_flags_an_archived_split() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let first = insert_user(&db, "first", "first@example.com").await;
        let event = event_with_signup(&db, creator, "archived-flag", "stopped", first).await;
        let archived =
            linked_split(&db, creator, Some(event), SplitStatus::Pending, &[first]).await;
        SplitEntity::update_many()
            .filter(SplitColumn::Id.eq(archived))
            .col_expr(SplitColumn::ArchivedAt, Expr::value(chrono::Utc::now()))
            .exec(&db)
            .await
            .unwrap();

        SplitService::new()
            .mark_needs_resync(&db, event)
            .await
            .unwrap();

        assert!(!split_row(&db, archived).await.needs_resync);
    }

    /// Caller's Cut at +1%: the preview the create page shows, the open split's detail and the
    /// credits written on completion all agree to the cent, and the total stays the net.
    #[tokio::test]
    async fn callers_cut_of_one_percent_is_paid_as_previewed() {
        let db = seed_db().await;
        db.execute_unprepared(
            "UPDATE buff_definitions SET value_percent = 1 WHERE key = 'callers_cut'",
        )
        .await
        .unwrap();
        let caller = insert_user(&db, "caller", "caller@example.com").await;
        let mut others = Vec::new();
        for index in 0..4 {
            others.push(
                insert_user(
                    &db,
                    &format!("member{index}"),
                    &format!("member{index}@example.com"),
                )
                .await,
            );
        }
        let event = event_with_signup(&db, caller, "cut", "stopped", others[0]).await;
        // A split linked to an event takes the event's sign-ups as its roster.
        signup(&db, event, caller).await;
        for other in &others[1..] {
            signup(&db, event, *other).await;
        }
        let tab_id = seed_tab(&db).await;
        let roster: Vec<UpsertParticipantRequest> = std::iter::once(caller)
            .chain(others.iter().copied())
            .map(|user_id| UpsertParticipantRequest {
                user_id,
                weight: Decimal::from(100),
            })
            .collect();
        let mut req = located(request("1000000.00", "0.00", "0.00", roster), tab_id);
        req.event_id = Some(event);
        let service = SplitService::new();

        let preview = service.preview_split(&db, &req, true).await.unwrap();
        assert_eq!(preview.net_value, Decimal::from(1_000_000));
        let previewed: HashMap<i64, Decimal> = preview
            .participants
            .iter()
            .map(|p| (p.user_id, p.share_amount))
            .collect();
        let caller_row = preview
            .participants
            .iter()
            .find(|p| p.user_id == caller)
            .expect("caller in preview");
        assert_eq!(caller_row.effective_weight, Decimal::from(101));
        assert_eq!(caller_row.buffs.len(), 1);
        assert_eq!(caller_row.buffs[0].percent, Decimal::ONE);
        assert_eq!(
            caller_row.share_amount,
            "201596.81".parse::<Decimal>().unwrap()
        );
        assert!(caller_row.buff_delta.expect("buff delta") > Decimal::ZERO);
        assert_eq!(
            previewed.values().copied().sum::<Decimal>(),
            preview.net_value
        );

        let created = service.create_split(&db, caller, req).await.unwrap();
        let open = service.get_split(&db, created.summary.id).await.unwrap();
        assert_eq!(
            open.participants.iter().map(|p| p.user_id).collect::<Vec<_>>(),
            preview.participants.iter().map(|p| p.user_id).collect::<Vec<_>>(),
            "the open split keeps the previewed roster"
        );
        for participant in &open.participants {
            let expected = preview
                .participants
                .iter()
                .find(|p| p.user_id == participant.user_id)
                .expect("participant previewed");
            assert_eq!(participant.effective_weight, expected.effective_weight);
            assert_eq!(participant.buff_delta, expected.buff_delta);
        }

        service
            .complete_split(&db, created.summary.id, caller)
            .await
            .unwrap();
        let credits = TransactionEntity::find()
            .filter(TransactionColumn::SplitId.eq(created.summary.id))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credits.len(), 5);
        for credit in &credits {
            assert_eq!(
                Some(&credit.amount),
                previewed.get(&credit.to_user_id),
                "credit for user {} differs from the preview",
                credit.to_user_id
            );
        }
        let paid: Decimal = credits.iter().map(|credit| credit.amount).sum();
        assert_eq!(paid, Decimal::from(1_000_000), "no silver lost to rounding");

        let detail = service.get_split(&db, created.summary.id).await.unwrap();
        let frozen = detail
            .participants
            .iter()
            .find(|p| p.user_id == caller)
            .expect("caller in detail");
        assert_eq!(frozen.effective_weight, Decimal::from(101));
        assert_eq!(frozen.share_amount, Some(caller_row.share_amount));
        assert_eq!(frozen.buff_delta, caller_row.buff_delta);
    }

    /// A build whose main weapon is the catalog item `identifier` (for example
    /// `T8_2H_POLEHAMMER`, weapon key `weapon:2H_POLEHAMMER`).
    async fn build_with_weapon(db: &DatabaseConnection, creator: i64, identifier: &str) -> i64 {
        let category = backend_entities::comps::build_category::ActiveModel {
            name: Set(format!("builds {identifier}")),
            slug: Set(format!("builds-{}", identifier.to_lowercase())),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        let build = backend_entities::comps::build::ActiveModel {
            name: Set(identifier.to_string()),
            role: Set("dps".to_string()),
            category_id: Set(category.id),
            created_by: Set(creator),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        backend_entities::comps::build_item::ActiveModel {
            build_id: Set(build.id),
            loadout: Set("main".to_string()),
            slot: Set("weapon".to_string()),
            openalbion_item_type: Set("weapon".to_string()),
            openalbion_item_id: Set(0),
            openalbion_item_name: Set(identifier.to_string()),
            openalbion_item_icon: Set(Some(format!(
                "https://render.albiononline.com/v1/item/{identifier}.png?quality=1&size=64"
            ))),
            openalbion_item_tier: Set(Some("8".to_string())),
            openalbion_item_quality: Set(4),
            openalbion_item_enchantment: Set(0),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        build.id
    }

    async fn signup_with_build(db: &DatabaseConnection, event_id: i64, user_id: i64, build: i64) {
        backend_entities::events::event_participation::ActiveModel {
            event_id: Set(event_id),
            user_id: Set(user_id),
            primary_build_id: Set(Some(build)),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
    }

    async fn seat(db: &DatabaseConnection, event_id: i64, user_id: i64, build: i64, officer: i64) {
        let key = backend_combat::seats::EventSeatKey {
            party_id: 1,
            build_id: build,
            ordinal: 1,
        };
        backend_entities::events::event_roster_assignment::ActiveModel {
            event_id: Set(event_id),
            user_id: Set(user_id),
            seat_key: Set(key.render()),
            assigned_by: Set(officer),
            assigned_at: Set(chrono::Utc::now().into()),
            updated_at: Set(chrono::Utc::now().into()),
        }
        .insert(db)
        .await
        .unwrap();
    }

    async fn certify(db: &DatabaseConnection, user_id: i64, weapon_key: &str, locked: bool) {
        backend_identity::users::weapons::ActiveModel {
            user_id: Set(user_id),
            weapon_key: Set(weapon_key.to_string()),
            proficiency: Set(None),
            locked: Set(locked),
            certified: Set(true),
            updated_at: Set(chrono::Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
    }

    /// An event called by a creator who is not on the roster, so Caller's Cut stays out of the
    /// way, with five signed-up members:
    ///
    /// * `seated`: seated on the polehammer build, certified on the polehammer: bonus.
    /// * `primary`: no seat, signed up with the polehammer, certified on it: bonus.
    /// * `seat_wins`: signed up with the polehammer (certified) but seated on the sword: none.
    /// * `locked`: signed up with the polehammer, certified but locked on it: none.
    /// * `other_weapon`: signed up with the polehammer, certified on the sword only: none.
    struct CertifiedFixture {
        creator: i64,
        event: i64,
        seated: i64,
        primary: i64,
        seat_wins: i64,
        locked: i64,
        other_weapon: i64,
    }

    impl CertifiedFixture {
        fn roster(&self) -> Vec<i64> {
            vec![
                self.seated,
                self.primary,
                self.seat_wins,
                self.locked,
                self.other_weapon,
            ]
        }
    }

    async fn certified_fixture(db: &DatabaseConnection) -> CertifiedFixture {
        let creator = insert_user(db, "creator", "creator@example.com").await;
        let mut members = Vec::new();
        for name in ["seated", "primary", "seatwins", "locked", "otherweapon"] {
            members.push(insert_user(db, name, &format!("{name}@example.com")).await);
        }
        let [seated, primary, seat_wins, locked, other_weapon] = members[..] else {
            unreachable!()
        };
        let polehammer = build_with_weapon(db, creator, "T8_2H_POLEHAMMER").await;
        let sword = build_with_weapon(db, creator, "T8_MAIN_SWORD").await;
        let event = event_with_signup(db, creator, "certified", "stopped", seated).await;
        seat(db, event, seated, polehammer, creator).await;
        signup_with_build(db, event, primary, polehammer).await;
        signup_with_build(db, event, seat_wins, polehammer).await;
        seat(db, event, seat_wins, sword, creator).await;
        signup_with_build(db, event, locked, polehammer).await;
        signup_with_build(db, event, other_weapon, polehammer).await;
        for user in [seated, primary, seat_wins] {
            certify(db, user, "weapon:2H_POLEHAMMER", false).await;
        }
        certify(db, locked, "weapon:2H_POLEHAMMER", true).await;
        certify(db, other_weapon, "weapon:MAIN_SWORD", false).await;
        CertifiedFixture {
            creator,
            event,
            seated,
            primary,
            seat_wins,
            locked,
            other_weapon,
        }
    }

    fn buffed_users(buffs: &crate::buffs::ParticipantBuffs) -> Vec<i64> {
        let mut users: Vec<i64> = buffs.keys().copied().collect();
        users.sort_unstable();
        users
    }

    /// Only members who played a weapon they are certified on get the bonus; the played build is
    /// the seat's, else the primary sign-up's. Splits without an event and a switched-off
    /// definition give nothing.
    #[tokio::test]
    async fn certified_weapon_bonus_follows_the_played_build() {
        let db = seed_db().await;
        let fixture = certified_fixture(&db).await;
        let roster = fixture.roster();

        let linked = crate::buffs::live_for_event(&db, Some(fixture.event), &roster)
            .await
            .unwrap();
        let mut expected = vec![fixture.seated, fixture.primary];
        expected.sort_unstable();
        assert_eq!(buffed_users(&linked), expected);
        for user in &expected {
            let view = crate::buffs::views(&linked, *user);
            assert_eq!(view.len(), 1);
            assert_eq!(view[0].name, "Certified Weapon");
            assert_eq!(view[0].percent, Decimal::from(2));
            assert_eq!(view[0].source, "rule");
        }
        for user in [fixture.seat_wins, fixture.locked, fixture.other_weapon] {
            assert!(!linked.contains_key(&user), "user {user} has no bonus");
        }

        let unlinked = crate::buffs::live_for_event(&db, None, &roster)
            .await
            .unwrap();
        assert!(
            unlinked.is_empty(),
            "a split without an event has no rule buffs"
        );

        db.execute_unprepared(
            "UPDATE buff_definitions SET archived_at = CURRENT_TIMESTAMP \
             WHERE key = 'certified_weapon'",
        )
        .await
        .unwrap();
        let archived = crate::buffs::live_for_event(&db, Some(fixture.event), &roster)
            .await
            .unwrap();
        assert!(archived.is_empty(), "an archived definition pays nothing");
    }

    /// The certified bonus is paid like Caller's Cut: preview, open detail and credits agree to
    /// the cent, the others pay it and the net is unchanged; the paid split keeps the chip.
    #[tokio::test]
    async fn certified_weapon_bonus_is_paid_by_the_others_as_previewed() {
        let db = seed_db().await;
        let fixture = certified_fixture(&db).await;
        let tab_id = seed_tab(&db).await;
        let roster: Vec<UpsertParticipantRequest> = fixture
            .roster()
            .into_iter()
            .map(|user_id| UpsertParticipantRequest {
                user_id,
                weight: Decimal::from(100),
            })
            .collect();
        let mut req = located(request("1000000.00", "0.00", "0.00", roster), tab_id);
        req.event_id = Some(fixture.event);
        let service = SplitService::new();

        let preview = service.preview_split(&db, &req, true).await.unwrap();
        let net = preview.net_value;
        assert_eq!(net, Decimal::from(1_000_000));
        let previewed: HashMap<i64, Decimal> = preview
            .participants
            .iter()
            .map(|p| (p.user_id, p.share_amount))
            .collect();
        for participant in &preview.participants {
            let certified =
                participant.user_id == fixture.seated || participant.user_id == fixture.primary;
            let delta = participant.buff_delta.unwrap_or(Decimal::ZERO);
            if certified {
                assert_eq!(participant.effective_weight, Decimal::from(102));
                assert_eq!(participant.buffs.len(), 1);
                assert!(delta > Decimal::ZERO, "certified members gain");
            } else {
                assert_eq!(participant.effective_weight, Decimal::from(100));
                assert!(participant.buffs.is_empty());
                assert!(delta < Decimal::ZERO, "the others pay the bonus");
            }
        }
        assert_eq!(previewed.values().copied().sum::<Decimal>(), net);
        let moved: Decimal = preview
            .participants
            .iter()
            .filter_map(|p| p.buff_delta)
            .sum();
        assert_eq!(moved, Decimal::ZERO, "the bonus is zero-sum");

        let created = service
            .create_split(&db, fixture.creator, req)
            .await
            .unwrap();
        service
            .complete_split(&db, created.summary.id, fixture.creator)
            .await
            .unwrap();
        let credits = TransactionEntity::find()
            .filter(TransactionColumn::SplitId.eq(created.summary.id))
            .all(&db)
            .await
            .unwrap();
        assert_eq!(credits.len(), 5);
        for credit in &credits {
            assert_eq!(Some(&credit.amount), previewed.get(&credit.to_user_id));
        }
        assert_eq!(credits.iter().map(|c| c.amount).sum::<Decimal>(), net);

        // Paid splits read the frozen snapshot: archiving the rule changes nothing any more.
        db.execute_unprepared(
            "UPDATE buff_definitions SET archived_at = CURRENT_TIMESTAMP \
             WHERE key = 'certified_weapon'",
        )
        .await
        .unwrap();
        let detail = service.get_split(&db, created.summary.id).await.unwrap();
        let seated = detail
            .participants
            .iter()
            .find(|p| p.user_id == fixture.seated)
            .expect("seated member in detail");
        assert_eq!(seated.effective_weight, Decimal::from(102));
        assert_eq!(seated.buffs.len(), 1);
        assert_eq!(seated.buffs[0].name, "Certified Weapon");
        assert_eq!(seated.share_amount, previewed.get(&fixture.seated).copied());
    }

    /// Without `splits.fees.edit` the routes drop the typed fee and market tax, so the split
    /// takes the guild settings; with it the typed values are kept.
    #[tokio::test]
    async fn fee_overrides_need_the_fee_permission() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let tab_id = seed_tab(&db).await;
        let tab = require_island_tab(&db, tab_id).await.unwrap();
        let expected_fee = fee_for_tab(&db, &tab).await.unwrap();
        let (_, expected_tax) = guild_split_defaults(&db).await.unwrap();
        let mut req = located(
            request(
                "1000.00",
                "0.00",
                "0.00",
                vec![UpsertParticipantRequest {
                    user_id: creator,
                    weight: Decimal::from(100),
                }],
            ),
            tab_id,
        );
        req.fee = Some(Decimal::from(50));
        req.market_tax = Some(Decimal::from(40));
        let service = SplitService::new();

        let denied = service
            .preview_split(&db, &req.clone().with_fee_policy(false), false)
            .await
            .unwrap();
        assert_eq!(denied.fee, expected_fee);
        assert_eq!(denied.market_tax, expected_tax);
        assert!(!denied.fees_editable);

        let allowed = service
            .preview_split(&db, &req.clone().with_fee_policy(true), true)
            .await
            .unwrap();
        assert_eq!(allowed.fee, Decimal::from(50));
        assert_eq!(allowed.market_tax, Decimal::from(40));

        let created = service
            .create_split(&db, creator, req.clone().with_fee_policy(false))
            .await
            .unwrap();
        assert_eq!(created.summary.fee, expected_fee);
        assert_eq!(created.summary.market_tax, expected_tax);

        let update = UpdateSplitRequest {
            estimated_market_value: None,
            fee: Some(Decimal::from(70)),
            market_tax: Some(Decimal::from(70)),
            repair_value: None,
            bags_value: None,
            bags: None,
            note: None,
            event_id: None,
            island_tab_id: None,
            participants: None,
        };
        let updated = service
            .update_split(&db, created.summary.id, update.with_fee_policy(false))
            .await
            .unwrap();
        assert_eq!(updated.summary.fee, expected_fee);
        assert_eq!(updated.summary.market_tax, expected_tax);
    }
}
