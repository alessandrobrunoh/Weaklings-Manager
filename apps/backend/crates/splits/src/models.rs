//! Request/response DTOs and view models for the splits module.
//!
//! Business logic lives in `service.rs`; this module only defines the shapes exchanged over
//! the API and their `OpenAPI` schemas.

use sea_orm::prelude::Decimal;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::city::{SplitIslandCity, SplitLocationKind};
use backend_entities::status::bank::TransactionStatus;
use backend_entities::status::splits::SplitStatus;

/// A participant's weight-based share within a split.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct SplitParticipantView {
    /// The participating user's id.
    #[schema(example = 7)]
    pub user_id: i64,
    /// The participant's Discord snowflake, when the account is linked.
    pub discord_id: Option<String>,
    /// The participating user's username.
    #[schema(example = "rust_developer")]
    pub username: String,
    /// The normalized weight of this participant relative to other participants in the split.
    #[schema(value_type = String, example = "12.33")]
    pub weight: Decimal,
    /// `weight × (1 + Σbuffs)`: the weight the net is actually divided by.
    #[schema(value_type = String, example = "12.70")]
    pub effective_weight: Decimal,
    /// Split-weight buffs on this participant (live while open, frozen once paid).
    pub buffs: Vec<crate::buffs::SplitBuffView>,
    /// Share minus the share with no buffs on anyone; negative for participants funding others'
    /// buffs. On an open split it uses the net completing the split would pay. `None` without
    /// buffs in the split or without a positive net.
    #[schema(value_type = Option<String>, example = "14229.00")]
    pub buff_delta: Option<Decimal>,
    /// The computed share amount. Populated once the split is completed.
    #[schema(value_type = Option<String>, example = "16.66")]
    pub share_amount: Option<Decimal>,
    /// Current lifecycle status of the split credit transaction. `None` before completion.
    pub credit_status: Option<TransactionStatus>,
}

/// Guild-wide split totals for the list-page KPI cards.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct SplitKpiSummary {
    /// Splits currently awaiting payout.
    pub pending_count: u64,
    /// Splits that have been paid out.
    pub completed_count: u64,
    /// Sum of completed net values (falls back to (estimated − repair + bags) − fee).
    #[schema(value_type = String, example = "125000")]
    pub total_net_distributed: Decimal,
    /// Sum of estimated market value across every split.
    #[schema(value_type = String, example = "200000")]
    pub total_estimated_volume: Decimal,
    /// Distinct users who appear on at least one split.
    pub total_participants: u64,
    /// Default fee percentage for newly created splits.
    #[schema(value_type = String, example = "20.00")]
    pub default_split_fee: Decimal,
    /// Guild market tax percentage copied onto newly created splits.
    #[schema(value_type = String, example = "6.00")]
    pub default_market_tax: Decimal,
    /// Guild fee for a split stored in a city tab.
    #[schema(value_type = String, example = "15.00")]
    pub city_split_fee: Decimal,
    /// Guild fee for a split stored in a hideout tab.
    #[schema(value_type = String, example = "10.00")]
    pub hideout_split_fee: Decimal,
}

