//! Adds a short duty to each logistics unit member ("Silver withdrawals", "Regear claims"), so the
//! organigram can say what each person handles and route a member's question to them.

use sea_orm_migration::prelude::*;

/// Migration for the logistics member duty.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if !manager.has_column("logistics_members", "duty").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(LogisticsMembers::Table)
                        .add_column(ColumnDef::new(LogisticsMembers::Duty).string_len(60))
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if manager.has_column("logistics_members", "duty").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(LogisticsMembers::Table)
                        .drop_column(LogisticsMembers::Duty)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}

#[derive(DeriveIden)]
enum LogisticsMembers {
    Table,
    Duty,
}
