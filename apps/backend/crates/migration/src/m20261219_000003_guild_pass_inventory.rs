//! Guild Pass exemptions, richer rewards, season-end rewards and the member inventory.
//!
//! * `progression_settings` gains two JSON lists: gestionale role ids and user ids that are
//!   exempt from the Guild Pass (they earn no XP and are left out of every ranking).
//! * `progression_pass_rewards` gains the Albion item, quantity and silver amount a reward pays.
//! * `progression_season_rewards`: what a season pays at its end, either to a rank range
//!   (`rank_from..=rank_to`) or to everyone who reached `min_level`.
//! * `inventory_items`: what a member owns and can ask an officer to hand over in game. Rows come
//!   from a claimed level reward, a season-end reward or an officer. `(source, source_id,
//!   user_id)` is unique so a reward lands in an inventory once.

use sea_orm_migration::prelude::*;

/// Migration for the Guild Pass inventory.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        add_settings_columns(manager).await?;
        add_reward_columns(manager).await?;
        create_season_rewards(manager).await?;
        create_inventory(manager).await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(
                Table::drop()
                    .table(InventoryItems::Table)
                    .if_exists()
                    .to_owned(),
            )
            .await?;
        manager
            .drop_table(
                Table::drop()
                    .table(ProgressionSeasonRewards::Table)
                    .if_exists()
                    .to_owned(),
            )
            .await?;
        for column in [
            ProgressionPassRewards::ItemIdentifier,
            ProgressionPassRewards::Quantity,
            ProgressionPassRewards::SilverAmount,
        ] {
            drop_column(manager, ProgressionPassRewards::Table, column).await?;
        }
        for column in [
            ProgressionSettings::PassExemptRoleIdsJson,
            ProgressionSettings::PassExemptUserIdsJson,
        ] {
            drop_column(manager, ProgressionSettings::Table, column).await?;
        }
        Ok(())
    }
}

async fn add_settings_columns(manager: &SchemaManager<'_>) -> Result<(), DbErr> {
    for column in [
        ProgressionSettings::PassExemptRoleIdsJson,
        ProgressionSettings::PassExemptUserIdsJson,
    ] {
        if manager
            .has_column("progression_settings", &column.to_string())
            .await?
        {
            continue;
        }
        manager
            .alter_table(
                Table::alter()
                    .table(ProgressionSettings::Table)
                    .add_column(ColumnDef::new(column).text().not_null().default("[]"))
                    .to_owned(),
            )
            .await?;
    }
    Ok(())
}

async fn add_reward_columns(manager: &SchemaManager<'_>) -> Result<(), DbErr> {
    let columns = [
        (
            ProgressionPassRewards::ItemIdentifier,
            ColumnDef::new(ProgressionPassRewards::ItemIdentifier)
                .string_len(80)
                .to_owned(),
        ),
        (
            ProgressionPassRewards::Quantity,
            ColumnDef::new(ProgressionPassRewards::Quantity)
                .integer()
                .not_null()
                .default(1)
                .to_owned(),
        ),
        (
            ProgressionPassRewards::SilverAmount,
            ColumnDef::new(ProgressionPassRewards::SilverAmount)
                .big_integer()
                .to_owned(),
        ),
    ];
    for (name, mut column) in columns {
        if manager
            .has_column("progression_pass_rewards", &name.to_string())
            .await?
        {
            continue;
        }
        manager
            .alter_table(
                Table::alter()
                    .table(ProgressionPassRewards::Table)
                    .add_column(&mut column)
                    .to_owned(),
            )
            .await?;
    }
    Ok(())
}

async fn create_season_rewards(manager: &SchemaManager<'_>) -> Result<(), DbErr> {
    manager
        .create_table(
            Table::create()
                .table(ProgressionSeasonRewards::Table)
                .if_not_exists()
                .col(
                    ColumnDef::new(ProgressionSeasonRewards::Id)
                        .big_integer()
                        .not_null()
                        .auto_increment()
                        .primary_key(),
                )
                .col(
                    ColumnDef::new(ProgressionSeasonRewards::SeasonId)
                        .big_integer()
                        .not_null(),
                )
                .col(ColumnDef::new(ProgressionSeasonRewards::RankFrom).integer())
                .col(ColumnDef::new(ProgressionSeasonRewards::RankTo).integer())
                .col(ColumnDef::new(ProgressionSeasonRewards::MinLevel).integer())
                .col(
                    ColumnDef::new(ProgressionSeasonRewards::Title)
                        .string_len(80)
                        .not_null(),
                )
                .col(ColumnDef::new(ProgressionSeasonRewards::Description).string_len(280))
                .col(
                    ColumnDef::new(ProgressionSeasonRewards::Kind)
                        .string_len(20)
                        .not_null(),
                )
                .col(ColumnDef::new(ProgressionSeasonRewards::ItemIdentifier).string_len(80))
                .col(
                    ColumnDef::new(ProgressionSeasonRewards::Quantity)
                        .integer()
                        .not_null()
                        .default(1),
                )
                .col(ColumnDef::new(ProgressionSeasonRewards::SilverAmount).big_integer())
                .col(ColumnDef::new(ProgressionSeasonRewards::BuffDefinitionId).big_integer())
                .col(ColumnDef::new(ProgressionSeasonRewards::BuffDurationDays).integer())
                .col(
                    ColumnDef::new(ProgressionSeasonRewards::UpdatedAt)
                        .timestamp_with_time_zone()
                        .not_null()
                        .default(Expr::current_timestamp()),
                )
                .col(ColumnDef::new(ProgressionSeasonRewards::UpdatedByUserId).big_integer())
                .foreign_key(
                    ForeignKey::create()
                        .from(
                            ProgressionSeasonRewards::Table,
                            ProgressionSeasonRewards::SeasonId,
                        )
                        .to(ProgressionSeasons::Table, ProgressionSeasons::Id)
                        .on_delete(ForeignKeyAction::Cascade),
                )
                .to_owned(),
        )
        .await?;
    manager
        .create_index(
            Index::create()
                .name("idx_progression_season_rewards_season")
                .table(ProgressionSeasonRewards::Table)
                .col(ProgressionSeasonRewards::SeasonId)
                .if_not_exists()
                .to_owned(),
        )
        .await
}

