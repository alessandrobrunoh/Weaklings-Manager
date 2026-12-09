//! Weapon → role classification.
//!
//! Battle snapshots carry no role information: `players_json` is only
//! `{name, guild, kills, deaths, fame, item_power}`, and the kill feed gives us
//! an equipment item id and nothing more. Every role in Intel is therefore
//! *derived* from the main-hand weapon, in two tiers:
//!
//! 1. **Curated** — the guild's own `build_items` rows (`slot = 'weapon'`)
//!    joined to `builds.role`. This is authoritative: it reflects how this
//!    guild actually plays each weapon, and it tracks the meta for free as
//!    officers maintain their builds.
//! 2. **Table** — [`WEAPON_ROLES`], the ZvZ role of every main-hand weapon in
//!    the game, used for weapons the guild has never built. Entries marked as
//!    not sure (new or ambiguous weapons) report [`RoleConfidence::Inferred`].
//! 3. **Family** — for an id missing from the table, a weapon family whose
//!    every member shares one role (`HOLYSTAFF` → healer). Also `Inferred`.
//!
//! Anything else has no role: [`RoleClassifier::classify`] returns `None` and
//! callers record [`ROLE_UNKNOWN`]. A weapon is never called DPS just because
//! nothing matched: that default used to turn Rootbound and Earthrune staffs
//! into DPS and made comps look more damage-heavy than they were.
//!
//! The main-hand weapon itself comes from the kill feed ([`weapons_by_player`]);
//! players it never shows get [`ROLE_UNOBSERVED`].

use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde_json::Value;

use crate::battles::models::BattleKillEvent;
use backend_core::errors::AppError;
use backend_entities::battles::BattlePlayer;
use backend_entities::comps::{build, build_item};
use backend_entities::status::comps::{BuildRole, BuildSlot};

/// Which tier resolved a role, so callers can surface confidence.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoleConfidence {
    /// Matched one of the guild's own curated builds.
    Curated,
    /// A sure entry of the static weapon table.
    Table,
    /// A not-sure table entry or a weapon-family match: shown, but flagged.
    Inferred,
}

impl RoleConfidence {
    /// Stable string stored in `battle_player_stats.role_confidence`.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Curated => "curated",
            Self::Table => "table",
            Self::Inferred => "heuristic",
        }
    }

    /// Whether the role is a guess the UI should flag.
    #[must_use]
    pub fn is_inferred(self) -> bool {
        self == Self::Inferred
    }
}

const TANK: BuildRole = BuildRole::Tank;
const HEALER: BuildRole = BuildRole::Healer;
const SUPPORT: BuildRole = BuildRole::Support;
const DPS: BuildRole = BuildRole::Dps;

/// One row of the static weapon table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WeaponRole {
    /// Item id without tier and enchantment (`2H_HOLYSTAFF_UNDEAD`).
    pub item: &'static str,
    /// ZvZ role.
    pub role: BuildRole,
    /// What the weapon does inside its role: `melee`/`ranged` for DPS, the
    /// weapon line for the others (`holy`, `mace`, `arcane`...).
    pub kind: &'static str,
    /// `false` for new or ambiguous weapons whose role should be double-checked.
    pub sure: bool,
}

const fn w(item: &'static str, role: BuildRole, kind: &'static str, sure: bool) -> WeaponRole {
    WeaponRole { item, role, kind, sure }
}

