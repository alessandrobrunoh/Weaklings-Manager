//! The module catalogue: the one table that says which product modules exist,
//! which tenant kinds they are offered to, which feature flag and permission
//! unlock them, which API prefixes they own and which bot commands they
//! provide.
//!
//! It replaces the prefix table that used to live in `tenant.rs`
//! (`FEATURE_GATES`). That table is kept for now and [`feature_for_path`] must
//! agree with it (see the equivalence test below); the clients read the
//! capabilities built from this catalogue instead of their own copies.

use std::collections::HashSet;
use std::sync::OnceLock;

use crate::auth::Permission;

/// Whether a module is offered to alliance tenants.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllianceRule {
    /// Not offered to alliance tenants.
    Unsupported,
    /// Offered to alliance tenants, which work on their own data.
    Own,
    /// Offered to alliance tenants as read-only aggregates of member-guild data.
    Aggregate,
}

/// The feature flag a module or an API prefix needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeatureRule {
    /// No feature flag.
    None,
    /// The tenant must have this feature enabled.
    Required(&'static str),
    /// The tenant must have this feature enabled, unless it is an alliance.
    RequiredUnlessAlliance(&'static str),
}

impl FeatureRule {
    /// The feature key this rule names, if any.
    #[must_use]
    #[cfg_attr(
        not(test),
        allow(
            dead_code,
            reason = "read by the catalogue equivalence check; the legacy table still gates until SA-3"
        )
    )]
    pub const fn key(self) -> Option<&'static str> {
        match self {
            Self::None => None,
            Self::Required(key) | Self::RequiredUnlessAlliance(key) => Some(key),
        }
    }

    /// Whether a tenant of `kind` with `features` meets this rule.
    #[must_use]
    pub fn satisfied(self, kind: &str, features: &HashSet<String>) -> bool {
        match self {
            Self::None => true,
            Self::Required(key) => features.contains(key),
            Self::RequiredUnlessAlliance(key) => kind == "alliance" || features.contains(key),
        }
    }
}

/// One API prefix owned by a module.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ApiPrefix {
    /// Path prefix, matched on whole segments (`/api/splits` owns `/api/splits/1`).
    pub path: &'static str,
    /// Feature rule enforced on requests under this prefix.
    pub feature: FeatureRule,
}

const fn api(path: &'static str, feature: FeatureRule) -> ApiPrefix {
    ApiPrefix { path, feature }
}

/// Who may use a Discord command or subcommand, mirroring the backend route it calls.
///
/// The bot evaluates the same rule before any side effect; the backend stays the authority.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// Any member who can see the module.
    Member,
    /// Any one of these permissions.
    AnyOf(&'static [Permission]),
    /// The author of the row, or any one of `any_of`. `owner_hint` lists the permissions that
    /// make a member a plausible author (`events.create` for events); it only decides whether
    /// the command is listed for a member without `any_of`, never whether an action is allowed.
    OwnerOr {
        /// Permissions that act on anyone's rows.
        any_of: &'static [Permission],
        /// Permissions an author usually holds. Empty means every member can be an author.
        owner_hint: &'static [Permission],
    },
}

impl Access {
    /// Stable rule name sent to clients: `member`, `permission` or `owner_or`.
    #[must_use]
    pub const fn rule(self) -> &'static str {
        match self {
            Self::Member => "member",
            Self::AnyOf(_) => "permission",
            Self::OwnerOr { .. } => "owner_or",
        }
    }

    /// The any-of permissions of the rule (empty for [`Self::Member`]).
    #[must_use]
    pub const fn any_of(self) -> &'static [Permission] {
        match self {
            Self::Member => &[],
            Self::AnyOf(any_of) | Self::OwnerOr { any_of, .. } => any_of,
        }
    }

    /// The owner hint of an [`Self::OwnerOr`] rule (empty otherwise).
    #[must_use]
    pub const fn owner_hint(self) -> &'static [Permission] {
        match self {
            Self::OwnerOr { owner_hint, .. } => owner_hint,
            _ => &[],
        }
    }

    /// Whether an actor holding `has` is offered the command.
    ///
    /// For `owner_or` this is "holds `any_of`, or might be an author": the bot still asks the
    /// backend who the author is before acting.
    pub fn offered(self, has: impl Fn(Permission) -> bool) -> bool {
        match self {
            Self::Member => true,
            Self::AnyOf(any_of) => any_of.iter().any(|p| has(*p)),
            Self::OwnerOr { any_of, owner_hint } => {
                owner_hint.is_empty() || any_of.iter().chain(owner_hint).any(|p| has(*p))
            }
        }
    }
}

/// How a command is invoked in Discord.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CommandKind {
    /// A `/slash` command.
    Slash,
    /// An entry of the user context menu (Apps → name).
    UserMenu,
    /// An entry of the message context menu (Apps → name).
    MessageMenu,
}