async fn create_inventory(manager: &SchemaManager<'_>) -> Result<(), DbErr> {
    manager
        .create_table(
            Table::create()
                .table(InventoryItems::Table)
                .if_not_exists()
                .col(
                    ColumnDef::new(InventoryItems::Id)
                        .big_integer()
                        .not_null()
                        .auto_increment()
                        .primary_key(),
                )
                .col(
                    ColumnDef::new(InventoryItems::UserId)
                        .big_integer()
                        .not_null(),
                )
                .col(
                    ColumnDef::new(InventoryItems::Kind)
                        .string_len(20)
                        .not_null(),
                )
                .col(
                    ColumnDef::new(InventoryItems::Title)
                        .string_len(80)
                        .not_null(),
                )
                .col(ColumnDef::new(InventoryItems::Description).string_len(280))
                .col(ColumnDef::new(InventoryItems::ItemIdentifier).string_len(80))
                .col(
                    ColumnDef::new(InventoryItems::Quantity)
                        .integer()
                        .not_null()
                        .default(1),
                )
                .col(ColumnDef::new(InventoryItems::SilverAmount).big_integer())
                .col(
                    ColumnDef::new(InventoryItems::Status)
                        .string_len(16)
                        .not_null()
                        .default("available"),
                )
                .col(
                    ColumnDef::new(InventoryItems::Source)
                        .string_len(16)
                        .not_null()
                        .default("admin"),
                )
                .col(ColumnDef::new(InventoryItems::SourceId).big_integer())
                .col(ColumnDef::new(InventoryItems::SeasonId).big_integer())
                .col(ColumnDef::new(InventoryItems::Note).string_len(280))
                .col(ColumnDef::new(InventoryItems::CreatedByUserId).big_integer())
                .col(
                    ColumnDef::new(InventoryItems::CreatedAt)
                        .timestamp_with_time_zone()
                        .not_null()
                        .default(Expr::current_timestamp()),
                )
                .col(
                    ColumnDef::new(InventoryItems::UpdatedAt)
                        .timestamp_with_time_zone()
                        .not_null()
                        .default(Expr::current_timestamp()),
                )
                .col(ColumnDef::new(InventoryItems::RequestedAt).timestamp_with_time_zone())
                .col(ColumnDef::new(InventoryItems::DeliveredAt).timestamp_with_time_zone())
                .col(ColumnDef::new(InventoryItems::DeliveredByUserId).big_integer())
                .foreign_key(
                    ForeignKey::create()
                        .from(InventoryItems::Table, InventoryItems::UserId)
                        .to(Users::Table, Users::Id)
                        .on_delete(ForeignKeyAction::Cascade),
                )
                .to_owned(),
        )
        .await?;
    manager
        .create_index(
            Index::create()
                .name("idx_inventory_items_user_status")
                .table(InventoryItems::Table)
                .col(InventoryItems::UserId)
                .col(InventoryItems::Status)
                .if_not_exists()
                .to_owned(),
        )
        .await?;
    // NULL source ids (items an officer added by hand) never collide.
    manager
        .create_index(
            Index::create()
                .name("idx_inventory_items_source_user")
                .table(InventoryItems::Table)
                .col(InventoryItems::Source)
                .col(InventoryItems::SourceId)
                .col(InventoryItems::UserId)
                .unique()
                .if_not_exists()
                .to_owned(),
        )
        .await
}

async fn drop_column<T, C>(manager: &SchemaManager<'_>, table: T, column: C) -> Result<(), DbErr>
where
    T: IntoIden + Iden + Copy + 'static,
    C: IntoIden + Iden + Copy + 'static,
{
    if !manager
        .has_column(&table.to_string(), &column.to_string())
        .await?
    {
        return Ok(());
    }
    manager
        .alter_table(Table::alter().table(table).drop_column(column).to_owned())
        .await
}

#[derive(DeriveIden, Clone, Copy)]
enum ProgressionSettings {
    Table,
    PassExemptRoleIdsJson,
    PassExemptUserIdsJson,
}

#[derive(DeriveIden, Clone, Copy)]
enum ProgressionPassRewards {
    Table,
    ItemIdentifier,
    Quantity,
    SilverAmount,
}

#[derive(DeriveIden)]
enum ProgressionSeasons {
    Table,
    Id,
}

#[derive(DeriveIden)]
enum ProgressionSeasonRewards {
    Table,
    Id,
    SeasonId,
    RankFrom,
    RankTo,
    MinLevel,
    Title,
    Description,
    Kind,
    ItemIdentifier,
    Quantity,
    SilverAmount,
    BuffDefinitionId,
    BuffDurationDays,
    UpdatedAt,
    UpdatedByUserId,
}

#[derive(DeriveIden)]
enum InventoryItems {
    Table,
    Id,
    UserId,
    Kind,
    Title,
    Description,
    ItemIdentifier,
    Quantity,
    SilverAmount,
    Status,
    Source,
    SourceId,
    SeasonId,
    Note,
    CreatedByUserId,
    CreatedAt,
    UpdatedAt,
    RequestedAt,
    DeliveredAt,
    DeliveredByUserId,
}

#[derive(DeriveIden)]
enum Users {
    Table,
    Id,
}
