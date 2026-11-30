//! Records which stored battles the battle-sync worker has re-derived from their persisted
//! evidence, and with which version of that derivation.
//!
//! Enemy players, kill trades and silver-loss estimates were all derived with a side check that
//! could not recognise the tenant's own guild by name, so every battle stored before the fix has
//! no enemy players and its friendly losses filed under the enemy. The worker re-derives them a
//! few battles per tick and stamps each one here, so it never repeats the work.

use sea_orm_migration::prelude::*;

/// Creates `battle_repairs`.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(BattleRepairs::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(BattleRepairs::BattleId)
                            .big_integer()
                            .not_null()
                            .primary_key(),
                    )
                    .col(ColumnDef::new(BattleRepairs::Version).integer().not_null())
                    .col(
                        ColumnDef::new(BattleRepairs::RepairedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(Table::drop().table(BattleRepairs::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum BattleRepairs {
    Table,
    BattleId,
    Version,
    RepairedAt,
}