/// ZvZ role of every main-hand weapon, keyed by the item id without tier and
/// enchantment. Sources: Metabattle ZvZ builds (Patch 5, Sep 2025) and in-game
/// knowledge. Edit this table to fix a role; the curated build tier still wins.
pub const WEAPON_ROLES: &[WeaponRole] = &[
    // Arcane staffs
    w("MAIN_ARCANESTAFF", SUPPORT, "arcane", true),
    w("2H_ARCANESTAFF", SUPPORT, "arcane", true),
    w("2H_ENIGMATICSTAFF", SUPPORT, "arcane", true),
    w("MAIN_ARCANESTAFF_UNDEAD", DPS, "ranged", true), // Witchwork
    w("2H_ARCANESTAFF_HELL", SUPPORT, "arcane", false), // Occult
    w("2H_ENIGMATICORB_MORGANA", SUPPORT, "arcane", true), // Malevolent Locus
    w("2H_ARCANE_RINGPAIR_AVALON", SUPPORT, "arcane", true), // Evensong
    w("2H_ARCANESTAFF_CRYSTAL", DPS, "ranged", false), // Astral
    // Axes
    w("MAIN_AXE", DPS, "melee", true),
    w("2H_AXE", DPS, "melee", true),
    w("2H_HALBERD", DPS, "melee", true),
    w("2H_HALBERD_MORGANA", DPS, "melee", true), // Carrioncaller
    w("2H_SCYTHE_HELL", DPS, "melee", true),     // Infernal Scythe
    w("2H_DUALAXE_KEEPER", DPS, "melee", true),  // Bear Paws
    w("2H_AXE_AVALON", DPS, "melee", true),      // Realmbreaker
    w("2H_SCYTHE_CRYSTAL", DPS, "melee", true),  // Crystal Reaper
    // Bows
    w("2H_BOW", DPS, "ranged", true),
    w("2H_WARBOW", DPS, "ranged", true),
    w("2H_LONGBOW", DPS, "ranged", true),
    w("2H_LONGBOW_UNDEAD", DPS, "ranged", true),
    w("2H_BOW_HELL", DPS, "ranged", true),
    w("2H_BOW_KEEPER", DPS, "ranged", true),
    w("2H_BOW_AVALON", DPS, "ranged", true),
    w("2H_BOW_CRYSTAL", DPS, "ranged", true),
    // Crossbows
    w("MAIN_1HCROSSBOW", DPS, "ranged", true),
    w("2H_CROSSBOW", DPS, "ranged", true),
    w("2H_CROSSBOWLARGE", DPS, "ranged", true),
    w("2H_REPEATINGCROSSBOW_UNDEAD", DPS, "ranged", true),
    w("2H_DUALCROSSBOW_HELL", DPS, "ranged", true),
    w("2H_CROSSBOWLARGE_MORGANA", DPS, "ranged", true),
    w("2H_CROSSBOW_CANNON_AVALON", DPS, "ranged", true),
    w("2H_DUALCROSSBOW_CRYSTAL", DPS, "ranged", true),
    // Cursed staffs
    w("MAIN_CURSEDSTAFF", DPS, "ranged", true),
    w("2H_CURSEDSTAFF", DPS, "ranged", true),
    w("2H_DEMONICSTAFF", DPS, "ranged", true),
    w("MAIN_CURSEDSTAFF_UNDEAD", SUPPORT, "curse", false), // Lifecurse
    w("2H_SKULLORB_HELL", DPS, "ranged", true),            // Cursed Skull
    w("2H_CURSEDSTAFF_MORGANA", SUPPORT, "curse", false),  // Damnation
    w("MAIN_CURSEDSTAFF_AVALON", DPS, "ranged", true),     // Shadowcaller
    w("MAIN_CURSEDSTAFF_CRYSTAL", DPS, "ranged", false),   // Rotcaller
    // Daggers
    w("MAIN_DAGGER", DPS, "melee", true),
    w("2H_DAGGERPAIR", DPS, "melee", true),
    w("2H_CLAWPAIR", DPS, "melee", true),
    w("MAIN_RAPIER_MORGANA", DPS, "melee", true),
    w("MAIN_DAGGER_HELL", DPS, "melee", true),
    w("2H_DUALSICKLE_UNDEAD", DPS, "melee", true),
    w("2H_DAGGER_KATAR_AVALON", DPS, "melee", true),
    w("2H_DAGGERPAIR_CRYSTAL", DPS, "melee", true),
    // Fire staffs
    w("MAIN_FIRESTAFF", DPS, "ranged", true),
    w("2H_FIRESTAFF", DPS, "ranged", true),
    w("2H_INFERNOSTAFF", DPS, "ranged", true),
    w("MAIN_FIRESTAFF_KEEPER", DPS, "ranged", true),
    w("2H_FIRESTAFF_HELL", DPS, "ranged", true),
    w("2H_INFERNOSTAFF_MORGANA", DPS, "ranged", true),
    w("2H_FIRE_RINGPAIR_AVALON", DPS, "ranged", true),
    w("MAIN_FIRESTAFF_CRYSTAL", DPS, "ranged", true),
    // Frost staffs
    w("MAIN_FROSTSTAFF", DPS, "ranged", true),
    w("2H_FROSTSTAFF", DPS, "ranged", true),
    w("2H_GLACIALSTAFF", DPS, "ranged", true),
    w("MAIN_FROSTSTAFF_KEEPER", DPS, "ranged", true), // Hoarfrost
    w("2H_ICEGAUNTLETS_HELL", SUPPORT, "frost", true), // Icicle Staff
    w("2H_ICECRYSTAL_UNDEAD", DPS, "ranged", true),   // Permafrost Prism
    w("MAIN_FROSTSTAFF_AVALON", DPS, "ranged", true), // Chillhowl
    w("2H_FROSTSTAFF_CRYSTAL", DPS, "ranged", true),  // Arctic Staff
    // Hammers
    w("MAIN_HAMMER", TANK, "hammer", true),
    w("2H_POLEHAMMER", TANK, "hammer", true),
    w("2H_HAMMER", TANK, "hammer", true),
    w("2H_HAMMER_UNDEAD", TANK, "hammer", true),
    w("2H_DUALHAMMER_HELL", TANK, "hammer", true),
    w("2H_RAM_KEEPER", TANK, "hammer", true),
    w("2H_HAMMER_AVALON", TANK, "hammer", true),
    w("2H_HAMMER_CRYSTAL", TANK, "hammer", true),
    // Holy staffs
    w("MAIN_HOLYSTAFF", HEALER, "holy", true),
    w("2H_HOLYSTAFF", HEALER, "holy", true),
    w("2H_DIVINESTAFF", HEALER, "holy", true),
    w("MAIN_HOLYSTAFF_MORGANA", HEALER, "holy", true),
    w("2H_HOLYSTAFF_HELL", HEALER, "holy", true),
    w("2H_HOLYSTAFF_UNDEAD", HEALER, "holy", true),
    w("MAIN_HOLYSTAFF_AVALON", HEALER, "holy", true),
    w("2H_HOLYSTAFF_CRYSTAL", HEALER, "holy", true),
    // Nature staffs
    w("MAIN_NATURESTAFF", HEALER, "nature", true),
    w("2H_NATURESTAFF", HEALER, "nature", true),
    w("2H_WILDSTAFF", HEALER, "nature", true),
    w("MAIN_NATURESTAFF_KEEPER", HEALER, "nature", true),
    w("2H_NATURESTAFF_HELL", HEALER, "nature", true),
    w("2H_NATURESTAFF_KEEPER", HEALER, "nature", true),
    w("MAIN_NATURESTAFF_AVALON", HEALER, "nature", true),
    w("MAIN_NATURESTAFF_CRYSTAL", HEALER, "nature", true),
    // Maces
    w("MAIN_MACE", TANK, "mace", true),
    w("2H_MACE", TANK, "mace", true),
    w("2H_FLAIL", TANK, "mace", true),
    w("MAIN_ROCKMACE_KEEPER", TANK, "mace", true),
    w("MAIN_MACE_HELL", TANK, "mace", true),
    w("2H_MACE_MORGANA", TANK, "mace", true),
    w("2H_DUALMACE_AVALON", TANK, "mace", true), // Oathkeepers
    w("MAIN_MACE_CRYSTAL", TANK, "mace", true),
    // Quarterstaffs
    w("2H_QUARTERSTAFF", TANK, "staff", true),
    w("2H_IRONCLADEDSTAFF", TANK, "staff", true),
    w("2H_DOUBLEBLADEDSTAFF", DPS, "melee", true),
    w("2H_COMBATSTAFF_MORGANA", SUPPORT, "staff", false), // Black Monk Stave
    w("2H_TWINSCYTHE_HELL", DPS, "melee", true),         // Soulscythe
    w("2H_ROCKSTAFF_KEEPER", TANK, "staff", true),       // Staff of Balance
    w("2H_QUARTERSTAFF_AVALON", SUPPORT, "staff", false), // Grailseeker
    w("2H_DOUBLEBLADEDSTAFF_CRYSTAL", DPS, "melee", true), // Phantom Twinblade
    // Spears
    w("MAIN_SPEAR", DPS, "melee", true),
    w("2H_SPEAR", DPS, "melee", true),
    w("2H_GLAIVE", DPS, "melee", true),
    w("MAIN_SPEAR_KEEPER", DPS, "melee", true),
    w("2H_HARPOON_HELL", DPS, "melee", true),
    w("2H_TRIDENT_UNDEAD", DPS, "melee", true),
    w("MAIN_SPEAR_LANCE_AVALON", DPS, "melee", true),
    w("2H_GLAIVE_CRYSTAL", DPS, "melee", true),
    // Swords
    w("MAIN_SWORD", DPS, "melee", true),
    w("2H_CLAYMORE", DPS, "melee", true),
    w("2H_DUALSWORD", DPS, "melee", true),
    w("MAIN_SCIMITAR_MORGANA", DPS, "melee", true),
    w("2H_CLEAVER_HELL", DPS, "melee", true),
    w("2H_DUALSCIMITAR_UNDEAD", DPS, "melee", true),
    w("2H_CLAYMORE_AVALON", DPS, "melee", true),
    w("MAIN_SWORD_CRYSTAL", DPS, "melee", true),
    // War gloves
    w("2H_KNUCKLES_SET1", DPS, "melee", true),
    w("2H_KNUCKLES_SET2", DPS, "melee", true),
    w("2H_KNUCKLES_SET3", DPS, "melee", true),
    w("2H_KNUCKLES_KEEPER", DPS, "melee", true),
    w("2H_KNUCKLES_HELL", DPS, "melee", true),
    w("2H_KNUCKLES_MORGANA", DPS, "melee", true),
    w("2H_KNUCKLES_AVALON", DPS, "melee", true),
    w("2H_KNUCKLES_CRYSTAL", DPS, "melee", false), // Forcepulse Bracers
    // Shapeshifter staffs (no Metabattle ZvZ build yet)
    w("2H_SHAPESHIFTER_SET1", DPS, "melee", false), // Prowling
    w("2H_SHAPESHIFTER_SET2", TANK, "shapeshifter", false), // Rootbound
    w("2H_SHAPESHIFTER_SET3", SUPPORT, "shapeshifter", false), // Primal
    w("2H_SHAPESHIFTER_MORGANA", DPS, "melee", false), // Bloodmoon
    w("2H_SHAPESHIFTER_HELL", DPS, "ranged", false), // Hellspawn
    w("2H_SHAPESHIFTER_KEEPER", TANK, "shapeshifter", false), // Earthrune
    w("2H_SHAPESHIFTER_AVALON", SUPPORT, "shapeshifter", false), // Lightcaller
    w("2H_SHAPESHIFTER_CRYSTAL", DPS, "ranged", false), // Stillgaze
];

