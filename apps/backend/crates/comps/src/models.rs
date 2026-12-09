//! Request/response DTOs and view models for the comps module.
//!
//! Business logic lives in `service.rs`; this module only defines the shapes exchanged over
//! the API and their `OpenAPI` schemas.

use sea_orm::prelude::Decimal;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use backend_entities::status::comps::{BuildLoadout, BuildRole, BuildSlot};

/// A build category view model.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct BuildCategoryView {
    /// The unique identifier of the build category.
    #[schema(example = 1)]
    pub id: i64,
    /// The human-readable name of the build category.
    pub name: String,
    /// A URL-friendly slug for the build category.
    pub slug: String,
    /// An optional description of the build category.
    pub description: Option<String>,
    /// The timestamp when the build category was created.
    pub created_at: String,
}

/// A comp category view model.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct CompCategoryView {
    /// The unique identifier of the comp category.
    #[schema(example = 1)]
    pub id: i64,
    /// The human-readable name of the comp category.
    pub name: String,
    /// A URL-friendly slug for the comp category.
    pub slug: String,
    /// An optional description of the comp category.
    pub description: Option<String>,
    /// The timestamp when the comp category was created.
    pub created_at: String,
}

/// A build item view model.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct BuildItemView {
    /// Which loadout this item belongs to: the main set or the swap.
    pub loadout: BuildLoadout,
    /// The abilities chosen on this item. Empty for slots that offer none.
    #[serde(default)]
    pub spells: BuildItemSpells,
    /// The equipment slot of this item.
    pub slot: BuildSlot,
    /// The `OpenAlbion` item type.
    pub openalbion_item_type: String,
    /// The `OpenAlbion` item ID.
    #[schema(example = 4532)]
    pub openalbion_item_id: i64,
    /// The `OpenAlbion` item name.
    pub openalbion_item_name: String,
    /// The `OpenAlbion` item icon URL.
    pub openalbion_item_icon: Option<String>,
    /// The `OpenAlbion` item tier.
    pub openalbion_item_tier: Option<String>,
    /// Albion item quality (`1` Normal through `5` Masterpiece). Defaults to Excellent (`4`).
    #[schema(example = 4)]
    pub openalbion_item_quality: i16,
    /// Albion enchantment level (`0` plain through `4`). Together with the tier this is what
    /// fixes the item's Item Power.
    #[schema(example = 2)]
    pub openalbion_item_enchantment: i16,
}

/// The abilities chosen on one equipped item, keyed by 1-based slot index.
///
/// Active slot 1/2/3 are the player's Q/W/E on a weapon; an armor piece has a single active slot,
/// bound to D (head), R (chest) or F (shoes). A slot the officer has not filled is simply absent.
#[derive(Debug, Serialize, Deserialize, Clone, Default, ToSchema)]
#[schema(example = json!({
    "active": { "1": "HEROICSTRIKE2", "3": "MIGHTYBLOW" },
    "passive": { "1": "PASSIVE_BLEEDCHANCE" }
}))]
pub struct BuildItemSpells {
    /// Chosen active abilities, by slot index.
    #[serde(default)]
    pub active: std::collections::BTreeMap<String, String>,
    /// Chosen passive abilities, by slot index.
    #[serde(default)]
    pub passive: std::collections::BTreeMap<String, String>,
}

/// One sibling version of a build, for the version switcher.
#[derive(Debug, Serialize, Deserialize, Clone, ToSchema)]
#[schema(example = json!({ "id": 12, "version": 2 }))]
pub struct BuildVersionRef {
    /// The build row for this version. Comps reference a specific version, not the group.
    #[schema(example = 12)]
    pub id: i64,
    /// Version number within the `(creator, name, category, role)` group. Starts at 1.
    #[schema(example = 2)]
    pub version: i32,
}

