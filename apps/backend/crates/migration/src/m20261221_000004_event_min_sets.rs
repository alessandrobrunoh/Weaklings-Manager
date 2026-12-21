//! Adds the minimum sets members bring to an organized event.
//!
//! `events.min_sets` is a short text such as `1` or `1+2` (sets on you, then spares). It is
//! nullable: an event without it says nothing about sets, as every existing event does.

use sea_orm_migration::prelude::*;

/// Migration adding `events.min_sets`.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if !manager.has_column("events", "min_sets").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(Alias::new("events"))
                        .add_column(ColumnDef::new(Alias::new("min_sets")).string_len(16).null())
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if manager.has_column("events", "min_sets").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(Alias::new("events"))
                        .drop_column(Alias::new("min_sets"))
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}