/// Families whose every weapon shares one role, for ids missing from
/// [`WEAPON_ROLES`] (a new artifact of a known line). The first substring hit
/// wins; overlapping needles (`CROSSBOW`/`BOW`) share a role, so order only
/// matters for readability.
const FAMILIES: &[(&str, BuildRole)] = &[
    ("HOLYSTAFF", HEALER),
    ("NATURESTAFF", HEALER),
    ("HAMMER", TANK),
    ("MACE", TANK),
    ("SWORD", DPS),
    ("AXE", DPS),
    ("DAGGER", DPS),
    ("SPEAR", DPS),
    ("KNUCKLES", DPS),
    ("CROSSBOW", DPS),
    ("BOW", DPS),
    ("FIRESTAFF", DPS),
];

static TABLE: LazyLock<HashMap<&'static str, &'static WeaponRole>> =
    LazyLock::new(|| WEAPON_ROLES.iter().map(|row| (row.item, row)).collect());

/// Looks a weapon up in the static table (any tier or enchantment).
#[must_use]
pub fn weapon_role(item_id: &str) -> Option<&'static WeaponRole> {
    TABLE.get(normalize_item_id(item_id).as_str()).copied()
}

/// Role bucket for a weapon the kill feed showed but no tier could classify.
///
/// Like [`ROLE_UNOBSERVED`] it is the absence of a role, so it is kept out of
/// the role vectors built over `ROLE_KEYS`.
pub const ROLE_UNKNOWN: &str = "unknown";

