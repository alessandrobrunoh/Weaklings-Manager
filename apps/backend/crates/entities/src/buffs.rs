//! Sea-ORM entities for buffs and debuffs on members.

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

/// A catalog entry: one effect on one target.
pub mod buff_definition {
    use super::{
        ActiveModelBehavior, DateTimeWithTimeZone, Decimal, DeriveEntityModel, DerivePrimaryKey,
        DeriveRelation, Deserialize, EnumIter, PrimaryKeyTrait, Serialize,
    };

    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize)]
    #[sea_orm(table_name = "buff_definitions")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Stable key for definitions the system relies on (`callers_cut`, ...).
        pub key: Option<String>,
        /// Display name.
        pub name: String,
        /// Optional explanation shown to members.
        pub description: Option<String>,
        /// Icon name for the UI.
        pub icon: Option<String>,
        /// `buff` or `debuff`.
        pub kind: String,
        /// `split_weight`, `xp_multiplier`, `regear_credits` or `regear_coverage`.
        pub target: String,
        /// Default percent applied to the target; negative for debuffs.
        pub value_percent: Decimal,
        /// Largest magnitude an officer may assign; `None` means the default only.
        pub max_percent: Option<Decimal>,
        /// `stack` (values add up), `max` (strongest wins) or `unique` (one at a time).
        pub stacking: String,
        /// Default duration of an assignment; `None` means permanent until revoked.
        pub default_duration_days: Option<i32>,
        /// Whether officers with `buffs.assign` may hand it out.
        pub officer_assignable: bool,
        /// Retired definitions keep their history but cannot be assigned.
        pub archived_at: Option<DateTimeWithTimeZone>,
        pub created_at: DateTimeWithTimeZone,
        pub updated_at: DateTimeWithTimeZone,
        pub updated_by_user_id: Option<i64>,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// One member holding one buff.
pub mod buff_assignment {
    use super::{
        ActiveModelBehavior, DateTimeWithTimeZone, Decimal, DeriveEntityModel, DerivePrimaryKey,
        DeriveRelation, Deserialize, EnumIter, PrimaryKeyTrait, Serialize,
    };

    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize)]
    #[sea_orm(table_name = "buff_assignments")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub user_id: i64,
        pub definition_id: i64,
        /// Percent actually applied, within the definition's limit.
        pub value_percent: Decimal,
        pub starts_at: DateTimeWithTimeZone,
        /// `None` means until revoked.
        pub expires_at: Option<DateTimeWithTimeZone>,
        /// `manual`, `guild_rank`, `pass_reward`, `warn`, `rule` or `legacy`.
        pub source: String,
        /// What produced it: a warn id, a reward id, a season id.
        pub source_ref: Option<String>,
        /// Why it was given; required.
        pub reason: String,
        pub assigned_by_user_id: Option<i64>,
        pub created_at: DateTimeWithTimeZone,
        pub revoked_at: Option<DateTimeWithTimeZone>,
        pub revoked_by_user_id: Option<i64>,
        pub revoke_reason: Option<String>,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// The split-weight buffs a participant had when the split was paid.
pub mod split_participant_buff {
    use super::{
        ActiveModelBehavior, DateTimeWithTimeZone, Decimal, DeriveEntityModel, DerivePrimaryKey,
        DeriveRelation, Deserialize, EnumIter, PrimaryKeyTrait, Serialize,
    };

    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel, Serialize, Deserialize)]
    #[sea_orm(table_name = "split_participant_buffs")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub split_id: i64,
        pub user_id: i64,
        /// Assignment the buff came from; `None` for rules such as Caller's Cut.
        pub assignment_id: Option<i64>,
        pub buff_name: String,
        pub percent: Decimal,
        /// Same values as `buff_assignments.source`.
        pub source: String,
        pub created_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}