/// A split's summary, as shown in list views.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct SplitSummary {
    /// The unique identifier of the split.
    #[schema(example = 1)]
    pub id: i64,
    /// The username of the user who created the split.
    #[schema(example = "raid_leader")]
    pub created_by_username: String,
    /// Internal user id of the creator, used by clients to identify owner-only lifecycle actions.
    #[schema(example = 7)]
    pub created_by_id: i64,
    /// The lifecycle status of the split.
    pub status: SplitStatus,
    /// The estimated market value of the loot before deductions.
    #[schema(value_type = String, example = "100.00")]
    pub estimated_market_value: Decimal,
    /// The percentage of the estimated market value retained as a split fee.
    #[schema(value_type = String, example = "20.00")]
    pub fee: Decimal,
    /// Albion market tax percentage taken from the loot value before the fee (0 on splits created
    /// before the tax existed).
    #[schema(value_type = String, example = "6.00")]
    pub market_tax: Decimal,
    /// The repair costs deducted from the market value.
    #[schema(value_type = String, example = "10.00")]
    pub repair_value: Decimal,
    /// The bags/consumables value added to the market value.
    #[schema(value_type = String, example = "5.00")]
    pub bags_value: Decimal,
    /// The net value distributed among participants, set only once completed.
    #[schema(value_type = Option<String>, example = "75.00")]
    pub net_value: Option<Decimal>,
    /// An optional free-text note (e.g. boss/item name).
    #[schema(example = "Ancient Avalon boss drop")]
    pub note: Option<String>,
    /// Event linked to this split, if the loot belongs to a tracked activity.
    #[schema(example = 42)]
    pub event_id: Option<i64>,
    /// Event title for display without an extra frontend lookup.
    pub event_title: Option<String>,
    /// Island that owns the tab where this split's loot sits, if a location was set.
    pub island_id: Option<i64>,
    /// Island display name.
    pub island_name: Option<String>,
    /// Albion city of the island. `None` for a hideout.
    pub island_city: Option<String>,
    /// `city` or `hideout`, when a location is set.
    pub island_kind: Option<SplitLocationKind>,
    /// Tab where this split's loot sits.
    pub island_tab_id: Option<i64>,
    /// Tab display name.
    pub island_tab_name: Option<String>,
    /// The timestamp when the split was created.
    pub created_at: String,
    /// The timestamp when the split was completed (money paid out), if it has been. Despite the
    /// field name, this is only ever set by `POST /splits/{id}/complete` — not by
    /// `not-completed` or `lost`, which leave it `null`.
    pub finalized_at: Option<String>,
    /// The number of participants in the split.
    #[schema(example = 3)]
    pub participant_count: u64,
    /// Monotonic change timestamp used by incremental bot synchronization.
    pub updated_at: String,
    /// When this split was archived. `None` means it is listed as active.
    pub archived_at: Option<String>,
    /// True when this split is a published alliance snapshot (view-only).
    pub origin_read_only: bool,
}

/// A split's full detail, including participants.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct SplitDetail {
    /// The split's summary fields.
    #[serde(flatten)]
    pub summary: SplitSummary,
    /// The list of participants and their computed shares.
    pub participants: Vec<SplitParticipantView>,
    /// Individual bag amounts. `bags_value` is their sum.
    #[schema(value_type = Vec<String>, example = json!(["150000.00", "80000.00"]))]
    pub bags: Vec<Decimal>,
}

/// One participant of a split preview: what they would be paid if the split were completed now.
#[derive(Debug, Serialize, Clone, ToSchema, PartialEq, Eq)]
pub struct SplitPreviewParticipant {
    /// The participating user's id.
    #[schema(example = 7)]
    pub user_id: i64,
    /// The weight sent in the request.
    #[schema(value_type = String, example = "100")]
    pub weight: Decimal,
    /// `weight × (1 + Σbuffs)`: the weight the net is divided by.
    #[schema(value_type = String, example = "101")]
    pub effective_weight: Decimal,
    /// Live split-weight buffs on this participant (Caller's Cut included for the caller of the
    /// linked event).
    pub buffs: Vec<crate::buffs::SplitBuffView>,
    /// The share this participant would be credited, with the same rounding as the payout: the
    /// shares always add up to `net_value`.
    #[schema(value_type = String, example = "502487.56")]
    pub share_amount: Decimal,
    /// Share minus the share with no buffs on anyone; `None` when nobody in the split has a buff.
    #[schema(value_type = Option<String>, example = "2487.56")]
    pub buff_delta: Option<Decimal>,
}

/// What a split request would pay out, computed exactly as completing the split would.
#[derive(Debug, Serialize, Clone, ToSchema, PartialEq, Eq)]
pub struct SplitPreview {
    /// Guild fee percentage the split would store.
    #[schema(value_type = String, example = "15")]
    pub fee: Decimal,
    /// Market tax percentage the split would store.
    #[schema(value_type = String, example = "6")]
    pub market_tax: Decimal,
    /// Net value shared by the participants, never negative.
    #[schema(value_type = String, example = "1000000.00")]
    pub net_value: Decimal,
    /// Whether the caller may set `fee` and `market_tax` (`splits.fees.edit`). When false the
    /// guild settings apply and any value sent is ignored.
    pub fees_editable: bool,
    /// Every participant of the request, by user id.
    pub participants: Vec<SplitPreviewParticipant>,
}

