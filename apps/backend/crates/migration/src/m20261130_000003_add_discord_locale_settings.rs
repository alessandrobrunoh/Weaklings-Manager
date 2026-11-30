//! Two Discord settings for the bot overhaul.
//!
//! * `guild_settings.discord_locale` is the language of the public messages the bot and the
//!   backend post: `it`, `en`, or `auto` (the Discord server's own preferred locale). Every guild
//!   starts on `auto`.
//! * `guild_settings.discord_applications_status_role_id` is the role pinged when applications
//!   open or close. `NULL` keeps today's behaviour, a ping to `@everyone`.
//!
//! Additive only; one `ALTER` per column keeps the migration SQLite-safe.

use sea_orm_migration::prelude::*;

/// Migration step adding the server language and the application status role.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(GuildSettings::Table)
                    .add_column(
                        ColumnDef::new(GuildSettings::DiscordLocale)
                            .string_len(8)
                            .not_null()
                            .default("auto"),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(GuildSettings::Table)
                    .add_column(
                        ColumnDef::new(GuildSettings::DiscordApplicationsStatusRoleId)
                            .string()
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
                    .table(GuildSettings::Table)
                    .drop_column(GuildSettings::DiscordApplicationsStatusRoleId)
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(GuildSettings::Table)
                    .drop_column(GuildSettings::DiscordLocale)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum GuildSettings {
    Table,
    DiscordLocale,
    DiscordApplicationsStatusRoleId,
}