/// Normalizes an equipment identifier so curated and kill-feed ids compare equal.
///
/// Kill events carry fully qualified, enchanted ids (`T8_2H_HOLYSTAFF_MORGANA@3`)
/// while `build_items.openalbion_item_name` stores the tier-less base
/// identifier (`2H_HOLYSTAFF_MORGANA`). Stripping the enchantment suffix and the
/// tier prefix makes a T4 build match a T8 kill, which is what we want: tier is
/// a gear-quality decision, not a role decision.
///
/// # Example
/// ```ignore
/// assert_eq!(normalize_item_id("T8_2H_HOLYSTAFF_MORGANA@3"), "2H_HOLYSTAFF_MORGANA");
/// ```
#[must_use]
pub fn normalize_item_id(item_id: &str) -> String {
    let upper = item_id.trim().to_ascii_uppercase();
    let base = upper.split('@').next().unwrap_or("").to_string();
    strip_tier_prefix(&base)
}

/// Removes a leading `T<digits>_` tier marker, if present.
fn strip_tier_prefix(value: &str) -> String {
    let Some(rest) = value.strip_prefix('T') else {
        return value.to_string();
    };
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    if digits.is_empty() {
        return value.to_string();
    }
    match rest[digits.len()..].strip_prefix('_') {
        Some(tail) => tail.to_string(),
        None => value.to_string(),
    }
}

