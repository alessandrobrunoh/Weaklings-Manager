//! Adds an icon to each logistics unit and a lead flag to each unit member, so the public
//! organigram can show at a glance what a unit does and whom to ask first.
//!
//! `logistics.icon` is a short icon name picked from the page's curated list (`NULL` falls back to
//! a generic one). `logistics_members.is_lead` marks the members who run the unit; several leads
//! are allowed.

use sea_orm_migration::prelude::*;

/// Migration for the logistics icon and the member lead flag.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if !manager.has_column("logistics", "icon").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(Logistics::Table)
                        .add_column(ColumnDef::new(Logistics::Icon).string_len(40))
                        .to_owned(),
                )
                .await?;
        }
        if !manager.has_column("logistics_members", "is_lead").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(LogisticsMembers::Table)
                        .add_column(
                            ColumnDef::new(LogisticsMembers::IsLead)
                                .boolean()
                                .not_null()
                                .default(false),
                        )
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if manager.has_column("logistics_members", "is_lead").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(LogisticsMembers::Table)
                        .drop_column(LogisticsMembers::IsLead)
                        .to_owned(),
                )
                .await?;
        }
        if manager.has_column("logistics", "icon").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(Logistics::Table)
                        .drop_column(Logistics::Icon)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}

#[derive(DeriveIden)]
enum Logistics {
    Table,
    Icon,
}

#[derive(DeriveIden)]
enum LogisticsMembers {
    Table,
    IsLead,
}