impl CommandKind {
    /// Stable kind name sent to clients: `slash`, `user` or `message`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Slash => "slash",
            Self::UserMenu => "user",
            Self::MessageMenu => "message",
        }
    }
}

/// One subcommand of a Discord command. A subcommand inside a group is named by its path,
/// `participant add`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SubcommandDef {
    /// Name, or `group subcommand` for a subcommand inside a group.
    pub name: &'static str,
    /// Who may use it.
    pub access: Access,
    /// Module that gates it, when it is not the command's own (`/me rank` is `progression`).
    pub module: Option<&'static str>,
}

/// One Discord command a module provides.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CommandDef {
    /// Name as registered with Discord.
    pub name: &'static str,
    /// Slash command or context-menu entry.
    pub kind: CommandKind,
    /// Who may use a command without subcommands. A command with subcommands is a container:
    /// its access is [`Access::Member`] and each subcommand carries its own rule.
    pub access: Access,
    /// Subcommands, empty for a plain command.
    pub subcommands: &'static [SubcommandDef],
}

const fn slash(name: &'static str, access: Access) -> CommandDef {
    CommandDef {
        name,
        kind: CommandKind::Slash,
        access,
        subcommands: &[],
    }
}

const fn group(name: &'static str, subcommands: &'static [SubcommandDef]) -> CommandDef {
    CommandDef {
        name,
        kind: CommandKind::Slash,
        access: Access::Member,
        subcommands,
    }
}

const fn user_menu(name: &'static str, access: Access) -> CommandDef {
    CommandDef {
        name,
        kind: CommandKind::UserMenu,
        access,
        subcommands: &[],
    }
}

const fn message_menu(name: &'static str, access: Access) -> CommandDef {
    CommandDef {
        name,
        kind: CommandKind::MessageMenu,
        access,
        subcommands: &[],
    }
}

const fn sub(name: &'static str, access: Access) -> SubcommandDef {
    SubcommandDef {
        name,
        access,
        module: None,
    }
}

const fn sub_in(name: &'static str, module: &'static str, access: Access) -> SubcommandDef {
    SubcommandDef {
        name,
        access,
        module: Some(module),
    }
}

const MEMBER: Access = Access::Member;

const fn perm(any_of: &'static [Permission]) -> Access {
    Access::AnyOf(any_of)
}

/// Event author (`events.create` makes one) or `events.manage`, as
/// `require_event_management_authority` in the events router.
const EVENT_OWNER_OR_MANAGE: Access = Access::OwnerOr {
    any_of: &[Permission::EventsManage],
    owner_hint: &[Permission::EventsCreate],
};

/// Split author or `splits.edit`, as the frontend's `canActOnSplit`.
const SPLIT_OWNER_OR_EDIT: Access = Access::OwnerOr {
    any_of: &[Permission::SplitsEdit],
    owner_hint: &[Permission::SplitsCreate],
};

/// One product module of the catalogue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModuleDef {
    /// Stable key used by clients (`events`, `splits`, `warns`, ...).
    pub key: &'static str,
    /// Offered to guild tenants.
    pub guild: bool,
    /// Offered to alliance tenants, and how.
    pub alliance: AllianceRule,
    /// Feature flag that switches the module on for a tenant.
    pub feature: FeatureRule,
    /// Permission that makes the module accessible to a user. `None` means any member.
    pub view: Option<Permission>,
    /// API prefixes owned by this module. Paths outside every prefix are never gated.
    pub api: &'static [ApiPrefix],
    /// Discord bot commands this module provides, with per-subcommand access rules.
    pub commands: &'static [CommandDef],
    /// Per-action permissions, exposed to clients as UI grants (`create`, `edit`, ...).
    pub grants: &'static [(&'static str, Permission)],
    /// Navigation group the client places the module in.
    pub nav_group: &'static str,
}

impl ModuleDef {
    /// Whether tenants of `kind` are offered this module at all.
    #[must_use]
    pub fn supports_kind(&self, kind: &str) -> bool {
        match kind {
            "guild" => self.guild,
            "alliance" => self.alliance != AllianceRule::Unsupported,
            _ => false,
        }
    }

    /// The scope and read-only flag an alliance sees for this module.
    ///
    /// Guild tenants always see their own data, writable.
    #[must_use]
    pub fn scope_for(&self, kind: &str) -> (&'static str, bool) {
        match (kind, self.alliance) {
            ("alliance", AllianceRule::Aggregate) => ("aggregate", true),
            _ => ("own", false),
        }
    }
}

