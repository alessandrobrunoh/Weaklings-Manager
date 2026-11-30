//! Sea-ORM entities for profile achievements.

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

/// A catalog entry.
pub mod achievement_definition {
    use super::{
        ActiveModelBehavior, DateTimeWithTimeZone, DeriveEntityModel, DerivePrimaryKey,
        DeriveRelation, Deserialize, EnumIter, PrimaryKeyTrait, Serialize,
    };

    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize)]
    #[sea_orm(table_name = "achievement_definitions")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Stable key, unique.
        pub key: String,
        pub name: String,
        pub description: Option<String>,
        pub icon: Option<String>,
        pub category: String,
        /// Tier within a family (`Slayer II` is tier 2).
        pub tier: Option<i32>,
        /// `seasonal` or `permanent`.
        pub scope: String,
        /// `auto` or `manual`.
        pub kind: String,
        /// Metric an automatic achievement watches.
        pub metric: Option<String>,
        /// Value of `metric` that unlocks it. For `season_final_rank` it is the worst rank that
        /// still qualifies.
        pub threshold: Option<i64>,
        /// XP granted on unlock, inside the season current at that moment.
        pub xp_reward: i32,
        /// Hidden until earned.
        pub hidden: bool,
        /// Manual only: can be granted more than once.
        pub repeatable: bool,
        /// Always announce on Discord, however common.
        pub announce: bool,
        pub archived_at: Option<DateTimeWithTimeZone>,
        /// Set after the first evaluation; unlocks of that first pass are retroactive (no XP).
        pub backfilled_at: Option<DateTimeWithTimeZone>,
        pub created_at: DateTimeWithTimeZone,
        pub updated_at: DateTimeWithTimeZone,
        pub updated_by_user_id: Option<i64>,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// One unlock of one achievement by one member.
pub mod user_achievement {
    use super::{
        ActiveModelBehavior, DateTimeWithTimeZone, DeriveEntityModel, DerivePrimaryKey,
        DeriveRelation, Deserialize, EnumIter, PrimaryKeyTrait, Serialize,
    };

    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize)]
    #[sea_orm(table_name = "user_achievements")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub user_id: i64,
        pub definition_id: i64,
        /// Season of a seasonal unlock.
        pub season_id: Option<i64>,
        pub earned_at: DateTimeWithTimeZone,
        /// `auto`, `manual` or `backfill` (retroactive, no XP).
        pub source: String,
        pub granted_by_user_id: Option<i64>,
        pub reason: Option<String>,
        /// Idempotency key shared with the XP ledger.
        pub grant_key: String,
        /// XP actually written to the ledger for this unlock.
        pub xp_awarded: i64,
        pub revoked_at: Option<DateTimeWithTimeZone>,
        pub revoked_by_user_id: Option<i64>,
        pub revoke_reason: Option<String>,
        /// A revoked automatic unlock that the evaluator must not grant again.
        pub blocked: bool,
        /// `none`, `pending` or `announced`.
        pub announce_state: String,
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}