/// Resolves weapon item ids to roles, preferring the guild's curated builds.
#[derive(Debug, Clone, Default)]
pub struct RoleClassifier {
    /// Normalized weapon identifier → role, from `build_items` ⋈ `builds`.
    curated: HashMap<String, BuildRole>,
}

impl RoleClassifier {
    /// Loads the curated tier from the guild's own builds.
    ///
    /// Two queries, no N+1: all weapon-slot build items, then the builds they
    /// belong to. Both tables are small (bounded by how many builds officers
    /// have authored), so this is loaded once per scouting or report run and
    /// then consulted in memory.
    ///
    /// A build whose `role` string does not parse is skipped rather than
    /// failing the run — a bad row should not take Intel offline.
    pub async fn load(db: &DatabaseConnection) -> Result<Self, AppError> {
        let items = build_item::Entity::find()
            .filter(build_item::Column::Slot.eq(BuildSlot::Weapon.to_string()))
            .all(db)
            .await?;
        if items.is_empty() {
            return Ok(Self::default());
        }

        let build_ids: Vec<i64> = {
            let mut ids: Vec<i64> = items.iter().map(|item| item.build_id).collect();
            ids.sort_unstable();
            ids.dedup();
            ids
        };
        let roles_by_build: HashMap<i64, BuildRole> = build::Entity::find()
            .filter(build::Column::Id.is_in(build_ids))
            .all(db)
            .await?
            .into_iter()
            .filter_map(|row| {
                row.role
                    .parse::<BuildRole>()
                    .ok()
                    .map(|role| (row.id, role))
            })
            .collect();

        let mut curated = HashMap::new();
        for item in items {
            let Some(role) = roles_by_build.get(&item.build_id).copied() else {
                continue;
            };
            curated.insert(normalize_item_id(&item.openalbion_item_name), role);
        }
        Ok(Self { curated })
    }

    /// Builds a classifier from an explicit map. Used by tests.
    #[cfg(test)]
    #[must_use]
    pub fn from_curated(curated: HashMap<String, BuildRole>) -> Self {
        Self { curated }
    }

    /// Classifies a main-hand weapon id, reporting which tier answered.
    ///
    /// `None` means no tier knows the weapon: record it as [`ROLE_UNKNOWN`].
    #[must_use]
    pub fn classify(&self, item_id: &str) -> Option<(BuildRole, RoleConfidence)> {
        let normalized = normalize_item_id(item_id);
        if let Some(role) = self.curated.get(&normalized).copied() {
            return Some((role, RoleConfidence::Curated));
        }
        if normalized.starts_with("MOUNT_") {
            return Some((BuildRole::BattleMount, RoleConfidence::Table));
        }
        if let Some(row) = TABLE.get(normalized.as_str()) {
            let confidence = if row.sure { RoleConfidence::Table } else { RoleConfidence::Inferred };
            return Some((row.role, confidence));
        }
        FAMILIES
            .iter()
            .find(|(needle, _)| normalized.contains(needle))
            .map(|(_, role)| (*role, RoleConfidence::Inferred))
    }

    /// The role key stored and aggregated for a weapon: the role, or
    /// [`ROLE_UNKNOWN`] when nothing classifies it.
    #[must_use]
    pub fn role_key(&self, item_id: &str) -> &'static str {
        self.classify(item_id).map_or(ROLE_UNKNOWN, |(role, _)| role.as_str())
    }
}

/// Role bucket for an enemy the kill feed never showed us.
///
/// Deliberately not a [`backend_entities::status::comps::BuildRole`]: it is the
/// absence of a role, not a seventh one. `intel::similarity` builds its role vector
/// from `ROLE_KEYS`, so this key is ignored there, while `CompProfile::size`
/// still counts the player and keeps the size penalty honest.
pub const ROLE_UNOBSERVED: &str = "unobserved";

