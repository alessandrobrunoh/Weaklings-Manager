//! Comp service logic module.
//!
//! Provides CRUD operations for build categories, comp categories, builds (with per-slot
//! items sourced from `OpenAlbion`), and comps (compositions that group builds with a quantity).

use std::collections::{BTreeMap, HashSet};
use std::str::FromStr;

use sea_orm::prelude::DateTimeWithTimeZone;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, Condition, ConnectionTrait,
    DatabaseConnection, EntityTrait, PaginatorTrait, QueryFilter, QueryOrder, TransactionTrait,
};

use sea_orm::sea_query::{Expr, Func};

use backend_core::errors::{AppError, BlockingReference};
use backend_core::pagination::{PaginatedData, PaginationParams, SortOrder, resolve_sort_key};
use backend_entities::events::{
    event, event_participation, event_participation::Column as EventParticipationColumn,
    event_party, event_roster_role, event_roster_role::Column as EventRosterRoleColumn,
};

use super::models::{
    AddCompBuildRequest, BuildCategoryView, BuildDetail, BuildFilters, BuildItemSpells,
    BuildItemView, BuildSummary, BuildVersionRef, CompBuildView, CompCategoryView, CompDetail,
    CompFilters, CompSummary, CreateBuildCategoryRequest, CreateBuildRequest,
    CreateCompCategoryRequest, CreateCompRequest, UpdateBuildCategoryRequest, UpdateBuildRequest,
    UpdateCompBuildQuantityRequest, UpdateCompCategoryRequest, UpdateCompRequest,
    UpsertBuildItemRequest,
};
use backend_entities::comps::{
    build, build_category, build_item, build_item_spell, comp, comp_build, comp_category,
};
use backend_entities::comps::{
    build::Column as BuildColumn, build_category::Column as BuildCategoryColumn,
    build_item::Column as BuildItemColumn, build_item_spell::Column as BuildItemSpellColumn,
    comp::Column as CompColumn, comp_build::Column as CompBuildColumn,
};
use backend_entities::status::comps::{
    BuildLoadout, BuildRole, BuildSlot, icon_url_with_quality, parse_item_enchantment,
    parse_item_quality,
};

/// The two kinds of ability slot, as stored in `build_item_spells.kind`.
const ACTIVE_KIND: &str = "active";
const PASSIVE_KIND: &str = "passive";

/// Returns the current UTC timestamp as a `DateTimeWithTimeZone`, used for `updated_at`.
fn now() -> DateTimeWithTimeZone {
    chrono::Utc::now().into()
}

/// Generates a URL-friendly slug from a name: lowercase, spaces → hyphens.
fn slugify(name: &str) -> String {
    name.to_lowercase().replace(' ', "-")
}

/// Parses a build model's stored role string into a [`BuildRole`].
fn parse_role(build: &build::Model) -> Result<BuildRole, AppError> {
    BuildRole::from_str(&build.role)
        .map_err(|_| AppError::Internal(format!("Unknown build role: {}", build.role)))
}

/// Parses a build item model's stored slot string into a [`BuildSlot`].
fn parse_slot(item: &build_item::Model) -> Result<BuildSlot, AppError> {
    BuildSlot::from_str(&item.slot)
        .map_err(|_| AppError::Internal(format!("Unknown build slot: {}", item.slot)))
}

/// Reads a stored item's loadout, failing loudly on a value the code does not know.
fn parse_loadout(item: &build_item::Model) -> Result<BuildLoadout, AppError> {
    BuildLoadout::from_str(&item.loadout)
        .map_err(|_| AppError::Internal(format!("Unknown build loadout: {}", item.loadout)))
}

/// What a build slot stores about its item, taken from the bundled catalog and never from the
/// client: the request only chooses *which* catalog item (by id), the backend owns the rest.
struct ResolvedItem {
    name: String,
    icon: Option<String>,
    tier: Option<String>,
}

impl ResolvedItem {
    /// The catalog's name, render icon (carrying the chosen quality) and canonical tier.
    fn from_catalog(
        item: &backend_albion_data::openalbion::catalog::OpenAlbionItem,
        quality: i16,
    ) -> Self {
        Self {
            name: item.name.clone(),
            icon: icon_url_with_quality(item.icon.as_deref(), quality),
            tier: item.tier.clone(),
        }
    }
}

/// Validates the catalog identity supplied for a build slot and returns the catalog row it
/// resolves to.
///
/// The id must be one the bundled catalog exposes: an unknown id is refused, because the item's
/// name, icon and tier are resolved from the catalog and there is nothing to resolve it to. (Rows
/// stored before this contract keep whatever they hold; only new writes are checked.) The id is
/// checked against the slot, type, and real family tier. This is the server-side counterpart to
/// the picker filter and prevents a stale or hand-written client from creating impossible
/// loadouts.
fn validate_catalog_item(
    slot: BuildSlot,
    item_type: &str,
    item_id: i64,
    item_tier: Option<&str>,
    quality: Option<i16>,
    enchantment: Option<i16>,
) -> Result<&'static backend_albion_data::openalbion::catalog::OpenAlbionItem, AppError> {
    let Some(item) = backend_albion_data::openalbion::service::catalog_item_by_id(item_id) else {
        return Err(AppError::Validation(format!(
            "unknown catalog item {item_id}; pick an item from the catalog"
        )));
    };
    let identifier = item.identifier.as_deref().unwrap_or_default();
    let compatible = match slot {
        BuildSlot::Weapon => {
            (identifier.starts_with('T') && identifier.contains("_MAIN_"))
                || (identifier.starts_with('T') && identifier.contains("_2H_"))
        }
        BuildSlot::OffHand => identifier.contains("_OFF_"),
        BuildSlot::Head => identifier.contains("_HEAD_"),
        BuildSlot::Armor => identifier.contains("_ARMOR_"),
        BuildSlot::Shoes => identifier.contains("_SHOES_"),
        BuildSlot::Cape => identifier.contains("_CAPE"),
        BuildSlot::Bag => identifier.contains("_BAG") || identifier.contains("_BACKPACK_"),
        BuildSlot::Potion => identifier.contains("_POTION_"),
        BuildSlot::Food => identifier.contains("_MEAL_"),
        BuildSlot::Mount => identifier.contains("_MOUNT_"),
    };
    if !compatible {
        return Err(AppError::Validation(format!(
            "{} cannot be placed in the {slot} slot",
            item.name
        )));
    }

    let expected_type = match slot {
        BuildSlot::Weapon => "weapon",
        BuildSlot::Head | BuildSlot::Armor | BuildSlot::Shoes => "armor",
        BuildSlot::Potion | BuildSlot::Food => "consumable",
        BuildSlot::OffHand | BuildSlot::Cape | BuildSlot::Bag | BuildSlot::Mount => "accessory",
    };
    if item_type != expected_type {
        return Err(AppError::Validation(format!(
            "{} has catalog type {}, not {expected_type}",
            item.name,
            item.item_type.as_deref().unwrap_or("unknown")
        )));
    }

    if let Some(requested_tier) = item_tier.filter(|tier| !tier.trim().is_empty()) {
        let requested_tier = requested_tier
            .trim()
            .trim_start_matches(['T', 't'])
            .split('.')
            .next()
            .unwrap_or_default();
        if item.tier.as_deref() != Some(requested_tier) {
            return Err(AppError::Validation(format!(
                "{} is tier {}, not T{requested_tier}",
                item.name,
                item.tier.as_deref().unwrap_or("unknown")
            )));
        }
    }

    let supports_quality = !identifier.contains("_POTION_")
        && !identifier.contains("_MEAL_")
        && !identifier.contains("_MOUNT_");
    if !supports_quality && quality.is_some_and(|value| value != 4) {
        return Err(AppError::Validation(format!(
            "{} has no item quality; use the default quality",
            item.name
        )));
    }
    if identifier.contains("_MOUNT_") && enchantment.is_some_and(|value| value != 0) {
        return Err(AppError::Validation(format!(
            "{} cannot be enchanted",
            item.name
        )));
    }
    Ok(item)
}

/// The message for a build that has no main-hand weapon in its main loadout.
const MAIN_WEAPON_REQUIRED: &str = "a build needs a main-hand weapon in its main loadout";

/// Whether `role` is exempt from the main-hand weapon rule: a battle mount carries no weapon.
fn role_needs_no_weapon(role: BuildRole) -> bool {
    role == BuildRole::BattleMount
}

/// Whether a build's main loadout holds an item in its weapon slot.
async fn has_main_weapon<C: ConnectionTrait>(db: &C, build_id: i64) -> Result<bool, AppError> {
    Ok(build_item::Entity::find()
        .filter(BuildItemColumn::BuildId.eq(build_id))
        .filter(BuildItemColumn::Loadout.eq(BuildLoadout::Main.as_str()))
        .filter(BuildItemColumn::Slot.eq(BuildSlot::Weapon.as_str()))
        .count(db)
        .await?
        > 0)
}

/// The `spell_id` values chosen on one equipped item, grouped by kind.
async fn read_item_spells(
    db: &DatabaseConnection,
    build_item_id: i64,
) -> Result<BuildItemSpells, AppError> {
    let rows = build_item_spell::Entity::find()
        .filter(BuildItemSpellColumn::BuildItemId.eq(build_item_id))
        .all(db)
        .await?;

    let mut spells = BuildItemSpells::default();
    for row in rows {
        let bucket = match row.kind.as_str() {
            ACTIVE_KIND => &mut spells.active,
            PASSIVE_KIND => &mut spells.passive,
            other => {
                return Err(AppError::Internal(format!("Unknown ability kind: {other}")));
            }
        };
        bucket.insert(row.slot_index.to_string(), row.spell_id);
    }
    Ok(spells)
}

/// Rejects an ability the equipped item does not actually offer in that slot.
///
/// The bundled ability catalog is keyed by the tier-stripped base identifier, so a T4 and a T8
/// Broadsword validate against the same list. An item whose identifier is not in the catalog — a
/// cape, a potion — offers nothing, so any choice on it is refused.
fn validate_ability_choice(
    item: &build_item::Model,
    kind: &str,
    slot_index: i32,
    spell_id: &str,
) -> Result<(), AppError> {
    let base = backend_albion_data::openalbion::service::base_identifier_for_stored_item(
        item.openalbion_item_id,
        item.openalbion_item_icon.as_deref(),
    )
    .ok_or_else(|| {
        AppError::Validation(format!(
            "{} offers no abilities to choose",
            item.openalbion_item_name
        ))
    })?;
    let abilities = backend_albion_data::openalbion::service::ability_catalog()
        .get(&base)
        .ok_or_else(|| {
            AppError::Validation(format!(
                "{} offers no abilities to choose",
                item.openalbion_item_name
            ))
        })?;

    let (groups, declared) = match kind {
        ACTIVE_KIND => (&abilities.active, abilities.active_slots),
        PASSIVE_KIND => (&abilities.passive, abilities.passive_slots),
        other => {
            return Err(AppError::Validation(format!(
                "unknown ability kind: {other}"
            )));
        }
    };

    if slot_index < 1 || slot_index > declared {
        return Err(AppError::Validation(format!(
            "{} has {declared} {kind} ability slot(s), so slot {slot_index} does not exist",
            item.openalbion_item_name
        )));
    }

    let offered = groups
        .get(&slot_index.to_string())
        .is_some_and(|choices| choices.iter().any(|choice| choice.id == spell_id));
    if !offered {
        return Err(AppError::Validation(format!(
            "{} does not offer {spell_id} in {kind} slot {slot_index}",
            item.openalbion_item_name
        )));
    }
    Ok(())
}

/// Validates every entry in a spell selection against what the item actually offers, returning the
/// rows ready to insert.
///
/// Shared by `create_build` (items can arrive with abilities already chosen in the picker) and
/// `set_build_item_spells` (abilities edited afterwards), so both reject the same invalid choice
/// the same way. Validating everything up front, before either caller touches the database, keeps
/// a bad request from partially applying.
fn validated_spell_rows(
    item: &build_item::Model,
    spells: &BuildItemSpells,
) -> Result<Vec<(&'static str, i32, String)>, AppError> {
    let mut chosen = Vec::new();
    for (kind, entries) in [
        (ACTIVE_KIND, &spells.active),
        (PASSIVE_KIND, &spells.passive),
    ] {
        for (raw_index, spell_id) in entries {
            let slot_index: i32 = raw_index.parse().map_err(|_| {
                AppError::Validation(format!("{kind} slot {raw_index:?} is not a slot number"))
            })?;
            validate_ability_choice(item, kind, slot_index, spell_id)?;
            chosen.push((kind, slot_index, spell_id.clone()));
        }
    }
    Ok(chosen)
}

/// Resolves a user's display name by id, returning `"Unknown"` if the user no longer exists.
async fn username_of(db: &DatabaseConnection, user_id: i64) -> Result<String, AppError> {
    backend_identity::users::display_name::resolve_by_id(db, user_id).await
}

/// Every build sharing one `(created_by, name, category, role)` identity, oldest version first.
///
/// The group *is* that tuple — there is no separate group id — so the lookup uses the same
/// trimmed, case-insensitive name comparison as the uniqueness check, and a row whose name differs
/// only in case still belongs to its group. Another creator's homonym, or the same name under
/// another role, is a different group.
async fn build_version_group(
    db: &DatabaseConnection,
    name: &str,
    category_id: i64,
    role: &str,
    created_by: i64,
) -> Result<Vec<build::Model>, AppError> {
    let key = identity_key(name);
    let mut group: Vec<build::Model> = build::Entity::find()
        .filter(BuildColumn::CategoryId.eq(category_id))
        .filter(BuildColumn::Role.eq(role))
        .filter(BuildColumn::CreatedBy.eq(created_by))
        .all(db)
        .await?
        .into_iter()
        .filter(|candidate| identity_key(&candidate.name) == key)
        .collect();
    group.sort_by_key(|candidate| candidate.version);
    Ok(group)
}

/// Every comp sharing one `(created_by, name, category)` identity, oldest version first.
///
/// See [`build_version_group`]; comps have no role, so their identity stops at the category, and
/// `parent_id` is independent of it.
async fn comp_version_group(
    db: &impl ConnectionTrait,
    name: &str,
    category_id: i64,
    created_by: i64,
) -> Result<Vec<comp::Model>, AppError> {
    let key = identity_key(name);
    let mut group: Vec<comp::Model> = comp::Entity::find()
        .filter(CompColumn::CategoryId.eq(category_id))
        .filter(CompColumn::CreatedBy.eq(created_by))
        .all(db)
        .await?
        .into_iter()
        .filter(|candidate| identity_key(&candidate.name) == key)
        .collect();
    group.sort_by_key(|candidate| candidate.version);
    Ok(group)
}

/// Clears ability choices that the item now in the slot does not offer.
///
/// Swapping a Broadsword for a Holy Staff leaves the staff's slots empty rather than showing a
/// sword ability the player cannot actually cast. Choices the new item still offers are kept, so
/// re-tiering an item does not wipe the officer's work.
async fn drop_abilities_the_item_no_longer_offers(
    db: &impl ConnectionTrait,
    item: &build_item::Model,
    build_item_id: i64,
) -> Result<(), AppError> {
    let rows = build_item_spell::Entity::find()
        .filter(BuildItemSpellColumn::BuildItemId.eq(build_item_id))
        .all(db)
        .await?;

    for row in rows {
        if validate_ability_choice(item, &row.kind, row.slot_index, &row.spell_id).is_err() {
            build_item_spell::Entity::delete_by_id(row.id)
                .exec(db)
                .await?;
        }
    }
    Ok(())
}

