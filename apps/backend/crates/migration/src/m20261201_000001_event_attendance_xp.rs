//! Verified event attendance replaces the never-awarded "event join" XP.
//!
//! * `progression_settings.xp_event_join` becomes `xp_fight_attendance`, keeping the value the
//!   guild configured. The rate was editable but no code path ever awarded it; it now pays every
//!   member found in the event's linked `AlbionBB` battles.
//! * `events.attendance_xp_status` tracks the attendance step of completion XP: `NULL` when the
//!   stop wrote no completion XP, `awaiting` until the battle linker finishes, `resolved` after.

use sea_orm_migration::prelude::*;

/// Migration for verified event attendance XP.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(ProgressionSettings::Table)
                    .rename_column(
                        ProgressionSettings::XpEventJoin,
                        ProgressionSettings::XpFightAttendance,
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(Events::Table)
                    .add_column(ColumnDef::new(Events::AttendanceXpStatus).string_len(16))
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(Events::Table)
                    .drop_column(Events::AttendanceXpStatus)
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(ProgressionSettings::Table)
                    .rename_column(
                        ProgressionSettings::XpFightAttendance,
                        ProgressionSettings::XpEventJoin,
                    )
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum ProgressionSettings {
    Table,
    XpEventJoin,
    XpFightAttendance,
}

#[derive(DeriveIden)]
enum Events {
    Table,
    AttendanceXpStatus,
}