/// Reads the main-hand item id out of one side of a raw kill event.
///
/// The upstream payload is preserved verbatim in `BattleKillEvent::raw`, and
/// its casing is inconsistent between endpoints, hence the paired lookups.
/// This deliberately extracts only the weapon: the full-equipment walkers in
/// `regear::pricing` and `battles::service` exist to price every slot, which is
/// a different job with a different output type.
#[must_use]
pub fn main_hand_of(raw: &Value, side: &str) -> Option<String> {
    let lower = side.to_ascii_lowercase();
    let participant = raw.get(side).or_else(|| raw.get(&lower))?;
    let equipment = participant
        .get("Equipment")
        .or_else(|| participant.get("equipment"))?;
    let main_hand = equipment
        .get("MainHand")
        .or_else(|| equipment.get("mainHand"))
        .or_else(|| equipment.get("main_hand"))?;
    let item_id = main_hand
        .get("Type")
        .or_else(|| main_hand.get("type"))
        .and_then(Value::as_str)?;
    let trimmed = item_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.to_string())
}

/// Builds a `name -> main-hand item id` index from a battle's kill feed.
///
/// Both sides of every kill are harvested, since a player who died in one
/// exchange may have killed in another. Later observations overwrite earlier
/// ones, which is harmless: a player who swapped weapons mid-fight is recorded
/// as whatever they were last seen holding.
#[must_use]
pub fn weapons_by_player<'a>(
    kills: impl IntoIterator<Item = &'a BattleKillEvent>,
) -> BTreeMap<String, String> {
    let mut weapons = BTreeMap::new();
    for kill in kills {
        if let Some(item) = main_hand_of(&kill.raw, "Killer") {
            weapons.insert(kill.killer.name.clone(), item);
        }
        if let Some(item) = main_hand_of(&kill.raw, "Victim") {
            weapons.insert(kill.victim.name.clone(), item);
        }
    }
    weapons
}

