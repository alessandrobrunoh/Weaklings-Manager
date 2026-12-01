//! Guild Pass rewards per season level, and the officer delivery record.
//!
//! * `progression_pass_rewards`: what a season pays at a level. "Unlocked" is never stored; it is
//!   `account.level >= reward.level`. `kind` decides who hands it out: `buff` and `achievement`
//!   rewards are granted by the system, every other kind goes to the officer delivery queue.
//! * `progression_pass_deliveries`: one row per reward and member once an officer delivered or
//!   skipped it. The queue is every unlocked manual reward without a row here.
//! * `progression.rewards.deliver` is granted to the Admin and Officer roles.

use sea_orm_migration::prelude::*;

/// Permission that lets an officer mark Pass rewards delivered.
const DELIVER_PERMISSION: &str = "progression.rewards.deliver";

/// Migration for the Guild Pass tables.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(ProgressionPassRewards::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(ProgressionPassRewards::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(ProgressionPassRewards::SeasonId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ProgressionPassRewards::Level)
                            .integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ProgressionPassRewards::Title)
                            .string_len(60)
                            .not_null(),
                    )
                    .col(ColumnDef::new(ProgressionPassRewards::Description).string_len(280))
                    .col(
                        ColumnDef::new(ProgressionPassRewards::Kind)
                            .string_len(20)
                            .not_null(),
                    )
                    .col(ColumnDef::new(ProgressionPassRewards::DiscordRoleId).string_len(20))
                    .col(ColumnDef::new(ProgressionPassRewards::BuffDefinitionId).big_integer())
                    .col(ColumnDef::new(ProgressionPassRewards::BuffDurationDays).integer())
                    .col(
                        ColumnDef::new(ProgressionPassRewards::AchievementDefinitionId)
                            .big_integer(),
                    )
                    .col(
                        ColumnDef::new(ProgressionPassRewards::UpdatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .col(ColumnDef::new(ProgressionPassRewards::UpdatedByUserId).big_integer())
                    .foreign_key(
                        ForeignKey::create()
                            .from(
                                ProgressionPassRewards::Table,
                                ProgressionPassRewards::SeasonId,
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
                    .name("idx_progression_pass_rewards_season_level")
                    .table(ProgressionPassRewards::Table)
                    .col(ProgressionPassRewards::SeasonId)
                    .col(ProgressionPassRewards::Level)
                    .to_owned(),
            )
            .await?;

        manager
            .create_table(
                Table::create()
                    .table(ProgressionPassDeliveries::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(ProgressionPassDeliveries::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(ProgressionPassDeliveries::RewardId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ProgressionPassDeliveries::UserId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ProgressionPassDeliveries::Status)
                            .string_len(16)
                            .not_null(),
                    )
                    .col(ColumnDef::new(ProgressionPassDeliveries::Note).string_len(280))
                    .col(ColumnDef::new(ProgressionPassDeliveries::ActorUserId).big_integer())
                    .col(
                        ColumnDef::new(ProgressionPassDeliveries::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .from(
                                ProgressionPassDeliveries::Table,
                                ProgressionPassDeliveries::RewardId,
                            )
                            .to(ProgressionPassRewards::Table, ProgressionPassRewards::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_progression_pass_deliveries_reward_user")
                    .table(ProgressionPassDeliveries::Table)
                    .col(ProgressionPassDeliveries::RewardId)
                    .col(ProgressionPassDeliveries::UserId)
                    .unique()
                    .to_owned(),
            )
            .await?;

        manager
            .get_connection()
            .execute_unprepared(&format!(
                "INSERT INTO role_permissions (role_id, permission) \
                 SELECT DISTINCT id, '{DELIVER_PERMISSION}' FROM roles \
                 WHERE name IN ('Admin', 'Officer') \
                 ON CONFLICT DO NOTHING"
            ))
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(&format!(
                "DELETE FROM role_permissions WHERE permission = '{DELIVER_PERMISSION}'"
            ))
            .await?;
        manager
            .drop_table(
                Table::drop()
                    .table(ProgressionPassDeliveries::Table)
                    .to_owned(),
            )
            .await?;
        manager
            .drop_table(
                Table::drop()
                    .table(ProgressionPassRewards::Table)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum ProgressionSeasons {
    Table,
    Id,
}

#[derive(DeriveIden)]
enum ProgressionPassRewards {
    Table,
    Id,
    SeasonId,
    Level,
    Title,
    Description,
    Kind,
    DiscordRoleId,
    BuffDefinitionId,
    BuffDurationDays,
    AchievementDefinitionId,
    UpdatedAt,
    UpdatedByUserId,
}

#[derive(DeriveIden)]
enum ProgressionPassDeliveries {
    Table,
    Id,
    RewardId,
    UserId,
    Status,
    Note,
    ActorUserId,
    CreatedAt,
}