/// Request body to request a new split.
///
/// Participants must be provided upfront — a split cannot be requested without knowing who
/// should be paid out.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "estimated_market_value": "100.00",
    "fee": "20.00",
    "repair_value": "10.00",
    "bags_value": "5.00",
    "bags": ["5.00"],
    "note": "Ancient Avalon boss drop",
    "participants": [
        { "user_id": 7, "weight": "12.33" },
        { "user_id": 12, "weight": "87.67" }
    ]
}))]
pub struct CreateSplitRequest {
    /// The estimated market value of the loot before deductions.
    #[schema(value_type = String, example = "100.00")]
    pub estimated_market_value: Decimal,
    /// The percentage retained as a split fee. Defaults to the guild's default split fee.
    /// Ignored unless the caller has `splits.fees.edit`.
    #[schema(value_type = Option<String>, example = "20.00")]
    pub fee: Option<Decimal>,
    /// Albion market tax percentage on the loot value. Defaults to the guild's market tax setting.
    /// Ignored unless the caller has `splits.fees.edit`.
    #[serde(default)]
    #[schema(value_type = Option<String>, example = "6.00")]
    pub market_tax: Option<Decimal>,
    /// The repair costs deducted from the market value.
    #[schema(value_type = String, example = "10.00")]
    pub repair_value: Decimal,
    /// The bags/consumables value added to the market value.
    ///
    /// Ignored when `bags` is non-empty; then this is set to the sum of those amounts.
    #[schema(value_type = String, example = "5.00")]
    pub bags_value: Decimal,
    /// Individual bag amounts. When present, their sum replaces `bags_value`.
    #[serde(default)]
    #[schema(value_type = Vec<String>, example = json!(["150000.00", "80000.00"]))]
    pub bags: Vec<Decimal>,
    /// An optional free-text note (e.g. boss/item name).
    #[schema(example = "Ancient Avalon boss drop")]
    pub note: Option<String>,
    /// Optional event id to connect the split to an event's post-activity statistics.
    ///
    /// When `participants` is empty and this is set, the split's roster is seeded from the
    /// event's sign-ups (each with the default event weight).
    #[schema(example = 42)]
    pub event_id: Option<i64>,
    /// Tab where the loot was deposited. Optional when requesting; a split cannot be completed
    /// until it has one. When set and `fee` is omitted, the fee is the guild fee of the tab's
    /// location kind (city or hideout).
    #[serde(default)]
    #[schema(example = 10)]
    pub island_tab_id: Option<i64>,
    /// The participants to distribute the loot to, with their relative weights. Must be
    /// non-empty for standalone splits; linked event splits may start empty and are populated
    /// from the event roster as users sign up.
    pub participants: Vec<UpsertParticipantRequest>,
}

/// Request body for editing the mutable fields of a pending split. Fee must be between 0 and 100 percent.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "estimated_market_value": "125.00",
    "fee": "20.00",
    "repair_value": "12.00",
    "bags_value": "5.00",
    "bags": ["150000.00", "80000.00"],
    "note": "Updated Avalon boss drop"
}))]
pub struct UpdateSplitRequest {
    /// New estimated market value. Omit to keep the current value.
    #[schema(value_type = Option<String>, example = "125.00")]
    pub estimated_market_value: Option<Decimal>,
    /// New fee percentage. Omit to keep the current value. Ignored unless the caller has
    /// `splits.fees.edit`.
    #[schema(value_type = Option<String>, example = "20.00")]
    pub fee: Option<Decimal>,
    /// New market tax percentage. Omit to keep the current value. Ignored unless the caller has
    /// `splits.fees.edit`.
    #[serde(default)]
    #[schema(value_type = Option<String>, example = "6.00")]
    pub market_tax: Option<Decimal>,
    /// New repair costs. Omit to keep the current value.
    #[schema(value_type = Option<String>, example = "12.00")]
    pub repair_value: Option<Decimal>,
    /// New bags/consumables value. Omit to keep the current value.
    ///
    /// Ignored when `bags` is present.
    #[schema(value_type = Option<String>, example = "5.00")]
    pub bags_value: Option<Decimal>,
    /// Replacement list of individual bag amounts. Empty clears all bags.
    #[schema(value_type = Option<Vec<String>>, example = json!(["150000.00", "80000.00"]))]
    pub bags: Option<Vec<Decimal>>,
    /// New free-text note. Send an empty string to clear it.
    pub note: Option<String>,
    /// New event link. `null` clears the association.
    ///
    /// Side effect: setting this to `Some(event_id)` synchronizes the split's participants
    /// with the event's sign-ups — existing participants absent from the event are removed,
    /// event sign-ups not yet in the split are added with a default weight, and participants
    /// in both keep their current weight.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::double_option"
    )]
    pub event_id: Option<Option<i64>>,
    /// Store the split in a catalog tab, or move it to another one. Cannot be cleared. When the
    /// tab changes and `fee` is omitted, the fee follows the new tab's location kind.
    #[schema(example = 10)]
    pub island_tab_id: Option<i64>,
    /// Replace the roster in one shot. Used when amending a completed split so
    /// credits are reconciled once. Omit to leave participants unchanged.
    #[serde(default)]
    pub participants: Option<Vec<UpsertParticipantRequest>>,
}