/// The catalogue. One entry per module; edit a cell here, not in the clients.
pub const MODULES: &[ModuleDef] = &[
    ModuleDef {
        key: "dashboard",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: None,
        api: &[],
        commands: &[slash("help", MEMBER)],
        grants: &[],
        nav_group: "overview",
    },
    ModuleDef {
        key: "users",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: None,
        api: &[api("/api/users", FeatureRule::None)],
        commands: &[
            group(
                "me",
                &[
                    sub("profile", MEMBER),
                    sub_in("balance", "bank", MEMBER),
                    sub_in("rank", "progression", MEMBER),
                    sub_in("events", "events", MEMBER),
                    sub_in("vod", "events", MEMBER),
                ],
            ),
            group(
                "member",
                &[
                    sub("view", perm(&[Permission::RolesManage])),
                    sub("roles add", perm(&[Permission::RolesManage])),
                    sub("roles remove", perm(&[Permission::RolesManage])),
                    sub("block", perm(&[Permission::RolesManage])),
                    sub("unblock", perm(&[Permission::RolesManage])),
                    sub("weapons certify", perm(&[Permission::UsersWeaponsCertify])),
                ],
            ),
            user_menu("Profile", perm(&[Permission::RolesManage])),
        ],
        grants: &[],
        nav_group: "overview",
    },
    ModuleDef {
        key: "albion_link",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: None,
        api: &[api("/api/albion", FeatureRule::None)],
        // Linking someone else (`/albion link user:`) also needs `roles.manage`; the bot checks
        // that option inside the subcommand, before the write.
        commands: &[group(
            "albion",
            &[
                sub("register", MEMBER),
                sub("link", MEMBER),
                sub("unlink", MEMBER),
                sub("player", MEMBER),
                sub("roster", MEMBER),
            ],
        )],
        grants: &[],
        nav_group: "overview",
    },
    ModuleDef {
        key: "notifications",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: None,
        api: &[api("/api/notifications", FeatureRule::None)],
        commands: &[group(
            "notify",
            &[sub(
                "broadcast",
                perm(&[Permission::NotificationsBroadcast]),
            )],
        )],
        grants: &[],
        nav_group: "administration",
    },
    ModuleDef {
        key: "audit",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: Some(Permission::AuditView),
        api: &[api("/api/audit", FeatureRule::None)],
        commands: &[group(
            "audit",
            &[sub("recent", perm(&[Permission::AuditView]))],
        )],
        grants: &[],
        nav_group: "administration",
    },
    ModuleDef {
        key: "admin",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: Some(Permission::AdminSettingsManage),
        api: &[api("/api/admin", FeatureRule::None)],
        commands: &[],
        grants: &[],
        nav_group: "administration",
    },
    ModuleDef {
        key: "events",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::Required("events"),
        view: Some(Permission::EventsView),
        api: &[
            api("/api/events", FeatureRule::Required("events")),
            api("/api/vods", FeatureRule::None),
        ],
        // Start and stop are `/event start|stop`: there never was a separate registered command.
        commands: &[
            group(
                "event",
                &[
                    sub("list", MEMBER),
                    sub("view", MEMBER),
                    sub("roster", MEMBER),
                    sub("join", MEMBER),
                    sub("leave", MEMBER),
                    sub("vod", perm(&[Permission::VodSubmit])),
                    sub("create", perm(&[Permission::EventsCreate])),
                    sub("edit", EVENT_OWNER_OR_MANAGE),
                    sub("cancel", EVENT_OWNER_OR_MANAGE),
                    sub("uncancel", EVENT_OWNER_OR_MANAGE),
                    sub("start", EVENT_OWNER_OR_MANAGE),
                    sub("stop", EVENT_OWNER_OR_MANAGE),
                    sub("archive", EVENT_OWNER_OR_MANAGE),
                    sub("remind", EVENT_OWNER_OR_MANAGE),
                    sub("participant add", EVENT_OWNER_OR_MANAGE),
                    sub("participant remove", EVENT_OWNER_OR_MANAGE),
                    sub("battles link", EVENT_OWNER_OR_MANAGE),
                    sub("calendar-refresh", perm(&[Permission::EventsEdit])),
                ],
            ),
            slash("flash", perm(&[Permission::EventsCreate])),
            message_menu("Flash mass", perm(&[Permission::EventsCreate])),
            slash("join", MEMBER),
            slash("leave", MEMBER),
        ],
        grants: &[
            ("view", Permission::EventsView),
            ("create", Permission::EventsCreate),
            ("edit", Permission::EventsEdit),
            ("delete", Permission::EventsDelete),
        ],
        nav_group: "operations",
    },
    ModuleDef {
        key: "comps",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::Required("comps"),
        view: Some(Permission::CompsCompsView),
        api: &[api("/api/comps", FeatureRule::Required("comps"))],
        // Editing builds and comps stays on the website; the bot links there.
        commands: &[
            group(
                "build",
                &[sub("view", perm(&[Permission::CompsBuildsView]))],
            ),
            group("comp", &[sub("view", perm(&[Permission::CompsCompsView]))]),
        ],
        grants: &[
            ("view", Permission::CompsCompsView),
            ("create", Permission::CompsCompsCreate),
            ("edit", Permission::CompsCompsEdit),
            ("delete", Permission::CompsCompsDelete),
        ],
        nav_group: "operations",
    },
    ModuleDef {
        key: "splits",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::Required("splits"),
        view: Some(Permission::SplitsView),
        api: &[
            api("/api/splits/islands", FeatureRule::Required("splits.paid")),
            api("/api/splits", FeatureRule::Required("splits")),
        ],
        commands: &[group(
            "split",
            &[
                sub("list", perm(&[Permission::SplitsView])),
                sub("view", perm(&[Permission::SplitsView])),
                sub("status", SPLIT_OWNER_OR_EDIT),
                sub("participant", SPLIT_OWNER_OR_EDIT),
                sub("create", perm(&[Permission::SplitsCreate])),
            ],
        )],
        grants: &[
            ("view", Permission::SplitsView),
            ("create", Permission::SplitsCreate),
            ("edit", Permission::SplitsEdit),
            ("delete", Permission::SplitsDelete),
            ("tabs_manage", Permission::SplitsTabsManage),
            ("fees_edit", Permission::SplitsFeesEdit),
        ],
        nav_group: "finance",
    },
    ModuleDef {
        key: "bank",
        guild: true,
        alliance: AllianceRule::Aggregate,
        feature: FeatureRule::RequiredUnlessAlliance("bank"),
        view: None,
        api: &[api(
            "/api/bank",
            FeatureRule::RequiredUnlessAlliance("bank"),
        )],
        commands: &[group(
            "bank",
            &[
                sub("balance", MEMBER),
                sub("withdraw", MEMBER),
                sub("history", MEMBER),
                sub("pending", perm(&[Permission::BankWithdrawAccept])),
                sub("approve", perm(&[Permission::BankWithdrawAccept])),
                sub("reject", perm(&[Permission::BankWithdrawAccept])),
                sub("tx add", perm(&[Permission::BankTransactionsCreate])),
                sub("tx edit", perm(&[Permission::BankTransactionsEdit])),
                sub("tx delete", perm(&[Permission::BankTransactionsDelete])),
            ],
        )],
        grants: &[],
        nav_group: "finance",
    },
    ModuleDef {
        key: "regears",
        guild: true,
        alliance: AllianceRule::Aggregate,
        feature: FeatureRule::Required("regears"),
        view: Some(Permission::RegearView),
        api: &[api("/api/regear", FeatureRule::Required("regears"))],
        commands: &[group(
            "regear",
            &[
                sub("request", perm(&[Permission::RegearRequest])),
                sub("list", perm(&[Permission::RegearAdjudicate])),
                sub("approve", perm(&[Permission::RegearAdjudicate])),
                sub("reject", perm(&[Permission::RegearAdjudicate])),
            ],
        )],
        grants: &[
            ("view", Permission::RegearView),
            ("request", Permission::RegearRequest),
            ("adjudicate", Permission::RegearAdjudicate),
        ],
        nav_group: "operations",
    },
    ModuleDef {
        key: "warns",
        guild: true,
        alliance: AllianceRule::Unsupported,
        feature: FeatureRule::Required("warns"),
        view: Some(Permission::WarnsView),
        api: &[api("/api/warns", FeatureRule::Required("warns"))],
        // `ack` mirrors `ack_escalation`: either permission is enough.
        commands: &[
            group(
                "warn",
                &[
                    sub("issue", perm(&[Permission::WarnsIssue])),
                    sub("list", perm(&[Permission::WarnsView])),
                    sub("revoke", perm(&[Permission::WarnsIssue])),
                    sub(
                        "ack",
                        perm(&[
                            Permission::WarnsIssue,
                            Permission::ProgressionSettingsManage,
                        ]),
                    ),
                ],
            ),
            user_menu("Warn", perm(&[Permission::WarnsIssue])),
        ],
        grants: &[
            ("view", Permission::WarnsView),
            ("issue", Permission::WarnsIssue),
        ],
        nav_group: "community",
    },
    ModuleDef {
        key: "progression",
        guild: true,
        alliance: AllianceRule::Unsupported,
        feature: FeatureRule::None,
        view: Some(Permission::ProgressionView),
        api: &[
            api(
                "/api/progression/settings",
                FeatureRule::Required("progression"),
            ),
            api("/api/progression", FeatureRule::None),
        ],
        commands: &[
            group(
                "xp",
                &[sub("adjust", perm(&[Permission::ProgressionAdjust]))],
            ),
            slash("rank", perm(&[Permission::ProgressionView])),
            slash("leaderboard", perm(&[Permission::ProgressionView])),
        ],
        grants: &[
            ("deliver", Permission::ProgressionRewardsDeliver),
            ("buffs_view", Permission::BuffsView),
            ("buffs_assign", Permission::BuffsAssign),
            ("buffs_manage", Permission::BuffsManage),
            ("achievements_grant", Permission::AchievementsGrant),
            ("achievements_manage", Permission::AchievementsManage),
        ],
        nav_group: "overview",
    },
    ModuleDef {
        key: "battles",
        guild: true,
        alliance: AllianceRule::Aggregate,
        feature: FeatureRule::Required("battles"),
        view: Some(Permission::FightsView),
        api: &[
            api("/api/battles", FeatureRule::Required("battles")),
            api("/api/fights", FeatureRule::Required("battles")),
            api("/api/economy", FeatureRule::Required("battles")),
            api("/api/fight-analytics", FeatureRule::Required("battles")),
        ],
        // `scout` calls `POST /api/intel/scouts/from-battle/{id}`, which needs `intel.create`
        // and the intel module.
        commands: &[group(
            "battle",
            &[
                sub("list", perm(&[Permission::FightsView])),
                sub("view", perm(&[Permission::FightsView])),
                sub_in("scout", "intel", perm(&[Permission::IntelCreate])),
            ],
        )],
        grants: &[],
        nav_group: "operations",
    },
    ModuleDef {
        key: "intel",
        guild: true,
        alliance: AllianceRule::Unsupported,
        feature: FeatureRule::Required("intel"),
        view: Some(Permission::IntelView),
        api: &[
            api("/api/intel", FeatureRule::Required("intel")),
            api("/api/enemies", FeatureRule::Required("intel")),
            api("/api/fingerprints", FeatureRule::Required("intel")),
            api("/api/attention", FeatureRule::Required("intel")),
        ],
        commands: &[group(
            "intel",
            &[
                sub("report", perm(&[Permission::IntelReportView])),
                sub("player", perm(&[Permission::IntelReportView])),
            ],
        )],
        grants: &[],
        nav_group: "community",
    },
    ModuleDef {
        key: "tests",
        guild: true,
        alliance: AllianceRule::Unsupported,
        feature: FeatureRule::Required("tests"),
        view: Some(Permission::CombatTestsView),
        api: &[
            api("/api/combat/tests", FeatureRule::Required("tests")),
            api("/api/combat/runs", FeatureRule::Required("tests")),
        ],
        commands: &[],
        grants: &[],
        nav_group: "community",
    },
    ModuleDef {
        key: "siphoned",
        guild: true,
        alliance: AllianceRule::Unsupported,
        feature: FeatureRule::Required("siphoned"),
        view: Some(Permission::SiphonedView),
        api: &[api("/api/siphoned", FeatureRule::Required("siphoned"))],
        commands: &[],
        grants: &[],
        nav_group: "community",
    },
    ModuleDef {
        key: "giveaways",
        guild: true,
        alliance: AllianceRule::Unsupported,
        feature: FeatureRule::Required("giveaways"),
        view: Some(Permission::GiveawaysView),
        api: &[api("/api/giveaways", FeatureRule::Required("giveaways"))],
        commands: &[group(
            "giveaway",
            &[
                sub("create", perm(&[Permission::GiveawaysCreate])),
                sub("draw", perm(&[Permission::GiveawaysManage])),
                sub("cancel", perm(&[Permission::GiveawaysManage])),
                sub("list", perm(&[Permission::GiveawaysView])),
            ],
        )],
        grants: &[],
        nav_group: "community",
    },
    ModuleDef {
        key: "applications",
        guild: true,
        alliance: AllianceRule::Unsupported,
        feature: FeatureRule::Required("applications"),
        view: None,
        api: &[
            api("/api/applications", FeatureRule::Required("applications")),
            api("/api/tickets", FeatureRule::None),
            api("/api/trials", FeatureRule::None),
        ],
        commands: &[group(
            "admin",
            &[
                sub(
                    "applications panel",
                    perm(&[Permission::AdminSettingsManage]),
                ),
                // Opening and closing write `discord_applications_open` through
                // `PUT /api/admin/settings`, which requires `admin.settings.manage`.
                sub(
                    "applications open",
                    perm(&[Permission::AdminSettingsManage]),
                ),
                sub(
                    "applications close",
                    perm(&[Permission::AdminSettingsManage]),
                ),
            ],
        )],
        grants: &[("manage", Permission::ApplicationsManage)],
        nav_group: "community",
    },
    ModuleDef {
        key: "alliance",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: None,
        api: &[
            api("/api/alliances", FeatureRule::None),
            api("/api/alliance", FeatureRule::None),
        ],
        commands: &[],
        grants: &[],
        nav_group: "administration",
    },
    ModuleDef {
        key: "sync",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: None,
        api: &[api("/api/sync", FeatureRule::None)],
        commands: &[],
        grants: &[],
        nav_group: "administration",
    },
    ModuleDef {
        key: "members",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: None,
        api: &[api("/api/members", FeatureRule::None)],
        commands: &[],
        grants: &[],
        nav_group: "administration",
    },
    ModuleDef {
        key: "discord",
        guild: true,
        alliance: AllianceRule::Own,
        feature: FeatureRule::None,
        view: Some(Permission::AdminSettingsManage),
        api: &[api("/api/discord", FeatureRule::None)],
        commands: &[],
        grants: &[],
        nav_group: "administration",
    },
];