/// A build's summary, as shown in list views.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct BuildSummary {
    /// Free-text description.
    ///
    /// Previously write-only: the update request could set it but no response
    /// carried it back, so the edit form could never show what was stored.
    pub description: Option<String>,
    /// The unique identifier of the build.
    #[schema(example = 1)]
    pub id: i64,
    /// The human-readable name of the build.
    pub name: String,
    /// The role of the build.
    pub role: BuildRole,
    /// The category ID this build belongs to.
    #[schema(example = 3)]
    pub category_id: i64,
    /// The version of this build within its `(creator, name, category, role)` group. Starts at 1.
    #[schema(example = 1)]
    pub version: i32,
    /// The category name (if available).
    pub category_name: Option<String>,
    /// The internal id of the user who created the build. Clients compare it with the session's
    /// `user_id` to tell which builds the caller authored (author-or-manage permissions).
    #[schema(example = 1)]
    pub created_by_id: i64,
    /// The username of the user who created the build.
    pub created_by_username: String,
    /// The timestamp when the build was last updated.
    pub updated_at: String,
    /// The number of items in the build, both loadouts.
    #[schema(example = 7)]
    pub item_count: u64,
    /// The number of items in the main loadout (the one a 10-slot build is measured by).
    #[schema(example = 7)]
    pub main_item_count: u64,
    /// When this build was archived, if it has been. `None` means it's active.
    pub archived_at: Option<String>,
    /// `weapon:{BASE}` of the weapon in the main loadout's weapon slot (for example
    /// `weapon:2H_POLEHAMMER`), derived from the stored item and never stored itself. `None` for
    /// a build with no main-loadout weapon, such as a battle mount.
    pub weapon_key: Option<String>,
    /// Tier-less display name of [`Self::weapon_key`] (for example `Polehammer`).
    pub weapon_name: Option<String>,
}

/// A build's full detail, including items.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct BuildDetail {
    /// The build's summary fields.
    #[serde(flatten)]
    pub summary: BuildSummary,
    /// The list of items in the build.
    pub items: Vec<BuildItemView>,
    /// Every version sharing this build's `(creator, name, category, role)` identity, in version
    /// order —
    /// including this one, so the switcher can render the whole group from one response.
    #[serde(default)]
    pub versions: Vec<BuildVersionRef>,
}

/// A comp build view model within a comp.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct CompBuildView {
    /// The build ID.
    #[schema(example = 5)]
    pub build_id: i64,
    /// The build summary.
    pub build: BuildSummary,
    /// The quantity of this build in the comp.
    #[schema(example = 2)]
    pub quantity: i32,
}

/// A comp's summary, as shown in list views.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct CompSummary {
    /// Free-text description.
    ///
    /// Previously write-only: `UpdateCompRequest` could set it but no
    /// response carried it back, so the edit form could never show what was
    /// stored.
    pub description: Option<String>,
    /// The unique identifier of the comp.
    #[schema(example = 1)]
    pub id: i64,
    /// The human-readable name of the comp.
    pub name: String,
    /// The category ID this comp belongs to.
    #[schema(example = 2)]
    pub category_id: i64,
    /// The version of this comp within its `(creator, name, category)` group. Starts at 1.
    #[schema(example = 1)]
    pub version: i32,
    /// The category name (if available).
    pub category_name: Option<String>,
    /// The internal id of the user who created the comp. Clients compare it with the session's
    /// `user_id` to tell which comps the caller authored (author-or-manage permissions).
    #[schema(example = 1)]
    pub created_by_id: i64,
    /// The username of the user who created the comp.
    pub created_by_username: String,
    /// The timestamp when the comp was created.
    pub created_at: String,
    /// The number of distinct builds in the comp.
    #[schema(example = 5)]
    pub build_count: u64,
    /// The total quantity of all builds in the comp.
    #[schema(example = 20)]
    pub total_quantity: i64,
    /// The parent comp ID if this comp is a variant.
    pub parent_id: Option<i64>,
    /// When this comp was archived, if it has been. `None` means it's active.
    pub archived_at: Option<String>,
}

/// A comp's full detail, including builds.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct CompDetail {
    /// The comp's summary fields.
    #[serde(flatten)]
    pub summary: CompSummary,
    /// The list of builds in the comp.
    pub builds: Vec<CompBuildView>,
    /// Every version sharing this comp's `(creator, name, category)` identity, in version order —
    /// including this one, so the switcher can render the whole group from one response.
    #[serde(default)]
    pub versions: Vec<BuildVersionRef>,
}

/// One item's resolved market price, part of a build's price breakdown.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct ItemPriceRow {
    /// The equipment slot this item occupies.
    pub slot: BuildSlot,
    /// The `OpenAlbion` item id.
    pub openalbion_item_id: i64,
    /// The `OpenAlbion` item name.
    pub openalbion_item_name: String,
    /// Cheapest sell price found for this item, in silver. `0` when no listing was available.
    #[schema(value_type = String, example = "980000")]
    pub unit_price: Decimal,
    /// The city the price was found in (or the fallback city, when `cheapest_any` applied).
    pub city: String,
}