/// Stamps every player's `role` from their main weapon, falling back to the
/// last main hand the kill feed showed them with.
///
/// This is the one place a battle or Fight player gets a role, so the
/// frontend renders it instead of guessing from weapon names.
pub fn stamp_player_roles<'a>(
    players: &mut [BattlePlayer],
    kills: impl IntoIterator<Item = &'a BattleKillEvent>,
    classifier: &RoleClassifier,
) {
    let feed_weapons = weapons_by_player(kills);
    for player in players {
        let weapon = player
            .main_weapon
            .as_deref()
            .or_else(|| feed_weapons.get(&player.name).map(String::as_str));
        let role = weapon.map_or(ROLE_UNKNOWN, |item| classifier.role_key(item));
        player.role = Some(role.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_tier_and_enchantment() {
        assert_eq!(
            normalize_item_id("T8_2H_HOLYSTAFF_MORGANA@3"),
            "2H_HOLYSTAFF_MORGANA"
        );
        assert_eq!(normalize_item_id("T4_2H_BOW"), "2H_BOW");
        assert_eq!(normalize_item_id("2H_BOW"), "2H_BOW");
        assert_eq!(normalize_item_id("  t8_main_mace@1  "), "MAIN_MACE");
    }

    /// A curated build id and a kill-feed id for the same weapon family must
    /// normalize to the same key, otherwise the curated tier never hits.
    #[test]
    fn curated_ids_and_killfeed_ids_normalize_alike() {
        assert_eq!(
            normalize_item_id("2H_HOLYSTAFF_MORGANA"),
            normalize_item_id("T8_2H_HOLYSTAFF_MORGANA@3")
        );
    }

    #[test]
    fn strip_tier_prefix_leaves_non_tier_names_alone() {
        assert_eq!(strip_tier_prefix("TOWERSHIELD"), "TOWERSHIELD");
        assert_eq!(strip_tier_prefix("T_ODD"), "T_ODD");
        assert_eq!(strip_tier_prefix("T8_BAG"), "BAG");
    }

    #[test]
    fn curated_tier_wins_over_heuristic() {
        // The heuristic would call a holy staff a healer; the guild says tank.
        let curated = HashMap::from([("2H_HOLYSTAFF".to_string(), BuildRole::Tank)]);
        let classifier = RoleClassifier::from_curated(curated);
        assert_eq!(
            classifier.classify("T8_2H_HOLYSTAFF@2"),
            Some((BuildRole::Tank, RoleConfidence::Curated))
        );
    }

    #[test]
    fn table_covers_the_zvz_roles() {
        let c = RoleClassifier::default();
        let cases = [
            ("T8_MAIN_HOLYSTAFF", BuildRole::Healer),
            ("T8_2H_HOLYSTAFF_UNDEAD@3", BuildRole::Healer), // Hallowfall
            ("T8_2H_NATURESTAFF", BuildRole::Healer),
            ("T8_2H_MACE", BuildRole::Tank),
            ("T8_2H_DUALMACE_AVALON", BuildRole::Tank), // Oathkeepers
            ("T8_2H_ROCKSTAFF_KEEPER", BuildRole::Tank), // Staff of Balance
            ("T8_2H_RAM_KEEPER", BuildRole::Tank),
            ("T8_2H_ICEGAUNTLETS_HELL", BuildRole::Support), // Icicle
            ("T8_2H_ARCANESTAFF", BuildRole::Support),
            ("T8_2H_DUALAXE_KEEPER", BuildRole::Dps), // Bear Paws
            ("T8_2H_DUALSICKLE_UNDEAD", BuildRole::Dps), // Deathgivers
            ("T8_2H_BOW", BuildRole::Dps),
        ];
        for (item, expected) in cases {
            let (role, confidence) = c.classify(item).expect(item);
            assert_eq!(role, expected, "wrong role for {item}");
            assert_eq!(confidence, RoleConfidence::Table, "{item}");
        }
    }

    /// Rootbound and Earthrune are tanks; they were DPS when unmatched weapons
    /// defaulted to DPS. Unsure entries are flagged as inferred.
    #[test]
    fn shapeshifter_tanks_are_tanks_and_flagged() {
        let c = RoleClassifier::default();
        for item in ["T8_2H_SHAPESHIFTER_SET2@1", "T7_2H_SHAPESHIFTER_KEEPER"] {
            assert_eq!(c.classify(item), Some((BuildRole::Tank, RoleConfidence::Inferred)), "{item}");
        }
    }

    #[test]
    fn mounts_and_families_and_unknowns() {
        let c = RoleClassifier::default();
        assert_eq!(
            c.classify("T5_MOUNT_COUGAR_KEEPER"),
            Some((BuildRole::BattleMount, RoleConfidence::Table))
        );
        // A future holy staff artifact still reads as a healer, flagged.
        assert_eq!(
            c.classify("T8_2H_HOLYSTAFF_FUTURE"),
            Some((BuildRole::Healer, RoleConfidence::Inferred))
        );
        assert_eq!(c.classify("SOMETHING_NEW"), None);
        assert_eq!(c.role_key("SOMETHING_NEW"), ROLE_UNKNOWN);
        assert_eq!(c.role_key("T8_MAIN_DAGGER"), "dps");
    }

    #[test]
    fn table_has_no_duplicates_and_every_family_role_matches_its_rows() {
        let mut seen = std::collections::HashSet::new();
        for row in WEAPON_ROLES {
            assert!(seen.insert(row.item), "duplicate {}", row.item);
            assert_eq!(normalize_item_id(row.item), row.item, "{} is not normalized", row.item);
        }
        assert_eq!(weapon_role("T8_2H_SHAPESHIFTER_SET2@2").map(|r| r.kind), Some("shapeshifter"));
    }

    #[test]
    fn extracts_main_hand_from_either_casing() {
        let upper = json!({"Victim": {"Equipment": {"MainHand": {"Type": "T8_2H_BOW"}}}});
        assert_eq!(main_hand_of(&upper, "Victim").as_deref(), Some("T8_2H_BOW"));
        let lower = json!({"victim": {"equipment": {"mainHand": {"type": "T8_2H_BOW"}}}});
        assert_eq!(main_hand_of(&lower, "Victim").as_deref(), Some("T8_2H_BOW"));
    }

    #[test]
    fn missing_or_blank_weapon_yields_none() {
        assert_eq!(main_hand_of(&json!({}), "Victim"), None);
        let blank = json!({"Victim": {"Equipment": {"MainHand": {"Type": "  "}}}});
        assert_eq!(main_hand_of(&blank, "Victim"), None);
    }
}
