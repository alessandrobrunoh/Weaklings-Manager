//! Fine-grained permissions used by route handlers to authorize requests.
//!
//! A `Permission` is an atomic capability (e.g. "accept a bank withdrawal")
//! attached to a route via the [`Require`](super::extractors::Require) extractor.
//! Roles are mapped to one or more permissions through the `role_permissions`
//! database table, so changing "who can do what" is a data edit — not a redeploy.

use serde::{Deserialize, Serialize};
use strum::{AsRefStr, EnumString, IntoStaticStr, VariantArray};

/// Every capability the backend can gate behind authorization.
///
/// The `#[strum(serialize = "...")]` attribute on each variant is the **stable
/// string key** persisted in the `role_permissions.permission` column — never
/// rename an existing value, it is part of the data contract.
///
/// Adding a new restricted action:
/// 1. add a variant here with its `serialize` key;
/// 2. call `user.require(&perms, Permission::YourNewVariant).await?` in the handler;
/// 3. grant it to whichever roles need it via the `role_permissions` table,
///    then `POST /api/admin/permissions/reload`.
///
/// `as_str` / `from_str` / `all` are derived by `strum` — no manual `match`
/// to keep in sync.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    AsRefStr,
    EnumString,
    IntoStaticStr,
    VariantArray,
)]
pub enum Permission {
    /// Manage Discord applications, including accept, decline, and manager actions. Officer+.
    #[strum(serialize = "applications.manage")]
    ApplicationsManage,
    /// Accept (pay out) a requested bank withdrawal. Officer-or-above today.
    #[strum(serialize = "bank.withdraw.accept")]
    BankWithdrawAccept,
    /// View another user's bank balance / transactions. Admin-only today.
    #[strum(serialize = "bank.view_others")]
    BankViewOthers,
    /// Manually create a bank transaction (e.g. a one-off bonus). Admin-only.
    #[strum(serialize = "bank.transactions.create")]
    BankTransactionsCreate,
    /// View the Albion guild bank log and its reconciliation with the Manager. Officer+.
    #[strum(serialize = "banklog.view")]
    BankLogView,
    /// Import the Albion guild bank log, link rows, explain them and change their category.
    /// Creating a transaction from a row also needs `bank.transactions.create`. Officer+.
    /// Its own `banklog` area so the permission matrix lists it apart from the bank.
    #[strum(serialize = "banklog.manage")]
    BankLogManage,
    /// Edit an existing bank transaction's amount/status/recipient/etc. Admin-only.
    #[strum(serialize = "bank.transactions.edit")]
    BankTransactionsEdit,
    /// Permanently delete a bank transaction. Admin-only.
    #[strum(serialize = "bank.transactions.delete")]
    BankTransactionsDelete,
    /// Create / edit participants / close out a loot split. Officer-or-above today.
    /// Superseded by splits.view/.create/.edit/.delete below — kept so
    /// existing `role_permissions` rows keep resolving.
    #[strum(serialize = "splits.manage")]
    SplitsManage,
    /// View splits and the KPI summary. Member+.
    #[strum(serialize = "splits.view")]
    SplitsView,
    /// Request a new split. Member+ (unchanged — was already open to any
    /// authenticated user; this key exists so it can be restricted later).
    #[strum(serialize = "splits.create")]
    SplitsCreate,
    /// Edit a split: participants, fee, location, and closing it out
    /// (complete/not-completed/lost, including the batch-complete action).
    /// Officer+.
    #[strum(serialize = "splits.edit")]
    SplitsEdit,
    /// Delete a split. Officer+.
    #[strum(serialize = "splits.delete")]
    SplitsDelete,
    /// Manually merge, split, or move canonical Fight segments. Officer-or-above.
    /// Superseded by fights.view/.edit below — kept so existing
    /// `role_permissions` rows keep resolving.
    #[strum(serialize = "fights.manage")]
    FightsManage,
    /// View fights, their detail, and trend reports. Member+.
    #[strum(serialize = "fights.view")]
    FightsView,
    /// Merge, split, or move canonical Fight segments. Officer+.
    #[strum(serialize = "fights.edit")]
    FightsEdit,
    /// Create, rename, and delete the island/tab catalog used when locating a split. Admin-only.
    #[strum(serialize = "splits.islands.manage")]
    SplitsIslandsManage,
    /// Mark a split tab as free or occupied. Officer+.
    #[strum(serialize = "splits.tabs.manage")]
    SplitsTabsManage,
    /// Type a guild fee or market tax on a split instead of the guild settings, when creating or
    /// editing it. Without it the split routes ignore both values and use the guild defaults.
    /// Admin-only.
    #[strum(serialize = "splits.fees.edit")]
    SplitsFeesEdit,
    /// Create a user via the admin endpoint. Admin-only today.
    #[strum(serialize = "users.create")]
    UsersCreate,
    /// Reload the in-memory permission cache after a DB change. Admin-only.
    #[strum(serialize = "permissions.reload")]
    PermissionsReload,
    /// Edit another member's declared weapons, including officer locks. Admin-only.
    #[strum(serialize = "users.weapons.manage")]
    UsersWeaponsManage,
    /// Certify that another member can play a weapon. Officer+.
    #[strum(serialize = "users.weapons.certify")]
    UsersWeaponsCertify,
    /// Create, update, link, and delete gestionale roles. Distinct from editing the matrix.
    #[strum(serialize = "roles.manage")]
    RolesManage,
    /// Manage build categories (create, edit, delete). Superseded by the
    /// split permissions below — kept so existing `role_permissions` rows
    /// keep resolving.
    #[strum(serialize = "comps.build_categories.manage")]
    CompsBuildCategoriesManage,
    /// View build categories. Member+.
    #[strum(serialize = "comps.build_categories.view")]
    CompsBuildCategoriesView,
    /// Create a build category. Officer+.
    #[strum(serialize = "comps.build_categories.create")]
    CompsBuildCategoriesCreate,
    /// Edit a build category. Officer+.
    #[strum(serialize = "comps.build_categories.edit")]
    CompsBuildCategoriesEdit,
    /// Delete a build category. Officer+.
    #[strum(serialize = "comps.build_categories.delete")]
    CompsBuildCategoriesDelete,
    /// Manage comp categories (create, edit, delete). Superseded by the
    /// split permissions below — kept so existing `role_permissions` rows
    /// keep resolving.
    #[strum(serialize = "comps.comp_categories.manage")]
    CompsCompCategoriesManage,
    /// View comp categories. Member+.
    #[strum(serialize = "comps.comp_categories.view")]
    CompsCompCategoriesView,
    /// Create a comp category. Officer+.
    #[strum(serialize = "comps.comp_categories.create")]
    CompsCompCategoriesCreate,
    /// Edit a comp category. Officer+.
    #[strum(serialize = "comps.comp_categories.edit")]
    CompsCompCategoriesEdit,
    /// Delete a comp category. Officer+.
    #[strum(serialize = "comps.comp_categories.delete")]
    CompsCompCategoriesDelete,
    /// Manage every build, whoever authored it: edit, delete, archive and version
    /// anyone's build. Implies the four own-build permissions below. Officer+.
    #[strum(serialize = "comps.builds.manage")]
    CompsBuildsManage,
    /// View builds. Member+.
    #[strum(serialize = "comps.builds.view")]
    CompsBuildsView,
    /// Create a build. Officer+.
    #[strum(serialize = "comps.builds.create")]
    CompsBuildsCreate,
    /// Edit builds the caller authored: details, items, spells. Others' builds
    /// need `comps.builds.manage`. Officer+.
    #[strum(serialize = "comps.builds.edit")]
    CompsBuildsEdit,
    /// Delete or archive builds the caller authored. Others' builds need
    /// `comps.builds.manage`. Officer+.
    #[strum(serialize = "comps.builds.delete")]
    CompsBuildsDelete,
    /// Manage every comp, whoever authored it: edit, delete, archive and version
    /// anyone's comp. Implies the four own-comp permissions below. Officer+.
    #[strum(serialize = "comps.comps.manage")]
    CompsCompsManage,
    /// View comps. Member+.
    #[strum(serialize = "comps.comps.view")]
    CompsCompsView,
    /// Create a comp. Officer+.
    #[strum(serialize = "comps.comps.create")]
    CompsCompsCreate,
    /// Edit comps the caller authored: details, build entries and quantities.
    /// Others' comps need `comps.comps.manage`. Officer+.
    #[strum(serialize = "comps.comps.edit")]
    CompsCompsEdit,
    /// Delete or archive comps the caller authored. Others' comps need
    /// `comps.comps.manage`. Officer+.
    #[strum(serialize = "comps.comps.delete")]
    CompsCompsDelete,
    /// Manage events (create, edit, delete). Superseded by the split
    /// events.view/.create/.edit/.delete below — kept so existing
    /// `role_permissions` rows and any external reference keep resolving.
    #[strum(serialize = "events.manage")]
    EventsManage,
    /// View events and their rosters. Member+.
    #[strum(serialize = "events.view")]
    EventsView,
    /// Create a new event. Officer+.
    #[strum(serialize = "events.create")]
    EventsCreate,
    /// Edit an event: details, roster roles, voice channel, reminders,
    /// start/stop, linked battles, and participant management on another
    /// member's behalf. Officer+.
    #[strum(serialize = "events.edit")]
    EventsEdit,
    /// Delete an event. Officer+.
    #[strum(serialize = "events.delete")]
    EventsDelete,
    /// Import siphoned energy ledger rows from the Albion export. Moderator-or-above today.
    #[strum(serialize = "siphoned.ingest")]
    SiphonedIngest,
    /// View the siphoned energy ledger / per-player balances. User-or-above today.
    #[strum(serialize = "siphoned.view")]
    SiphonedView,
    /// View audit logs
    #[strum(serialize = "audit.view")]
    AuditView,
    /// View the regear queue (own deaths by default; officer queue with adjudicate). Member+.
    #[strum(serialize = "regear.view")]
    RegearView,
    /// Request a regear for one of the caller's deaths. Member+.
    #[strum(serialize = "regear.request")]
    RegearRequest,
    /// Accept or reject a pending regear request. Officer+.
    #[strum(serialize = "regear.adjudicate")]
    RegearAdjudicate,
    /// Update guild-wide regear settings (caps, slot mask, pricing). Admin+.
    #[strum(serialize = "regear.settings.manage")]
    RegearSettingsManage,
    /// Use the Item Power calculator and read the bundled combat dataset. Member+.
    #[strum(serialize = "combat.calculator.use")]
    CombatCalculatorUse,
    /// Read and run a saved combat test scenario. Member+.
    #[strum(serialize = "combat.tests.view")]
    CombatTestsView,
    /// Create, edit and archive combat test scenarios. Officer+.
    #[strum(serialize = "combat.tests.manage")]
    CombatTestsManage,
    /// View scouted enemy comps, similarity scores and matchup tallies. Member+.
    #[strum(serialize = "intel.view")]
    IntelView,
    /// Create / edit / merge / archive scouted comps and trigger manual scouting. Officer+.
    /// Superseded by intel.create/.edit/.delete below — kept so existing
    /// `role_permissions` rows keep resolving.
    #[strum(serialize = "intel.manage")]
    IntelManage,
    /// Scout a battle, creating a new scouted comp entry. Officer+.
    #[strum(serialize = "intel.create")]
    IntelCreate,
    /// Edit a scouted comp, or trigger a guild-report refresh. Officer+.
    #[strum(serialize = "intel.edit")]
    IntelEdit,
    /// Delete a scouted comp. Officer+.
    #[strum(serialize = "intel.delete")]
    IntelDelete,
    /// View the full guild report aggregate (silver flows, attendance, leaderboards). Officer+.
    #[strum(serialize = "intel.report.view")]
    IntelReportView,
    /// View enemy guild/player dossiers built from battle evidence (identity, aliases, rollups,
    /// roster, weapon histograms). An extension of existing intel visibility, not a new tier —
    /// seeded to the same roles as `intel.report.view`.
    #[strum(serialize = "intel.opponents.view")]
    IntelOpponentsView,
    /// View and edit the guild's Discord integration settings (channel/role IDs), moved off
    /// deployment env vars so an admin can change them without a redeploy. Admin-only.
    #[strum(serialize = "admin.settings.manage")]
    AdminSettingsManage,
    /// Configure the role assigned automatically to human members joining Discord. Admin-only by default.
    #[strum(serialize = "autorole.manage")]
    AutoroleManage,
    /// View own season XP / level / rank and the guild XP leaderboard. Member+.
    #[strum(serialize = "progression.view")]
    ProgressionView,
    /// Edit the XP curve, rates, warn threshold, and seasons. Admin+.
    /// Superseded by progression.settings.create/.edit below — kept so
    /// existing `role_permissions` rows keep resolving.
    #[strum(serialize = "progression.settings.manage")]
    ProgressionSettingsManage,
    /// Create a new season. Admin+.
    #[strum(serialize = "progression.settings.create")]
    ProgressionSettingsCreate,
    /// Edit the XP curve, rates, warn threshold, an existing season, or
    /// activate a season. Admin+.
    #[strum(serialize = "progression.settings.edit")]
    ProgressionSettingsEdit,
    /// Add/set another member's XP, level, or multiplier. Officer+.
    #[strum(serialize = "progression.adjust")]
    ProgressionAdjust,
    /// Work the Guild Pass delivery queue: mark unlocked rewards delivered or skipped. Officer+.
    #[strum(serialize = "progression.rewards.deliver")]
    ProgressionRewardsDeliver,
    /// See every member's active buffs and debuffs. Officer+.
    #[strum(serialize = "buffs.view")]
    BuffsView,
    /// Assign, extend, or remove a buff or debuff on a member. Officer+.
    #[strum(serialize = "buffs.assign")]
    BuffsAssign,
    /// Create, edit, and retire buff definitions in the catalog. Admin+.
    #[strum(serialize = "buffs.manage")]
    BuffsManage,
    /// Grant or revoke a manual achievement on a member. Officer+.
    #[strum(serialize = "achievements.grant")]
    AchievementsGrant,
    /// Create, edit, and retire achievement definitions. Admin+.
    #[strum(serialize = "achievements.manage")]
    AchievementsManage,
    /// View the guild warn register. Officer+.
    #[strum(serialize = "warns.view")]
    WarnsView,
    /// Issue or revoke a warn. Officer+.
    #[strum(serialize = "warns.issue")]
    WarnsIssue,
    /// Claim a VOD review for XP. Member+.
    #[strum(serialize = "vod.submit")]
    VodSubmit,
    /// Compose a guild-wide in-app announcement. Officer+ today.
    #[strum(serialize = "notifications.broadcast")]
    NotificationsBroadcast,
    /// View giveaway logs and detail in the admin console. Officer+.
    #[strum(serialize = "giveaways.view")]
    GiveawaysView,
    /// Create a new Discord giveaway. Officer+.
    #[strum(serialize = "giveaways.create")]
    GiveawaysCreate,
    /// Cancel an open giveaway or draw a winner now. Officer+.
    #[strum(serialize = "giveaways.manage")]
    GiveawaysManage,
    /// Publish a guild artifact snapshot into the alliance tenant. Officer+.
    #[strum(serialize = "alliance.share")]
    AllianceShare,
    /// Leave the guild's active alliance membership. Grantable independently of sharing.
    #[strum(serialize = "alliance.leave")]
    AllianceLeave,
    /// Read sync status, queues and attention lists. Seeded with `alliance.share`.
    #[strum(serialize = "sync.view")]
    SyncView,
    /// Retry or resync synchronized entities. Seeded with `alliance.share`.
    #[strum(serialize = "sync.manage")]
    SyncManage,
}

