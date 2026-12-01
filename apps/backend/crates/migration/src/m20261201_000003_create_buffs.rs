//! Buffs and debuffs on members, the event caller, and the per-split buff snapshot.
//!
//! * `buff_definitions`: the catalog. One effect per definition: `target` is what it changes
//!   (`split_weight`, `xp_multiplier`, `regear_credits`, `regear_coverage`) and `value_percent`
//!   by how much (negative for debuffs). `key` names the definitions the system relies on.
//! * `buff_assignments`: who holds which buff, for how long and why. Revoked rows stay for the
//!   audit trail.
//! * `split_participant_buffs`: the split-weight buffs each participant had when the split was
//!   paid, so a later revoke never rewrites a paid split.
//! * `events.caller_user_id`: who called the event; Caller's Cut follows it. Existing events
//!   default to their creator.
//! * The personal XP multiplier on `progression_accounts` becomes a `legacy_xp_multiplier`
//!   assignment, so warns and admin adjusts stack in one system instead of overwriting each other.
//! * `buffs.view` and `buffs.assign` go to Admin and Officer, `buffs.manage` to Admin.

use sea_orm_migration::prelude::*;

/// Permissions seeded by this migration with the roles that receive them.
const PERMISSIONS: &[(&str, &str)] = &[
    ("buffs.view", "'Admin', 'Officer'"),
    ("buffs.assign", "'Admin', 'Officer'"),
    ("buffs.manage", "'Admin'"),
];

