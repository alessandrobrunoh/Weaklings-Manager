//! `SeaORM` entities for the organigram (see `organigram` in the identity crate): the guild's logistics units and who staffs them.

pub mod unit {
    use sea_orm::entity::prelude::*;

    /// One logistics unit of the organigram (Hideout Logistics, Crafting Logistics, ...).
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq)]
    #[sea_orm(table_name = "logistics")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Unique name of the unit, as shown on the organigram.
        #[sea_orm(unique)]
        pub name: String,
        /// Optional note on what the unit takes care of.
        pub description: Option<String>,
        /// Display order, lowest first. Kept gapless by the service.
        pub position: i32,
        pub created_at: DateTimeWithTimeZone,
        /// Icon name from the page's curated list; `None` shows a generic one.
        pub icon: Option<String>,
    }

    #[derive(Copy, Clone, Debug, DeriveRelation, EnumIter)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

pub mod member {
    use sea_orm::entity::prelude::*;

    /// One member staffing one unit, with the role they hold there. A member can staff
    /// several units; never twice in the same unit.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq)]
    #[sea_orm(table_name = "logistics_members")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub logistics_id: i64,
        pub user_id: i64,
        /// The gestionale role the member holds in this unit. Cleared (not deleted) when the
        /// role is removed, so the assignment survives.
        pub role_id: Option<String>,
        /// Display order inside the unit, lowest first.
        pub position: i32,
        pub created_at: DateTimeWithTimeZone,
        /// Runs the unit: listed first and marked as the person to ask.
        pub is_lead: bool,
        /// What the member handles in the unit, up to 60 characters ("Silver withdrawals").
        pub duty: Option<String>,
    }

    #[derive(Copy, Clone, Debug, DeriveRelation, EnumIter)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}