impl Permission {
    /// Stable string key persisted in `role_permissions.permission`.
    ///
    /// Backed by `strum::AsRefStr`. Never rename existing values — they are
    /// part of the data contract with the DB rows.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        self.into()
    }

    /// Parse a permission string coming from the database.
    ///
    /// Returns `None` for unknown strings (e.g. a permission removed from code
    /// but still present in a stale DB row) — callers should skip such entries
    /// rather than failing the whole cache load.
    ///
    /// Backed by `strum::EnumString` (which gives `FromStr`); we wrap the
    /// `Result` into the `Option` signature the cache loader expects.
    #[must_use]
    #[allow(
        clippy::should_implement_trait,
        reason = "the type already implements FromStr via strum; this is the Option-returning wrapper"
    )]
    pub fn from_str(s: &str) -> Option<Self> {
        s.parse().ok()
    }

    /// Every known permission. Used to seed the Admin role with full access.
    ///
    /// Backed by `strum::VariantArray` — automatically tracks new variants,
    /// so adding one can never leave Admin without it.
    pub fn all() -> &'static [Permission] {
        Self::VARIANTS
    }

    /// Metadata for UI grouping. Derived from the stable key (`resource.action…`).
    #[must_use]
    pub fn info(self) -> PermissionInfo {
        let key = self.as_str();
        let (resource, action) = key.split_once('.').unwrap_or((key, ""));
        PermissionInfo {
            key,
            resource,
            action,
        }
    }

    /// Catalog of every known permission. New enum variants appear here automatically.
    #[must_use]
    pub fn catalog() -> Vec<PermissionInfo> {
        Self::all().iter().copied().map(Self::info).collect()
    }
}