/// A build's total market price, computed live from Albion Online Data.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct BuildPriceView {
    /// The build id.
    pub build_id: i64,
    /// Per-item resolved prices.
    pub items: Vec<ItemPriceRow>,
    /// Σ of `items[].unit_price`.
    #[schema(value_type = String, example = "4200000")]
    pub total: Decimal,
    /// How many of the build's main-loadout items have no market price (no listing found, or the
    /// item could not be resolved to a market identifier). `total` understates the real cost by
    /// these items, so a client should flag a non-zero count rather than show `total` as exact.
    #[schema(example = 0)]
    pub unpriced_item_count: u32,
    /// RFC3339 timestamp this price was computed at (informs the caller how fresh a cached
    /// response is).
    pub priced_at: String,
}

/// One build's contribution to a comp's total market price.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct CompBuildPriceRow {
    /// The build id.
    pub build_id: i64,
    /// The build name.
    pub build_name: String,
    /// How many of this build the comp calls for.
    pub quantity: i32,
    /// The single build's total price.
    #[schema(value_type = String, example = "4200000")]
    pub unit_total: Decimal,
    /// `unit_total * quantity`.
    #[schema(value_type = String, example = "8400000")]
    pub subtotal: Decimal,
    /// How many of one copy of this build's items have no market price; see
    /// [`BuildPriceView::unpriced_item_count`].
    #[schema(example = 0)]
    pub unpriced_item_count: u32,
}

/// A comp's total market price, computed live from Albion Online Data.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct CompPriceView {
    /// The comp id.
    pub comp_id: i64,
    /// Per-build price breakdown.
    pub builds: Vec<CompBuildPriceRow>,
    /// Σ of `builds[].subtotal`.
    #[schema(value_type = String, example = "42000000")]
    pub total: Decimal,
    /// Σ of `builds[].unpriced_item_count * builds[].quantity`: every unpriced item slot in the
    /// comp, counting each copy of a build. `total` understates the real cost when this is
    /// non-zero.
    #[schema(example = 0)]
    pub unpriced_item_count: u32,
    /// RFC3339 timestamp this price was computed at.
    pub priced_at: String,
}

/// Request body to create a build category.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "PvE Healers",
    "description": "Healing builds for PvE content"
}))]
pub struct CreateBuildCategoryRequest {
    /// The human-readable name of the build category.
    pub name: String,
    /// An optional description of the build category.
    pub description: Option<String>,
}

/// Request body to update a build category.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "PvE Healers (Updated)",
    "description": "Healing builds for PvE content and dungeons"
}))]
pub struct UpdateBuildCategoryRequest {
    /// The new human-readable name of the build category.
    pub name: Option<String>,
    /// The new description of the build category.
    pub description: Option<String>,
}

/// Request body to create a comp category.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "10v10 HG",
    "description": "10v10 Hellgate compositions"
}))]
pub struct CreateCompCategoryRequest {
    /// The human-readable name of the comp category.
    pub name: String,
    /// An optional description of the comp category.
    pub description: Option<String>,
}

/// Request body to update a comp category.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "10v10 HG (Updated)",
    "description": "10v10 Hellgate compositions and strategies"
}))]
pub struct UpdateCompCategoryRequest {
    /// The new human-readable name of the comp category.
    pub name: Option<String>,
    /// The new description of the comp category.
    pub description: Option<String>,
}

/// Request body to create a build.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "Holy Healer",
    "description": "Standard holy staff healer",
    "role": "healer",
    "category_id": 3,
    "items": [
        {
            "slot": "weapon",
            "openalbion_item_type": "weapon",
            "openalbion_item_id": 4532,
            "openalbion_item_name": "Holy Staff",
            "openalbion_item_icon": "https://...",
            "openalbion_item_tier": "8.0"
        }
    ]
}))]
pub struct CreateBuildRequest {
    /// The human-readable name of the build.
    pub name: String,
    /// An optional description of the build.
    pub description: Option<String>,
    /// The role of the build.
    pub role: BuildRole,
    /// The category ID this build belongs to.
    pub category_id: i64,
    /// Optional list of slotted items to include in the build.
    pub items: Option<Vec<CreateBuildItemRequest>>,
}

