//! Stores each guild member's lifetime statistics from Albion's `/guilds/{id}/members`: `PvE`
//! fame per region, gathering per resource, crafting, fishing, farming and Crystal League.
//!
//! Albion only reports lifetime totals, so the table keeps the latest copy per character
//! (refreshed once a day by the member-stats worker), not a history.

use sea_orm_migration::prelude::*;

/// Creates `albion_member_stats`.
#[derive(DeriveMigrationName)]
pub struct Migration;

const FAME_COLUMNS: [AlbionMemberStats; 19] = [
    AlbionMemberStats::KillFame,
    AlbionMemberStats::DeathFame,
    AlbionMemberStats::PveTotal,
    AlbionMemberStats::PveRoyal,
    AlbionMemberStats::PveOutlands,
    AlbionMemberStats::PveAvalon,
    AlbionMemberStats::PveHellgate,
    AlbionMemberStats::PveCorrupted,
    AlbionMemberStats::PveMists,
    AlbionMemberStats::GatheringTotal,
    AlbionMemberStats::GatheringFiber,
    AlbionMemberStats::GatheringHide,
    AlbionMemberStats::GatheringOre,
    AlbionMemberStats::GatheringRock,
    AlbionMemberStats::GatheringWood,
    AlbionMemberStats::Crafting,
    AlbionMemberStats::Fishing,
    AlbionMemberStats::Farming,
    AlbionMemberStats::CrystalLeague,
];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let mut table = Table::create();
        table
            .table(AlbionMemberStats::Table)
            .if_not_exists()
            .col(
                ColumnDef::new(AlbionMemberStats::AlbionPlayerId)
                    .string()
                    .not_null()
                    .primary_key(),
            )
            .col(ColumnDef::new(AlbionMemberStats::Name).string().not_null());
        for column in FAME_COLUMNS {
            table.col(
                ColumnDef::new(column)
                    .big_integer()
                    .not_null()
                    .default(0),
            );
        }
        table
            .col(
                ColumnDef::new(AlbionMemberStats::StatsAt)
                    .timestamp_with_time_zone()
                    .null(),
            )
            .col(
                ColumnDef::new(AlbionMemberStats::FetchedAt)
                    .timestamp_with_time_zone()
                    .not_null()
                    .default(Expr::current_timestamp()),
            );
        manager.create_table(table).await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(Table::drop().table(AlbionMemberStats::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden, Clone, Copy)]
enum AlbionMemberStats {
    Table,
    AlbionPlayerId,
    Name,
    KillFame,
    DeathFame,
    PveTotal,
    PveRoyal,
    PveOutlands,
    PveAvalon,
    PveHellgate,
    PveCorrupted,
    PveMists,
    GatheringTotal,
    GatheringFiber,
    GatheringHide,
    GatheringOre,
    GatheringRock,
    GatheringWood,
    Crafting,
    Fishing,
    Farming,
    CrystalLeague,
    StatsAt,
    FetchedAt,
}
