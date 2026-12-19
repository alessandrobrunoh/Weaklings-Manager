//! Creates the organigram tables: the guild's logistics units and the members staffing them.
//!
//! `logistics` is one row per unit, ordered by `position`. `logistics_members` is one row per
//! `(unit, member)` with the gestionale role the member holds there. Removing a unit removes its
//! assignments; removing a role only clears the assignment's `role_id`, so nobody silently drops
//! out of the organigram.

use sea_orm_migration::prelude::*;

/// Migration for the logistics units and their members.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(Logistics::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(Logistics::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(ColumnDef::new(Logistics::Name).string_len(60).not_null())
                    .col(ColumnDef::new(Logistics::Description).string_len(280))
                    .col(
                        ColumnDef::new(Logistics::Position)
                            .integer()
                            .not_null()
                            .default(0),
                    )
                    .col(
                        ColumnDef::new(Logistics::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .to_owned(),
            )
            .await?;

        manager
            .create_index(
                Index::create()
                    .name("idx_logistics_name_unique")
                    .table(Logistics::Table)
                    .col(Logistics::Name)
                    .unique()
                    .to_owned(),
            )
            .await?;

        manager
            .create_table(
                Table::create()
                    .table(LogisticsMembers::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(LogisticsMembers::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(LogisticsMembers::LogisticsId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(LogisticsMembers::UserId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(ColumnDef::new(LogisticsMembers::RoleId).string())
                    .col(
                        ColumnDef::new(LogisticsMembers::Position)
                            .integer()
                            .not_null()
                            .default(0),
                    )
                    .col(
                        ColumnDef::new(LogisticsMembers::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_logistics_members_logistics_id")
                            .from(LogisticsMembers::Table, LogisticsMembers::LogisticsId)
                            .to(Logistics::Table, Logistics::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_logistics_members_user_id")
                            .from(LogisticsMembers::Table, LogisticsMembers::UserId)
                            .to(Users::Table, Users::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_logistics_members_role_id")
                            .from(LogisticsMembers::Table, LogisticsMembers::RoleId)
                            .to(Roles::Table, Roles::Id)
                            .on_delete(ForeignKeyAction::SetNull),
                    )
                    .to_owned(),
            )
            .await?;

        manager
            .create_index(
                Index::create()
                    .name("idx_logistics_members_unit_member_unique")
                    .table(LogisticsMembers::Table)
                    .col(LogisticsMembers::LogisticsId)
                    .col(LogisticsMembers::UserId)
                    .unique()
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(Table::drop().table(LogisticsMembers::Table).to_owned())
            .await?;
        manager
            .drop_table(Table::drop().table(Logistics::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum Logistics {
    Table,
    Id,
    Name,
    Description,
    Position,
    CreatedAt,
}

#[derive(DeriveIden)]
enum LogisticsMembers {
    Table,
    Id,
    LogisticsId,
    UserId,
    RoleId,
    Position,
    CreatedAt,
}

#[derive(DeriveIden)]
enum Users {
    Table,
    Id,
}

#[derive(DeriveIden)]
enum Roles {
    Table,
    Id,
}