/// Request body to update a build.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "Holy Healer (Updated)",
    "description": "Standard holy staff healer with more focus"
}))]
pub struct UpdateBuildRequest {
    /// The new human-readable name of the build.
    pub name: Option<String>,
    /// The new description of the build.
    pub description: Option<String>,
    /// The new role of the build.
    pub role: Option<BuildRole>,
    /// The new category ID this build belongs to.
    pub category_id: Option<i64>,
}

/// Request body to create an initial build item with its equipment slot.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "slot": "weapon",
    "openalbion_item_type": "weapon",
    "openalbion_item_id": 4532,
    "openalbion_item_name": "Holy Staff",
    "openalbion_item_icon": "https://...",
    "openalbion_item_tier": "8.0",
    "spells": { "active": { "1": "HEROICSTRIKE2" }, "passive": {} }
}))]
pub struct CreateBuildItemRequest {
    /// The equipment slot where this item belongs.
    pub slot: BuildSlot,
    /// The `OpenAlbion` item type.
    pub openalbion_item_type: String,
    /// The `OpenAlbion` item ID.
    pub openalbion_item_id: i64,
    /// Ignored: the stored name is the catalog's name for `openalbion_item_id`. Accepted so
    /// existing clients keep working.
    #[serde(default)]
    pub openalbion_item_name: String,
    /// Ignored: the stored icon is the catalog's render URL for `openalbion_item_id`, with the
    /// chosen quality.
    pub openalbion_item_icon: Option<String>,
    /// Abilities chosen for this item while it was still a picker draft, if any. Validated the
    /// same way `PUT .../items/{slot}/spells` validates them.
    #[serde(default)]
    pub spells: Option<BuildItemSpells>,
    /// The expected `OpenAlbion` item tier. Optional: when given it must match the catalog's tier
    /// for the item, and the stored tier is always the catalog's.
    pub openalbion_item_tier: Option<String>,
    /// Albion item quality. Omitted values become Excellent (`4`).
    #[schema(example = 4)]
    pub openalbion_item_quality: Option<i16>,
    /// Albion enchantment level. Omitted values become plain (`0`).
    #[schema(example = 2)]
    pub openalbion_item_enchantment: Option<i16>,
}

/// Request body to upsert a build item.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "openalbion_item_type": "weapon",
    "openalbion_item_id": 4532,
    "openalbion_item_name": "Holy Staff",
    "openalbion_item_icon": "https://...",
    "openalbion_item_tier": "8.0"
}))]
pub struct UpsertBuildItemRequest {
    /// The `OpenAlbion` item type.
    pub openalbion_item_type: String,
    /// The `OpenAlbion` item ID.
    pub openalbion_item_id: i64,
    /// Ignored: the stored name is the catalog's name for `openalbion_item_id`. Accepted so
    /// existing clients keep working.
    #[serde(default)]
    pub openalbion_item_name: String,
    /// Ignored: the stored icon is the catalog's render URL for `openalbion_item_id`, with the
    /// chosen quality.
    pub openalbion_item_icon: Option<String>,
    /// The expected `OpenAlbion` item tier. Optional: when given it must match the catalog's tier
    /// for the item, and the stored tier is always the catalog's.
    pub openalbion_item_tier: Option<String>,
    /// Albion item quality. Omitted values become Excellent (`4`).
    #[schema(example = 4)]
    pub openalbion_item_quality: Option<i16>,
    /// Albion enchantment level. Omitted values become plain (`0`).
    #[schema(example = 2)]
    pub openalbion_item_enchantment: Option<i16>,
    /// The abilities to store on the item, saved together with it in one transaction. When
    /// present they replace every ability previously chosen on the slot (an empty selection
    /// clears them) and are validated against what this item offers; when omitted, abilities the
    /// new item still offers are kept.
    #[serde(default)]
    pub spells: Option<BuildItemSpells>,
}