impl CreateSplitRequest {
    /// Drops `fee` and `market_tax` unless the caller may set them (`splits.fees.edit`), so the
    /// guild settings apply: the fee of the tab's location (or the default fee) and the guild
    /// market tax.
    #[must_use]
    pub fn with_fee_policy(mut self, fees_editable: bool) -> Self {
        if !fees_editable {
            self.fee = None;
            self.market_tax = None;
        }
        self
    }
}

impl UpdateSplitRequest {
    /// Drops `fee` and `market_tax` unless the caller may set them (`splits.fees.edit`): the
    /// split keeps its stored values, and the fee still follows a new tab on an open split.
    #[must_use]
    pub fn with_fee_policy(mut self, fees_editable: bool) -> Self {
        if !fees_editable {
            self.fee = None;
            self.market_tax = None;
        }
        self
    }
}

/// Request body to add or update a participant's weight in a pending split.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct UpsertParticipantRequest {
    /// The user id to add or update.
    #[schema(example = 7)]
    pub user_id: i64,
    /// The normalized weight to assign this participant. Must be positive.
    #[schema(value_type = String, example = "12.33")]
    pub weight: Decimal,
}

/// Request body for matching a list of raw (e.g. OCR-extracted) names against known,
/// already-linked Albion Online players.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({ "names": ["Alice", "Bob", "SomeRandomOcrNoise"] }))]
pub struct MatchParticipantsRequest {
    /// Raw candidate names to match, e.g. lines extracted from a screenshot via OCR.
    /// Matching is case-insensitive; unmatched names are silently dropped from the response.
    pub names: Vec<String>,
}

/// A single candidate name that was successfully matched to a saved user account via that
/// user's linked Albion Online character name.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MatchedParticipant {
    /// The matched user's id — usable directly as a split participant's `user_id`.
    #[schema(example = 7)]
    pub user_id: i64,
    /// The matched user's username.
    #[schema(example = "rust_developer")]
    pub username: String,
    /// The Albion Online character name that was matched, for transparency about which
    /// candidate string produced this match.
    #[schema(example = "Alice")]
    pub matched_name: String,
}

/// Filters that can be applied when listing splits.
#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
pub struct SplitFilters {
    /// Filter splits by their status.
    pub status: Option<SplitStatus>,
    /// Filter splits linked to a specific event.
    pub event_id: Option<i64>,
    /// Filter splits whose tab belongs to this island.
    pub island_id: Option<i64>,
    /// Filter by note or creator username.
    pub search: Option<String>,
    /// Filter by `created_at` date (inclusive).
    pub date_from: Option<String>,
    /// Filter by `created_at` date (inclusive).
    pub date_to: Option<String>,
    /// When `true`, only archived splits. When omitted or `false`, only active splits.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::optional_bool_from_string_or_bool"
    )]
    pub archived: Option<bool>,
}

/// Request body to complete several splits in one action.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CompleteSplitsBatchRequest {
    /// The splits to complete. Each must currently be `pending`.
    #[schema(example = json!([4, 5, 6]))]
    pub split_ids: Vec<i64>,
}

