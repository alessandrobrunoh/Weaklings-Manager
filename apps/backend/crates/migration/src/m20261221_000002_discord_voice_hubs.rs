//! Temporary voice channel hubs.
//!
//! `guild_settings.discord_voice_hubs` is a JSON array of
//! `{ trigger_channel_id, category_id, name_template }`: joining a trigger voice channel makes
//! the bot create a voice channel for that member in the hub's category and move them into it.
//! `NULL` means no hubs.

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if manager
            .has_column("guild_settings", "discord_voice_hubs")
            .await?
        {
            return Ok(());
        }
        manager
            .alter_table(
                Table::alter()
                    .table(GuildSettings::Table)
                    .add_column(ColumnDef::new(GuildSettings::DiscordVoiceHubs).json())
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(GuildSettings::Table)
                    .drop_column(GuildSettings::DiscordVoiceHubs)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum GuildSettings {
    Table,
    DiscordVoiceHubs,
}