/// The module whose prefix matches `path` most specifically, with that prefix.
///
/// Matching is on whole path segments, so `/api/compsomething` belongs to no
/// module. Paths outside every prefix (`/api/bot/*`, `/api/openapi.json`, ...)
/// return `None`, which means "never gated".
#[must_use]
pub fn match_path(path: &str) -> Option<(&'static ModuleDef, &'static ApiPrefix)> {
    let path = path.trim_end_matches('/');
    MODULES
        .iter()
        .flat_map(|module| module.api.iter().map(move |prefix| (module, prefix)))
        .filter(|(_, prefix)| segment_prefix(prefix.path, path))
        .max_by_key(|(_, prefix)| prefix.path.len())
}

/// The module that owns `path`, if any.
#[must_use]
pub fn module_for_path(path: &str) -> Option<&'static ModuleDef> {
    match_path(path).map(|(module, _)| module)
}

/// The feature key `path` requires, following the most specific prefix.
///
/// Must return the same keys as the legacy `tenant::FEATURE_GATES` table.
#[must_use]
#[cfg_attr(
    not(test),
    allow(
        dead_code,
        reason = "read by the catalogue equivalence check; the legacy table still gates until SA-3"
    )
)]
pub fn feature_for_path(path: &str) -> Option<&'static str> {
    match_path(path).and_then(|(_, prefix)| prefix.feature.key())
}

