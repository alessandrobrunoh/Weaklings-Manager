//! Records when a member finished (or skipped) the first-login tutorial.
//!
//! `users.onboarding_completed_at` stays `NULL` until the member closes the tutorial; the shell
//! shows it while the column is empty. Members who already used the manager before this
//! migration (they linked an Albion character or signed up to an event) are marked as done, so
//! only newcomers see it.

use sea_orm_migration::prelude::*;

/// Migration step adding `onboarding_completed_at` to `users`.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(Users::Table)
                    .add_column(
                        ColumnDef::new(Users::OnboardingCompletedAt)
                            .timestamp_with_time_zone()
                            .null(),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .get_connection()
            .execute_unprepared(
                "UPDATE users SET onboarding_completed_at = CURRENT_TIMESTAMP \
                 WHERE onboarding_completed_at IS NULL \
                 AND (discord_id IN (SELECT discord_id FROM albion_links) \
                      OR id IN (SELECT user_id FROM event_participations))",
            )
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(Users::Table)
                    .drop_column(Users::OnboardingCompletedAt)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum Users {
    Table,
    OnboardingCompletedAt,
}
