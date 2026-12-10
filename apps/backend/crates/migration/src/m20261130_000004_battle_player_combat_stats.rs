//! Stores each player's damage, healing and assists per battle, summed from the gameinfo kill
//! feed, so officer analytics can rank members by contribution and not only by kills.

use sea_orm_migration::prelude::*;

/// Adds `battle_player_stats.damage_done`, `healing_done` and `assists`, all defaulting to zero.
/// Battles stored earlier keep zeros until they are fetched again.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // One column per statement: SQLite cannot add several in one ALTER TABLE.
        for column in [
            ColumnDef::new(BattlePlayerStats::DamageDone)
                .double()
                .not_null()
                .default(0.0)
                .to_owned(),
            ColumnDef::new(BattlePlayerStats::HealingDone)
                .double()
                .not_null()
                .default(0.0)
                .to_owned(),
            ColumnDef::new(BattlePlayerStats::Assists)
                .integer()
                .not_null()
                .default(0)
                .to_owned(),
        ] {
            manager
                .alter_table(
                    Table::alter()
                        .table(BattlePlayerStats::Table)
                        .add_column(column)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        for column in [
            BattlePlayerStats::DamageDone,
            BattlePlayerStats::HealingDone,
            BattlePlayerStats::Assists,
        ] {
            manager
                .alter_table(
                    Table::alter()
                        .table(BattlePlayerStats::Table)
                        .drop_column(column)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}

#[derive(DeriveIden)]
enum BattlePlayerStats {
    Table,
    DamageDone,
    HealingDone,
    Assists,
}
