//! Splits events into Guild and Community audiences.
//!
//! `events.audience` is `guild` (the default, and what every existing event keeps) or
//! `community`: an event that pings the configured Community role. It is decided by the backend
//! when the event is created and never re-derived, so a later change of the Community role does
//! not re-route an event that was already announced.
//!
//! `guild_settings` gains the Community role, the Community announcement channel and the
//! Community voice category. All three are nullable: a server without them keeps every event in
//! the Guild audience, exactly as before.

use sea_orm_migration::prelude::*;

/// Migration adding the event audience and the Community settings.
#[derive(DeriveMigrationName)]
pub struct Migration;

const SETTINGS: [&str; 3] = [
    "discord_community_role_id",
    "discord_community_events_channel_id",
    "discord_community_voice_category_id",
];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if !manager.has_column("events", "audience").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(Alias::new("events"))
                        .add_column(
                            ColumnDef::new(Alias::new("audience"))
                                .string_len(16)
                                .not_null()
                                .default("guild"),
                        )
                        .to_owned(),
                )
                .await?;
        }
        for column in SETTINGS {
            if !manager.has_column("guild_settings", column).await? {
                manager
                    .alter_table(
                        Table::alter()
                            .table(Alias::new("guild_settings"))
                            .add_column(ColumnDef::new(Alias::new(column)).string().null())
                            .to_owned(),
                    )
                    .await?;
            }
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        for column in SETTINGS {
            if manager.has_column("guild_settings", column).await? {
                manager
                    .alter_table(
                        Table::alter()
                            .table(Alias::new("guild_settings"))
                            .drop_column(Alias::new(column))
                            .to_owned(),
                    )
                    .await?;
            }
        }
        if manager.has_column("events", "audience").await? {
            manager
                .alter_table(
                    Table::alter()
                        .table(Alias::new("events"))
                        .drop_column(Alias::new("audience"))
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}