/// Grouping metadata for a [`Permission`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PermissionInfo {
    /// Stable key stored in `role_permissions.permission`.
    pub key: &'static str,
    /// First segment of the key (`bank`, `regear`, `roles`, …).
    pub resource: &'static str,
    /// Remainder of the key (`withdraw.accept`, `manage`, …).
    pub action: &'static str,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn as_str_and_from_str_roundtrip() {
        for perm in Permission::all() {
            let s = perm.as_str();
            assert_eq!(
                Permission::from_str(s),
                Some(*perm),
                "roundtrip failed for {s}"
            );
        }
    }

    #[test]
    fn from_str_rejects_unknown() {
        assert_eq!(Permission::from_str("nope.does.not.exist"), None);
    }

    #[test]
    fn applications_manage_has_stable_key() {
        assert_eq!(
            Permission::ApplicationsManage.as_str(),
            "applications.manage"
        );
        assert_eq!(
            Permission::from_str("applications.manage"),
            Some(Permission::ApplicationsManage)
        );
    }

    #[test]
    fn all_contains_every_variant() {
        assert_eq!(Permission::all().len(), Permission::VARIANTS.len());
    }

    #[test]
    fn catalog_covers_every_variant_and_splits_resource() {
        let catalog = Permission::catalog();
        assert_eq!(catalog.len(), Permission::all().len());
        for (perm, info) in Permission::all().iter().zip(catalog.iter()) {
            assert_eq!(info.key, perm.as_str());
            assert!(!info.resource.is_empty());
            assert_eq!(format!("{}.{}", info.resource, info.action), info.key);
            assert_eq!(Permission::from_str(info.key), Some(*perm));
        }
    }
}
