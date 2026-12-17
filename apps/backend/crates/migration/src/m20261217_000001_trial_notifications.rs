//! Trial expiry notifications.
//!
//! - `trials.notified_at`: when the bot posted "this trial is over" in the trials channel. A
//!   trial that is due and has no `notified_at` is announced once; extending it clears the
//!   column so the new deadline is announced again.
//! - `guild_settings.discord_trials_channel_id`: the Discord channel those notices go to. No
//!   channel, no notices.

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(Trials::Table)
                    .add_column(ColumnDef::new(Trials::NotifiedAt).timestamp_with_time_zone())
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(GuildSettings::Table)
                    .add_column(
                        ColumnDef::new(GuildSettings::DiscordTrialsChannelId).string_len(64),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(GuildSettings::Table)
                    .drop_column(GuildSettings::DiscordTrialsChannelId)
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(Trials::Table)
                    .drop_column(Trials::NotifiedAt)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum Trials {
    Table,
    NotifiedAt,
}

#[derive(DeriveIden)]
enum GuildSettings {
    Table,
    DiscordTrialsChannelId,
}
