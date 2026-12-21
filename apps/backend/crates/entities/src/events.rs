//! Sea-ORM entities for the events module tables.
//!
//! Event tables, including persisted participants and extra roster roles.

pub mod event {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "events")]
    pub struct Model {
        /// The unique primary key of the event.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// The title of the event.
        pub title: String,
        /// A description of the event.
        pub description: Option<String>,
        /// Whether this event is a priority call-to-arms announcement.
        pub call_to_arms: bool,
        /// Whether this event enables automatic and manual regear processing.
        pub regear: bool,
        /// Event discriminant: [`KIND_FLASH`] (binary participation, no comp) or
        /// [`KIND_ORGANIZED`] (full comp/roster machinery). Never inferred from
        /// a NULL `comp_id` — the column is the single source of truth.
        pub event_kind: String,
        /// The composition associated with the event. `None` only for flash masses.
        pub comp_id: Option<i64>,
        /// Optional signup threshold that advances to the next comp expansion without blocking signups.
        pub player_cap: Option<i64>,
        /// The user who created the event.
        pub created_by: i64,
        /// Compatibility alias for `start_time_utc` (UTC).
        pub event_date_utc: DateTimeWithTimeZone,
        /// The time at which the mass is announced (UTC).
        pub mass_time_utc: Option<DateTimeWithTimeZone>,
        /// The time at which the event starts automatically (UTC).
        pub start_time_utc: Option<DateTimeWithTimeZone>,
        /// The timestamp when the event was created.
        pub created_at: DateTimeWithTimeZone,
        /// The timestamp when the event was last updated.
        pub updated_at: DateTimeWithTimeZone,
        /// The session status of the event.
        pub status: String,
        /// The timestamp when the event session started.
        pub started_at: Option<DateTimeWithTimeZone>,
        /// The timestamp when the event session stopped.
        pub stopped_at: Option<DateTimeWithTimeZone>,
        /// The deadline for automatic session stop.
        pub auto_stop_deadline: Option<DateTimeWithTimeZone>,
        /// The status of the link process.
        pub link_status: String,
        /// The number of link attempts made.
        pub link_attempts: i64,
        /// The last error encountered during linking.
        pub link_last_error: Option<String>,
        /// The timestamp when battle linking completed.
        pub link_battles_completed_at: Option<DateTimeWithTimeZone>,
        /// Attendance step of completion XP: `None` when the stop wrote no completion XP,
        /// `awaiting` until battle linking ends, `resolved` once attendance was applied.
        pub attendance_xp_status: Option<String>,
        /// Member who called the event; Caller's Cut on the linked split follows it. Defaults to
        /// the creator.
        pub caller_user_id: Option<i64>,
        /// Discord voice channel created for the live event, if any.
        pub discord_voice_channel_id: Option<String>,
        /// Monotonically increasing revision of persisted roster assignments.
        pub roster_version: i64,
        /// When this event was archived. `None` means it is listed as active.
        pub archived_at: Option<DateTimeWithTimeZone>,
        /// When true, Discord announcements also post on the alliance events channel.
        pub ping_alliance: bool,
        /// Alliance Discord announcement message id, when this event pinged alliance Discord.
        pub alliance_discord_message_id: Option<String>,
        /// Whether creating this event should request a VOD forum post.
        pub vod_forum_post_enabled: bool,
        /// Durable VOD post delivery state: `not_requested`, pending, attempted, or created.
        pub vod_forum_post_status: String,
        /// Discord forum thread created for this event, when recorded.
        pub vod_forum_thread_id: Option<String>,
        /// Discord publication: `calendar`, `message`, or `forum`.
        pub discord_delivery: String,
        /// Origin tenant for a cross-tenant event copy, when applicable.
        pub source_tenant_id: Option<String>,
        /// Origin event ID for a cross-tenant event copy, when applicable.
        pub source_event_id: Option<i64>,
        /// When the mass notice was emitted for the current schedule (DO-3a, R22). Cleared
        /// by a time change into the future so a postponed event is announced again.
        pub mass_notified_at: Option<DateTimeWithTimeZone>,
        /// When the one-hour reminder was emitted or made moot for the current schedule (R22).
        pub reminder_notified_at: Option<DateTimeWithTimeZone>,
        /// Who the event is for: [`AUDIENCE_GUILD`] or [`AUDIENCE_COMMUNITY`]. Decided once at
        /// creation; it picks the announcement channel and voice category.
        pub audience: String,
        /// Minimum sets each member brings, such as `1` or `1+2` (on you, then spares).
        /// Organized events only; `None` says nothing about sets.
        pub min_sets: Option<String>,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Comp,
        Creator,
        Participations,
        EventBattles,
        DiscordRoles,
        RosterRoles,
        RosterAssignments,
    }

    /// Flash masses: binary participation, no comp, no builds.
    pub const KIND_FLASH: &str = "flash";
    /// Organized events: full comp/roster/split machinery.
    pub const KIND_ORGANIZED: &str = "organized";
    /// Guild audience: the default, announced on the guild events channel.
    pub const AUDIENCE_GUILD: &str = "guild";
    /// Community audience: the event pings the configured Community role.
    pub const AUDIENCE_COMMUNITY: &str = "community";

    impl Model {
        /// True when this event is a flash mass.
        pub fn is_flash(&self) -> bool {
            self.event_kind == KIND_FLASH
        }

        /// The event's comp id, or a conflict error explaining that flash
        /// masses have no comp. Single guard every comp-dependent path uses.
        pub fn organized_comp_id(&self) -> Result<i64, backend_core::errors::AppError> {
            self.comp_id.ok_or_else(|| {
                backend_core::errors::AppError::Conflict(format!(
                    "Event {} is a flash mass: it has no comp roster",
                    self.id
                ))
            })
        }
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Comp => Entity::belongs_to(crate::comps::comp::Entity)
                    .from(Column::CompId)
                    .to(crate::comps::comp::Column::Id)
                    .into(),
                Self::Creator => Entity::belongs_to(crate::users::Entity)
                    .from(Column::CreatedBy)
                    .to(crate::users::Column::Id)
                    .into(),
                Self::Participations => Entity::has_many(super::event_participation::Entity).into(),
                Self::EventBattles => Entity::has_many(super::event_battle::Entity).into(),
                Self::DiscordRoles => Entity::has_many(super::event_discord_role::Entity).into(),
                Self::RosterRoles => Entity::has_many(super::event_roster_role::Entity).into(),
                Self::RosterAssignments => {
                    Entity::has_many(super::event_roster_assignment::Entity).into()
                }
            }
        }
    }

    impl Related<crate::comps::comp::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Comp.def()
        }
    }

    impl Related<crate::users::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Creator.def()
        }
    }

    impl Related<super::event_participation::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Participations.def()
        }
    }

    impl Related<super::event_battle::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::EventBattles.def()
        }
    }

    impl Related<super::event_discord_role::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::DiscordRoles.def()
        }
    }

    impl Related<super::event_roster_role::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::RosterRoles.def()
        }
    }

    impl Related<super::event_roster_assignment::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::RosterAssignments.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod event_roster_assignment {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "event_roster_assignments")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub event_id: i64,
        #[sea_orm(primary_key, auto_increment = false)]
        pub user_id: i64,
        pub seat_key: String,
        pub assigned_by: i64,
        pub assigned_at: DateTimeWithTimeZone,
        pub updated_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Event,
        User,
        Assigner,
    }
    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Event => Entity::belongs_to(super::event::Entity)
                    .from(Column::EventId)
                    .to(super::event::Column::Id)
                    .into(),
                Self::User => Entity::belongs_to(crate::users::Entity)
                    .from(Column::UserId)
                    .to(crate::users::Column::Id)
                    .into(),
                Self::Assigner => Entity::belongs_to(crate::users::Entity)
                    .from(Column::AssignedBy)
                    .to(crate::users::Column::Id)
                    .into(),
            }
        }
    }
    impl Related<super::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod event_discord_role {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "event_discord_roles")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub event_id: i64,
        #[sea_orm(primary_key, auto_increment = false)]
        pub discord_role_id: String,
        pub sort_order: i32,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Event,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Event => Entity::belongs_to(super::event::Entity)
                    .from(Column::EventId)
                    .to(super::event::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod event_roster_role {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "event_roster_roles")]
    pub struct Model {
        /// The unique persisted role ID.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Event that owns this extra role.
        pub event_id: i64,
        /// Existing build exposed as this extra roster role.
        pub build_id: i64,
        /// Party whose seats this role extends. Always set by the application; the column is
        /// nullable only because SQLite cannot add a `NOT NULL` column to a populated table.
        /// A `NULL` is read as the event's first party.
        pub party_id: Option<i64>,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Event,
        Build,
        Party,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Event => Entity::belongs_to(super::event::Entity)
                    .from(Column::EventId)
                    .to(super::event::Column::Id)
                    .into(),
                Self::Build => Entity::belongs_to(crate::comps::build::Entity)
                    .from(Column::BuildId)
                    .to(crate::comps::build::Column::Id)
                    .into(),
                Self::Party => Entity::belongs_to(super::event_party::Entity)
                    .from(Column::PartyId)
                    .to(super::event_party::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }

    impl Related<crate::comps::build::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Build.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

/// One party of an organized event: its own comp and an optional label.
pub mod event_party {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "event_parties")]
    pub struct Model {
        /// The unique persisted party ID; seat keys embed it.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Event that owns the party.
        pub event_id: i64,
        /// 1-based, contiguous order of the party inside its event.
        pub position: i32,
        /// Optional label ("Clap", "Brawl").
        pub name: Option<String>,
        /// The comp the party is built from.
        pub comp_id: i64,
        /// When the party was created.
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Event,
        Comp,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Event => Entity::belongs_to(super::event::Entity)
                    .from(Column::EventId)
                    .to(super::event::Column::Id)
                    .into(),
                Self::Comp => Entity::belongs_to(crate::comps::comp::Entity)
                    .from(Column::CompId)
                    .to(crate::comps::comp::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }

    impl Related<crate::comps::comp::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Comp.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod event_participation {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "event_participations")]
    pub struct Model {
        /// The unique primary key of the participation entry.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// The event ID.
        pub event_id: i64,
        /// The user participating in the event.
        pub user_id: i64,
        /// The primary build chosen by the participant, or `None` for the virtual `Fill` role.
        pub primary_build_id: Option<i64>,
        /// The optional secondary build chosen by the participant.
        pub secondary_build_id: Option<i64>,
        /// The optional third build choice. No foreign key: an id whose build is gone reads as
        /// no third choice.
        pub tertiary_build_id: Option<i64>,
        /// The timestamp when the participant signed up.
        pub created_at: DateTimeWithTimeZone,
        /// The timestamp when the participation was last updated.
        pub updated_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Event,
        User,
        PrimaryBuild,
        SecondaryBuild,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Event => Entity::belongs_to(super::event::Entity)
                    .from(Column::EventId)
                    .to(super::event::Column::Id)
                    .into(),
                Self::User => Entity::belongs_to(crate::users::Entity)
                    .from(Column::UserId)
                    .to(crate::users::Column::Id)
                    .into(),
                Self::PrimaryBuild => Entity::belongs_to(crate::comps::build::Entity)
                    .from(Column::PrimaryBuildId)
                    .to(crate::comps::build::Column::Id)
                    .into(),
                Self::SecondaryBuild => Entity::belongs_to(crate::comps::build::Entity)
                    .from(Column::SecondaryBuildId)
                    .to(crate::comps::build::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }

    impl Related<crate::users::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::User.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

/// Per-recipient, immutable completion snapshot and retryable XP outbox.
pub mod event_completion_xp {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "event_completion_xp")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub event_id: i64,
        pub user_id: i64,
        /// Stable progression source string (`event_create` or `event_complete`).
        pub source: String,
        /// Season chosen at completion time; null means no eligible season existed.
        pub season_id: Option<i64>,
        /// Rate captured at completion so edits cannot change a pending retry.
        pub base_amount: i64,
        pub idempotency_key: String,
        /// `pending`, `awarded`, `duplicate`, `skipped_rate`, or `no_season`.
        pub status: String,
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod fight {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Serialize, Deserialize)]
    #[sea_orm(table_name = "fights")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub event_id: Option<i64>,
        pub started_at: DateTimeWithTimeZone,
        pub ended_at: Option<DateTimeWithTimeZone>,
        pub grouping_method: String,
        pub grouping_confidence: f64,
        pub grouping_version: String,
        pub needs_review: bool,
        pub created_at: DateTimeWithTimeZone,
        pub updated_at: DateTimeWithTimeZone,
        /// Serialized `battles::outcome::BattleOutcome` vocabulary
        /// (`"victory"`/`"defeat"`/`"draw"`/`"unknown"`), persisted by
        /// `fight_analytics`'s recompute path. Defaults to `"unknown"` for
        /// every fight never computed via that path.
        pub outcome: String,
        /// The reason string `battles::outcome::combine_segments` produced
        /// for `outcome`. `None` when `outcome` has never been computed via
        /// `fight_analytics`.
        pub outcome_method: Option<String>,
        /// When `fight_analytics` last (re)computed this fight's
        /// outcome/stats. `None` means never.
        pub analytics_computed_at: Option<DateTimeWithTimeZone>,
        /// Whether this fight's analytics need a recompute. Starts `true`
        /// for every fight, flips to `false` on a successful recompute, and
        /// back to `true` on any evidence/grouping change that could
        /// invalidate the numbers.
        pub analytics_stale: bool,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Event,
        Segments,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Event => Entity::belongs_to(super::event::Entity)
                    .from(Column::EventId)
                    .to(super::event::Column::Id)
                    .into(),
                Self::Segments => Entity::has_many(super::fight_battle::Entity).into(),
            }
        }
    }

    impl Related<super::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }

    impl Related<super::fight_battle::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Segments.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod fight_battle {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "fight_battles")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub fight_id: i64,
        pub battle_id: i64,
        pub sequence_number: i32,
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Fight,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Fight => Entity::belongs_to(super::fight::Entity)
                    .from(Column::FightId)
                    .to(super::fight::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::fight::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Fight.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod event_battle {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "event_battles")]
    pub struct Model {
        /// The unique primary key of the event battle entry.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// The event ID.
        pub event_id: i64,
        /// The Albion Battle Builder battle ID.
        pub albionbb_battle_id: String,
        /// The timestamp when the battle started.
        pub battle_started_at: DateTimeWithTimeZone,
        /// The number of guild players in the battle.
        pub guild_players_count: i32,
        /// The total number of players in the battle.
        pub battle_total_players: Option<i32>,
        /// The timestamp when this battle was fetched.
        pub fetched_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Event,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Event => Entity::belongs_to(super::event::Entity)
                    .from(Column::EventId)
                    .to(super::event::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod fight_backfill_issue {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "fight_backfill_issues")]
    pub struct Model {
        /// The `event_battles` row this issue was raised for. There is no
        /// surrogate key: at most one issue is ever recorded per source row.
        #[sea_orm(primary_key, auto_increment = false)]
        pub event_battle_id: i64,
        /// The Albion Battle Builder battle ID the backfill could not use.
        pub albionbb_battle_id: String,
        /// Why the backfill skipped this row, e.g. an unparseable battle ID
        /// or a battle already assigned to another event.
        pub reason: String,
        /// The timestamp when the issue was recorded.
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        EventBattle,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::EventBattle => Entity::belongs_to(super::event_battle::Entity)
                    .from(Column::EventBattleId)
                    .to(super::event_battle::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::event_battle::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::EventBattle.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}
