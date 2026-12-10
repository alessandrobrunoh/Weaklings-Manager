//! Sea-ORM entity for the `albion_links` table (Discord user <-> Albion player link).

pub mod albion_link {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq)]
    #[sea_orm(table_name = "albion_links")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        /// Discord user snowflake ID. Unique: one Discord account can hold at most one link.
        #[sea_orm(unique)]
        pub discord_id: String,
        /// Albion Online player ID. Unique: one Albion player can be claimed by at most one account.
        #[sea_orm(unique)]
        pub albion_player_id: String,
        /// Cached Albion player display name at link time, for display without extra API calls.
        pub albion_player_name: String,
        pub linked_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, DeriveRelation, EnumIter)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// Sea-ORM entity for `albion_member_stats`: the latest lifetime statistics Albion reports for
/// each guild member, refreshed once a day.
pub mod albion_member_stats {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq)]
    #[sea_orm(table_name = "albion_member_stats")]
    pub struct Model {
        /// Albion Online player id.
        #[sea_orm(primary_key, auto_increment = false)]
        pub albion_player_id: String,
        /// Character name when last fetched.
        pub name: String,
        pub kill_fame: i64,
        pub death_fame: i64,
        pub pve_total: i64,
        pub pve_royal: i64,
        pub pve_outlands: i64,
        pub pve_avalon: i64,
        pub pve_hellgate: i64,
        /// Corrupted Dungeons.
        pub pve_corrupted: i64,
        pub pve_mists: i64,
        pub gathering_total: i64,
        pub gathering_fiber: i64,
        pub gathering_hide: i64,
        pub gathering_ore: i64,
        pub gathering_rock: i64,
        pub gathering_wood: i64,
        pub crafting: i64,
        pub fishing: i64,
        pub farming: i64,
        pub crystal_league: i64,
        /// When Albion last updated these figures (`LifetimeStatistics.Timestamp`).
        pub stats_at: Option<DateTimeWithTimeZone>,
        /// When this app fetched them.
        pub fetched_at: DateTimeWithTimeZone,
    }

    #[derive(Copy, Clone, Debug, DeriveRelation, EnumIter)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}