/// Migration for the buff tables.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(BuffDefinitions::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(BuffDefinitions::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(BuffDefinitions::Key)
                            .string_len(40)
                            .unique_key(),
                    )
                    .col(
                        ColumnDef::new(BuffDefinitions::Name)
                            .string_len(60)
                            .not_null(),
                    )
                    .col(ColumnDef::new(BuffDefinitions::Description).string_len(280))
                    .col(ColumnDef::new(BuffDefinitions::Icon).string_len(40))
                    .col(
                        ColumnDef::new(BuffDefinitions::Kind)
                            .string_len(10)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(BuffDefinitions::Target)
                            .string_len(24)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(BuffDefinitions::ValuePercent)
                            .decimal_len(8, 2)
                            .not_null(),
                    )
                    .col(ColumnDef::new(BuffDefinitions::MaxPercent).decimal_len(8, 2))
                    .col(
                        ColumnDef::new(BuffDefinitions::Stacking)
                            .string_len(10)
                            .not_null(),
                    )
                    .col(ColumnDef::new(BuffDefinitions::DefaultDurationDays).integer())
                    .col(
                        ColumnDef::new(BuffDefinitions::OfficerAssignable)
                            .boolean()
                            .not_null()
                            .default(true),
                    )
                    .col(ColumnDef::new(BuffDefinitions::ArchivedAt).timestamp_with_time_zone())
                    .col(
                        ColumnDef::new(BuffDefinitions::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .col(
                        ColumnDef::new(BuffDefinitions::UpdatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .col(ColumnDef::new(BuffDefinitions::UpdatedByUserId).big_integer())
                    .to_owned(),
            )
            .await?;

        manager
            .create_table(
                Table::create()
                    .table(BuffAssignments::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(BuffAssignments::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(BuffAssignments::UserId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(BuffAssignments::DefinitionId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(BuffAssignments::ValuePercent)
                            .decimal_len(8, 2)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(BuffAssignments::StartsAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .col(ColumnDef::new(BuffAssignments::ExpiresAt).timestamp_with_time_zone())
                    .col(
                        ColumnDef::new(BuffAssignments::Source)
                            .string_len(16)
                            .not_null(),
                    )
                    .col(ColumnDef::new(BuffAssignments::SourceRef).string_len(64))
                    .col(
                        ColumnDef::new(BuffAssignments::Reason)
                            .string_len(280)
                            .not_null(),
                    )
                    .col(ColumnDef::new(BuffAssignments::AssignedByUserId).big_integer())
                    .col(
                        ColumnDef::new(BuffAssignments::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .col(ColumnDef::new(BuffAssignments::RevokedAt).timestamp_with_time_zone())
                    .col(ColumnDef::new(BuffAssignments::RevokedByUserId).big_integer())
                    .col(ColumnDef::new(BuffAssignments::RevokeReason).string_len(280))
                    .foreign_key(
                        ForeignKey::create()
                            .from(BuffAssignments::Table, BuffAssignments::DefinitionId)
                            .to(BuffDefinitions::Table, BuffDefinitions::Id),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_buff_assignments_user")
                    .table(BuffAssignments::Table)
                    .col(BuffAssignments::UserId)
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_buff_assignments_source")
                    .table(BuffAssignments::Table)
                    .col(BuffAssignments::Source)
                    .col(BuffAssignments::SourceRef)
                    .to_owned(),
            )
            .await?;

        manager
            .create_table(
                Table::create()
                    .table(SplitParticipantBuffs::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(SplitParticipantBuffs::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(SplitParticipantBuffs::SplitId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitParticipantBuffs::UserId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(ColumnDef::new(SplitParticipantBuffs::AssignmentId).big_integer())
                    .col(
                        ColumnDef::new(SplitParticipantBuffs::BuffName)
                            .string_len(60)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitParticipantBuffs::Percent)
                            .decimal_len(8, 2)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitParticipantBuffs::Source)
                            .string_len(16)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(SplitParticipantBuffs::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_split_participant_buffs_split")
                    .table(SplitParticipantBuffs::Table)
                    .col(SplitParticipantBuffs::SplitId)
                    .to_owned(),
            )
            .await?;

        manager
            .alter_table(
                Table::alter()
                    .table(Events::Table)
                    .add_column(ColumnDef::new(Events::CallerUserId).big_integer())
                    .to_owned(),
            )
            .await?;

        let db = manager.get_connection();
        db.execute_unprepared("UPDATE events SET caller_user_id = created_by")
            .await?;

        db.execute_unprepared(
            "INSERT INTO buff_definitions \
             (key, name, description, icon, kind, target, value_percent, max_percent, stacking, \
              default_duration_days, officer_assignable) VALUES \
             ('callers_cut', 'Caller''s Cut', 'The event caller gets a larger share of the split, paid by the other participants.', 'megaphone', 'buff', 'split_weight', 3, NULL, 'unique', NULL, FALSE), \
             ('legacy_xp_multiplier', 'XP multiplier', 'Personal XP multiplier set by an officer.', 'sparkles', 'buff', 'xp_multiplier', 0, NULL, 'stack', NULL, FALSE), \
             ('warn_xp_penalty', 'Warned', 'Reduced XP while a warn is active.', 'alert', 'debuff', 'xp_multiplier', -50, NULL, 'stack', NULL, FALSE), \
             ('veterans_share', 'Veteran''s Share', 'A larger share of splits for long-standing members.', 'shield', 'buff', 'split_weight', 5, 10, 'max', 30, TRUE), \
             ('xp_boost', 'XP Boost', 'Earn more season XP for a while.', 'zap', 'buff', 'xp_multiplier', 25, 50, 'max', 7, TRUE), \
             ('regear_priority', 'Regear Coverage', 'A higher share of the regear is covered by the guild.', 'shield-check', 'buff', 'regear_coverage', 10, 25, 'max', 30, TRUE), \
             ('regear_credits', 'Extra Regear Credits', 'Earns extra regear credits.', 'coins', 'buff', 'regear_credits', 20, 50, 'max', 30, TRUE)",
        )
        .await?;

        // Live personal multipliers on accounts become assignments; the account column stays at 1.
        db.execute_unprepared(
            "INSERT INTO buff_assignments \
             (user_id, definition_id, value_percent, expires_at, source, source_ref, reason) \
             SELECT a.user_id, d.id, (a.xp_multiplier - 1) * 100, a.multiplier_expires_at, \
                    'legacy', CAST(a.season_id AS TEXT), 'Migrated personal XP multiplier' \
             FROM progression_accounts a \
             JOIN progression_seasons s ON s.id = a.season_id AND s.is_active = TRUE \
             JOIN buff_definitions d ON d.key = 'legacy_xp_multiplier' \
             WHERE a.xp_multiplier <> 1",
        )
        .await?;
        db.execute_unprepared(
            "UPDATE progression_accounts SET xp_multiplier = 1, multiplier_expires_at = NULL \
             WHERE xp_multiplier <> 1",
        )
        .await?;

        for (permission, roles) in PERMISSIONS {
            db.execute_unprepared(&format!(
                "INSERT INTO role_permissions (role_id, permission) \
                 SELECT DISTINCT id, '{permission}' FROM roles WHERE name IN ({roles}) \
                 ON CONFLICT DO NOTHING"
            ))
            .await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        for (permission, _) in PERMISSIONS {
            db.execute_unprepared(&format!(
                "DELETE FROM role_permissions WHERE permission = '{permission}'"
            ))
            .await?;
        }
        manager
            .alter_table(
                Table::alter()
                    .table(Events::Table)
                    .drop_column(Events::CallerUserId)
                    .to_owned(),
            )
            .await?;
        manager
            .drop_table(Table::drop().table(SplitParticipantBuffs::Table).to_owned())
            .await?;
        manager
            .drop_table(Table::drop().table(BuffAssignments::Table).to_owned())
            .await?;
        manager
            .drop_table(Table::drop().table(BuffDefinitions::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum Events {
    Table,
    CallerUserId,
}

#[derive(DeriveIden)]
enum BuffDefinitions {
    Table,
    Id,
    Key,
    Name,
    Description,
    Icon,
    Kind,
    Target,
    ValuePercent,
    MaxPercent,
    Stacking,
    DefaultDurationDays,
    OfficerAssignable,
    ArchivedAt,
    CreatedAt,
    UpdatedAt,
    UpdatedByUserId,
}

#[derive(DeriveIden)]
enum BuffAssignments {
    Table,
    Id,
    UserId,
    DefinitionId,
    ValuePercent,
    StartsAt,
    ExpiresAt,
    Source,
    SourceRef,
    Reason,
    AssignedByUserId,
    CreatedAt,
    RevokedAt,
    RevokedByUserId,
    RevokeReason,
}

#[derive(DeriveIden)]
enum SplitParticipantBuffs {
    Table,
    Id,
    SplitId,
    UserId,
    AssignmentId,
    BuffName,
    Percent,
    Source,
    CreatedAt,
}
