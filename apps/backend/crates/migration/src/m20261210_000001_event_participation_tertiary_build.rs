//! Lets a member sign up with up to three builds in priority order: the third choice joins the
//! existing primary and secondary columns.

use sea_orm_migration::prelude::*;

/// Adds the nullable `event_participations.tertiary_build_id` column. Existing sign-ups keep it
/// empty. It carries no foreign key because SQLite cannot add one to an existing table; readers
/// treat an id whose build was deleted as no third choice.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(EventParticipations::Table)
                    .add_column(
                        ColumnDef::new(EventParticipations::TertiaryBuildId)
                            .big_integer()
                            .null(),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(EventParticipations::Table)
                    .drop_column(EventParticipations::TertiaryBuildId)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum EventParticipations {
    Table,
    TertiaryBuildId,
}