/// Looks a module up by key.
#[must_use]
#[cfg_attr(
    not(test),
    allow(dead_code, reason = "read by the catalogue tests and the SA-3 clients")
)]
pub fn module(key: &str) -> Option<&'static ModuleDef> {
    MODULES.iter().find(|module| module.key == key)
}

/// A stable text fingerprint of the whole catalogue. It changes whenever any
/// cell changes, so it feeds the capabilities version.
#[must_use]
pub fn fingerprint() -> &'static str {
    static FINGERPRINT: OnceLock<String> = OnceLock::new();
    FINGERPRINT.get_or_init(|| format!("{MODULES:?}"))
}

fn segment_prefix(prefix: &str, path: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tenant::FEATURE_GATES;
    use std::collections::HashSet;

    fn features(keys: &[&str]) -> HashSet<String> {
        keys.iter().map(|key| (*key).to_owned()).collect()
    }

    /// The catalogue answers every old `(prefix, feature)` pair the same way,
    /// so the legacy table can be deleted later without changing any gate.
    #[test]
    fn feature_for_path_matches_the_legacy_gate_table() {
        for (prefix, feature) in FEATURE_GATES {
            assert_eq!(
                feature_for_path(prefix),
                Some(*feature),
                "catalogue disagrees with FEATURE_GATES for {prefix}"
            );
        }
    }

    /// And the catalogue gates nothing the legacy table does not: no new
    /// feature requirement appears by accident.
    #[test]
    fn catalogue_adds_no_feature_gate_the_legacy_table_lacks() {
        for module in MODULES {
            for prefix in module.api {
                if let Some(feature) = prefix.feature.key() {
                    assert!(
                        FEATURE_GATES
                            .iter()
                            .any(|(path, key)| *path == prefix.path && *key == feature),
                        "{} gates {} with {feature}, which FEATURE_GATES does not",
                        module.key,
                        prefix.path
                    );
                }
            }
        }
    }

    #[test]
    fn prefixes_match_whole_segments_and_the_narrowest_wins() {
        assert_eq!(feature_for_path("/api/compsomething"), None);
        assert_eq!(feature_for_path("/api/bankruptcy"), None);
        assert_eq!(feature_for_path("/api/splits/42/complete"), Some("splits"));
        assert_eq!(
            feature_for_path("/api/splits/islands/7/tabs"),
            Some("splits.paid")
        );
        assert_eq!(
            feature_for_path("/api/progression/leaderboard"),
            None,
            "the leaderboard stays ungated, only progression settings are"
        );
    }

    #[test]
    fn unknown_prefixes_and_bot_routes_are_never_gated() {
        for path in [
            "/api/bot/outbox/claim",
            "/api/openapi.json",
            "/api/some/future/route",
        ] {
            assert!(module_for_path(path).is_none(), "{path} must stay open");
            assert_eq!(feature_for_path(path), None);
        }
    }

    #[test]
    fn alliance_matrix_has_no_progression_and_bank_needs_no_feature() {
        let progression = module("progression").expect("progression module");
        assert!(!progression.supports_kind("alliance"));
        assert!(progression.supports_kind("guild"));

        let bank = module("bank").expect("bank module");
        assert!(bank.supports_kind("alliance"));
        assert!(bank.feature.satisfied("alliance", &features(&[])));
        assert!(!bank.feature.satisfied("guild", &features(&[])));
        assert!(bank.feature.satisfied("guild", &features(&["bank"])));
    }

    #[test]
    fn guild_only_modules_are_refused_for_alliances() {
        for key in ["warns", "intel", "giveaways", "applications"] {
            let module = module(key).expect("module exists");
            assert!(!module.supports_kind("alliance"), "{key} is guild-only");
        }
    }

    #[test]
    fn the_sync_members_discord_and_alliance_modules_exist_for_both_kinds() {
        for key in ["sync", "members", "discord"] {
            let module = module(key).expect("module exists");
            assert!(module.supports_kind("guild"));
            assert!(module.supports_kind("alliance"));
        }
        let alliance = module("alliance").expect("alliance module");
        assert!(alliance.supports_kind("alliance"));
        assert!(alliance.supports_kind("guild"));
    }

    #[test]
    fn module_and_command_names_are_unique() {
        let mut keys = HashSet::new();
        let mut commands = HashSet::new();
        for module in MODULES {
            assert!(keys.insert(module.key), "duplicate module {}", module.key);
            for command in module.commands {
                assert!(
                    commands.insert((command.kind, command.name)),
                    "duplicate command {}",
                    command.name
                );
                let mut subs = HashSet::new();
                for sub in command.subcommands {
                    assert!(
                        subs.insert(sub.name),
                        "duplicate subcommand {} {}",
                        command.name,
                        sub.name
                    );
                }
            }
        }
    }

    fn is_slash_name(name: &str) -> bool {
        (1..=32).contains(&name.len())
            && name
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    }

    /// Discord refuses a registration that breaks these limits, which would drop every
    /// command of the guild, so the catalogue checks them up front.
    #[test]
    fn commands_fit_discord_naming_and_count_limits() {
        let all: Vec<&CommandDef> = MODULES.iter().flat_map(|m| m.commands).collect();
        let count = |kind| all.iter().filter(|c| c.kind == kind).count();
        assert!(count(CommandKind::Slash) <= 100);
        assert!(count(CommandKind::UserMenu) <= 5);
        assert!(count(CommandKind::MessageMenu) <= 5);
        for command in &all {
            match command.kind {
                CommandKind::Slash => assert!(is_slash_name(command.name), "{}", command.name),
                CommandKind::UserMenu | CommandKind::MessageMenu => {
                    assert!((1..=32).contains(&command.name.len()), "{}", command.name);
                    assert!(command.subcommands.is_empty(), "{}", command.name);
                }
            }
            if !command.subcommands.is_empty() {
                assert_eq!(
                    command.access,
                    Access::Member,
                    "{} is a container",
                    command.name
                );
            }
            let mut top_level = HashSet::new();
            let mut per_group: std::collections::HashMap<&str, usize> =
                std::collections::HashMap::new();
            for sub in command.subcommands {
                let parts: Vec<&str> = sub.name.split(' ').collect();
                assert!(
                    parts.len() <= 2 && parts.iter().all(|p| is_slash_name(p)),
                    "{} {}",
                    command.name,
                    sub.name
                );
                top_level.insert(parts[0]);
                if parts.len() == 2 {
                    *per_group.entry(parts[0]).or_default() += 1;
                }
            }
            assert!(
                top_level.len() <= 25,
                "{} has too many subcommands",
                command.name
            );
            assert!(per_group.values().all(|n| *n <= 25), "{}", command.name);
        }
    }

    #[test]
    fn subcommand_module_overrides_name_catalogue_modules() {
        for module in MODULES {
            for command in module.commands {
                for sub in command.subcommands {
                    if let Some(key) = sub.module {
                        assert!(
                            super::module(key).is_some(),
                            "{} {} names unknown module {key}",
                            command.name,
                            sub.name
                        );
                    }
                }
            }
        }
    }

    fn find_command(name: &str) -> (&'static ModuleDef, &'static CommandDef) {
        MODULES
            .iter()
            .flat_map(|m| m.commands.iter().map(move |c| (m, c)))
            .find(|(_, c)| c.name == name)
            .unwrap_or_else(|| panic!("command {name} is in the catalogue"))
    }

    fn find_sub(command: &str, name: &str) -> &'static SubcommandDef {
        find_command(command)
            .1
            .subcommands
            .iter()
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("/{command} {name} is in the catalogue"))
    }

    /// The bot never registered `event-start` / `event-stop`; they are `/event start|stop`.
    #[test]
    fn event_start_and_stop_are_owner_or_manage_subcommands() {
        let all: Vec<&str> = MODULES
            .iter()
            .flat_map(|m| m.commands)
            .map(|c| c.name)
            .collect();
        assert!(!all.contains(&"event-start") && !all.contains(&"event-stop"));
        for name in ["start", "stop", "cancel", "edit"] {
            let sub = find_sub("event", name);
            assert_eq!(sub.access.rule(), "owner_or");
            assert_eq!(sub.access.any_of(), &[Permission::EventsManage]);
        }
        assert_eq!(
            find_sub("event", "create").access,
            Access::AnyOf(&[Permission::EventsCreate])
        );
        assert_eq!(find_sub("event", "list").access, Access::Member);
    }

    /// The `/warn` rules are the warn router's `require` calls.
    #[test]
    fn warn_rules_match_the_warn_router() {
        let (module, _) = find_command("warn");
        assert_eq!(module.key, "warns");
        assert_eq!(
            find_sub("warn", "issue").access.any_of(),
            &[Permission::WarnsIssue]
        );
        assert_eq!(
            find_sub("warn", "revoke").access.any_of(),
            &[Permission::WarnsIssue]
        );
        assert_eq!(
            find_sub("warn", "list").access.any_of(),
            &[Permission::WarnsView]
        );
        assert_eq!(
            find_sub("warn", "ack").access.any_of(),
            &[
                Permission::WarnsIssue,
                Permission::ProgressionSettingsManage
            ]
        );
    }

    #[test]
    fn subcommands_of_other_modules_follow_that_module() {
        assert_eq!(find_sub("me", "rank").module, Some("progression"));
        assert_eq!(find_sub("me", "balance").module, Some("bank"));
        assert_eq!(find_sub("battle", "scout").module, Some("intel"));
    }

    #[test]
    fn owner_or_offers_the_command_to_plausible_authors_only() {
        let rule = find_sub("event", "cancel").access;
        assert!(rule.offered(|p| p == Permission::EventsManage));
        assert!(rule.offered(|p| p == Permission::EventsCreate));
        assert!(!rule.offered(|_| false));
        assert!(Access::Member.offered(|_| false));
        assert!(!Access::AnyOf(&[Permission::WarnsIssue]).offered(|_| false));
    }

    fn keys(permissions: &[Permission]) -> Vec<&'static str> {
        permissions.iter().map(|p| p.as_str()).collect()
    }

    /// The catalogue's Discord commands as JSON: the bot's tests compare their command
    /// definitions against `apps/contracts/bot-commands.json`.
    fn command_snapshot() -> String {
        let commands: Vec<serde_json::Value> = MODULES
            .iter()
            .flat_map(|m| m.commands.iter().map(move |c| (m, c)))
            .map(|(module, command)| {
                serde_json::json!({
                    "name": command.name,
                    "module": module.key,
                    "kind": command.kind.as_str(),
                    "rule": command.access.rule(),
                    "required_permissions": keys(command.access.any_of()),
                    "owner_permissions": keys(command.access.owner_hint()),
                    "subcommands": command.subcommands.iter().map(|sub| serde_json::json!({
                        "name": sub.name,
                        "module": sub.module.unwrap_or(module.key),
                        "rule": sub.access.rule(),
                        "required_permissions": keys(sub.access.any_of()),
                        "owner_permissions": keys(sub.access.owner_hint()),
                    })).collect::<Vec<_>>(),
                })
            })
            .collect();
        let mut text = serde_json::to_string_pretty(&serde_json::json!({ "commands": commands }))
            .expect("catalogue serialises");
        text.push('\n');
        text
    }

    #[test]
    fn bot_command_snapshot_is_current() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../contracts/bot-commands.json");
        let rendered = command_snapshot();
        if std::env::var("UPDATE_CONTRACTS").is_ok_and(|v| v == "1") {
            std::fs::write(&path, &rendered).expect("write apps/contracts/bot-commands.json");
            return;
        }
        let committed = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(
            committed == rendered,
            "apps/contracts/bot-commands.json is stale; run \
             `UPDATE_CONTRACTS=1 cargo test -p backend-identity bot_command_snapshot_is_current`"
        );
    }

    #[test]
    fn nav_keys_are_unique_and_every_module_has_a_group() {
        let mut keys = HashSet::new();
        for module in MODULES {
            assert!(keys.insert(module.key));
            assert!(!module.nav_group.is_empty());
        }
    }

    #[test]
    fn fingerprint_is_stable_within_a_build() {
        assert_eq!(fingerprint(), fingerprint());
    }
}
