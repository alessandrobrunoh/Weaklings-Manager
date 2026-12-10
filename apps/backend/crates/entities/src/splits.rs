//! Sea-ORM entities for the `splits` and `split_participants` tables.

pub mod split {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "splits")]
    pub struct Model {
        /// The unique primary key of the split.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// The user who created the split.
        pub created_by: i64,
        /// The lifecycle status of the split (`pending`, `awaiting_event`, or a terminal value).
        pub status: String,
        /// The estimated market value of the loot before deductions.
        pub estimated_market_value: Decimal,
        /// The percentage of the estimated market value retained as a split fee.
        pub fee: Decimal,
        /// Albion market tax (percent) taken from the loot value before the fee. Copied from the
        /// guild setting at creation; 0 on splits created before the tax existed.
        pub market_tax: Decimal,
        /// The repair costs deducted from the market value.
        pub repair_value: Decimal,
        /// The bags/consumables costs deducted from the market value.
        pub bags_value: Decimal,
        /// The net value distributed among participants, set only once finalized.
        pub net_value: Option<Decimal>,
        /// An optional free-text note (e.g. boss/item name).
        pub note: Option<String>,
        /// Event this split belongs to, when the loot came from a tracked event.
        pub event_id: Option<i64>,
        /// Island tab where the loot sits. `None` on historical splits created before locations.
        pub island_tab_id: Option<i64>,
        /// The timestamp when the split was created.
        pub created_at: DateTimeWithTimeZone,
        /// The timestamp when the split was finalized, if it has been.
        pub finalized_at: Option<DateTimeWithTimeZone>,
        /// Last application change, used as the incremental sync watermark.
        pub updated_at: DateTimeWithTimeZone,
        /// When this split was archived. `None` means it is listed as active.
        pub archived_at: Option<DateTimeWithTimeZone>,
        /// True when this row is a published alliance snapshot and must not be mutated.
        pub origin_read_only: bool,
        /// True when the last event-driven roster sync failed; cleared by the next successful sync.
        pub needs_resync: bool,
        /// True when an officer edited the participants by hand; event sync then leaves the roster alone.
        pub roster_locked: bool,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Participants,
        Bags,
        Creator,
        Event,
        IslandTab,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Participants => Entity::has_many(super::split_participant::Entity).into(),
                Self::Bags => Entity::has_many(super::split_bag::Entity).into(),
                Self::Creator => Entity::belongs_to(crate::users::Entity)
                    .from(Column::CreatedBy)
                    .to(crate::users::Column::Id)
                    .into(),
                Self::Event => Entity::belongs_to(crate::events::event::Entity)
                    .from(Column::EventId)
                    .to(crate::events::event::Column::Id)
                    .into(),
                Self::IslandTab => Entity::belongs_to(super::split_island_tab::Entity)
                    .from(Column::IslandTabId)
                    .to(super::split_island_tab::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::split_participant::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Participants.def()
        }
    }

    impl Related<super::split_bag::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Bags.def()
        }
    }

    impl Related<crate::events::event::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Event.def()
        }
    }

    impl Related<super::split_island_tab::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::IslandTab.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod split_participant {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "split_participants")]
    pub struct Model {
        /// The unique primary key of the split participant row.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// The split this participant belongs to.
        pub split_id: i64,
        /// The user participating in the split.
        pub user_id: i64,
        /// The normalized weight of this participant relative to other participants in the split.
        pub weight: Decimal,
        /// The timestamp when the participant was added.
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Split,
        User,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Split => Entity::belongs_to(super::split::Entity)
                    .from(Column::SplitId)
                    .to(super::split::Column::Id)
                    .into(),
                Self::User => Entity::belongs_to(crate::users::Entity)
                    .from(Column::UserId)
                    .to(crate::users::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::split::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Split.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod split_bag {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    /// One bag/consumable amount entered on a split.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "split_bags")]
    pub struct Model {
        /// Primary key.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Split this bag belongs to.
        pub split_id: i64,
        /// Silver amount of this bag.
        pub amount: Decimal,
        /// When the bag was added.
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Split,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Split => Entity::belongs_to(super::split::Entity)
                    .from(Column::SplitId)
                    .to(super::split::Column::Id)
                    .into(),
            }
        }
    }

    impl Related<super::split::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Split.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod split_discord_sync {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "split_discord_sync")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub split_id: i64,
        pub thread_id: Option<String>,
        pub summary_message_id: Option<String>,
        pub last_audit_id: i64,
        pub last_transaction_id: i64,
        pub created_at: DateTimeWithTimeZone,
        pub updated_at: DateTimeWithTimeZone,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod split_photo {
    use sea_orm::entity::prelude::*;

    /// An image posted in a split's Discord forum post. Only Discord references are stored.
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "split_photos")]
    pub struct Model {
        /// Primary key.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// The split whose forum post holds the photo.
        pub split_id: i64,
        /// The forum post (thread) id.
        pub thread_id: String,
        /// The message that carries the attachment.
        pub message_id: String,
        /// Discord attachment id; unique.
        pub attachment_id: String,
        /// Discord id of the member who posted it.
        pub author_discord_id: Option<String>,
        /// Original file name.
        pub filename: String,
        /// MIME type reported by Discord.
        pub content_type: Option<String>,
        /// Pixel width, when Discord reports it.
        pub width: Option<i32>,
        /// Pixel height, when Discord reports it.
        pub height: Option<i32>,
        /// Size in bytes.
        pub size: Option<i64>,
        /// Last signed CDN URL.
        pub url: String,
        /// When `url` stops working (the `ex` parameter of the signed URL).
        pub url_expires_at: Option<DateTimeWithTimeZone>,
        /// When the message was posted.
        pub posted_at: DateTimeWithTimeZone,
        /// When the row was recorded.
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod split_island {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    /// A loot-storage location: a guild island in a royal city, or a hideout.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "split_islands")]
    pub struct Model {
        /// Primary key.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Display name of the island or hideout.
        pub name: String,
        /// Albion city key (`lymhurst`, `bridgewatch`, …). Empty for a hideout.
        pub city: String,
        /// `city` (an island in a royal city) or `hideout`; picks the guild fee of its splits.
        pub kind: String,
        /// Zone of a hideout (free text). `None` for city islands.
        pub zone: Option<String>,
        /// When the island was added to the catalog.
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Tabs,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Tabs => Entity::has_many(super::split_island_tab::Entity).into(),
            }
        }
    }

    impl Related<super::split_island_tab::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Tabs.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod split_island_tab {
    use sea_orm::entity::prelude::*;
    use serde::{Deserialize, Serialize};

    /// A named chest tab on a guild island.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
    #[sea_orm(table_name = "split_island_tabs")]
    pub struct Model {
        /// Primary key; this is the `island_tab_id` stored on a split.
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Parent island.
        pub island_id: i64,
        /// Free-text tab name.
        pub name: String,
        /// Display order within the island.
        pub sort_order: i32,
        /// When the tab was added.
        pub created_at: DateTimeWithTimeZone,
        /// True while loot sits in the tab. Set when a split is stored here, cleared when its last
        /// open split closes, and flipped by hand by holders of `splits.tabs.manage`.
        pub occupied: bool,
        /// When `occupied` last changed.
        pub status_changed_at: Option<DateTimeWithTimeZone>,
        /// Who last flipped `occupied` by hand; `None` when the change came from a split.
        pub status_changed_by: Option<i64>,
    }

    #[derive(Copy, Clone, Debug, EnumIter)]
    pub enum Relation {
        Island,
        Splits,
    }

    impl RelationTrait for Relation {
        fn def(&self) -> RelationDef {
            match self {
                Self::Island => Entity::belongs_to(super::split_island::Entity)
                    .from(Column::IslandId)
                    .to(super::split_island::Column::Id)
                    .into(),
                Self::Splits => Entity::has_many(super::split::Entity).into(),
            }
        }
    }

    impl Related<super::split_island::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Island.def()
        }
    }

    impl Related<super::split::Entity> for Entity {
        fn to() -> RelationDef {
            Relation::Splits.def()
        }
    }

    impl ActiveModelBehavior for ActiveModel {}
}