/// Request body to create a comp.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "10v10 HG Standard",
    "description": "Standard 10v10 Hellgate composition",
    "category_id": 2,
    "builds": [
        { "build_id": 5, "quantity": 2 },
        { "build_id": 7, "quantity": 4 }
    ]
}))]
pub struct CreateCompRequest {
    /// The human-readable name of the comp.
    pub name: String,
    /// An optional description of the comp.
    pub description: Option<String>,
    /// The category ID this comp belongs to.
    pub category_id: i64,
    /// The list of builds to include in the comp.
    pub builds: Vec<AddCompBuildRequest>,
    /// The parent comp ID if this comp is a variant.
    pub parent_id: Option<i64>,
}

/// Request body to update a comp.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "name": "10v10 HG Standard (Updated)",
    "description": "Standard 10v10 Hellgate composition with more heals"
}))]
pub struct UpdateCompRequest {
    /// The new human-readable name of the comp.
    pub name: Option<String>,
    /// The new description of the comp.
    pub description: Option<String>,
    /// The new category ID this comp belongs to.
    pub category_id: Option<i64>,
    /// The new parent comp ID if this comp is a variant. `null` explicitly removes the parent;
    /// omitting the field leaves the current parent unchanged.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::double_option"
    )]
    pub parent_id: Option<Option<i64>>,
}

/// Request body to add a build to a comp.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "build_id": 5,
    "quantity": 2
}))]
pub struct AddCompBuildRequest {
    /// The build ID to add.
    pub build_id: i64,
    /// The quantity of this build in the comp.
    #[schema(example = 2)]
    pub quantity: i32,
}

/// Request body to update a comp build quantity.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "quantity": 3
}))]
pub struct UpdateCompBuildQuantityRequest {
    /// The new quantity of this build in the comp.
    #[schema(example = 3)]
    pub quantity: i32,
}

/// Filters for listing builds.
#[derive(Debug, Clone, Deserialize, ToSchema, Default)]
pub struct BuildFilters {
    /// Filter by build role.
    pub role: Option<BuildRole>,
    /// Filter by category ID.
    pub category_id: Option<i64>,
    /// Filter by build name (case-insensitive partial match).
    pub q: Option<String>,
    /// Alias of `q` (case-insensitive partial match).
    pub search: Option<String>,
    /// Sort column. Allowed: `name`, `role`, `created_at` (default).
    pub sort: Option<String>,
    /// Sort direction: `asc` or `desc`. Defaults to `desc`.
    pub order: Option<String>,
    /// When `true`, lists archived builds instead of active ones. Defaults to `false` — every
    /// picker and listing shows active builds only unless a caller explicitly asks to browse the
    /// archive.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::optional_bool_from_string_or_bool"
    )]
    pub archived: Option<bool>,
    /// When `true`, only builds created by the current user. Defaults to `false` so callers that
    /// omit the flag still see the whole guild; the UI defaults to mine by sending this explicitly.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::optional_bool_from_string_or_bool"
    )]
    pub mine: Option<bool>,
    /// Internal: populated by the router when [`Self::mine`] is true. Not accepted from the query.
    #[serde(skip)]
    #[schema(ignore)]
    pub created_by: Option<i64>,
}

/// Filters for listing comps.
#[derive(Debug, Clone, Deserialize, ToSchema, Default)]
pub struct CompFilters {
    /// Filter by category ID.
    pub category_id: Option<i64>,
    /// Filter by comp name (case-insensitive partial match).
    pub q: Option<String>,
    /// Filter by search keyword (case-insensitive partial match, replaces `q`).
    pub search: Option<String>,
    /// Filter by created date (inclusive).
    pub date_from: Option<String>,
    /// Filter by created date (inclusive).
    pub date_to: Option<String>,
    /// Sort column. Allowed: `name`, `created_at` (default), `category`.
    pub sort: Option<String>,
    /// Sort direction: `asc` or `desc`. Defaults to `desc`.
    pub order: Option<String>,
    /// When `true`, lists archived comps instead of active ones. Defaults to `false` — every
    /// picker and listing shows active comps only unless a caller explicitly asks to browse the
    /// archive.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::optional_bool_from_string_or_bool"
    )]
    pub archived: Option<bool>,
    /// When `true`, only comps created by the current user. Defaults to `false` so callers that
    /// omit the flag still see the whole guild; the UI defaults to mine by sending this explicitly.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::optional_bool_from_string_or_bool"
    )]
    pub mine: Option<bool>,
    /// Internal: populated by the router when [`Self::mine`] is true. Not accepted from the query.
    #[serde(skip)]
    #[schema(ignore)]
    pub created_by: Option<i64>,
}
