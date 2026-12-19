//! Lets an officer choose how a Guild Pass or season-end reward reaches the member.
//!
//! `delivery` is `manual` (an officer hands it over in game, the default and what every existing
//! reward keeps) or `automatic` (the system applies it on claim: a title is recorded, a Discord
//! role is assigned, regear requests are credited). Season-end rewards also gain
//! `discord_role_id`, so they can pay a Discord role like level rewards do.

use sea_orm_migration::prelude::*;

/// Migration adding reward delivery modes.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if !manager
            .has_column("progression_pass_rewards", "delivery")
            .await?
        {
            manager
                .alter_table(
                    Table::alter()
                        .table(ProgressionPassRewards::Table)
                        .add_column(
                            ColumnDef::new(ProgressionPassRewards::Delivery)
                                .string_len(16)
                                .not_null()
                                .default("manual"),
                        )
                        .to_owned(),
                )
                .await?;
        }
        if !manager
            .has_column("progression_season_rewards", "delivery")
            .await?
        {
            manager
                .alter_table(
                    Table::alter()
                        .table(ProgressionSeasonRewards::Table)
                        .add_column(
                            ColumnDef::new(ProgressionSeasonRewards::Delivery)
                                .string_len(16)
                                .not_null()
                                .default("manual"),
                        )
                        .to_owned(),
                )
                .await?;
        }
        if !manager
            .has_column("progression_season_rewards", "discord_role_id")
            .await?
        {
            manager
                .alter_table(
                    Table::alter()
                        .table(ProgressionSeasonRewards::Table)
                        .add_column(
                            ColumnDef::new(ProgressionSeasonRewards::DiscordRoleId).string_len(32),
                        )
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if manager
            .has_column("progression_season_rewards", "discord_role_id")
            .await?
        {
            manager
                .alter_table(
                    Table::alter()
                        .table(ProgressionSeasonRewards::Table)
                        .drop_column(ProgressionSeasonRewards::DiscordRoleId)
                        .to_owned(),
                )
                .await?;
        }
        if manager
            .has_column("progression_season_rewards", "delivery")
            .await?
        {
            manager
                .alter_table(
                    Table::alter()
                        .table(ProgressionSeasonRewards::Table)
                        .drop_column(ProgressionSeasonRewards::Delivery)
                        .to_owned(),
                )
                .await?;
        }
        if manager
            .has_column("progression_pass_rewards", "delivery")
            .await?
        {
            manager
                .alter_table(
                    Table::alter()
                        .table(ProgressionPassRewards::Table)
                        .drop_column(ProgressionPassRewards::Delivery)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}

#[derive(DeriveIden)]
enum ProgressionPassRewards {
    Table,
    Delivery,
}

#[derive(DeriveIden)]
enum ProgressionSeasonRewards {
    Table,
    Delivery,
    DiscordRoleId,
}