/// Replaces every ability row of one equipped item with `chosen` (already validated).
async fn replace_item_spells(
    db: &impl ConnectionTrait,
    build_item_id: i64,
    chosen: Vec<(&'static str, i32, String)>,
) -> Result<(), AppError> {
    build_item_spell::Entity::delete_many()
        .filter(BuildItemSpellColumn::BuildItemId.eq(build_item_id))
        .exec(db)
        .await?;
    for (kind, slot_index, spell_id) in chosen {
        build_item_spell::ActiveModel {
            build_item_id: Set(build_item_id),
            kind: Set(kind.to_string()),
            slot_index: Set(slot_index),
            spell_id: Set(spell_id),
            ..Default::default()
        }
        .insert(db)
        .await?;
    }
    Ok(())
}

/// Service for executing business logic operations related to comps.
pub struct CompService;

/// Normalizes a build or comp name for identity comparison.
///
/// A build's identity is `(created_by, name, category, role)` and a comp's is
/// `(created_by, name, category)`; the name part is compared trimmed and case-insensitively so that
/// `"  pole hammer  "` cannot slip past `"Pole Hammer"`. The comparison lives here rather than in
/// a database index so it behaves identically on every supported backend regardless of collation.
fn identity_key(name: &str) -> String {
    name.trim().to_lowercase()
}

/// The conflict returned when a creator already holds a build with this name, category and role.
fn build_identity_taken(name: &str, role: &str) -> AppError {
    AppError::Conflict(format!(
        "A build named {:?} with role {role} already exists in this category",
        name.trim()
    ))
}

impl CompService {
    /// Creates a new instance of the `CompService`.
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    // ===== Build Categories =====

    /// Lists all build categories, ordered by name.
    pub async fn list_build_categories(
        &self,
        db: &DatabaseConnection,
    ) -> Result<Vec<BuildCategoryView>, AppError> {
        let categories = build_category::Entity::find()
            .order_by_asc(BuildCategoryColumn::Name)
            .all(db)
            .await?;

        Ok(categories
            .into_iter()
            .map(|c| BuildCategoryView {
                id: c.id,
                name: c.name,
                slug: c.slug,
                description: c.description,
                created_at: c.created_at.to_rfc3339(),
            })
            .collect())
    }

    /// Creates a new build category. The slug is derived from the name.
    pub async fn create_build_category(
        &self,
        db: &DatabaseConnection,
        req: CreateBuildCategoryRequest,
    ) -> Result<BuildCategoryView, AppError> {
        let active = build_category::ActiveModel {
            name: Set(req.name.clone()),
            slug: Set(slugify(&req.name)),
            description: Set(req.description),
            ..Default::default()
        };
        let category = active.insert(db).await?;

        Ok(BuildCategoryView {
            id: category.id,
            name: category.name,
            slug: category.slug,
            description: category.description,
            created_at: category.created_at.to_rfc3339(),
        })
    }

    /// Updates a build category's name and/or description.
    pub async fn update_build_category(
        &self,
        db: &DatabaseConnection,
        id: i64,
        req: UpdateBuildCategoryRequest,
    ) -> Result<BuildCategoryView, AppError> {
        let category = build_category::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build category {id} not found")))?;

        let mut active: build_category::ActiveModel = category.into();
        if let Some(name) = req.name {
            active.name = Set(name.clone());
            active.slug = Set(slugify(&name));
        }
        if let Some(description) = req.description {
            active.description = Set(Some(description));
        }

        let updated = active.update(db).await?;

        Ok(BuildCategoryView {
            id: updated.id,
            name: updated.name,
            slug: updated.slug,
            description: updated.description,
            created_at: updated.created_at.to_rfc3339(),
        })
    }

    /// Deletes a build category. Fails with [`AppError::Conflict`] if builds reference it.
    pub async fn delete_build_category(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<(), AppError> {
        let count = build::Entity::find()
            .filter(BuildColumn::CategoryId.eq(id))
            .count(db)
            .await?;

        if count > 0 {
            return Err(AppError::Conflict(format!(
                "Cannot delete build category {id}: {count} build(s) reference it"
            )));
        }

        build_category::Entity::delete_by_id(id).exec(db).await?;
        Ok(())
    }

    // ===== Comp Categories =====

    /// Lists all comp categories, ordered by name.
    pub async fn list_comp_categories(
        &self,
        db: &DatabaseConnection,
    ) -> Result<Vec<CompCategoryView>, AppError> {
        let categories = comp_category::Entity::find().all(db).await?;

        Ok(categories
            .into_iter()
            .map(|c| CompCategoryView {
                id: c.id,
                name: c.name,
                slug: c.slug,
                description: c.description,
                created_at: c.created_at.to_rfc3339(),
            })
            .collect())
    }

    /// Creates a new comp category. The slug is derived from the name.
    pub async fn create_comp_category(
        &self,
        db: &DatabaseConnection,
        req: CreateCompCategoryRequest,
    ) -> Result<CompCategoryView, AppError> {
        let active = comp_category::ActiveModel {
            name: Set(req.name.clone()),
            slug: Set(slugify(&req.name)),
            description: Set(req.description),
            ..Default::default()
        };
        let category = active.insert(db).await?;

        Ok(CompCategoryView {
            id: category.id,
            name: category.name,
            slug: category.slug,
            description: category.description,
            created_at: category.created_at.to_rfc3339(),
        })
    }

    /// Updates a comp category's name and/or description.
    pub async fn update_comp_category(
        &self,
        db: &DatabaseConnection,
        id: i64,
        req: UpdateCompCategoryRequest,
    ) -> Result<CompCategoryView, AppError> {
        let category = comp_category::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp category {id} not found")))?;

        let mut active: comp_category::ActiveModel = category.into();
        if let Some(name) = req.name {
            active.name = Set(name.clone());
            active.slug = Set(slugify(&name));
        }
        if let Some(description) = req.description {
            active.description = Set(Some(description));
        }

        let updated = active.update(db).await?;

        Ok(CompCategoryView {
            id: updated.id,
            name: updated.name,
            slug: updated.slug,
            description: updated.description,
            created_at: updated.created_at.to_rfc3339(),
        })
    }

    /// Creates the next version of a comp: a copy carrying every build entry and quantity.
    ///
    /// `parent_id` comes along, so a version of a variant stays a variant of the same parent —
    /// `parent_id` says "derived from a different comp" while `version` says "the same comp,
    /// revised", and the two are independent.
    ///
    /// Entries point at specific *build versions*, not build groups, so a comp version keeps
    /// running the builds it was authored against until someone changes it.
    ///
    /// `created_by` is part of the group identity and is copied from the source. `creator_id` is
    /// the officer who asked for the copy; it does not start a new group.
    pub async fn create_comp_version(
        &self,
        db: &DatabaseConnection,
        id: i64,
        creator_id: i64,
    ) -> Result<CompDetail, AppError> {
        let source = comp::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {id} not found")))?;
        // The actor is authorized by the router. The row stays in the source creator's group.
        let _ = creator_id;

        const ATTEMPTS: u8 = 5;
        for attempt in 1..=ATTEMPTS {
            let next_version =
                comp_version_group(db, &source.name, source.category_id, source.created_by)
                    .await?
                    .iter()
                    .map(|sibling| sibling.version)
                    .max()
                    .unwrap_or(0)
                    + 1;

            match self.insert_comp_version(db, &source, next_version).await {
                Ok(detail) => return Ok(detail),
                Err(AppError::Database(_)) if attempt < ATTEMPTS => continue,
                Err(error) => return Err(error),
            }
        }

        Err(AppError::Conflict(
            "Could not assign a version number — another version was being created at the same \
             time. Try again."
                .to_string(),
        ))
    }

    /// Inserts one comp version copy and its build entries in a single transaction.
    async fn insert_comp_version(
        &self,
        db: &DatabaseConnection,
        source: &comp::Model,
        version: i32,
    ) -> Result<CompDetail, AppError> {
        let txn = db.begin().await?;

        let copy = comp::ActiveModel {
            name: Set(source.name.clone()),
            description: Set(source.description.clone()),
            category_id: Set(source.category_id),
            version: Set(version),
            created_by: Set(source.created_by),
            parent_id: Set(source.parent_id),
            ..Default::default()
        }
        .insert(&txn)
        .await?;

        let entries = comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(source.id))
            .all(&txn)
            .await?;
        for entry in entries {
            comp_build::ActiveModel {
                comp_id: Set(copy.id),
                build_id: Set(entry.build_id),
                quantity: Set(entry.quantity),
                ..Default::default()
            }
            .insert(&txn)
            .await?;
        }

        txn.commit().await?;
        self.get_comp(db, copy.id).await
    }

    /// Deletes a comp category. Fails with [`AppError::Conflict`] if comps reference it.
    pub async fn delete_comp_category(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<(), AppError> {
        let count = comp::Entity::find()
            .filter(CompColumn::CategoryId.eq(id))
            .count(db)
            .await?;

        if count > 0 {
            return Err(AppError::Conflict(format!(
                "Cannot delete comp category {id}: {count} comp(s) reference it"
            )));
        }

        comp_category::Entity::delete_by_id(id).exec(db).await?;
        Ok(())
    }

    // ===== Builds =====

    async fn to_build_summary(
        &self,
        db: &DatabaseConnection,
        build: build::Model,
    ) -> Result<BuildSummary, AppError> {
        let role = parse_role(&build)?;

        let category = build_category::Entity::find_by_id(build.category_id)
            .one(db)
            .await?;
        let category_name = category.map(|c| c.name);

        let created_by_username = username_of(db, build.created_by).await?;

        let item_count = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(build.id))
            .count(db)
            .await?;
        let main_item_count = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(build.id))
            .filter(BuildItemColumn::Loadout.eq(BuildLoadout::Main.as_str()))
            .count(db)
            .await?;

        let weapon_item = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(build.id))
            .filter(BuildItemColumn::Loadout.eq(BuildLoadout::Main.as_str()))
            .filter(BuildItemColumn::Slot.eq(BuildSlot::Weapon.as_str()))
            .one(db)
            .await?;
        let weapon_key = weapon_item.and_then(|item| {
            backend_albion_data::openalbion::service::weapon_key_for_stored_item(
                item.openalbion_item_id,
                item.openalbion_item_icon.as_deref(),
            )
        });
        let weapon_name = weapon_key
            .as_deref()
            .and_then(backend_albion_data::openalbion::service::weapon_name_for_key)
            .map(str::to_string);

        Ok(BuildSummary {
            id: build.id,
            name: build.name,
            description: build.description,
            role,
            category_id: build.category_id,
            version: build.version,
            category_name,
            created_by_id: build.created_by,
            created_by_username,
            updated_at: build.updated_at.to_rfc3339(),
            item_count,
            main_item_count,
            archived_at: build.archived_at.map(|dt| dt.to_rfc3339()),
            weapon_key,
            weapon_name,
        })
    }

    async fn to_build_detail(
        &self,
        db: &DatabaseConnection,
        build: build::Model,
    ) -> Result<BuildDetail, AppError> {
        let items = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(build.id))
            .all(db)
            .await?;

        let mut item_views = Vec::with_capacity(items.len());
        for item in items {
            let slot = parse_slot(&item)?;
            let loadout = parse_loadout(&item)?;
            let spells = read_item_spells(db, item.id).await?;
            item_views.push(BuildItemView {
                loadout,
                spells,
                slot,
                openalbion_item_type: item.openalbion_item_type.clone(),
                openalbion_item_id: item.openalbion_item_id,
                openalbion_item_name: item.openalbion_item_name.clone(),
                openalbion_item_icon: icon_url_with_quality(
                    item.openalbion_item_icon.as_deref(),
                    item.openalbion_item_quality,
                ),
                openalbion_item_tier: item.openalbion_item_tier.clone(),
                openalbion_item_quality: item.openalbion_item_quality,
                openalbion_item_enchantment: item.openalbion_item_enchantment,
            });
        }

        // Resolve missing icon URLs by hitting the OpenAlbion catalog.
        // Items saved before the icon-normalization pipeline was wired up have
        // a null `openalbion_item_icon`; we fill it in at read time so the
        // frontend always gets a usable render.albiononline.com URL.
        self.resolve_missing_icons(&mut item_views).await?;
        for view in &mut item_views {
            view.openalbion_item_icon = icon_url_with_quality(
                view.openalbion_item_icon.as_deref(),
                view.openalbion_item_quality,
            );
        }

        let versions = build_version_group(
            db,
            &build.name,
            build.category_id,
            &build.role,
            build.created_by,
        )
        .await?
        .iter()
        .map(|sibling| BuildVersionRef {
            id: sibling.id,
            version: sibling.version,
        })
        .collect();
        let summary = self.to_build_summary(db, build).await?;

        Ok(BuildDetail {
            summary,
            items: item_views,
            versions,
        })
    }

    ///
    /// For every `BuildItemView` whose `openalbion_item_icon` is `None`, looks
    /// up the item in the bundled Albion catalog and fills in its local catalog
    /// render URL.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` if the local catalog cannot be read.
    async fn resolve_missing_icons(
        &self,
        item_views: &mut [BuildItemView],
    ) -> Result<(), AppError> {
        use backend_albion_data::openalbion::service::OpenAlbionService;

        let missing: Vec<&mut BuildItemView> = item_views
            .iter_mut()
            .filter(|v| v.openalbion_item_icon.is_none())
            .collect();
        if missing.is_empty() {
            return Ok(());
        }

        // Collect the set of (item_type, item_id) pairs we need to resolve.
        let mut needed_by_type: std::collections::HashMap<String, HashSet<i64>> =
            std::collections::HashMap::new();
        for v in &missing {
            needed_by_type
                .entry(v.openalbion_item_type.clone())
                .or_default()
                .insert(v.openalbion_item_id);
        }

        // Build an id → icon lookup from the bundled catalog in one local read.
        let catalog = OpenAlbionService::new().list_catalog().await?;
        let mut icon_map: std::collections::HashMap<i64, String> = std::collections::HashMap::new();
        for (type_str, ids) in &needed_by_type {
            for item in &catalog {
                if item.item_type.as_deref() == Some(type_str.as_str())
                    && ids.contains(&item.id)
                    && let Some(icon) = &item.icon
                {
                    icon_map.insert(item.id, icon.clone());
                }
            }
        }

        // Apply resolved icons back into the views.
        for v in item_views.iter_mut() {
            if v.openalbion_item_icon.is_none()
                && let Some(icon) = icon_map.get(&v.openalbion_item_id)
            {
                v.openalbion_item_icon = Some(icon.clone());
            }
        }

        Ok(())
    }

    /// Lists builds with optional filtering by role, category, and name substring, paginated.
    pub async fn list_builds(
        &self,
        db: &DatabaseConnection,
        filters: BuildFilters,
        pagination: PaginationParams,
    ) -> Result<PaginatedData<BuildSummary>, AppError> {
        let limit = pagination.limit();
        let page = pagination.offset_page();

        let mut query = build::Entity::find();

        query = if filters.archived.unwrap_or(false) {
            query.filter(BuildColumn::ArchivedAt.is_not_null())
        } else {
            query.filter(BuildColumn::ArchivedAt.is_null())
        };

        if let Some(role) = filters.role {
            query = query.filter(BuildColumn::Role.eq(role.to_string()));
        }
        if let Some(category_id) = filters.category_id {
            query = query.filter(BuildColumn::CategoryId.eq(category_id));
        }
        if let Some(created_by) = filters.created_by {
            query = query.filter(BuildColumn::CreatedBy.eq(created_by));
        }

        let search = filters.search.or(filters.q);
        if let Some(s) = search.filter(|value| !value.trim().is_empty()) {
            let pattern = format!("%{}%", s.trim());
            query = query.filter(
                Expr::expr(Func::lower(Expr::col(BuildColumn::Name))).like(pattern.to_lowercase()),
            );
        }

        let sort_column = resolve_sort_key(
            filters.sort.as_deref(),
            &[
                ("name", BuildColumn::Name),
                ("role", BuildColumn::Role),
                ("created_at", BuildColumn::CreatedAt),
            ],
            BuildColumn::CreatedAt,
        )?;
        let order = SortOrder::from_query(filters.order.as_deref());
        let query = match order {
            SortOrder::Asc => query.order_by_asc(sort_column),
            SortOrder::Desc => query.order_by_desc(sort_column),
        };

        let paginator = query.paginate(db, limit);
        let total_items = paginator.num_items().await?;
        let total_pages = paginator.num_pages().await?;
        let builds = paginator.fetch_page(page).await?;

        let mut summaries = Vec::with_capacity(builds.len());
        for b in builds {
            summaries.push(self.to_build_summary(db, b).await?);
        }

        Ok(PaginatedData::new(
            summaries,
            total_items,
            total_pages,
            page + 1,
            limit,
        ))
    }
    /// Refuses a build identity — the `(created_by, name, category, role)` tuple — that this
    /// creator already holds.
    ///
    /// `exclude_id` keeps a build from conflicting with itself when it is being renamed in place.
    /// Versions of the same build deliberately share the tuple, so they are not a conflict here;
    /// the `(created_by, name, category_id, role, version)` index is what keeps two rows from
    /// claiming one version. Another creator's homonym, and the same name under another role, are
    /// allowed.
    async fn ensure_build_identity_free(
        &self,
        db: &DatabaseConnection,
        name: &str,
        category_id: i64,
        role: &str,
        created_by: i64,
        exclude_id: Option<i64>,
    ) -> Result<(), AppError> {
        let key = identity_key(name);
        let siblings = build::Entity::find()
            .filter(BuildColumn::CategoryId.eq(category_id))
            .filter(BuildColumn::Role.eq(role))
            .filter(BuildColumn::CreatedBy.eq(created_by))
            .all(db)
            .await?;

        let taken = siblings
            .iter()
            .any(|sibling| Some(sibling.id) != exclude_id && identity_key(&sibling.name) == key);
        if taken {
            return Err(build_identity_taken(name, role));
        }
        Ok(())
    }

    /// Refuses moving a build group (rename, new category or new role) onto an identity another
    /// build group of the same creator already holds.
    ///
    /// Every version of the build being moved is excluded, since they are moving together.
    async fn ensure_group_identity_free(
        &self,
        db: &DatabaseConnection,
        build: &build::Model,
        name: &str,
        category_id: i64,
        role: &str,
    ) -> Result<(), AppError> {
        let moving: std::collections::HashSet<i64> = build_version_group(
            db,
            &build.name,
            build.category_id,
            &build.role,
            build.created_by,
        )
        .await?
        .iter()
        .map(|sibling| sibling.id)
        .collect();
        let key = identity_key(name);
        let taken = build::Entity::find()
            .filter(BuildColumn::CategoryId.eq(category_id))
            .filter(BuildColumn::Role.eq(role))
            .filter(BuildColumn::CreatedBy.eq(build.created_by))
            .all(db)
            .await?
            .into_iter()
            .any(|candidate| {
                !moving.contains(&candidate.id) && identity_key(&candidate.name) == key
            });
        if taken {
            return Err(build_identity_taken(name, role));
        }
        Ok(())
    }

    /// Refuses a comp group rename onto an identity another comp group already holds.
    async fn ensure_comp_group_identity_free(
        &self,
        db: &impl ConnectionTrait,
        comp: &comp::Model,
        name: &str,
        category_id: i64,
    ) -> Result<(), AppError> {
        let moving: std::collections::HashSet<i64> =
            comp_version_group(db, &comp.name, comp.category_id, comp.created_by)
                .await?
                .iter()
                .map(|sibling| sibling.id)
                .collect();
        let key = identity_key(name);
        let taken = comp::Entity::find()
            .filter(CompColumn::CategoryId.eq(category_id))
            .filter(CompColumn::CreatedBy.eq(comp.created_by))
            .all(db)
            .await?
            .into_iter()
            .any(|candidate| {
                !moving.contains(&candidate.id) && identity_key(&candidate.name) == key
            });
        if taken {
            return Err(AppError::Conflict(format!(
                "A composition named {:?} already exists in this category",
                name.trim()
            )));
        }
        Ok(())
    }

    /// Refuses a comp identity — the `(created_by, name, category)` triple — that this creator
    /// already holds.
    ///
    /// See [`CompService::ensure_build_identity_free`]; the rules are identical, except that comps
    /// have no role.
    async fn ensure_comp_identity_free(
        &self,
        db: &DatabaseConnection,
        name: &str,
        category_id: i64,
        created_by: i64,
        exclude_id: Option<i64>,
    ) -> Result<(), AppError> {
        let key = identity_key(name);
        let siblings = comp::Entity::find()
            .filter(CompColumn::CategoryId.eq(category_id))
            .filter(CompColumn::CreatedBy.eq(created_by))
            .all(db)
            .await?;

        let taken = siblings
            .iter()
            .any(|sibling| Some(sibling.id) != exclude_id && identity_key(&sibling.name) == key);
        if taken {
            return Err(AppError::Conflict(format!(
                "A composition named {:?} already exists in this category",
                name.trim()
            )));
        }
        Ok(())
    }

    /// Creates a new build with optional initial items, validating the category exists.
    pub async fn create_build(
        &self,
        db: &DatabaseConnection,
        creator_id: i64,
        req: CreateBuildRequest,
    ) -> Result<BuildDetail, AppError> {
        // Validate category exists.
        let category_exists = build_category::Entity::find_by_id(req.category_id)
            .one(db)
            .await?
            .is_some();
        if !category_exists {
            return Err(AppError::NotFound(format!(
                "Build category {} not found",
                req.category_id
            )));
        }

        // Every build except a battle mount is fielded with a main-hand weapon, and the weapon is
        // what members' declared weapons are matched against at signup.
        let has_weapon = req
            .items
            .as_ref()
            .is_some_and(|items| items.iter().any(|item| item.slot == BuildSlot::Weapon));
        if !role_needs_no_weapon(req.role) && !has_weapon {
            return Err(AppError::Validation(MAIN_WEAPON_REQUIRED.to_string()));
        }

        self.ensure_build_identity_free(
            db,
            &req.name,
            req.category_id,
            &req.role.to_string(),
            creator_id,
            None,
        )
        .await?;

        let txn = db.begin().await?;

        let active = build::ActiveModel {
            name: Set(req.name.trim().to_string()),
            description: Set(req.description),
            role: Set(req.role.to_string()),
            category_id: Set(req.category_id),
            created_by: Set(creator_id),
            ..Default::default()
        };
        let inserted = active.insert(&txn).await?;

        if let Some(items) = req.items {
            let mut used_slots = HashSet::with_capacity(items.len());
            for item in items {
                let slot = item.slot.to_string();
                if !used_slots.insert(slot.clone()) {
                    return Err(AppError::Validation(format!(
                        "duplicate build item slot: {slot}"
                    )));
                }

                let catalog_item = validate_catalog_item(
                    item.slot,
                    &item.openalbion_item_type,
                    item.openalbion_item_id,
                    item.openalbion_item_tier.as_deref(),
                    item.openalbion_item_quality,
                    item.openalbion_item_enchantment,
                )?;
                let spells = item.spells;
                let quality = parse_item_quality(item.openalbion_item_quality)
                    .map_err(AppError::Validation)?;
                let enchantment = parse_item_enchantment(item.openalbion_item_enchantment)
                    .map_err(AppError::Validation)?;
                let resolved = ResolvedItem::from_catalog(catalog_item, quality);
                let active = build_item::ActiveModel {
                    build_id: Set(inserted.id),
                    // Items supplied at creation time are always the main loadout; the swap is
                    // filled in afterwards, one slot at a time.
                    loadout: Set(BuildLoadout::Main.to_string()),
                    slot: Set(slot),
                    openalbion_item_type: Set(item.openalbion_item_type),
                    openalbion_item_id: Set(catalog_item.id),
                    openalbion_item_name: Set(resolved.name),
                    openalbion_item_icon: Set(resolved.icon),
                    openalbion_item_tier: Set(resolved.tier),
                    openalbion_item_quality: Set(quality),
                    openalbion_item_enchantment: Set(enchantment),
                    ..Default::default()
                };
                let inserted_item = active.insert(&txn).await?;

                // Abilities the officer already picked in the item's search popover, so the
                // build comes out of creation fully slotted rather than needing a second pass.
                if let Some(spells) = spells {
                    for (kind, slot_index, spell_id) in
                        validated_spell_rows(&inserted_item, &spells)?
                    {
                        build_item_spell::ActiveModel {
                            build_item_id: Set(inserted_item.id),
                            kind: Set(kind.to_string()),
                            slot_index: Set(slot_index),
                            spell_id: Set(spell_id),
                            ..Default::default()
                        }
                        .insert(&txn)
                        .await?;
                    }
                }
            }
        }

        txn.commit().await?;

        self.to_build_detail(db, inserted).await
    }

    /// Gets a single build's full detail, including items.
    pub async fn get_build(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<BuildDetail, AppError> {
        let build = build::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {id} not found")))?;

        self.to_build_detail(db, build).await
    }

    /// Updates a build's editable fields.
    pub async fn update_build(
        &self,
        db: &DatabaseConnection,
        id: i64,
        req: UpdateBuildRequest,
    ) -> Result<BuildDetail, AppError> {
        let build = build::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {id} not found")))?;

        if let Some(category_id) = req.category_id {
            let exists = build_category::Entity::find_by_id(category_id)
                .one(db)
                .await?
                .is_some();
            if !exists {
                return Err(AppError::NotFound(format!(
                    "Build category {category_id} not found"
                )));
            }
            let _ = category_id; // used above for validation
        }

        let group = build_version_group(
            db,
            &build.name,
            build.category_id,
            &build.role,
            build.created_by,
        )
        .await?;

        // The role is part of the group's identity, so a new role moves every version. Switching
        // to a role that needs a weapon therefore requires one on each of them. Other edits leave
        // a legacy weaponless build editable, so it can still be fixed.
        if let Some(new_role) = req.role
            && !role_needs_no_weapon(new_role)
            && new_role != parse_role(&build)?
        {
            for sibling in &group {
                if !has_main_weapon(db, sibling.id).await? {
                    return Err(AppError::Validation(MAIN_WEAPON_REQUIRED.to_string()));
                }
            }
        }

        let target_name = req
            .name
            .as_deref()
            .unwrap_or(&build.name)
            .trim()
            .to_string();
        let target_category = req.category_id.unwrap_or(build.category_id);
        let target_role = req
            .role
            .map_or_else(|| build.role.clone(), |role| role.to_string());
        let identity_changed = identity_key(&target_name) != identity_key(&build.name)
            || target_category != build.category_id
            || target_role != build.role;
        if identity_changed {
            self.ensure_group_identity_free(
                db,
                &build,
                &target_name,
                target_category,
                &target_role,
            )
            .await?;
        }

        let txn = db.begin().await?;

        // Name, category and role are the group's identity, so changing one moves every version at
        // once — otherwise one version would split off into an identity of its own.
        if identity_changed {
            for sibling in &group {
                let mut moving: build::ActiveModel = sibling.clone().into();
                moving.name = Set(target_name.clone());
                moving.category_id = Set(target_category);
                moving.role = Set(target_role.clone());
                moving.updated_at = Set(now());
                moving.update(&txn).await?;
            }
        }

        let current = build::Entity::find_by_id(build.id)
            .one(&txn)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {id} not found")))?;
        let mut active: build::ActiveModel = current.into();
        if let Some(description) = req.description {
            active.description = Set(Some(description));
        }
        active.updated_at = Set(now());
        let updated = active.update(&txn).await?;
        txn.commit().await?;

        self.to_build_detail(db, updated).await
    }

    /// Creates the next version of a build: a full copy that can be edited on its own.
    ///
    /// The copy carries both loadouts and every ability choice, because a version that silently
    /// dropped the swap would be worse than no version at all. Name, category, role and
    /// `created_by` are inherited — they are the group's identity, and every version shares them.
    /// `creator_id` is the officer who asked for the copy; it does not start a new group.
    ///
    /// The new number is `max(version) + 1` within the group. Two concurrent requests would both
    /// compute the same number, so the `(created_by, name, category_id, role, version)` unique index
    /// is what actually decides; the loser retries rather than failing the officer's click.
    pub async fn create_build_version(
        &self,
        db: &DatabaseConnection,
        id: i64,
        creator_id: i64,
    ) -> Result<BuildDetail, AppError> {
        let source = build::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {id} not found")))?;
        // The actor is authorized by the router. The row stays in the source creator's group.
        let _ = creator_id;

        // A version is a full copy, so it must be a valid build on its own.
        if !role_needs_no_weapon(parse_role(&source)?) && !has_main_weapon(db, source.id).await? {
            return Err(AppError::Validation(MAIN_WEAPON_REQUIRED.to_string()));
        }

        const ATTEMPTS: u8 = 5;
        for attempt in 1..=ATTEMPTS {
            let next_version = build_version_group(
                db,
                &source.name,
                source.category_id,
                &source.role,
                source.created_by,
            )
            .await?
            .iter()
            .map(|sibling| sibling.version)
            .max()
            .unwrap_or(0)
                + 1;

            match self.insert_build_version(db, &source, next_version).await {
                Ok(detail) => return Ok(detail),
                // Another request claimed this number first; recompute and try again.
                Err(AppError::Database(_)) if attempt < ATTEMPTS => continue,
                Err(error) => return Err(error),
            }
        }

        Err(AppError::Conflict(
            "Could not assign a version number — another version was being created at the same \
             time. Try again."
                .to_string(),
        ))
    }

    /// Inserts one version copy in a single transaction, items and abilities included.
    async fn insert_build_version(
        &self,
        db: &DatabaseConnection,
        source: &build::Model,
        version: i32,
    ) -> Result<BuildDetail, AppError> {
        let txn = db.begin().await?;

        let copy = build::ActiveModel {
            name: Set(source.name.clone()),
            description: Set(source.description.clone()),
            role: Set(source.role.clone()),
            category_id: Set(source.category_id),
            version: Set(version),
            created_by: Set(source.created_by),
            ..Default::default()
        }
        .insert(&txn)
        .await?;

        let items = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(source.id))
            .all(&txn)
            .await?;

        for item in items {
            let copied_item = build_item::ActiveModel {
                build_id: Set(copy.id),
                loadout: Set(item.loadout.clone()),
                slot: Set(item.slot.clone()),
                openalbion_item_type: Set(item.openalbion_item_type.clone()),
                openalbion_item_id: Set(item.openalbion_item_id),
                openalbion_item_name: Set(item.openalbion_item_name.clone()),
                openalbion_item_icon: Set(item.openalbion_item_icon.clone()),
                openalbion_item_tier: Set(item.openalbion_item_tier.clone()),
                openalbion_item_quality: Set(item.openalbion_item_quality),
                openalbion_item_enchantment: Set(item.openalbion_item_enchantment),
                ..Default::default()
            }
            .insert(&txn)
            .await?;

            let chosen = build_item_spell::Entity::find()
                .filter(BuildItemSpellColumn::BuildItemId.eq(item.id))
                .all(&txn)
                .await?;
            for spell in chosen {
                build_item_spell::ActiveModel {
                    build_item_id: Set(copied_item.id),
                    kind: Set(spell.kind),
                    slot_index: Set(spell.slot_index),
                    spell_id: Set(spell.spell_id),
                    ..Default::default()
                }
                .insert(&txn)
                .await?;
            }
        }

        txn.commit().await?;
        self.get_build(db, copy.id).await
    }

    /// Deletes a build. Fails with [`AppError::Conflict`] if any comp references it.
    ///
    /// `comp_builds.build_id`, `event_participations.{primary,secondary}_build_id`, and
    /// `event_roster_roles.build_id` are all `RESTRICT` FKs — checked here first so the
    /// caller gets the specific blocking comps/events back instead of a raw constraint error.
    pub async fn delete_build(&self, db: &DatabaseConnection, id: i64) -> Result<(), AppError> {
        let blocking_comps = comp_build::Entity::find()
            .filter(CompBuildColumn::BuildId.eq(id))
            .find_also_related(comp::Entity)
            .all(db)
            .await?;

        let mut references: Vec<BlockingReference> = blocking_comps
            .into_iter()
            .filter_map(|(_, comp)| comp)
            .map(|c| BlockingReference {
                resource: "comp".to_string(),
                id: c.id,
                label: c.name,
            })
            .collect();

        let mut blocking_event_ids: HashSet<i64> = HashSet::new();
        for participation in event_participation::Entity::find()
            .filter(
                EventParticipationColumn::PrimaryBuildId
                    .eq(id)
                    .or(EventParticipationColumn::SecondaryBuildId.eq(id)),
            )
            .all(db)
            .await?
        {
            blocking_event_ids.insert(participation.event_id);
        }
        for roster_role in event_roster_role::Entity::find()
            .filter(EventRosterRoleColumn::BuildId.eq(id))
            .all(db)
            .await?
        {
            blocking_event_ids.insert(roster_role.event_id);
        }

        if !blocking_event_ids.is_empty() {
            references.extend(
                event::Entity::find()
                    .filter(event::Column::Id.is_in(blocking_event_ids))
                    .all(db)
                    .await?
                    .into_iter()
                    .map(|e| BlockingReference {
                        resource: "event".to_string(),
                        id: e.id,
                        label: e.title,
                    }),
            );
        }

        if !references.is_empty() {
            return Err(AppError::ConflictWithReferences {
                message: format!(
                    "Cannot delete build {id}: {} comp(s)/event(s) still use it",
                    references.len()
                ),
                references,
            });
        }

        build::Entity::delete_by_id(id).exec(db).await?;
        Ok(())
    }

    /// Archives a build so it stops being offered for new use, without touching the row itself.
    ///
    /// Unlike [`Self::delete_build`], this never fails on references: everything already using the
    /// build — comps, event rosters, past participations — keeps pointing at the exact same row.
    /// Archiving only removes it from `list_builds`'s default (active) results, so pickers stop
    /// offering it while existing usages render unchanged.
    pub async fn archive_build(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<BuildDetail, AppError> {
        let build = build::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {id} not found")))?;
        let mut active: build::ActiveModel = build.into();
        active.archived_at = Set(Some(chrono::Utc::now().into()));
        active.update(db).await?;
        self.get_build(db, id).await
    }

    /// Reverses [`Self::archive_build`], making the build selectable again.
    pub async fn unarchive_build(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<BuildDetail, AppError> {
        let build = build::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {id} not found")))?;
        let mut active: build::ActiveModel = build.into();
        active.archived_at = Set(None);
        active.update(db).await?;
        self.get_build(db, id).await
    }

    /// Upserts (insert-or-update) the item in a specific slot of a build.
    ///
    /// The request names a catalog item by id; its name, icon and tier are taken from the catalog
    /// (see [`ResolvedItem`]), whatever the client sent. The item and — when the body carries
    /// `spells` — its ability choices are written in one transaction: a body whose abilities the
    /// item does not offer is refused as a whole and the slot keeps its previous item and
    /// abilities. Without `spells`, abilities the new item still offers are kept and the rest are
    /// dropped.
    pub async fn upsert_build_item(
        &self,
        db: &DatabaseConnection,
        build_id: i64,
        loadout: BuildLoadout,
        slot: BuildSlot,
        req: UpsertBuildItemRequest,
    ) -> Result<BuildDetail, AppError> {
        // Ensure build exists.
        let _ = build::Entity::find_by_id(build_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {build_id} not found")))?;

        let quality =
            parse_item_quality(req.openalbion_item_quality).map_err(AppError::Validation)?;
        let enchantment = parse_item_enchantment(req.openalbion_item_enchantment)
            .map_err(AppError::Validation)?;
        let catalog_item = validate_catalog_item(
            slot,
            &req.openalbion_item_type,
            req.openalbion_item_id,
            req.openalbion_item_tier.as_deref(),
            req.openalbion_item_quality,
            req.openalbion_item_enchantment,
        )?;
        let resolved = ResolvedItem::from_catalog(catalog_item, quality);

        let txn = db.begin().await?;
        let existing = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(build_id))
            .filter(BuildItemColumn::Loadout.eq(loadout.to_string()))
            .filter(BuildItemColumn::Slot.eq(slot.to_string()))
            .one(&txn)
            .await?;

        let stored = if let Some(model) = existing {
            let mut active: build_item::ActiveModel = model.into();
            active.openalbion_item_type = Set(req.openalbion_item_type);
            active.openalbion_item_id = Set(catalog_item.id);
            active.openalbion_item_name = Set(resolved.name);
            active.openalbion_item_icon = Set(resolved.icon);
            active.openalbion_item_tier = Set(resolved.tier);
            active.openalbion_item_quality = Set(quality);
            active.openalbion_item_enchantment = Set(enchantment);
            let updated = active.update(&txn).await?;
            if req.spells.is_none() {
                drop_abilities_the_item_no_longer_offers(&txn, &updated, updated.id).await?;
            }
            updated
        } else {
            build_item::ActiveModel {
                build_id: Set(build_id),
                loadout: Set(loadout.to_string()),
                slot: Set(slot.to_string()),
                openalbion_item_type: Set(req.openalbion_item_type),
                openalbion_item_id: Set(catalog_item.id),
                openalbion_item_name: Set(resolved.name),
                openalbion_item_icon: Set(resolved.icon),
                openalbion_item_tier: Set(resolved.tier),
                openalbion_item_quality: Set(quality),
                openalbion_item_enchantment: Set(enchantment),
                ..Default::default()
            }
            .insert(&txn)
            .await?
        };

        if let Some(spells) = &req.spells {
            let chosen = validated_spell_rows(&stored, spells)?;
            replace_item_spells(&txn, stored.id, chosen).await?;
        }
        txn.commit().await?;

        self.get_build(db, build_id).await
    }

    /// Replaces the abilities chosen on one equipped item.
    ///
    /// The whole selection is sent at once so the result is atomic: a slot the request omits is
    /// cleared. Every choice is validated against what that item actually offers, so a stale client
    /// cannot persist a spell the weapon does not have.
    pub async fn set_build_item_spells(
        &self,
        db: &DatabaseConnection,
        build_id: i64,
        loadout: BuildLoadout,
        slot: BuildSlot,
        req: BuildItemSpells,
    ) -> Result<BuildDetail, AppError> {
        let item = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(build_id))
            .filter(BuildItemColumn::Loadout.eq(loadout.to_string()))
            .filter(BuildItemColumn::Slot.eq(slot.to_string()))
            .one(db)
            .await?
            .ok_or_else(|| {
                AppError::NotFound(format!(
                    "Build {build_id} has no item in the {loadout} {slot} slot"
                ))
            })?;

        let chosen = validated_spell_rows(&item, &req)?;

        let txn = db.begin().await?;
        replace_item_spells(&txn, item.id, chosen).await?;
        txn.commit().await?;

        self.get_build(db, build_id).await
    }

    /// Removes the item from a specific slot of a build. No-op if the slot is already empty.
    pub async fn remove_build_item(
        &self,
        db: &DatabaseConnection,
        build_id: i64,
        loadout: BuildLoadout,
        slot: BuildSlot,
    ) -> Result<(), AppError> {
        build_item::Entity::delete_many()
            .filter(BuildItemColumn::BuildId.eq(build_id))
            .filter(BuildItemColumn::Loadout.eq(loadout.to_string()))
            .filter(BuildItemColumn::Slot.eq(slot.to_string()))
            .exec(db)
            .await?;
        Ok(())
    }

    // ===== Comps =====

    async fn to_comp_summary(
        &self,
        db: &DatabaseConnection,
        comp: comp::Model,
    ) -> Result<CompSummary, AppError> {
        let category = comp_category::Entity::find_by_id(comp.category_id)
            .one(db)
            .await?;
        let category_name = category.map(|c| c.name);

        let created_by_username = username_of(db, comp.created_by).await?;

        let comp_builds = comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(comp.id))
            .all(db)
            .await?;
        let build_count = comp_builds.len() as u64;
        let total_quantity: i64 = comp_builds.iter().map(|cb| i64::from(cb.quantity)).sum();

        Ok(CompSummary {
            id: comp.id,
            name: comp.name,
            description: comp.description,
            category_id: comp.category_id,
            version: comp.version,
            category_name,
            created_by_id: comp.created_by,
            created_by_username,
            created_at: comp.created_at.to_rfc3339(),
            build_count,
            total_quantity,
            parent_id: comp.parent_id,
            archived_at: comp.archived_at.map(|dt| dt.to_rfc3339()),
        })
    }

    async fn to_comp_detail(
        &self,
        db: &DatabaseConnection,
        comp: comp::Model,
    ) -> Result<CompDetail, AppError> {
        let comp_builds = comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(comp.id))
            .all(db)
            .await?;

        let mut views = Vec::with_capacity(comp_builds.len());
        for cb in comp_builds {
            let build = build::Entity::find_by_id(cb.build_id)
                .one(db)
                .await?
                .ok_or_else(|| {
                    AppError::Internal(format!(
                        "Build {} referenced by comp_build {} no longer exists",
                        cb.build_id, cb.id
                    ))
                })?;
            let summary = self.to_build_summary(db, build).await?;
            views.push(CompBuildView {
                build_id: cb.build_id,
                build: summary,
                quantity: cb.quantity,
            });
        }

        let versions = comp_version_group(db, &comp.name, comp.category_id, comp.created_by)
            .await?
            .iter()
            .map(|sibling| BuildVersionRef {
                id: sibling.id,
                version: sibling.version,
            })
            .collect();
        let summary = self.to_comp_summary(db, comp).await?;

        Ok(CompDetail {
            summary,
            builds: views,
            versions,
        })
    }

    /// Lists comps with optional filtering by category and name substring, paginated.
    pub async fn list_comps(
        &self,
        db: &DatabaseConnection,
        filters: CompFilters,
        pagination: PaginationParams,
    ) -> Result<PaginatedData<CompSummary>, AppError> {
        let limit = pagination.limit();
        let page = pagination.offset_page();

        let mut query = comp::Entity::find();

        query = if filters.archived.unwrap_or(false) {
            query.filter(CompColumn::ArchivedAt.is_not_null())
        } else {
            query.filter(CompColumn::ArchivedAt.is_null())
        };

        if let Some(category_id) = filters.category_id {
            query = query.filter(CompColumn::CategoryId.eq(category_id));
        }
        if let Some(created_by) = filters.created_by {
            query = query.filter(CompColumn::CreatedBy.eq(created_by));
        }

        let search = filters.search.or(filters.q);
        if let Some(s) = search.filter(|value| !value.trim().is_empty()) {
            let pattern = format!("%{}%", s.trim());
            query = query.filter(
                Expr::expr(Func::lower(Expr::col(CompColumn::Name))).like(pattern.to_lowercase()),
            );
        }

        if let Some(date_from) = filters.date_from
            && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&date_from)
        {
            query = query.filter(CompColumn::CreatedAt.gte(dt));
        }

        if let Some(date_to) = filters.date_to
            && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&date_to)
        {
            query = query.filter(CompColumn::CreatedAt.lte(dt));
        }

        let sort_column = resolve_sort_key(
            filters.sort.as_deref(),
            &[
                ("name", CompColumn::Name),
                ("created_at", CompColumn::CreatedAt),
                ("category", CompColumn::CategoryId),
            ],
            CompColumn::CreatedAt,
        )?;
        let order = SortOrder::from_query(filters.order.as_deref());
        let query = match order {
            SortOrder::Asc => query.order_by_asc(sort_column),
            SortOrder::Desc => query.order_by_desc(sort_column),
        };

        let paginator = query.paginate(db, limit);
        let total_items = paginator.num_items().await?;
        let total_pages = paginator.num_pages().await?;
        let comps = paginator.fetch_page(page).await?;

        let mut summaries = Vec::with_capacity(comps.len());
        for c in comps {
            summaries.push(self.to_comp_summary(db, c).await?);
        }

        Ok(PaginatedData::new(
            summaries,
            total_items,
            total_pages,
            page + 1,
            limit,
        ))
    }

    /// Creates a comp. When a parent is supplied, `builds` contains only the additions to the
    /// parent's snapshot; the persisted child contains the complete merged snapshot.
    pub async fn create_comp(
        &self,
        db: &DatabaseConnection,
        creator_id: i64,
        req: CreateCompRequest,
    ) -> Result<CompDetail, AppError> {
        let CreateCompRequest {
            name,
            description,
            category_id,
            builds,
            parent_id,
        } = req;

        let category_exists = comp_category::Entity::find_by_id(category_id)
            .one(db)
            .await?
            .is_some();
        if !category_exists {
            return Err(AppError::NotFound(format!(
                "Comp category {category_id} not found"
            )));
        }
        if builds.iter().any(|build| build.quantity < 1) {
            return Err(AppError::Validation("quantity must be >= 1".to_string()));
        }
        self.ensure_comp_identity_free(db, &name, category_id, creator_id, None)
            .await?;

        let mut snapshot = BTreeMap::<i64, i32>::new();
        let parent_capacity = if let Some(parent_id) = parent_id {
            let parent = comp::Entity::find_by_id(parent_id)
                .one(db)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("Parent comp {parent_id} not found")))?;
            if parent.archived_at.is_some() {
                return Err(AppError::Validation(format!(
                    "Comp {:?} is archived and can't be used as a parent",
                    parent.name
                )));
            }
            let parent_builds = comp_build::Entity::find()
                .filter(CompBuildColumn::CompId.eq(parent.id))
                .all(db)
                .await?;
            for parent_build in parent_builds {
                snapshot.insert(parent_build.build_id, parent_build.quantity);
            }
            snapshot.values().map(|quantity| i64::from(*quantity)).sum()
        } else {
            0
        };

        for addition in builds {
            let build = build::Entity::find_by_id(addition.build_id)
                .one(db)
                .await?
                .ok_or_else(|| {
                    AppError::NotFound(format!("Build {} not found", addition.build_id))
                })?;
            if build.archived_at.is_some() {
                return Err(AppError::Validation(format!(
                    "Build {:?} is archived and can't be added to a comp",
                    build.name
                )));
            }
            let quantity = snapshot.entry(addition.build_id).or_default();
            *quantity = quantity.checked_add(addition.quantity).ok_or_else(|| {
                AppError::Validation(format!(
                    "quantity for build {} exceeds the supported limit",
                    addition.build_id
                ))
            })?;
        }

        let total_capacity: i64 = snapshot.values().map(|quantity| i64::from(*quantity)).sum();
        if parent_id.is_some() && total_capacity <= parent_capacity {
            return Err(AppError::Validation(
                "an expansion comp must have a capacity greater than its parent".to_string(),
            ));
        }

        let txn = db.begin().await?;
        let inserted = comp::ActiveModel {
            name: Set(name.trim().to_string()),
            description: Set(description),
            category_id: Set(category_id),
            created_by: Set(creator_id),
            parent_id: Set(parent_id),
            ..Default::default()
        }
        .insert(&txn)
        .await?;

        for (build_id, quantity) in snapshot {
            comp_build::ActiveModel {
                comp_id: Set(inserted.id),
                build_id: Set(build_id),
                quantity: Set(quantity),
                ..Default::default()
            }
            .insert(&txn)
            .await?;
        }

        txn.commit().await?;
        self.to_comp_detail(db, inserted).await
    }

    /// Gets a single comp's full detail, including its builds.
    pub async fn get_comp(&self, db: &DatabaseConnection, id: i64) -> Result<CompDetail, AppError> {
        let comp = comp::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {id} not found")))?;

        self.to_comp_detail(db, comp).await
    }

    /// Updates a comp's editable fields.
    ///
    /// Everything happens in one transaction and the checks run before the writes they guard: a
    /// request that fails validation (unknown or archived parent, cycle, capacity not greater
    /// than the parent's, identity clash) leaves the comp, its group and its builds exactly as
    /// they were.
    pub async fn update_comp(
        &self,
        db: &DatabaseConnection,
        id: i64,
        req: UpdateCompRequest,
    ) -> Result<CompDetail, AppError> {
        let txn = db.begin().await?;

        let comp = comp::Entity::find_by_id(id)
            .one(&txn)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {id} not found")))?;

        if let Some(category_id) = req.category_id {
            let exists = comp_category::Entity::find_by_id(category_id)
                .one(&txn)
                .await?
                .is_some();
            if !exists {
                return Err(AppError::NotFound(format!(
                    "Comp category {category_id} not found"
                )));
            }
        }

        // Parent checks that need no merge come first, so a bad request is refused before any
        // other write. (The transaction would roll the writes back anyway; this keeps the cheap
        // refusals cheap and the error precedence stable.)
        if let Some(Some(parent_id)) = req.parent_id
            && comp.parent_id != Some(parent_id)
        {
            self.validate_parent_target(&txn, id, parent_id).await?;
        }

        let target_name = req.name.as_deref().unwrap_or(&comp.name).trim().to_string();
        let target_category = req.category_id.unwrap_or(comp.category_id);
        let identity_changed = identity_key(&target_name) != identity_key(&comp.name)
            || target_category != comp.category_id;
        if identity_changed {
            self.ensure_comp_group_identity_free(&txn, &comp, &target_name, target_category)
                .await?;

            // Name and category identify the group, so every version moves together.
            let group =
                comp_version_group(&txn, &comp.name, comp.category_id, comp.created_by).await?;
            for sibling in &group {
                let mut moving: comp::ActiveModel = sibling.clone().into();
                moving.name = Set(target_name.clone());
                moving.category_id = Set(target_category);
                moving.updated_at = Set(now());
                moving.update(&txn).await?;
            }
        }

        let comp = comp::Entity::find_by_id(id)
            .one(&txn)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {id} not found")))?;
        let was_parentless = comp.parent_id.is_none();
        let mut active: comp::ActiveModel = comp.into();
        if let Some(description) = req.description {
            active.description = Set(Some(description));
        }
        if let Some(parent_id) = req.parent_id {
            if let Some(parent_id) = parent_id {
                // A comp created without a parent may contain only the additions (for example,
                // a 5-player Comp2 created before its 10-player Comp1 is selected). Materialize
                // that shorthand when the parent is assigned during a later edit.
                if was_parentless {
                    self.merge_parent_builds_if_additions(&txn, id, parent_id)
                        .await?;
                }
                self.validate_parent_capacity(&txn, id, parent_id).await?;
                active.parent_id = Set(Some(parent_id));
            } else {
                active.parent_id = Set(None);
            }
        }
        active.updated_at = Set(now());

        let updated = active.update(&txn).await?;
        txn.commit().await?;

        self.to_comp_detail(db, updated).await
    }

    /// Adds a parent's snapshot to a parentless comp when its current rows are clearly additions.
    ///
    /// This supports creating a variant in two steps: first saving the additional builds, then
    /// assigning the parent while editing. A comp that already exceeds the parent is left alone,
    /// because its rows already represent a complete snapshot.
    async fn merge_parent_builds_if_additions(
        &self,
        db: &impl ConnectionTrait,
        comp_id: i64,
        parent_id: i64,
    ) -> Result<(), AppError> {
        let current_capacity = self.get_comp_capacity(db, comp_id).await?;
        let parent_capacity = self.get_comp_capacity(db, parent_id).await?;
        if current_capacity > parent_capacity {
            return Ok(());
        }

        let parent_builds = comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(parent_id))
            .all(db)
            .await?;
        for parent_build in parent_builds {
            let existing = comp_build::Entity::find()
                .filter(CompBuildColumn::CompId.eq(comp_id))
                .filter(CompBuildColumn::BuildId.eq(parent_build.build_id))
                .one(db)
                .await?;
            let quantity = existing
                .as_ref()
                .map_or(0, |build| build.quantity)
                .checked_add(parent_build.quantity)
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "quantity for build {} exceeds the supported limit",
                        parent_build.build_id
                    ))
                })?;

            if let Some(existing) = existing {
                let mut active: comp_build::ActiveModel = existing.into();
                active.quantity = Set(quantity);
                active.update(db).await?;
            } else {
                comp_build::ActiveModel {
                    comp_id: Set(comp_id),
                    build_id: Set(parent_build.build_id),
                    quantity: Set(parent_build.quantity),
                    ..Default::default()
                }
                .insert(db)
                .await?;
            }
        }
        Ok(())
    }

    /// Returns the total number of concrete slots in a comp snapshot.
    async fn get_comp_capacity(
        &self,
        db: &impl ConnectionTrait,
        comp_id: i64,
    ) -> Result<i64, AppError> {
        Ok(comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(comp_id))
            .all(db)
            .await?
            .iter()
            .map(|build| i64::from(build.quantity))
            .sum())
    }

    /// Re-checks the "expansion capacity strictly increases down the chain" invariant
    /// around `comp_id` after one of its builds is about to change to
    /// `prospective_capacity` total slots.
    ///
    /// `create_comp`/`update_comp` only enforce this at comp-creation or
    /// re-parenting time; a build added/edited/removed later on a comp that already sits
    /// in an expansion chain must not silently break the invariant those checks set up.
    /// Checks both directions: `comp_id` must still exceed its own parent's capacity
    /// (if any), and every comp that expands from `comp_id` must still exceed
    /// `prospective_capacity`.
    async fn check_expansion_capacity_invariant(
        &self,
        db: &DatabaseConnection,
        comp_id: i64,
        prospective_capacity: i64,
    ) -> Result<(), AppError> {
        let comp = comp::Entity::find_by_id(comp_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {comp_id} not found")))?;

        if let Some(parent_id) = comp.parent_id {
            let parent_capacity = self.get_comp_capacity(db, parent_id).await?;
            if prospective_capacity <= parent_capacity {
                return Err(AppError::Validation(
                    "an expansion comp must have a capacity greater than its parent".to_string(),
                ));
            }
        }

        let children = comp::Entity::find()
            .filter(CompColumn::ParentId.eq(comp_id))
            .all(db)
            .await?;
        for child in children {
            let child_capacity = self.get_comp_capacity(db, child.id).await?;
            if child_capacity <= prospective_capacity {
                return Err(AppError::Validation(format!(
                    "comp {comp_id} still has expansion comp '{}' below it; that comp must keep a capacity greater than {comp_id}'s",
                    child.name
                )));
            }
        }

        Ok(())
    }

    /// Refuses a parent that can never be valid for `comp_id`, whatever its builds end up being:
    /// the comp itself, a missing or archived comp, or one beneath `comp_id`'s own descendants
    /// (which would make the chain a cycle).
    async fn validate_parent_target(
        &self,
        db: &impl ConnectionTrait,
        comp_id: i64,
        parent_id: i64,
    ) -> Result<(), AppError> {
        if parent_id == comp_id {
            return Err(AppError::Validation(
                "a comp cannot be its own parent".to_string(),
            ));
        }

        let parent = comp::Entity::find_by_id(parent_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Parent comp {parent_id} not found")))?;
        if parent.archived_at.is_some() {
            return Err(AppError::Validation(format!(
                "Comp {:?} is archived and can't be used as a parent",
                parent.name
            )));
        }

        let mut current_id = parent_id;
        let mut visited = HashSet::new();
        loop {
            if !visited.insert(current_id) {
                return Err(AppError::Validation(
                    "the parent comp chain contains a cycle".to_string(),
                ));
            }
            if current_id == comp_id {
                return Err(AppError::Validation(
                    "a comp cannot be assigned beneath one of its descendants".to_string(),
                ));
            }

            let current = comp::Entity::find_by_id(current_id)
                .one(db)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("Parent comp {current_id} not found")))?;
            let Some(next_parent_id) = current.parent_id else {
                return Ok(());
            };
            current_id = next_parent_id;
        }
    }

    /// Verifies that `comp_id`'s capacity strictly exceeds that of its prospective parent.
    async fn validate_parent_capacity(
        &self,
        db: &impl ConnectionTrait,
        comp_id: i64,
        parent_id: i64,
    ) -> Result<(), AppError> {
        let child_capacity = self.get_comp_capacity(db, comp_id).await?;
        let parent_capacity = self.get_comp_capacity(db, parent_id).await?;
        if child_capacity <= parent_capacity {
            return Err(AppError::Validation(
                "an expansion comp must have a capacity greater than its parent".to_string(),
            ));
        }
        Ok(())
    }

    /// Deletes a comp. Cascades to `comp_builds` via FK.
    ///
    /// `events.comp_id` and `event_parties.comp_id` are `RESTRICT` FKs, so a comp still linked to
    /// any event (directly or as a party's comp) can't be deleted at the database level — checked
    /// here first so
    /// the caller gets the specific blocking events back instead of a raw
    /// constraint-violation error. Comps that reference this one as their
    /// `parent_id` (expansion children/variants) are checked the same way so
    /// they aren't silently orphaned or cascade-deleted.
    pub async fn delete_comp(&self, db: &DatabaseConnection, id: i64) -> Result<(), AppError> {
        let party_event_ids: Vec<i64> = event_party::Entity::find()
            .filter(event_party::Column::CompId.eq(id))
            .all(db)
            .await?
            .into_iter()
            .map(|party| party.event_id)
            .collect();
        let blocking_events = event::Entity::find()
            .filter(
                Condition::any()
                    .add(event::Column::CompId.eq(id))
                    .add(event::Column::Id.is_in(party_event_ids)),
            )
            .all(db)
            .await?;

        if !blocking_events.is_empty() {
            let count = blocking_events.len();
            return Err(AppError::ConflictWithReferences {
                message: format!("Cannot delete comp {id}: {count} event(s) still use it"),
                references: blocking_events
                    .into_iter()
                    .map(|e| BlockingReference {
                        resource: "event".to_string(),
                        id: e.id,
                        label: e.title,
                    })
                    .collect(),
            });
        }

        let blocking_children = comp::Entity::find()
            .filter(CompColumn::ParentId.eq(id))
            .all(db)
            .await?;

        if !blocking_children.is_empty() {
            let count = blocking_children.len();
            return Err(AppError::ConflictWithReferences {
                message: format!("Cannot delete comp {id}: {count} comp(s) expand from it"),
                references: blocking_children
                    .into_iter()
                    .map(|c| BlockingReference {
                        resource: "comp".to_string(),
                        id: c.id,
                        label: c.name,
                    })
                    .collect(),
            });
        }

        comp::Entity::delete_by_id(id).exec(db).await?;
        Ok(())
    }

    /// Archives a comp so it stops being offered for new use, without touching the row itself.
    ///
    /// Unlike [`Self::delete_comp`], this never fails on references: an event still using the comp
    /// keeps pointing at the exact same row and keeps rendering. Archiving only removes it from
    /// `list_comps`'s default (active) results, so pickers stop offering it for new events while
    /// past usage renders unchanged.
    pub async fn archive_comp(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<CompDetail, AppError> {
        let comp = comp::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {id} not found")))?;
        let mut active: comp::ActiveModel = comp.into();
        active.archived_at = Set(Some(chrono::Utc::now().into()));
        active.update(db).await?;
        self.get_comp(db, id).await
    }

    /// Reverses [`Self::archive_comp`], making the comp selectable again.
    pub async fn unarchive_comp(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<CompDetail, AppError> {
        let comp = comp::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {id} not found")))?;
        let mut active: comp::ActiveModel = comp.into();
        active.archived_at = Set(None);
        active.update(db).await?;
        self.get_comp(db, id).await
    }

    /// Adds a build to a comp, or — if the (comp, build) pair already exists — sets its
    /// quantity to the new value (upsert semantics on the unique pair).
    pub async fn add_comp_build(
        &self,
        db: &DatabaseConnection,
        comp_id: i64,
        req: AddCompBuildRequest,
    ) -> Result<CompDetail, AppError> {
        if req.quantity < 1 {
            return Err(AppError::Validation("quantity must be >= 1".to_string()));
        }

        // Ensure comp exists.
        let _ = comp::Entity::find_by_id(comp_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {comp_id} not found")))?;

        // Ensure build exists.
        let build = build::Entity::find_by_id(req.build_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Build {} not found", req.build_id)))?;

        let existing = comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(comp_id))
            .filter(CompBuildColumn::BuildId.eq(req.build_id))
            .one(db)
            .await?;

        // An archived build stays usable wherever it already is — only *new* placements are
        // refused, so bumping the quantity of one already in this comp still works.
        if existing.is_none() && build.archived_at.is_some() {
            return Err(AppError::Validation(format!(
                "Build {:?} is archived and can't be added to a comp",
                build.name
            )));
        }

        let current_capacity = self.get_comp_capacity(db, comp_id).await?;
        let old_quantity = existing
            .as_ref()
            .map_or(0, |model| i64::from(model.quantity));
        let prospective_capacity = current_capacity - old_quantity + i64::from(req.quantity);
        self.check_expansion_capacity_invariant(db, comp_id, prospective_capacity)
            .await?;

        if let Some(model) = existing {
            let mut active: comp_build::ActiveModel = model.into();
            active.quantity = Set(req.quantity);
            active.update(db).await?;
        } else {
            let active = comp_build::ActiveModel {
                comp_id: Set(comp_id),
                build_id: Set(req.build_id),
                quantity: Set(req.quantity),
                ..Default::default()
            };
            active.insert(db).await?;
        }

        let comp = comp::Entity::find_by_id(comp_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {comp_id} not found")))?;

        self.to_comp_detail(db, comp).await
    }

    /// Updates the quantity of an existing comp↔build pairing.
    pub async fn update_comp_build_quantity(
        &self,
        db: &DatabaseConnection,
        comp_id: i64,
        build_id: i64,
        req: UpdateCompBuildQuantityRequest,
    ) -> Result<CompDetail, AppError> {
        if req.quantity < 1 {
            return Err(AppError::Validation("quantity must be >= 1".to_string()));
        }

        let cb = comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(comp_id))
            .filter(CompBuildColumn::BuildId.eq(build_id))
            .one(db)
            .await?
            .ok_or_else(|| {
                AppError::NotFound(format!("Build {build_id} is not part of comp {comp_id}"))
            })?;

        let current_capacity = self.get_comp_capacity(db, comp_id).await?;
        let prospective_capacity =
            current_capacity - i64::from(cb.quantity) + i64::from(req.quantity);
        self.check_expansion_capacity_invariant(db, comp_id, prospective_capacity)
            .await?;

        let mut active: comp_build::ActiveModel = cb.into();
        active.quantity = Set(req.quantity);
        active.update(db).await?;

        let comp = comp::Entity::find_by_id(comp_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("Comp {comp_id} not found")))?;

        self.to_comp_detail(db, comp).await
    }

    /// Removes a build from a comp.
    pub async fn remove_comp_build(
        &self,
        db: &DatabaseConnection,
        comp_id: i64,
        build_id: i64,
    ) -> Result<(), AppError> {
        let existing = comp_build::Entity::find()
            .filter(CompBuildColumn::CompId.eq(comp_id))
            .filter(CompBuildColumn::BuildId.eq(build_id))
            .one(db)
            .await?;
        let Some(existing) = existing else {
            return Ok(());
        };

        let current_capacity = self.get_comp_capacity(db, comp_id).await?;
        let prospective_capacity = current_capacity - i64::from(existing.quantity);
        self.check_expansion_capacity_invariant(db, comp_id, prospective_capacity)
            .await?;

        comp_build::Entity::delete_many()
            .filter(CompBuildColumn::CompId.eq(comp_id))
            .filter(CompBuildColumn::BuildId.eq(build_id))
            .exec(db)
            .await?;
        Ok(())
    }
}

impl Default for CompService {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::super::models::CreateBuildItemRequest;
    use super::*;
    use backend_core::pagination::PaginationParams;
    use backend_entities::users::ActiveModel as UserActiveModel;

    use backend_entities::comps::{
        build::ActiveModel as BuildActiveModel,
        build_category::ActiveModel as BuildCategoryActiveModel,
        comp::ActiveModel as CompActiveModel,
        comp_category::ActiveModel as CompCategoryActiveModel,
    };

    async fn seed_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    async fn insert_user(db: &DatabaseConnection, username: &str, email: &str) -> i64 {
        UserActiveModel {
            username: Set(username.to_string()),
            email: Set(email.to_string()),
            role: Set("User".to_string()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("Failed to insert user")
        .id
    }

    async fn insert_build_category(db: &DatabaseConnection, name: &str) -> i64 {
        BuildCategoryActiveModel {
            name: Set(name.to_string()),
            slug: Set(name.to_lowercase()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("Failed to insert build category")
        .id
    }

    async fn insert_comp_category(db: &DatabaseConnection, name: &str) -> i64 {
        CompCategoryActiveModel {
            name: Set(name.to_string()),
            slug: Set(name.to_lowercase()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("Failed to insert comp category")
        .id
    }

    async fn insert_build(
        db: &DatabaseConnection,
        name: &str,
        role: &str,
        category_id: i64,
        created_by: i64,
    ) -> i64 {
        BuildActiveModel {
            name: Set(name.to_string()),
            role: Set(role.to_string()),
            category_id: Set(category_id),
            created_by: Set(created_by),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("Failed to insert build")
        .id
    }

    async fn insert_comp(
        db: &DatabaseConnection,
        name: &str,
        category_id: i64,
        created_by: i64,
    ) -> i64 {
        CompActiveModel {
            name: Set(name.to_string()),
            category_id: Set(category_id),
            created_by: Set(created_by),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("Failed to insert comp")
        .id
    }

    /// A build request that satisfies the main-hand weapon rule: a Broadsword in the main loadout.
    fn build_request(name: &str, category_id: i64) -> CreateBuildRequest {
        CreateBuildRequest {
            name: name.to_string(),
            description: None,
            role: BuildRole::Dps,
            category_id,
            items: Some(vec![broadsword_create_item(None)]),
        }
    }

    fn comp_request(name: &str, category_id: i64) -> CreateCompRequest {
        CreateCompRequest {
            name: name.to_string(),
            description: None,
            category_id,
            builds: Vec::new(),
            parent_id: None,
        }
    }

    fn expect_conflict(error: AppError) -> String {
        match error {
            AppError::Conflict(message) => message,
            other => panic!("expected conflict, got {other:?}"),
        }
    }

    fn expect_conflict_with_references(error: AppError) -> Vec<BlockingReference> {
        match error {
            AppError::ConflictWithReferences { references, .. } => references,
            other => panic!("expected conflict with references, got {other:?}"),
        }
    }

    async fn seed_build(db: &DatabaseConnection) -> (CompService, i64) {
        let user = insert_user(db, "admin", "admin@example.com").await;
        let category = insert_build_category(db, "Crystal").await;
        let service = CompService::new();
        let build = service
            .create_build(db, user, build_request("Pole Hammer", category))
            .await
            .expect("build should be created");
        (service, build.summary.id)
    }

    /// The bundled catalog's id for an identifier such as `T8_MAIN_SWORD`.
    fn catalog_id(identifier: &str) -> i64 {
        backend_albion_data::openalbion::service::catalog_item_by_identifier(identifier)
            .unwrap_or_else(|| panic!("{identifier} is not in the bundled catalog"))
            .id
    }

    /// An upsert body for a real catalog item. The name, icon and tier are deliberately left for
    /// the backend to resolve.
    fn catalog_upsert(item_type: &str, identifier: &str) -> UpsertBuildItemRequest {
        UpsertBuildItemRequest {
            openalbion_item_type: item_type.to_string(),
            openalbion_item_id: catalog_id(identifier),
            openalbion_item_name: String::new(),
            openalbion_item_icon: None,
            openalbion_item_tier: None,
            openalbion_item_quality: None,
            openalbion_item_enchantment: None,
            spells: None,
        }
    }

    /// A catalog weapon, picked by the name the catalog gives it.
    fn weapon(name: &str) -> UpsertBuildItemRequest {
        let identifier = match name {
            "Polehammer" => "T8_2H_POLEHAMMER",
            "Realmbreaker" => "T8_2H_AXE_AVALON",
            "Mace" => "T8_MAIN_MACE",
            other => panic!("no catalog weapon registered for {other}"),
        };
        catalog_upsert("weapon", identifier)
    }

    fn item_named(detail: &BuildDetail, loadout: BuildLoadout, slot: BuildSlot) -> Option<String> {
        detail
            .items
            .iter()
            .find(|item| item.loadout == loadout && item.slot == slot)
            .map(|item| item.openalbion_item_name.clone())
    }

    #[tokio::test]
    async fn build_items_default_to_the_main_loadout() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                weapon("Polehammer"),
            )
            .await
            .expect("main weapon should be stored");

        assert_eq!(
            item_named(&detail, BuildLoadout::Main, BuildSlot::Weapon).as_deref(),
            Some("Polehammer")
        );
        assert_eq!(
            detail.items[0].openalbion_item_quality, 4,
            "omitted quality must persist as Excellent"
        );
    }

    #[tokio::test]
    async fn upserting_a_build_item_persists_masterpiece_quality() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let mut masterpiece = weapon("Polehammer");
        masterpiece.openalbion_item_quality = Some(5);
        masterpiece.openalbion_item_icon = Some(
            "https://render.albiononline.com/v1/item/T8_2H_POLEHAMMER.png?quality=1&size=64"
                .to_string(),
        );

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                masterpiece,
            )
            .await
            .expect("masterpiece weapon should be stored");

        let stored = detail
            .items
            .iter()
            .find(|item| item.slot == BuildSlot::Weapon)
            .expect("weapon slot");
        assert_eq!(stored.openalbion_item_quality, 5);
        assert_eq!(
            stored.openalbion_item_icon.as_deref(),
            Some("https://render.albiononline.com/v1/item/T8_2H_POLEHAMMER.png?quality=5&size=64")
        );
    }

    #[tokio::test]
    async fn upserting_a_build_item_persists_its_enchantment() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let mut enchanted = weapon("Polehammer");
        enchanted.openalbion_item_enchantment = Some(2);

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                enchanted,
            )
            .await
            .expect("an enchanted weapon should be stored");

        let stored = detail
            .items
            .iter()
            .find(|item| item.slot == BuildSlot::Weapon)
            .expect("weapon slot");
        assert_eq!(stored.openalbion_item_enchantment, 2);
        // Enchantment and quality are independent axes: setting one must not disturb the other.
        assert_eq!(
            stored.openalbion_item_quality,
            backend_entities::status::comps::DEFAULT_ITEM_QUALITY
        );
    }

    #[tokio::test]
    async fn an_item_saved_without_an_enchantment_is_plain() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                weapon("Polehammer"),
            )
            .await
            .expect("a plain weapon should be stored");

        let stored = detail
            .items
            .iter()
            .find(|item| item.slot == BuildSlot::Weapon)
            .expect("weapon slot");
        assert_eq!(stored.openalbion_item_enchantment, 0);
    }

    #[tokio::test]
    async fn upserting_a_build_item_rejects_an_enchantment_above_the_ladder() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let mut invalid = weapon("Polehammer");
        invalid.openalbion_item_enchantment = Some(5);

        let error = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                invalid,
            )
            .await
            .expect_err("enchantment 5 does not exist");
        assert!(matches!(error, AppError::Validation(_)), "got {error:?}");
    }

    #[tokio::test]
    async fn upserting_a_build_item_rejects_an_invalid_quality() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let mut invalid = weapon("Polehammer");
        invalid.openalbion_item_quality = Some(0);

        let error = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                invalid,
            )
            .await
            .expect_err("quality 0 is not an Albion grade");
        assert!(
            matches!(error, AppError::Validation(ref message) if message.contains("quality")),
            "unexpected error: {error:?}"
        );
    }

    #[tokio::test]
    async fn a_swap_item_does_not_overwrite_the_main_loadout() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                weapon("Polehammer"),
            )
            .await
            .expect("main weapon should be stored");
        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Swap,
                BuildSlot::Weapon,
                weapon("Realmbreaker"),
            )
            .await
            .expect("swap weapon should be stored");

        assert_eq!(
            item_named(&detail, BuildLoadout::Main, BuildSlot::Weapon).as_deref(),
            Some("Polehammer"),
            "the swap must not clobber the main loadout"
        );
        assert_eq!(
            item_named(&detail, BuildLoadout::Swap, BuildSlot::Weapon).as_deref(),
            Some("Realmbreaker")
        );
    }

    #[tokio::test]
    async fn removing_a_swap_item_leaves_the_main_loadout_alone() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                weapon("Polehammer"),
            )
            .await
            .expect("main weapon should be stored");
        service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Swap,
                BuildSlot::Weapon,
                weapon("Realmbreaker"),
            )
            .await
            .expect("swap weapon should be stored");

        service
            .remove_build_item(&db, build_id, BuildLoadout::Swap, BuildSlot::Weapon)
            .await
            .expect("swap weapon should be removable");

        let detail = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            item_named(&detail, BuildLoadout::Main, BuildSlot::Weapon).as_deref(),
            Some("Polehammer")
        );
        assert!(item_named(&detail, BuildLoadout::Swap, BuildSlot::Weapon).is_none());
    }

    #[tokio::test]
    async fn deleting_a_build_removes_both_loadouts() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        for loadout in [BuildLoadout::Main, BuildLoadout::Swap] {
            service
                .upsert_build_item(
                    &db,
                    build_id,
                    loadout,
                    BuildSlot::Weapon,
                    weapon("Polehammer"),
                )
                .await
                .expect("weapon should be stored");
        }

        service
            .delete_build(&db, build_id)
            .await
            .expect("build should be deletable");

        let remaining = build_item::Entity::find()
            .filter(BuildItemColumn::BuildId.eq(build_id))
            .count(&db)
            .await
            .unwrap();
        assert_eq!(
            remaining, 0,
            "deleting a build must cascade to both loadouts"
        );
    }

    #[test]
    fn build_loadout_round_trips_and_rejects_anything_else() {
        for loadout in [BuildLoadout::Main, BuildLoadout::Swap] {
            assert_eq!(
                BuildLoadout::from_str(loadout.as_str()).unwrap(),
                loadout,
                "{loadout} should round-trip through its string form"
            );
        }
        assert!(BuildLoadout::from_str("spare").is_err());
        assert!(BuildLoadout::from_str("MAIN").is_err());
        assert!(BuildLoadout::from_str("").is_err());
    }

    #[test]
    fn an_absent_loadout_parameter_means_the_main_loadout() {
        assert_eq!(BuildLoadout::default(), BuildLoadout::Main);
    }

    /// A real catalog weapon, so ability validation runs against the bundled dataset.
    fn broadsword() -> UpsertBuildItemRequest {
        UpsertBuildItemRequest {
            openalbion_item_tier: Some("8".to_string()),
            ..catalog_upsert("weapon", "T8_MAIN_SWORD")
        }
    }

    /// Same weapon as [`broadsword`], but as the shape `create_build` accepts — with abilities
    /// already picked, the way the item search popover now sends it.
    fn broadsword_create_item(spells: Option<BuildItemSpells>) -> CreateBuildItemRequest {
        CreateBuildItemRequest {
            slot: BuildSlot::Weapon,
            openalbion_item_type: "weapon".to_string(),
            openalbion_item_id: catalog_id("T8_MAIN_SWORD"),
            openalbion_item_name: "Broadsword".to_string(),
            openalbion_item_icon: Some(
                "https://render.albiononline.com/v1/item/T8_MAIN_SWORD.png?quality=1&size=64"
                    .to_string(),
            ),
            openalbion_item_tier: Some("8".to_string()),
            openalbion_item_quality: None,
            openalbion_item_enchantment: None,
            spells,
        }
    }

    fn holy_staff() -> UpsertBuildItemRequest {
        UpsertBuildItemRequest {
            openalbion_item_tier: Some("8".to_string()),
            ..catalog_upsert("weapon", "T8_2H_HOLYSTAFF")
        }
    }

    fn spells(active: &[(&str, &str)], passive: &[(&str, &str)]) -> BuildItemSpells {
        BuildItemSpells {
            active: active
                .iter()
                .map(|(slot, id)| ((*slot).to_string(), (*id).to_string()))
                .collect(),
            passive: passive
                .iter()
                .map(|(slot, id)| ((*slot).to_string(), (*id).to_string()))
                .collect(),
        }
    }

    fn spells_on(detail: &BuildDetail, loadout: BuildLoadout, slot: BuildSlot) -> BuildItemSpells {
        detail
            .items
            .iter()
            .find(|item| item.loadout == loadout && item.slot == slot)
            .map(|item| item.spells.clone())
            .unwrap_or_default()
    }

    async fn build_with_broadsword(db: &DatabaseConnection) -> (CompService, i64) {
        let (service, build_id) = seed_build(db).await;
        service
            .upsert_build_item(
                db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                broadsword(),
            )
            .await
            .expect("weapon should be stored");
        (service, build_id)
    }

    #[tokio::test]
    async fn an_officer_chooses_the_weapons_abilities() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;

        let detail = service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(
                    &[("1", "HEROICSTRIKE2"), ("3", "MIGHTYBLOW")],
                    &[("1", "PASSIVE_BLEEDCHANCE")],
                ),
            )
            .await
            .expect("abilities the weapon offers should be accepted");

        let stored = spells_on(&detail, BuildLoadout::Main, BuildSlot::Weapon);
        assert_eq!(
            stored.active.get("1").map(String::as_str),
            Some("HEROICSTRIKE2")
        );
        assert_eq!(
            stored.active.get("3").map(String::as_str),
            Some("MIGHTYBLOW")
        );
        assert_eq!(
            stored.passive.get("1").map(String::as_str),
            Some("PASSIVE_BLEEDCHANCE")
        );
        assert!(
            !stored.active.contains_key("2"),
            "an unfilled slot stays empty"
        );
    }

    #[tokio::test]
    async fn an_ability_the_weapon_does_not_offer_is_refused() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;

        // Generous Heal is a Holy Staff spell, not a Broadsword one.
        let error = service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "GENEROUSHEAL")], &[]),
            )
            .await
            .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(
                message.contains("GENEROUSHEAL"),
                "the message should name the refused spell, got {message:?}"
            ),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn an_ability_in_a_slot_the_weapon_does_not_have_is_refused() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;

        // A weapon has three active slots, so slot 4 does not exist.
        assert!(
            service
                .set_build_item_spells(
                    &db,
                    build_id,
                    BuildLoadout::Main,
                    BuildSlot::Weapon,
                    spells(&[("4", "HEROICSTRIKE2")], &[]),
                )
                .await
                .is_err()
        );
        // Nor does passive slot 2 on a weapon, which has one.
        assert!(
            service
                .set_build_item_spells(
                    &db,
                    build_id,
                    BuildLoadout::Main,
                    BuildSlot::Weapon,
                    spells(&[], &[("2", "PASSIVE_BLEEDCHANCE")]),
                )
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn omitting_a_slot_clears_the_ability_that_was_there() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;

        service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "HEROICSTRIKE2"), ("3", "MIGHTYBLOW")], &[]),
            )
            .await
            .unwrap();
        let detail = service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "HEROICSTRIKE2")], &[]),
            )
            .await
            .unwrap();

        let stored = spells_on(&detail, BuildLoadout::Main, BuildSlot::Weapon);
        assert_eq!(stored.active.len(), 1, "the omitted slot should be cleared");
        assert_eq!(
            stored.active.get("1").map(String::as_str),
            Some("HEROICSTRIKE2")
        );
    }

    #[tokio::test]
    async fn changing_the_weapon_drops_abilities_the_new_one_cannot_cast() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;
        service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "HEROICSTRIKE2")], &[("1", "PASSIVE_BLEEDCHANCE")]),
            )
            .await
            .unwrap();

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                holy_staff(),
            )
            .await
            .expect("the weapon should be replaceable");

        let stored = spells_on(&detail, BuildLoadout::Main, BuildSlot::Weapon);
        assert!(
            stored.active.is_empty() && stored.passive.is_empty(),
            "a Holy Staff cannot cast Broadsword abilities, so they must be cleared: {stored:?}"
        );
    }

    #[tokio::test]
    async fn re_tiering_the_same_weapon_keeps_its_abilities() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;
        service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "HEROICSTRIKE2")], &[]),
            )
            .await
            .unwrap();

        // The tier-4 sword is a different catalog item; the tier must match the catalog's.
        let mut t4 = catalog_upsert("weapon", "T4_MAIN_SWORD");
        t4.openalbion_item_tier = Some("4".to_string());
        let detail = service
            .upsert_build_item(&db, build_id, BuildLoadout::Main, BuildSlot::Weapon, t4)
            .await
            .unwrap();

        let stored = spells_on(&detail, BuildLoadout::Main, BuildSlot::Weapon);
        assert_eq!(
            stored.active.get("1").map(String::as_str),
            Some("HEROICSTRIKE2"),
            "every tier of one weapon offers the same spells"
        );
    }

    #[tokio::test]
    async fn the_main_loadout_and_the_swap_keep_separate_abilities() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;
        service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Swap,
                BuildSlot::Weapon,
                broadsword(),
            )
            .await
            .unwrap();

        service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "HEROICSTRIKE2")], &[]),
            )
            .await
            .unwrap();
        let detail = service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Swap,
                BuildSlot::Weapon,
                spells(&[("1", "CLEAVE")], &[]),
            )
            .await
            .unwrap();

        assert_eq!(
            spells_on(&detail, BuildLoadout::Main, BuildSlot::Weapon)
                .active
                .get("1")
                .map(String::as_str),
            Some("HEROICSTRIKE2")
        );
        assert_eq!(
            spells_on(&detail, BuildLoadout::Swap, BuildSlot::Weapon)
                .active
                .get("1")
                .map(String::as_str),
            Some("CLEAVE")
        );
    }

    #[tokio::test]
    async fn an_empty_slot_cannot_carry_abilities() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        // Every build now carries a main-hand weapon, so the swap weapon slot is the empty one.
        let error = service
            .set_build_item_spells(
                &db,
                build_id,
                BuildLoadout::Swap,
                BuildSlot::Weapon,
                spells(&[("1", "HEROICSTRIKE2")], &[]),
            )
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::NotFound(_)), "got {error:?}");
    }

    async fn fully_equipped_build(db: &DatabaseConnection) -> (CompService, i64) {
        let (service, build_id) = seed_build(db).await;
        for loadout in [BuildLoadout::Main, BuildLoadout::Swap] {
            service
                .upsert_build_item(db, build_id, loadout, BuildSlot::Weapon, broadsword())
                .await
                .expect("weapon should be stored");
        }
        service
            .set_build_item_spells(
                db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "HEROICSTRIKE2")], &[("1", "PASSIVE_BLEEDCHANCE")]),
            )
            .await
            .expect("main abilities should be stored");
        service
            .set_build_item_spells(
                db,
                build_id,
                BuildLoadout::Swap,
                BuildSlot::Weapon,
                spells(&[("1", "CLEAVE")], &[]),
            )
            .await
            .expect("swap abilities should be stored");
        (service, build_id)
    }

    #[tokio::test]
    async fn a_new_version_copies_every_item_field_in_both_loadouts() {
        let db = seed_db().await;
        let (service, build_id) = fully_equipped_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;

        let copy = service
            .create_build_version(&db, build_id, user)
            .await
            .expect("a version should be creatable");

        for loadout in [BuildLoadout::Main, BuildLoadout::Swap] {
            let source = build_item::Entity::find()
                .filter(BuildItemColumn::BuildId.eq(build_id))
                .filter(BuildItemColumn::Loadout.eq(loadout.to_string()))
                .one(&db)
                .await
                .unwrap()
                .expect("the source item should exist");
            let copied = build_item::Entity::find()
                .filter(BuildItemColumn::BuildId.eq(copy.summary.id))
                .filter(BuildItemColumn::Loadout.eq(loadout.to_string()))
                .one(&db)
                .await
                .unwrap()
                .unwrap_or_else(|| panic!("the {loadout} item should have been copied"));

            // Destructured field by field on purpose: adding a column to `build_items` without
            // teaching the copy about it must fail to compile here rather than silently drop data.
            let build_item::Model {
                id: _,
                build_id: _,
                created_at: _,
                loadout: copied_loadout,
                slot: copied_slot,
                openalbion_item_type: copied_type,
                openalbion_item_id: copied_item_id,
                openalbion_item_name: copied_name,
                openalbion_item_icon: copied_icon,
                openalbion_item_tier: copied_tier,
                openalbion_item_quality: copied_quality,
                openalbion_item_enchantment: copied_enchantment,
            } = copied;
            assert_eq!(copied_loadout, source.loadout);
            assert_eq!(copied_slot, source.slot);
            assert_eq!(copied_type, source.openalbion_item_type);
            assert_eq!(copied_item_id, source.openalbion_item_id);
            assert_eq!(copied_name, source.openalbion_item_name);
            assert_eq!(copied_icon, source.openalbion_item_icon);
            assert_eq!(copied_tier, source.openalbion_item_tier);
            assert_eq!(copied_quality, source.openalbion_item_quality);
            assert_eq!(copied_enchantment, source.openalbion_item_enchantment);
        }
    }

    #[tokio::test]
    async fn a_new_version_copies_the_ability_choices_of_each_loadout() {
        let db = seed_db().await;
        let (service, build_id) = fully_equipped_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;

        let copy = service
            .create_build_version(&db, build_id, user)
            .await
            .unwrap();

        let main = spells_on(&copy, BuildLoadout::Main, BuildSlot::Weapon);
        assert_eq!(
            main.active.get("1").map(String::as_str),
            Some("HEROICSTRIKE2")
        );
        assert_eq!(
            main.passive.get("1").map(String::as_str),
            Some("PASSIVE_BLEEDCHANCE")
        );
        assert_eq!(
            spells_on(&copy, BuildLoadout::Swap, BuildSlot::Weapon)
                .active
                .get("1")
                .map(String::as_str),
            Some("CLEAVE"),
            "the swap's own abilities must survive the copy"
        );
    }

    #[tokio::test]
    async fn versions_are_numbered_contiguously_within_their_group() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;

        let second = service
            .create_build_version(&db, build_id, user)
            .await
            .unwrap();
        let third = service
            .create_build_version(&db, second.summary.id, user)
            .await
            .unwrap();

        assert_eq!(second.summary.version, 2);
        assert_eq!(third.summary.version, 3);
    }

    #[tokio::test]
    async fn version_numbering_does_not_leak_across_groups() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let kite = insert_build_category(&db, "Kite").await;
        let service = CompService::new();

        let crystal_build = service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .unwrap();
        service
            .create_build_version(&db, crystal_build.summary.id, user)
            .await
            .unwrap();
        service
            .create_build_version(&db, crystal_build.summary.id, user)
            .await
            .unwrap();

        let kite_build = service
            .create_build(&db, user, build_request("Pole Hammer", kite))
            .await
            .unwrap();
        let kite_second = service
            .create_build_version(&db, kite_build.summary.id, user)
            .await
            .unwrap();

        assert_eq!(
            kite_second.summary.version, 2,
            "another category's versions must not push this group's numbering along"
        );
    }

    #[tokio::test]
    async fn editing_one_version_leaves_the_others_untouched() {
        let db = seed_db().await;
        let (service, build_id) = fully_equipped_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let second = service
            .create_build_version(&db, build_id, user)
            .await
            .unwrap();

        service
            .set_build_item_spells(
                &db,
                second.summary.id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                spells(&[("1", "CLEAVE")], &[]),
            )
            .await
            .unwrap();
        service
            .upsert_build_item(
                &db,
                second.summary.id,
                BuildLoadout::Main,
                BuildSlot::Head,
                catalog_upsert("armor", "T8_HEAD_PLATE_SET1"),
            )
            .await
            .unwrap();

        let original = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            spells_on(&original, BuildLoadout::Main, BuildSlot::Weapon)
                .active
                .get("1")
                .map(String::as_str),
            Some("HEROICSTRIKE2"),
            "v1's abilities must not follow v2's edit"
        );
        assert!(
            !original
                .items
                .iter()
                .any(|item| item.slot == BuildSlot::Head),
            "v1 must not gain the item added to v2"
        );
    }

    #[tokio::test]
    async fn a_build_detail_lists_every_version_in_its_group() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let second = service
            .create_build_version(&db, build_id, user)
            .await
            .unwrap();

        let detail = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            detail
                .versions
                .iter()
                .map(|entry| (entry.id, entry.version))
                .collect::<Vec<_>>(),
            vec![(build_id, 1), (second.summary.id, 2)],
            "the switcher needs every sibling, in version order"
        );
        assert_eq!(
            second.summary.created_by_username, detail.summary.created_by_username,
            "a version created by someone else stays attributed to the original creator"
        );
        assert_eq!(second.summary.created_by_username, "admin");
    }

    #[tokio::test]
    async fn deleting_a_version_leaves_its_siblings_intact() {
        let db = seed_db().await;
        let (service, build_id) = fully_equipped_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let second = service
            .create_build_version(&db, build_id, user)
            .await
            .unwrap();

        service.delete_build(&db, second.summary.id).await.unwrap();

        let original = service
            .get_build(&db, build_id)
            .await
            .expect("v1 must survive v2's deletion");
        assert_eq!(original.items.len(), 2, "v1 keeps both loadouts");
        assert_eq!(original.versions.len(), 1);
    }

    #[tokio::test]
    async fn deleting_the_only_version_removes_the_build() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        service.delete_build(&db, build_id).await.unwrap();

        assert!(service.get_build(&db, build_id).await.is_err());
    }

    #[tokio::test]
    async fn renaming_moves_every_version_in_the_group() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let second = service
            .create_build_version(&db, build_id, user)
            .await
            .unwrap();

        service
            .update_build(
                &db,
                second.summary.id,
                UpdateBuildRequest {
                    name: Some("Great Axe".to_string()),
                    description: None,
                    role: None,
                    category_id: None,
                },
            )
            .await
            .expect("a rename should succeed");

        let original = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            original.summary.name, "Great Axe",
            "a rename identifies the whole group, so every version moves together"
        );
        assert_eq!(original.summary.version, 1, "versions keep their numbers");
    }

    #[tokio::test]
    async fn renaming_a_group_onto_a_taken_identity_is_refused() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        let hammer = service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .unwrap();
        service
            .create_build_version(&db, hammer.summary.id, user)
            .await
            .unwrap();
        service
            .create_build(&db, user, build_request("Great Axe", crystal))
            .await
            .unwrap();

        expect_conflict(
            service
                .update_build(
                    &db,
                    hammer.summary.id,
                    UpdateBuildRequest {
                        name: Some("Great Axe".to_string()),
                        description: None,
                        role: None,
                        category_id: None,
                    },
                )
                .await
                .unwrap_err(),
        );

        let unchanged = service.get_build(&db, hammer.summary.id).await.unwrap();
        assert_eq!(unchanged.summary.name, "Pole Hammer");
        assert_eq!(
            unchanged.versions.len(),
            2,
            "no version was left half-renamed"
        );
    }

    #[tokio::test]
    async fn a_version_a_comp_uses_cannot_be_deleted() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let second = service
            .create_build_version(&db, build_id, user)
            .await
            .unwrap();
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        service
            .add_comp_build(
                &db,
                comp.summary.id,
                AddCompBuildRequest {
                    build_id: second.summary.id,
                    quantity: 1,
                },
            )
            .await
            .unwrap();

        let references = expect_conflict_with_references(
            service
                .delete_build(&db, second.summary.id)
                .await
                .unwrap_err(),
        );
        assert_eq!(references.len(), 1);
        assert_eq!(references[0].resource, "comp");
        assert_eq!(references[0].label, "Standard");

        service
            .delete_build(&db, build_id)
            .await
            .expect("the unreferenced version is still deletable");
    }

    #[tokio::test]
    async fn a_comp_an_event_uses_cannot_be_deleted() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let comp = service
            .create_comp(&db, user, comp_request("Roaming", zvz))
            .await
            .unwrap();

        event::ActiveModel {
            title: Set("Roaming per i Draghi".to_string()),
            comp_id: Set(Some(comp.summary.id)),
            created_by: Set(user),
            event_date_utc: Set(now()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the event");

        let references = expect_conflict_with_references(
            service.delete_comp(&db, comp.summary.id).await.unwrap_err(),
        );
        assert_eq!(references.len(), 1);
        assert_eq!(references[0].resource, "event");
        assert_eq!(references[0].label, "Roaming per i Draghi");
    }

    /// Archiving exists precisely so a comp an event uses — undeletable, per the test above — can
    /// still be retired from active pickers without breaking that event.
    #[tokio::test]
    async fn archiving_a_comp_an_event_uses_succeeds_and_hides_it_from_default_listing() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let comp = service
            .create_comp(&db, user, comp_request("Roaming", zvz))
            .await
            .unwrap();

        event::ActiveModel {
            title: Set("Roaming per i Draghi".to_string()),
            comp_id: Set(Some(comp.summary.id)),
            created_by: Set(user),
            event_date_utc: Set(now()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the event");

        let archived = service
            .archive_comp(&db, comp.summary.id)
            .await
            .expect("a comp an event uses can still be archived");
        assert!(archived.summary.archived_at.is_some());

        // The event's comp still resolves — archiving never touches the row.
        service
            .get_comp(&db, comp.summary.id)
            .await
            .expect("the archived comp is still readable");

        let pagination = PaginationParams {
            page: None,
            limit: None,
        };
        let active = service
            .list_comps(&db, CompFilters::default(), pagination.clone())
            .await
            .unwrap();
        assert!(!active.items.iter().any(|c| c.id == comp.summary.id));

        let archived_listing = service
            .list_comps(
                &db,
                CompFilters {
                    archived: Some(true),
                    ..Default::default()
                },
                pagination.clone(),
            )
            .await
            .unwrap();
        assert!(
            archived_listing
                .items
                .iter()
                .any(|c| c.id == comp.summary.id)
        );

        let unarchived = service
            .unarchive_comp(&db, comp.summary.id)
            .await
            .expect("unarchiving should succeed");
        assert!(unarchived.summary.archived_at.is_none());
        let active_again = service
            .list_comps(&db, CompFilters::default(), pagination)
            .await
            .unwrap();
        assert!(active_again.items.iter().any(|c| c.id == comp.summary.id));
    }

    /// Same guarantee as above, for a build a comp uses.
    #[tokio::test]
    async fn archiving_a_build_a_comp_uses_succeeds_and_hides_it_from_default_listing() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        service
            .add_comp_build(
                &db,
                comp.summary.id,
                AddCompBuildRequest {
                    build_id,
                    quantity: 1,
                },
            )
            .await
            .unwrap();

        service
            .archive_build(&db, build_id)
            .await
            .expect("a build a comp uses can still be archived");

        service
            .get_build(&db, build_id)
            .await
            .expect("the archived build is still readable");

        let pagination = PaginationParams {
            page: None,
            limit: None,
        };
        let active = service
            .list_builds(&db, BuildFilters::default(), pagination)
            .await
            .unwrap();
        assert!(!active.items.iter().any(|b| b.id == build_id));
    }

    /// An archived build can't be placed into a *new* comp, but bumping its quantity where it's
    /// already used still works — archiving only closes off new placements.
    #[tokio::test]
    async fn an_archived_build_cannot_be_newly_added_but_can_still_be_requantified() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        service
            .add_comp_build(
                &db,
                comp.summary.id,
                AddCompBuildRequest {
                    build_id,
                    quantity: 1,
                },
            )
            .await
            .unwrap();
        service.archive_build(&db, build_id).await.unwrap();

        // Already used here — bumping its quantity still works.
        service
            .add_comp_build(
                &db,
                comp.summary.id,
                AddCompBuildRequest {
                    build_id,
                    quantity: 2,
                },
            )
            .await
            .expect("requantifying an already-used archived build should succeed");

        // A different, brand-new comp can't pick it up.
        let other = service
            .create_comp(&db, user, comp_request("Alternate", zvz))
            .await
            .unwrap();
        let error = service
            .add_comp_build(
                &db,
                other.summary.id,
                AddCompBuildRequest {
                    build_id,
                    quantity: 1,
                },
            )
            .await
            .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("archived")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn an_expansion_comp_inherits_its_parent_snapshot_and_merges_additions() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let build_category = insert_build_category(&db, "ZvZ builds").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let service = CompService::new();
        let tank = service
            .create_build(&db, user, build_request("Tank", build_category))
            .await
            .expect("tank build should be created");
        let healer = service
            .create_build(&db, user, build_request("Healer", build_category))
            .await
            .expect("healer build should be created");
        let dps = service
            .create_build(&db, user, build_request("DPS", build_category))
            .await
            .expect("dps build should be created");

        let base = service
            .create_comp(
                &db,
                user,
                CreateCompRequest {
                    name: "10-man".to_string(),
                    description: None,
                    category_id: comp_category,
                    builds: vec![
                        AddCompBuildRequest {
                            build_id: tank.summary.id,
                            quantity: 2,
                        },
                        AddCompBuildRequest {
                            build_id: healer.summary.id,
                            quantity: 8,
                        },
                    ],
                    parent_id: None,
                },
            )
            .await
            .expect("base comp should be created");

        let expansion = service
            .create_comp(
                &db,
                user,
                CreateCompRequest {
                    name: "15-man".to_string(),
                    description: None,
                    category_id: comp_category,
                    builds: vec![
                        AddCompBuildRequest {
                            build_id: tank.summary.id,
                            quantity: 1,
                        },
                        AddCompBuildRequest {
                            build_id: dps.summary.id,
                            quantity: 4,
                        },
                    ],
                    parent_id: Some(base.summary.id),
                },
            )
            .await
            .expect("a larger expansion should be created");

        let mut snapshot: Vec<(i64, i32)> = expansion
            .builds
            .iter()
            .map(|entry| (entry.build_id, entry.quantity))
            .collect();
        snapshot.sort_unstable();
        let mut expected = vec![
            (tank.summary.id, 3),
            (healer.summary.id, 8),
            (dps.summary.id, 4),
        ];
        expected.sort_unstable();

        assert_eq!(snapshot, expected);
        assert_eq!(expansion.summary.total_quantity, 15);
    }

    #[tokio::test]
    async fn assigning_a_parent_after_creation_merges_additions() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let build_category = insert_build_category(&db, "ZvZ builds").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let service = CompService::new();
        let build = service
            .create_build(&db, user, build_request("DPS", build_category))
            .await
            .expect("build should be created");

        let base = service
            .create_comp(
                &db,
                user,
                CreateCompRequest {
                    name: "10-man".to_string(),
                    description: None,
                    category_id: comp_category,
                    builds: vec![AddCompBuildRequest {
                        build_id: build.summary.id,
                        quantity: 10,
                    }],
                    parent_id: None,
                },
            )
            .await
            .expect("base comp should be created");
        let additions = service
            .create_comp(
                &db,
                user,
                CreateCompRequest {
                    name: "15-man".to_string(),
                    description: None,
                    category_id: comp_category,
                    builds: vec![AddCompBuildRequest {
                        build_id: build.summary.id,
                        quantity: 5,
                    }],
                    parent_id: None,
                },
            )
            .await
            .expect("additions comp should be created");

        let expanded = service
            .update_comp(
                &db,
                additions.summary.id,
                UpdateCompRequest {
                    name: None,
                    description: None,
                    category_id: None,
                    parent_id: Some(Some(base.summary.id)),
                },
            )
            .await
            .expect("parent assignment should materialize the expansion");

        assert_eq!(expanded.summary.total_quantity, 15);
        assert_eq!(expanded.builds[0].quantity, 15);
        assert_eq!(expanded.summary.parent_id, Some(base.summary.id));
    }

    #[tokio::test]
    async fn an_expansion_cannot_keep_or_reduce_its_parent_capacity() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let build_category = insert_build_category(&db, "ZvZ builds").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let service = CompService::new();
        let build = service
            .create_build(&db, user, build_request("Tank", build_category))
            .await
            .expect("build should be created");
        let base = service
            .create_comp(
                &db,
                user,
                CreateCompRequest {
                    name: "10-man".to_string(),
                    description: None,
                    category_id: comp_category,
                    builds: vec![AddCompBuildRequest {
                        build_id: build.summary.id,
                        quantity: 10,
                    }],
                    parent_id: None,
                },
            )
            .await
            .expect("base comp should be created");

        assert!(matches!(
            service
                .create_comp(
                    &db,
                    user,
                    CreateCompRequest {
                        name: "Not an expansion".to_string(),
                        description: None,
                        category_id: comp_category,
                        builds: Vec::new(),
                        parent_id: Some(base.summary.id),
                    },
                )
                .await,
            Err(AppError::Validation(message)) if message.contains("greater")
        ));
    }

    #[tokio::test]
    async fn a_comp_cannot_be_its_own_parent() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let service = CompService::new();
        let comp = service
            .create_comp(&db, user, comp_request("10-man", comp_category))
            .await
            .expect("comp should be created");

        assert!(matches!(
            service
                .update_comp(
                    &db,
                    comp.summary.id,
                    UpdateCompRequest {
                        name: None,
                        description: None,
                        category_id: None,
                        parent_id: Some(Some(comp.summary.id)),
                    },
                )
                .await,
            Err(AppError::Validation(message)) if message.contains("own parent")
        ));
    }

    /// Creates a comp holding `builds` (build id, quantity), optionally under `parent_id`.
    async fn comp_with(
        service: &CompService,
        db: &DatabaseConnection,
        user: i64,
        category_id: i64,
        name: &str,
        builds: &[(i64, i32)],
        parent_id: Option<i64>,
    ) -> CompDetail {
        service
            .create_comp(
                db,
                user,
                CreateCompRequest {
                    name: name.to_string(),
                    description: None,
                    category_id,
                    builds: builds
                        .iter()
                        .map(|(build_id, quantity)| AddCompBuildRequest {
                            build_id: *build_id,
                            quantity: *quantity,
                        })
                        .collect(),
                    parent_id,
                },
            )
            .await
            .expect("comp should be created")
    }

    fn snapshot_of(comp: &CompDetail) -> Vec<(i64, i32)> {
        let mut snapshot: Vec<(i64, i32)> = comp
            .builds
            .iter()
            .map(|entry| (entry.build_id, entry.quantity))
            .collect();
        snapshot.sort_unstable();
        snapshot
    }

    #[tokio::test]
    async fn a_failed_parent_assignment_leaves_the_comp_unchanged() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let build_category = insert_build_category(&db, "ZvZ builds").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let service = CompService::new();
        let build = service
            .create_build(&db, user, build_request("DPS", build_category))
            .await
            .expect("build");
        let base = comp_with(
            &service,
            &db,
            user,
            comp_category,
            "10-man",
            &[(build.summary.id, 10)],
            None,
        )
        .await;
        // Empty child: once the parent's builds are merged in, its capacity equals the parent's,
        // so the capacity rule must reject the request.
        let child = comp_with(&service, &db, user, comp_category, "Child", &[], None).await;

        let error = service
            .update_comp(
                &db,
                child.summary.id,
                UpdateCompRequest {
                    name: Some("Renamed".to_string()),
                    description: Some("new description".to_string()),
                    category_id: None,
                    parent_id: Some(Some(base.summary.id)),
                },
            )
            .await
            .expect_err("an empty child cannot expand the parent");
        assert!(
            matches!(&error, AppError::Validation(message) if message.contains("greater")),
            "{error:?}"
        );

        let after = service.get_comp(&db, child.summary.id).await.unwrap();
        assert!(
            after.builds.is_empty(),
            "the parent's builds must not leak in"
        );
        assert_eq!(after.summary.parent_id, None);
        assert_eq!(after.summary.name, "Child");
        assert_eq!(after.summary.description, None);
        // The parent is untouched too.
        let base_after = service.get_comp(&db, base.summary.id).await.unwrap();
        assert_eq!(snapshot_of(&base_after), vec![(build.summary.id, 10)]);
    }

    #[tokio::test]
    async fn assigning_a_comp_beneath_its_own_descendant_changes_nothing() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let build_category = insert_build_category(&db, "ZvZ builds").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let service = CompService::new();
        let tank = service
            .create_build(&db, user, build_request("Tank", build_category))
            .await
            .unwrap();
        let healer = service
            .create_build(&db, user, build_request("Healer", build_category))
            .await
            .unwrap();
        let root = comp_with(
            &service,
            &db,
            user,
            comp_category,
            "Root",
            &[(tank.summary.id, 10)],
            None,
        )
        .await;
        let expansion = comp_with(
            &service,
            &db,
            user,
            comp_category,
            "Expansion",
            &[(healer.summary.id, 5)],
            Some(root.summary.id),
        )
        .await;
        assert_eq!(expansion.summary.total_quantity, 15);

        let error = service
            .update_comp(
                &db,
                root.summary.id,
                UpdateCompRequest {
                    name: Some("Renamed root".to_string()),
                    description: None,
                    category_id: None,
                    parent_id: Some(Some(expansion.summary.id)),
                },
            )
            .await
            .expect_err("a cycle must be refused");
        assert!(
            matches!(&error, AppError::Validation(message) if message.contains("descendants")),
            "{error:?}"
        );

        let after = service.get_comp(&db, root.summary.id).await.unwrap();
        assert_eq!(
            snapshot_of(&after),
            vec![(tank.summary.id, 10)],
            "the descendant's builds must not be merged into the root"
        );
        assert_eq!(after.summary.parent_id, None);
        assert_eq!(after.summary.name, "Root");
    }

    #[tokio::test]
    async fn an_archived_comp_cannot_become_a_parent_through_an_update() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let build_category = insert_build_category(&db, "ZvZ builds").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let service = CompService::new();
        let build = service
            .create_build(&db, user, build_request("DPS", build_category))
            .await
            .unwrap();
        let base = comp_with(
            &service,
            &db,
            user,
            comp_category,
            "10-man",
            &[(build.summary.id, 10)],
            None,
        )
        .await;
        let additions = comp_with(
            &service,
            &db,
            user,
            comp_category,
            "Additions",
            &[(build.summary.id, 5)],
            None,
        )
        .await;
        service.archive_comp(&db, base.summary.id).await.unwrap();

        let error = service
            .update_comp(
                &db,
                additions.summary.id,
                UpdateCompRequest {
                    name: None,
                    description: None,
                    category_id: None,
                    parent_id: Some(Some(base.summary.id)),
                },
            )
            .await
            .expect_err("an archived parent must be refused");
        assert!(
            matches!(&error, AppError::Validation(message) if message.contains("archived")),
            "{error:?}"
        );

        let after = service.get_comp(&db, additions.summary.id).await.unwrap();
        assert_eq!(snapshot_of(&after), vec![(build.summary.id, 5)]);
        assert_eq!(after.summary.parent_id, None);
    }

    #[tokio::test]
    async fn a_rename_is_rolled_back_when_the_same_update_fails_on_its_parent() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let build_category = insert_build_category(&db, "ZvZ builds").await;
        let comp_category = insert_comp_category(&db, "ZvZ comps").await;
        let other_category = insert_comp_category(&db, "Other comps").await;
        let service = CompService::new();
        let build = service
            .create_build(&db, user, build_request("DPS", build_category))
            .await
            .unwrap();
        let comp = comp_with(
            &service,
            &db,
            user,
            comp_category,
            "Standard",
            &[(build.summary.id, 5)],
            None,
        )
        .await;

        let error = service
            .update_comp(
                &db,
                comp.summary.id,
                UpdateCompRequest {
                    name: Some("Moved".to_string()),
                    description: None,
                    category_id: Some(other_category),
                    parent_id: Some(Some(9_999)),
                },
            )
            .await
            .expect_err("unknown parent");
        assert!(matches!(error, AppError::NotFound(_)), "{error:?}");

        let after = service.get_comp(&db, comp.summary.id).await.unwrap();
        assert_eq!(after.summary.name, "Standard");
        assert_eq!(after.summary.category_id, comp_category);
    }

    #[tokio::test]
    async fn an_id_outside_the_catalog_is_refused_on_create_and_on_slot_save() {
        let db = seed_db().await;
        let user = insert_user(&db, "officer", "officer@example.com").await;
        let category = insert_build_category(&db, "Rogue builds").await;
        let service = CompService::new();
        let mut request = build_request("Rogue", category);
        request.items = Some(vec![CreateBuildItemRequest {
            openalbion_item_id: 999_999_999,
            ..broadsword_create_item(None)
        }]);
        let error = service
            .create_build(&db, user, request)
            .await
            .expect_err("an unknown catalog id must be refused");
        assert!(matches!(error, AppError::Validation(_)), "{error:?}");

        let (service, build_id) = seed_build(&db).await;
        let error = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                UpsertBuildItemRequest {
                    openalbion_item_id: 999_999_999,
                    ..broadsword()
                },
            )
            .await
            .expect_err("an unknown catalog id must be refused");
        assert!(matches!(error, AppError::Validation(_)), "{error:?}");
    }

    #[tokio::test]
    async fn an_id_rounded_by_the_browser_saves_the_canonical_catalog_id() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let catalog =
            backend_albion_data::openalbion::service::catalog_item_by_identifier("T8_MAIN_SWORD")
                .expect("T8_MAIN_SWORD is in the catalog");
        // What `JSON.parse` turns the id into: the nearest double.
        #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
        let rounded = (catalog.id as f64) as i64;

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                UpsertBuildItemRequest {
                    openalbion_item_id: rounded,
                    ..broadsword()
                },
            )
            .await
            .expect("a browser-rounded catalog id is accepted");

        let stored = detail
            .items
            .iter()
            .find(|item| item.slot == BuildSlot::Weapon)
            .expect("the weapon is stored");
        assert_eq!(stored.openalbion_item_id, catalog.id);
    }

    #[tokio::test]
    async fn the_stored_name_icon_and_tier_come_from_the_catalog_not_the_client() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        let catalog =
            backend_albion_data::openalbion::service::catalog_item_by_identifier("T8_MAIN_SWORD")
                .expect("T8_MAIN_SWORD is in the catalog");

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                UpsertBuildItemRequest {
                    openalbion_item_name: "Forged name".to_string(),
                    openalbion_item_icon: Some("https://evil.example/payload.png".to_string()),
                    ..broadsword()
                },
            )
            .await
            .expect("a catalog id is accepted");

        let stored = detail
            .items
            .iter()
            .find(|item| item.slot == BuildSlot::Weapon)
            .expect("the weapon is stored");
        assert_eq!(
            Some(stored.openalbion_item_name.as_str()),
            Some(catalog.name.as_str())
        );
        assert_eq!(stored.openalbion_item_tier.as_deref(), Some("8"));
        let icon = stored.openalbion_item_icon.as_deref().unwrap_or_default();
        assert!(
            !icon.contains("evil.example"),
            "the client icon must be ignored: {icon}"
        );
        assert!(
            icon.starts_with("https://render.albiononline.com/"),
            "{icon}"
        );
    }

    #[tokio::test]
    async fn a_slot_save_with_abilities_the_new_item_lacks_changes_nothing() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;

        // Holy Staff does not offer the Broadsword's HEROICSTRIKE2, so the whole save is refused:
        // the item must stay a Broadsword and no ability may be written.
        let error = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                UpsertBuildItemRequest {
                    spells: Some(spells(&[("1", "HEROICSTRIKE2")], &[])),
                    ..holy_staff()
                },
            )
            .await
            .expect_err("abilities the item does not offer must refuse the save");
        assert!(matches!(error, AppError::Validation(_)), "{error:?}");

        let after = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            item_named(&after, BuildLoadout::Main, BuildSlot::Weapon),
            Some(
                backend_albion_data::openalbion::service::catalog_item_by_identifier(
                    "T8_MAIN_SWORD"
                )
                .unwrap()
                .name
                .clone()
            )
        );
        assert!(
            spells_on(&after, BuildLoadout::Main, BuildSlot::Weapon)
                .active
                .is_empty()
        );
    }

    #[tokio::test]
    async fn the_build_summary_counts_only_the_main_loadout_for_its_slots() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;
        for loadout in [BuildLoadout::Main, BuildLoadout::Swap] {
            service
                .upsert_build_item(&db, build_id, loadout, BuildSlot::Weapon, broadsword())
                .await
                .expect("weapon should be stored");
        }

        let detail = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(detail.summary.item_count, 2);
        assert_eq!(detail.summary.main_item_count, 1);
    }

    #[tokio::test]
    async fn a_slot_save_writes_the_item_and_its_abilities_together() {
        let db = seed_db().await;
        let (service, build_id) = build_with_broadsword(&db).await;

        let detail = service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                UpsertBuildItemRequest {
                    spells: Some(spells(&[("1", "GENEROUSHEAL")], &[])),
                    ..holy_staff()
                },
            )
            .await
            .expect("the staff and its ability are one save");

        assert_eq!(
            item_named(&detail, BuildLoadout::Main, BuildSlot::Weapon),
            Some(
                backend_albion_data::openalbion::service::catalog_item_by_identifier(
                    "T8_2H_HOLYSTAFF"
                )
                .unwrap()
                .name
                .clone()
            )
        );
        assert_eq!(
            spells_on(&detail, BuildLoadout::Main, BuildSlot::Weapon)
                .active
                .get("1")
                .map(String::as_str),
            Some("GENEROUSHEAL")
        );
    }

    #[tokio::test]
    async fn a_comp_version_copies_every_build_entry_with_its_quantity() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let hammer = service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .unwrap();
        let axe = service
            .create_build(&db, user, build_request("Great Axe", crystal))
            .await
            .unwrap();
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        for (build, quantity) in [(&hammer, 5), (&axe, 3)] {
            service
                .add_comp_build(
                    &db,
                    comp.summary.id,
                    AddCompBuildRequest {
                        build_id: build.summary.id,
                        quantity,
                    },
                )
                .await
                .unwrap();
        }

        let copy = service
            .create_comp_version(&db, comp.summary.id, user)
            .await
            .expect("a comp version should be creatable");

        let mut copied: Vec<(i64, i32)> = copy
            .builds
            .iter()
            .map(|entry| (entry.build_id, entry.quantity))
            .collect();
        copied.sort_unstable();
        let mut expected = vec![(hammer.summary.id, 5), (axe.summary.id, 3)];
        expected.sort_unstable();
        assert_eq!(copied, expected);
        assert_eq!(copy.summary.version, 2);
    }

    #[tokio::test]
    async fn a_comp_version_keeps_the_parent_it_was_derived_from() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let build_category = insert_build_category(&db, "Crystal").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let build = service
            .create_build(&db, user, build_request("Pole Hammer", build_category))
            .await
            .unwrap();
        let parent = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        let variant = service
            .create_comp(
                &db,
                user,
                CreateCompRequest {
                    builds: vec![AddCompBuildRequest {
                        build_id: build.summary.id,
                        quantity: 1,
                    }],
                    parent_id: Some(parent.summary.id),
                    ..comp_request("Bomb", zvz)
                },
            )
            .await
            .unwrap();

        let copy = service
            .create_comp_version(&db, variant.summary.id, user)
            .await
            .unwrap();

        assert_eq!(
            copy.summary.parent_id,
            Some(parent.summary.id),
            "a version of a variant is still a variant of the same parent"
        );
    }

    #[tokio::test]
    async fn editing_one_comp_version_leaves_the_others_untouched() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let hammer = service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .unwrap();
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        service
            .add_comp_build(
                &db,
                comp.summary.id,
                AddCompBuildRequest {
                    build_id: hammer.summary.id,
                    quantity: 5,
                },
            )
            .await
            .unwrap();
        let second = service
            .create_comp_version(&db, comp.summary.id, user)
            .await
            .unwrap();

        service
            .update_comp_build_quantity(
                &db,
                second.summary.id,
                hammer.summary.id,
                UpdateCompBuildQuantityRequest { quantity: 9 },
            )
            .await
            .unwrap();

        let original = service.get_comp(&db, comp.summary.id).await.unwrap();
        assert_eq!(
            original.builds[0].quantity, 5,
            "v1's quantities must not follow v2's edit"
        );
    }

    #[tokio::test]
    async fn a_comp_detail_lists_every_version_in_its_group() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        let second = service
            .create_comp_version(&db, comp.summary.id, user)
            .await
            .unwrap();

        let detail = service.get_comp(&db, comp.summary.id).await.unwrap();
        assert_eq!(
            detail
                .versions
                .iter()
                .map(|entry| (entry.id, entry.version))
                .collect::<Vec<_>>(),
            vec![(comp.summary.id, 1), (second.summary.id, 2)]
        );
    }

    #[tokio::test]
    async fn renaming_moves_every_comp_version_in_the_group() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        let second = service
            .create_comp_version(&db, comp.summary.id, user)
            .await
            .unwrap();

        service
            .update_comp(
                &db,
                second.summary.id,
                UpdateCompRequest {
                    name: Some("Bomb".to_string()),
                    description: None,
                    category_id: None,
                    parent_id: None,
                },
            )
            .await
            .unwrap();

        assert_eq!(
            service
                .get_comp(&db, comp.summary.id)
                .await
                .unwrap()
                .summary
                .name,
            "Bomb"
        );
    }

    #[tokio::test]
    async fn deleting_a_comp_version_leaves_its_siblings_intact() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();
        let second = service
            .create_comp_version(&db, comp.summary.id, user)
            .await
            .unwrap();

        service.delete_comp(&db, second.summary.id).await.unwrap();

        let original = service
            .get_comp(&db, comp.summary.id)
            .await
            .expect("v1 must survive v2's deletion");
        assert_eq!(original.versions.len(), 1);
    }

    #[tokio::test]
    async fn deleting_the_only_comp_version_removes_the_comp() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .unwrap();

        service.delete_comp(&db, comp.summary.id).await.unwrap();

        assert!(service.get_comp(&db, comp.summary.id).await.is_err());
    }

    #[tokio::test]
    async fn a_build_created_before_versioning_reads_back_as_version_one() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let category = insert_build_category(&db, "Crystal").await;
        // `insert_build` writes the row without naming `version`, exactly as a row written before
        // the column existed reads back through the migration's default.
        let legacy = insert_build(&db, "Pole Hammer", "dps", category, user).await;
        let legacy_comp = insert_comp(
            &db,
            "Standard",
            insert_comp_category(&db, "ZvZ").await,
            user,
        )
        .await;
        let service = CompService::new();

        assert_eq!(
            service
                .get_build(&db, legacy)
                .await
                .unwrap()
                .summary
                .version,
            1
        );
        assert_eq!(
            service
                .get_comp(&db, legacy_comp)
                .await
                .unwrap()
                .summary
                .version,
            1
        );
    }

    #[tokio::test]
    async fn create_build_rejects_a_duplicate_name_in_the_same_category() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("first build should be created");

        let message = expect_conflict(
            service
                .create_build(&db, user, build_request("Pole Hammer", crystal))
                .await
                .unwrap_err(),
        );
        assert!(
            message.contains("Pole Hammer"),
            "conflict should name the clashing build, got {message:?}"
        );
    }

    #[tokio::test]
    async fn create_build_allows_the_same_name_in_another_category() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let kite = insert_build_category(&db, "Kite").await;
        let service = CompService::new();

        service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("crystal build should be created");
        service
            .create_build(&db, user, build_request("Pole Hammer", kite))
            .await
            .expect("kite build should be created: identity is name plus category");
    }

    #[tokio::test]
    async fn create_build_identity_ignores_case_and_surrounding_whitespace() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("first build should be created");

        expect_conflict(
            service
                .create_build(&db, user, build_request("  pole hammer  ", crystal))
                .await
                .unwrap_err(),
        );
    }

    #[tokio::test]
    async fn create_build_stores_the_trimmed_name() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        let created = service
            .create_build(&db, user, build_request("  Pole Hammer  ", crystal))
            .await
            .expect("build should be created");

        assert_eq!(created.summary.name, "Pole Hammer");
    }

    #[tokio::test]
    async fn create_build_accepts_abilities_chosen_in_the_item_picker() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        let mut request = build_request("Broadsword DPS", crystal);
        request.items = Some(vec![broadsword_create_item(Some(spells(
            &[("1", "HEROICSTRIKE2")],
            &[("1", "PASSIVE_BLEEDCHANCE")],
        )))]);

        let created = service
            .create_build(&db, user, request)
            .await
            .expect("a build with abilities already picked should be created");

        let stored = spells_on(&created, BuildLoadout::Main, BuildSlot::Weapon);
        assert_eq!(
            stored.active.get("1").map(String::as_str),
            Some("HEROICSTRIKE2")
        );
        assert_eq!(
            stored.passive.get("1").map(String::as_str),
            Some("PASSIVE_BLEEDCHANCE")
        );
    }

    #[tokio::test]
    async fn create_build_refuses_an_ability_the_item_does_not_offer() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        let mut request = build_request("Broadsword DPS", crystal);
        request.items = Some(vec![broadsword_create_item(Some(spells(
            &[("1", "NOT_A_REAL_SPELL")],
            &[],
        )))]);

        let error = service
            .create_build(&db, user, request)
            .await
            .expect_err("an ability the weapon does not offer should be refused");
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn update_build_stores_the_trimmed_name() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        let created = service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("build should be created");

        let updated = service
            .update_build(
                &db,
                created.summary.id,
                UpdateBuildRequest {
                    name: Some("  Great Axe  ".to_string()),
                    description: None,
                    role: None,
                    category_id: None,
                },
            )
            .await
            .expect("rename should succeed");
        assert_eq!(updated.summary.name, "Great Axe");
    }

    #[tokio::test]
    async fn create_comp_stores_the_trimmed_name() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        let created = service
            .create_comp(&db, user, comp_request("  Standard  ", zvz))
            .await
            .expect("comp should be created");

        assert_eq!(created.summary.name, "Standard");
    }

    #[tokio::test]
    async fn update_comp_stores_the_trimmed_name() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        let created = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .expect("comp should be created");

        let updated = service
            .update_comp(
                &db,
                created.summary.id,
                UpdateCompRequest {
                    name: Some("  Bomb  ".to_string()),
                    description: None,
                    category_id: None,
                    parent_id: None,
                },
            )
            .await
            .expect("rename should succeed");
        assert_eq!(updated.summary.name, "Bomb");
    }

    #[tokio::test]
    async fn update_comp_rejects_a_category_move_onto_an_existing_identity() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let hellgate = insert_comp_category(&db, "Hellgate").await;
        let service = CompService::new();

        service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .expect("zvz comp should be created");
        let hg = service
            .create_comp(&db, user, comp_request("Standard", hellgate))
            .await
            .expect("hellgate comp should be created");

        expect_conflict(
            service
                .update_comp(
                    &db,
                    hg.summary.id,
                    UpdateCompRequest {
                        name: None,
                        description: None,
                        category_id: Some(zvz),
                        parent_id: None,
                    },
                )
                .await
                .unwrap_err(),
        );
    }

    #[tokio::test]
    async fn update_comp_lets_a_comp_keep_its_own_name() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        let created = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .expect("comp should be created");

        service
            .update_comp(
                &db,
                created.summary.id,
                UpdateCompRequest {
                    name: Some("Standard".to_string()),
                    description: Some("Main ZvZ comp".to_string()),
                    category_id: None,
                    parent_id: None,
                },
            )
            .await
            .expect("a comp must not conflict with itself");
    }

    #[tokio::test]
    async fn update_build_rejects_a_rename_onto_an_existing_identity() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("first build should be created");
        let second = service
            .create_build(&db, user, build_request("Great Axe", crystal))
            .await
            .expect("second build should be created");

        expect_conflict(
            service
                .update_build(
                    &db,
                    second.summary.id,
                    UpdateBuildRequest {
                        name: Some("Pole Hammer".to_string()),
                        description: None,
                        role: None,
                        category_id: None,
                    },
                )
                .await
                .unwrap_err(),
        );

        let unchanged = service
            .get_build(&db, second.summary.id)
            .await
            .expect("second build should still exist");
        assert_eq!(unchanged.summary.name, "Great Axe");
    }

    #[tokio::test]
    async fn update_build_lets_a_build_keep_its_own_name() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        let created = service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("build should be created");

        let updated = service
            .update_build(
                &db,
                created.summary.id,
                UpdateBuildRequest {
                    name: Some("Pole Hammer".to_string()),
                    description: Some("Crystal opener".to_string()),
                    role: None,
                    category_id: None,
                },
            )
            .await
            .expect("a build must not conflict with itself");
        assert_eq!(
            updated.summary.description.as_deref(),
            Some("Crystal opener")
        );
    }

    #[tokio::test]
    async fn update_build_rejects_a_category_move_onto_an_existing_identity() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let kite = insert_build_category(&db, "Kite").await;
        let service = CompService::new();

        service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("crystal build should be created");
        let kite_build = service
            .create_build(&db, user, build_request("Pole Hammer", kite))
            .await
            .expect("kite build should be created");

        expect_conflict(
            service
                .update_build(
                    &db,
                    kite_build.summary.id,
                    UpdateBuildRequest {
                        name: None,
                        description: None,
                        role: None,
                        category_id: Some(crystal),
                    },
                )
                .await
                .unwrap_err(),
        );
    }

    #[tokio::test]
    async fn create_comp_rejects_a_duplicate_name_in_the_same_category() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .expect("first comp should be created");

        expect_conflict(
            service
                .create_comp(&db, user, comp_request("standard", zvz))
                .await
                .unwrap_err(),
        );
    }

    #[tokio::test]
    async fn create_comp_allows_the_same_name_in_another_category() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let hellgate = insert_comp_category(&db, "Hellgate").await;
        let service = CompService::new();

        service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .expect("zvz comp should be created");
        service
            .create_comp(&db, user, comp_request("Standard", hellgate))
            .await
            .expect("hellgate comp should be created");
    }

    #[tokio::test]
    async fn update_comp_rejects_a_rename_onto_an_existing_identity() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .expect("first comp should be created");
        let second = service
            .create_comp(&db, user, comp_request("Bomb", zvz))
            .await
            .expect("second comp should be created");

        expect_conflict(
            service
                .update_comp(
                    &db,
                    second.summary.id,
                    UpdateCompRequest {
                        name: Some("Standard".to_string()),
                        description: None,
                        category_id: None,
                        parent_id: None,
                    },
                )
                .await
                .unwrap_err(),
        );

        let unchanged = service
            .get_comp(&db, second.summary.id)
            .await
            .expect("second comp should still exist");
        assert_eq!(unchanged.summary.name, "Bomb");
    }

    #[tokio::test]
    async fn new_builds_and_comps_start_at_version_one() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        let build = service
            .create_build(&db, user, build_request("Pole Hammer", crystal))
            .await
            .expect("build should be created");
        let comp = service
            .create_comp(&db, user, comp_request("Standard", zvz))
            .await
            .expect("comp should be created");

        assert_eq!(build.summary.version, 1);
        assert_eq!(comp.summary.version, 1);
    }

    #[tokio::test]
    async fn list_comps_sorts_by_name_and_rejects_unknown_sort() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let cat = insert_comp_category(&db, "ZvZ").await;
        insert_comp(&db, "Alpha", cat, user).await;
        insert_comp(&db, "Zebra", cat, user).await;
        let service = CompService::new();
        let pagination = PaginationParams {
            page: None,
            limit: None,
        };

        let sorted = service
            .list_comps(
                &db,
                CompFilters {
                    sort: Some("name".to_string()),
                    order: Some("asc".to_string()),
                    ..Default::default()
                },
                pagination.clone(),
            )
            .await
            .unwrap();
        let names: Vec<_> = sorted.items.iter().map(|comp| comp.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "Zebra"]);

        let error = service
            .list_comps(
                &db,
                CompFilters {
                    sort: Some("fame".to_string()),
                    ..Default::default()
                },
                pagination,
            )
            .await
            .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("fame")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn list_builds_sorts_by_name_and_rejects_unknown_sort() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let cat = insert_build_category(&db, "Weapons").await;
        insert_build(&db, "Alpha", "dps", cat, user).await;
        insert_build(&db, "Zebra", "tank", cat, user).await;
        let service = CompService::new();
        let pagination = PaginationParams {
            page: None,
            limit: None,
        };

        let sorted = service
            .list_builds(
                &db,
                BuildFilters {
                    sort: Some("name".to_string()),
                    order: Some("asc".to_string()),
                    ..Default::default()
                },
                pagination.clone(),
            )
            .await
            .unwrap();
        let names: Vec<_> = sorted
            .items
            .iter()
            .map(|build| build.name.as_str())
            .collect();
        assert_eq!(names, vec!["Alpha", "Zebra"]);

        let error = service
            .list_builds(
                &db,
                BuildFilters {
                    sort: Some("fame".to_string()),
                    ..Default::default()
                },
                pagination,
            )
            .await
            .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("fame")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn two_creators_can_keep_the_same_active_build_name() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let tank = insert_build_category(&db, "Tank").await;
        let service = CompService::new();

        let alices = service
            .create_build(&db, alice, build_request("Heavy Mace", tank))
            .await
            .expect("alice's Heavy Mace should be created");
        let bobs = service
            .create_build(&db, bob, build_request("Heavy Mace", tank))
            .await
            .expect("bob's Heavy Mace should be created alongside alice's");

        assert_eq!(alices.summary.version, 1);
        assert_eq!(bobs.summary.version, 1);
        assert_eq!(alices.summary.archived_at, None);
        assert_eq!(bobs.summary.archived_at, None);
        assert_ne!(alices.summary.id, bobs.summary.id);

        let still_alices = service
            .get_build(&db, alices.summary.id)
            .await
            .expect("alice's build must remain");
        assert_eq!(still_alices.summary.archived_at, None);
        assert_eq!(still_alices.summary.name, "Heavy Mace");
    }

    #[tokio::test]
    async fn list_builds_created_by_returns_only_that_creators_rows() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let tank = insert_build_category(&db, "Tank").await;
        insert_build(&db, "Heavy Mace", "tank", tank, alice).await;
        insert_build(&db, "Heavy Mace", "tank", tank, bob).await;
        let service = CompService::new();
        let pagination = PaginationParams {
            page: None,
            limit: None,
        };

        let alice_only = service
            .list_builds(
                &db,
                BuildFilters {
                    created_by: Some(alice),
                    sort: Some("name".to_string()),
                    order: Some("asc".to_string()),
                    ..Default::default()
                },
                pagination.clone(),
            )
            .await
            .unwrap();
        assert_eq!(alice_only.items.len(), 1);
        assert_eq!(alice_only.items[0].created_by_username, "alice");

        let everyone = service
            .list_builds(&db, BuildFilters::default(), pagination)
            .await
            .unwrap();
        assert_eq!(everyone.items.len(), 2);
    }

    #[tokio::test]
    async fn list_comps_created_by_returns_only_that_creators_rows() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        insert_comp(&db, "Roaming", zvz, alice).await;
        insert_comp(&db, "Roaming", zvz, bob).await;
        let service = CompService::new();
        let pagination = PaginationParams {
            page: None,
            limit: None,
        };

        let alice_only = service
            .list_comps(
                &db,
                CompFilters {
                    created_by: Some(alice),
                    sort: Some("name".to_string()),
                    order: Some("asc".to_string()),
                    ..Default::default()
                },
                pagination.clone(),
            )
            .await
            .unwrap();
        assert_eq!(alice_only.items.len(), 1);
        assert_eq!(alice_only.items[0].created_by_username, "alice");

        let everyone = service
            .list_comps(&db, CompFilters::default(), pagination)
            .await
            .unwrap();
        assert_eq!(everyone.items.len(), 2);
    }

    #[tokio::test]
    async fn the_same_creator_still_cannot_duplicate_a_build_identity() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tank = insert_build_category(&db, "Tank").await;
        let service = CompService::new();

        service
            .create_build(&db, alice, build_request("Heavy Mace", tank))
            .await
            .expect("first Heavy Mace should be created");

        let message = expect_conflict(
            service
                .create_build(&db, alice, build_request("Heavy Mace", tank))
                .await
                .unwrap_err(),
        );
        assert!(message.contains("dps"), "names the role: {message}");
    }

    fn build_request_as(name: &str, category_id: i64, role: BuildRole) -> CreateBuildRequest {
        CreateBuildRequest {
            role,
            ..build_request(name, category_id)
        }
    }

    #[tokio::test]
    async fn the_same_creator_may_reuse_a_build_name_under_another_role() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let mace = insert_build_category(&db, "Mace").await;
        let service = CompService::new();

        let dps = service
            .create_build(&db, alice, build_request("Heavy Mace", mace))
            .await
            .expect("dps Heavy Mace");
        let tank = service
            .create_build(
                &db,
                alice,
                build_request_as("heavy mace", mace, BuildRole::Tank),
            )
            .await
            .expect("another role is another identity");

        // Each role is its own version group.
        assert_eq!(dps.versions.len(), 1);
        assert_eq!(tank.versions.len(), 1);
        let tank_v2 = service
            .create_build_version(&db, tank.summary.id, alice)
            .await
            .expect("tank v2");
        assert_eq!(tank_v2.summary.version, 2);
        assert_eq!(tank_v2.summary.role, BuildRole::Tank);
        let dps_detail = service.get_build(&db, dps.summary.id).await.unwrap();
        assert_eq!(
            dps_detail.versions.len(),
            1,
            "the tank v2 is not a dps version"
        );
    }

    #[tokio::test]
    async fn another_creator_may_reuse_name_category_and_role() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let mace = insert_build_category(&db, "Mace").await;
        let service = CompService::new();

        service
            .create_build(&db, alice, build_request("Heavy Mace", mace))
            .await
            .unwrap();
        service
            .create_build(&db, bob, build_request("Heavy Mace", mace))
            .await
            .expect("identity is per creator");
    }

    #[tokio::test]
    async fn changing_the_role_moves_every_version_and_checks_the_new_identity() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let mace = insert_build_category(&db, "Mace").await;
        let service = CompService::new();

        let dps = service
            .create_build(&db, alice, build_request("Heavy Mace", mace))
            .await
            .unwrap();
        let dps_v2 = service
            .create_build_version(&db, dps.summary.id, alice)
            .await
            .unwrap();
        let support = service
            .create_build(
                &db,
                alice,
                build_request_as("Heavy Mace", mace, BuildRole::Support),
            )
            .await
            .unwrap();

        let role_update = |role| UpdateBuildRequest {
            name: None,
            description: None,
            role: Some(role),
            category_id: None,
        };
        expect_conflict(
            service
                .update_build(&db, dps.summary.id, role_update(BuildRole::Support))
                .await
                .unwrap_err(),
        );

        let tank = service
            .update_build(&db, dps.summary.id, role_update(BuildRole::Tank))
            .await
            .expect("tank is free");
        assert_eq!(tank.summary.role, BuildRole::Tank);
        assert_eq!(tank.versions.len(), 2, "both versions moved together");
        let moved_v2 = service.get_build(&db, dps_v2.summary.id).await.unwrap();
        assert_eq!(moved_v2.summary.role, BuildRole::Tank);
        let untouched = service.get_build(&db, support.summary.id).await.unwrap();
        assert_eq!(untouched.summary.role, BuildRole::Support);
        assert_eq!(untouched.versions.len(), 1);
    }

    #[tokio::test]
    async fn renaming_a_group_onto_another_creators_name_is_allowed() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let tank = insert_build_category(&db, "Tank").await;
        let service = CompService::new();

        let alices = service
            .create_build(&db, alice, build_request("Light Mace", tank))
            .await
            .unwrap();
        service
            .create_build_version(&db, alices.summary.id, alice)
            .await
            .unwrap();
        service
            .create_build(&db, bob, build_request("Heavy Mace", tank))
            .await
            .unwrap();

        let renamed = service
            .update_build(
                &db,
                alices.summary.id,
                UpdateBuildRequest {
                    name: Some("Heavy Mace".to_string()),
                    description: None,
                    role: None,
                    category_id: None,
                },
            )
            .await
            .expect("alice may reuse bob's name; identity is per creator");

        assert_eq!(renamed.summary.name, "Heavy Mace");
        let v2 = renamed
            .versions
            .iter()
            .find(|version| version.version == 2)
            .expect("alice's version 2 must move with the group");
        let moved_v2 = service.get_build(&db, v2.id).await.unwrap();
        assert_eq!(moved_v2.summary.name, "Heavy Mace");
        assert_eq!(moved_v2.summary.archived_at, None);
    }

    #[tokio::test]
    async fn renaming_a_group_onto_the_same_creators_other_identity_is_refused() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let tank = insert_build_category(&db, "Tank").await;
        let service = CompService::new();

        service
            .create_build(&db, alice, build_request("Heavy Mace", tank))
            .await
            .unwrap();
        let other = service
            .create_build(&db, alice, build_request("Light Mace", tank))
            .await
            .unwrap();

        expect_conflict(
            service
                .update_build(
                    &db,
                    other.summary.id,
                    UpdateBuildRequest {
                        name: Some("Heavy Mace".to_string()),
                        description: None,
                        role: None,
                        category_id: None,
                    },
                )
                .await
                .unwrap_err(),
        );

        let unchanged = service.get_build(&db, other.summary.id).await.unwrap();
        assert_eq!(unchanged.summary.name, "Light Mace");
    }

    #[tokio::test]
    async fn versioning_one_creators_build_does_not_move_anothers() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let tank = insert_build_category(&db, "Tank").await;
        let service = CompService::new();

        let alices = service
            .create_build(&db, alice, build_request("Heavy Mace", tank))
            .await
            .unwrap();
        let bobs = service
            .create_build(&db, bob, build_request("Heavy Mace", tank))
            .await
            .unwrap();

        let alices_v2 = service
            .create_build_version(&db, alices.summary.id, alice)
            .await
            .unwrap();

        assert_eq!(alices_v2.summary.version, 2);
        assert_eq!(alices_v2.versions.len(), 2);

        let bobs_detail = service.get_build(&db, bobs.summary.id).await.unwrap();
        assert_eq!(bobs_detail.summary.version, 1);
        assert_eq!(
            bobs_detail.versions.len(),
            1,
            "bob's Heavy Mace is its own identity; alice's new version must not join it"
        );
        assert_eq!(bobs_detail.summary.archived_at, None);
    }

    #[tokio::test]
    async fn two_creators_can_keep_the_same_active_comp_name() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        let alices = service
            .create_comp(&db, alice, comp_request("Standard", zvz))
            .await
            .expect("alice's Standard should be created");
        let bobs = service
            .create_comp(&db, bob, comp_request("Standard", zvz))
            .await
            .expect("bob's Standard should be created alongside alice's");

        assert_eq!(alices.summary.version, 1);
        assert_eq!(bobs.summary.version, 1);
        assert_eq!(alices.summary.archived_at, None);
        assert_eq!(bobs.summary.archived_at, None);
    }

    #[tokio::test]
    async fn renaming_a_comp_group_onto_another_creators_name_is_allowed() {
        let db = seed_db().await;
        let alice = insert_user(&db, "alice", "alice@example.com").await;
        let bob = insert_user(&db, "bob", "bob@example.com").await;
        let zvz = insert_comp_category(&db, "ZvZ").await;
        let service = CompService::new();

        let alices = service
            .create_comp(&db, alice, comp_request("Bomb", zvz))
            .await
            .unwrap();
        service
            .create_comp(&db, bob, comp_request("Standard", zvz))
            .await
            .unwrap();

        let renamed = service
            .update_comp(
                &db,
                alices.summary.id,
                UpdateCompRequest {
                    name: Some("Standard".to_string()),
                    description: None,
                    category_id: None,
                    parent_id: None,
                },
            )
            .await
            .expect("alice may reuse bob's composition name");
        assert_eq!(renamed.summary.name, "Standard");
    }

    #[tokio::test]
    async fn a_build_carries_the_key_and_name_of_its_main_weapon() {
        let db = seed_db().await;
        let (service, build_id) = seed_build(&db).await;

        let detail = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            detail.summary.weapon_key.as_deref(),
            Some("weapon:MAIN_SWORD")
        );
        assert_eq!(detail.summary.weapon_name.as_deref(), Some("Broadsword"));

        // A swap-loadout weapon is not the build's weapon.
        service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Swap,
                BuildSlot::Weapon,
                weapon("Polehammer"),
            )
            .await
            .unwrap();
        let after_swap = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            after_swap.summary.weapon_key.as_deref(),
            Some("weapon:MAIN_SWORD")
        );

        // Replacing the main weapon changes the derived key and name; no enchantment or tier
        // leaks into it.
        service
            .upsert_build_item(
                &db,
                build_id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                weapon("Polehammer"),
            )
            .await
            .unwrap();
        let replaced = service.get_build(&db, build_id).await.unwrap();
        assert_eq!(
            replaced.summary.weapon_key.as_deref(),
            Some("weapon:2H_POLEHAMMER")
        );
        assert_eq!(replaced.summary.weapon_name.as_deref(), Some("Polehammer"));

        let listed = service
            .list_builds(
                &db,
                BuildFilters::default(),
                PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
            )
            .await
            .unwrap();
        assert_eq!(
            listed.items[0].weapon_key.as_deref(),
            Some("weapon:2H_POLEHAMMER"),
            "the list summaries carry the weapon too"
        );
    }

    #[tokio::test]
    async fn a_build_without_a_main_weapon_is_rejected_unless_it_is_a_battle_mount() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();

        for items in [None, Some(Vec::new())] {
            let mut request = build_request("Unarmed", crystal);
            request.items = items;
            let error = service
                .create_build(&db, user, request)
                .await
                .expect_err("a non-mount build needs a main-hand weapon");
            assert!(
                matches!(&error, AppError::Validation(message) if message.contains("main-hand weapon")),
                "unexpected error: {error:?}"
            );
        }

        let mut mount = build_request("Swiftclaw", crystal);
        mount.role = BuildRole::BattleMount;
        mount.items = None;
        let created = service
            .create_build(&db, user, mount)
            .await
            .expect("a battle mount carries no weapon");
        assert_eq!(created.summary.weapon_key, None);
        assert_eq!(created.summary.weapon_name, None);
    }

    #[tokio::test]
    async fn switching_a_weaponless_build_to_a_weapon_role_is_rejected() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let service = CompService::new();
        let mut mount = build_request("Swiftclaw", crystal);
        mount.role = BuildRole::BattleMount;
        mount.items = None;
        let created = service.create_build(&db, user, mount).await.unwrap();

        let error = service
            .update_build(
                &db,
                created.summary.id,
                UpdateBuildRequest {
                    name: None,
                    description: None,
                    role: Some(BuildRole::Tank),
                    category_id: None,
                },
            )
            .await
            .expect_err("a weaponless build cannot become a tank");
        assert!(matches!(error, AppError::Validation(_)));

        // Once it has a weapon the role switch is fine.
        service
            .upsert_build_item(
                &db,
                created.summary.id,
                BuildLoadout::Main,
                BuildSlot::Weapon,
                broadsword(),
            )
            .await
            .unwrap();
        let updated = service
            .update_build(
                &db,
                created.summary.id,
                UpdateBuildRequest {
                    name: None,
                    description: None,
                    role: Some(BuildRole::Tank),
                    category_id: None,
                },
            )
            .await
            .expect("a build with a weapon can become a tank");
        assert_eq!(updated.summary.role, BuildRole::Tank);
    }

    #[tokio::test]
    async fn a_legacy_weaponless_build_stays_editable_but_cannot_be_versioned() {
        let db = seed_db().await;
        let user = insert_user(&db, "admin", "admin@example.com").await;
        let crystal = insert_build_category(&db, "Crystal").await;
        let legacy = insert_build(&db, "Old Build", "dps", crystal, user).await;
        let service = CompService::new();

        let renamed = service
            .update_build(
                &db,
                legacy,
                UpdateBuildRequest {
                    name: None,
                    description: Some("still editable".to_string()),
                    role: None,
                    category_id: None,
                },
            )
            .await
            .expect("existing rows are not rewritten and stay editable");
        assert_eq!(
            renamed.summary.description.as_deref(),
            Some("still editable")
        );

        let error = service
            .create_build_version(&db, legacy, user)
            .await
            .expect_err("a new version is a new build and needs a weapon");
        assert!(matches!(error, AppError::Validation(_)));
    }
}