/// Outcome of a batch completion.
///
/// Reports per-split results rather than failing the whole call on the first
/// problem: an officer settling a night's worth of splits should not lose the
/// ones that worked because a later one had already been paid out.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CompleteSplitsBatchResult {
    /// Splits that were completed and paid out.
    pub completed: Vec<i64>,
    /// Splits that could not be completed, with the reason.
    pub failed: Vec<BatchFailure>,
    /// Total silver distributed across the completed splits.
    #[schema(value_type = String, example = "1250000")]
    pub total_distributed: Decimal,
}

/// One split that could not be completed, and why.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BatchFailure {
    /// The split that failed.
    pub split_id: i64,
    /// Human-readable reason.
    pub reason: String,
}

/// One named tab on a guild island.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct SplitIslandTabView {
    /// Tab id, used as `island_tab_id` on a split.
    #[schema(example = 10)]
    pub id: i64,
    /// Free-text tab name (e.g. "Loot").
    pub name: String,
    /// Display order within the island, lower first.
    pub sort_order: i32,
    /// True while loot sits in the tab.
    pub occupied: bool,
    /// When `occupied` last changed.
    pub status_changed_at: Option<String>,
    /// Who last flipped `occupied` by hand; `None` when a split changed it.
    pub status_changed_by_username: Option<String>,
    /// Open (pending or awaiting event, not archived) splits stored in this tab.
    pub open_splits: Vec<SplitTabOpenSplit>,
}

/// An open split stored in a tab, as listed on the Tabs page.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct SplitTabOpenSplit {
    /// Split id.
    pub id: i64,
    /// Split note, if any.
    pub note: Option<String>,
    /// Linked event title, if any.
    pub event_title: Option<String>,
    /// Estimated market value of the loot.
    #[schema(value_type = String, example = "1500000")]
    pub estimated_market_value: Decimal,
}

/// Request body to mark a tab free or occupied.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({ "occupied": false }))]
pub struct SetTabOccupancyRequest {
    /// `true` marks the tab occupied, `false` frees it.
    pub occupied: bool,
}

/// A loot location in the catalog (an island in a city, or a hideout), with its tabs.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct SplitIslandView {
    /// Island id.
    #[schema(example = 1)]
    pub id: i64,
    /// Island name (e.g. "x").
    pub name: String,
    /// City island or hideout.
    pub kind: SplitLocationKind,
    /// Albion city that hosts the island. `None` for a hideout.
    pub city: Option<SplitIslandCity>,
    /// Zone of a hideout. `None` for a city island.
    pub zone: Option<String>,
    /// Tenant id of the member guild that owns this island when viewed from an alliance.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_guild_tenant_id: Option<String>,
    /// Display name of the member guild that owns this island when viewed from an alliance.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_guild_name: Option<String>,
    /// Named tabs available on this island.
    pub tabs: Vec<SplitIslandTabView>,
}

/// Request body to add an island and its initial tabs.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "x",
    "city": "lymhurst",
    "tabs": ["Loot", "Silver"]
}))]
pub struct CreateIslandRequest {
    /// Island or hideout name.
    pub name: String,
    /// `city` (default) or `hideout`.
    #[serde(default)]
    pub kind: SplitLocationKind,
    /// Albion city key (`snake_case`). Required for a city island, ignored for a hideout.
    #[serde(default)]
    pub city: Option<String>,
    /// Zone of a hideout. Ignored for a city island.
    #[serde(default)]
    pub zone: Option<String>,
    /// At least one tab name.
    pub tabs: Vec<String>,
}

/// Request body to rename a location, move it to another city, or change its kind.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct UpdateIslandRequest {
    /// New name. Omit to keep the current value.
    pub name: Option<String>,
    /// New kind. Omit to keep the current value. Becoming a city needs a city.
    pub kind: Option<SplitLocationKind>,
    /// New city key. Omit to keep the current value.
    pub city: Option<String>,
    /// New hideout zone. Empty clears it. Omit to keep the current value.
    pub zone: Option<String>,
}

/// Request body to add a tab to an existing island.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CreateIslandTabRequest {
    /// Tab name.
    pub name: String,
    /// Optional display order. Defaults to the next index.
    pub sort_order: Option<i32>,
}

/// Request body to rename or reorder a tab.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct UpdateIslandTabRequest {
    /// New name. Omit to keep the current value.
    pub name: Option<String>,
    /// New display order. Omit to keep the current value.
    pub sort_order: Option<i32>,
}
