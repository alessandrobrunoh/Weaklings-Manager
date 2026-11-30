//! Profile achievements: the catalog, the per-member unlocks, and the announcement channel.
//!
//! * `achievement_definitions`: `scope` is `seasonal` (earned again every season) or
//!   `permanent`; `kind` is `auto` (computed from `metric` reaching `threshold`) or `manual`
//!   (granted by an officer). `xp_reward` is decided here only, so granting is never a way to
//!   hand out arbitrary XP. `backfilled_at` is set after the first evaluation: what that first
//!   pass unlocks is retroactive and pays no XP.
//! * `user_achievements`: one row per unlock. `grant_key` is the idempotency key, the same one the
//!   XP ledger uses. A revoked automatic unlock is `blocked` so the evaluator never re-grants it.
//!   `announce_state` is `pending` for rare unlocks the bot still has to post.
//! * `progression_settings.discord_achievements_channel_id`: where rare unlocks are announced.
//! * `achievements.grant` goes to Admin and Officer, `achievements.manage` to Admin.

use sea_orm_migration::prelude::*;

/// Permissions seeded by this migration with the roles that receive them.
const PERMISSIONS: &[(&str, &str)] = &[
    ("achievements.grant", "'Admin', 'Officer'"),
    ("achievements.manage", "'Admin'"),
];

/// The starting catalog:
/// `(key, name, description, icon, category, tier, scope, kind, metric, threshold, xp, announce, repeatable)`.
#[allow(clippy::type_complexity)]
const CATALOG: &[(
    &str,
    &str,
    &str,
    &str,
    &str,
    Option<i32>,
    &str,
    &str,
    Option<&str>,
    Option<i64>,
    i32,
    bool,
    bool,
)] = &[
    // Seasonal, automatic.
    (
        "season_slayer_1",
        "Season Slayer I",
        "100 kills this season.",
        "swords",
        "combat",
        Some(1),
        "seasonal",
        "auto",
        Some("season_kills"),
        Some(100),
        50,
        false,
        false,
    ),
    (
        "season_slayer_2",
        "Season Slayer II",
        "500 kills this season.",
        "swords",
        "combat",
        Some(2),
        "seasonal",
        "auto",
        Some("season_kills"),
        Some(500),
        100,
        false,
        false,
    ),
    (
        "season_slayer_3",
        "Season Slayer III",
        "2,000 kills this season.",
        "swords",
        "combat",
        Some(3),
        "seasonal",
        "auto",
        Some("season_kills"),
        Some(2000),
        200,
        false,
        false,
    ),
    (
        "season_regular_1",
        "Season Regular I",
        "Verified in 10 fights this season.",
        "calendar-check",
        "attendance",
        Some(1),
        "seasonal",
        "auto",
        Some("season_fights"),
        Some(10),
        50,
        false,
        false,
    ),
    (
        "season_regular_2",
        "Season Regular II",
        "Verified in 25 fights this season.",
        "calendar-check",
        "attendance",
        Some(2),
        "seasonal",
        "auto",
        Some("season_fights"),
        Some(25),
        100,
        false,
        false,
    ),
    (
        "season_regular_3",
        "Season Regular III",
        "Verified in 50 fights this season.",
        "calendar-check",
        "attendance",
        Some(3),
        "seasonal",
        "auto",
        Some("season_fights"),
        Some(50),
        200,
        false,
        false,
    ),
    (
        "season_scholar",
        "Season Scholar",
        "5 VOD reviews this season.",
        "video",
        "learning",
        None,
        "seasonal",
        "auto",
        Some("season_vods"),
        Some(5),
        75,
        false,
        false,
    ),
    (
        "peak_rank",
        "Peak Rank",
        "Reached the highest guild rank this season.",
        "crown",
        "progression",
        None,
        "seasonal",
        "auto",
        Some("season_peak_rank"),
        Some(1),
        0,
        false,
        false,
    ),
    (
        "pass_complete",
        "Pass Complete",
        "Unlocked every Guild Pass reward this season.",
        "trophy",
        "progression",
        None,
        "seasonal",
        "auto",
        Some("season_pass_complete"),
        Some(1),
        0,
        false,
        false,
    ),
    (
        "season_top_10",
        "Top 10",
        "Finished a season in the top 10 of the XP leaderboard.",
        "medal",
        "leaderboard",
        Some(1),
        "seasonal",
        "auto",
        Some("season_final_rank"),
        Some(10),
        0,
        false,
        false,
    ),
    (
        "season_podium",
        "Podium",
        "Finished a season in the top 3 of the XP leaderboard.",
        "medal",
        "leaderboard",
        Some(2),
        "seasonal",
        "auto",
        Some("season_final_rank"),
        Some(3),
        0,
        true,
        false,
    ),
    (
        "season_champion",
        "Champion",
        "Finished a season first on the XP leaderboard.",
        "crown",
        "leaderboard",
        Some(3),
        "seasonal",
        "auto",
        Some("season_final_rank"),
        Some(1),
        0,
        true,
        false,
    ),
    // Seasonal, manual.
    (
        "mvp_of_the_week",
        "MVP of the Week",
        "Chosen by the officers as the player of the week.",
        "star",
        "recognition",
        None,
        "seasonal",
        "manual",
        None,
        None,
        100,
        false,
        true,
    ),
    (
        "officer_of_the_season",
        "Officer of the Season",
        "Chosen by the guild as the officer of the season.",
        "badge",
        "recognition",
        None,
        "seasonal",
        "manual",
        None,
        None,
        150,
        true,
        false,
    ),
    (
        "clutch_play",
        "Clutch Play",
        "A play that turned a fight around.",
        "flame",
        "recognition",
        None,
        "seasonal",
        "manual",
        None,
        None,
        75,
        false,
        true,
    ),
    // Permanent, automatic.
    (
        "first_blood",
        "First Blood",
        "Your first recorded kill.",
        "droplet",
        "combat",
        None,
        "permanent",
        "auto",
        Some("lifetime_kills"),
        Some(1),
        10,
        false,
        false,
    ),
    (
        "slayer_1",
        "Slayer I",
        "100 kills.",
        "swords",
        "combat",
        Some(1),
        "permanent",
        "auto",
        Some("lifetime_kills"),
        Some(100),
        25,
        false,
        false,
    ),
    (
        "slayer_2",
        "Slayer II",
        "1,000 kills.",
        "swords",
        "combat",
        Some(2),
        "permanent",
        "auto",
        Some("lifetime_kills"),
        Some(1000),
        50,
        false,
        false,
    ),
    (
        "slayer_3",
        "Slayer III",
        "5,000 kills.",
        "swords",
        "combat",
        Some(3),
        "permanent",
        "auto",
        Some("lifetime_kills"),
        Some(5000),
        100,
        false,
        false,
    ),
    (
        "slayer_4",
        "Slayer IV",
        "20,000 kills.",
        "swords",
        "combat",
        Some(4),
        "permanent",
        "auto",
        Some("lifetime_kills"),
        Some(20000),
        200,
        true,
        false,
    ),
    (
        "fame_hunter_1",
        "Fame Hunter I",
        "1M kill fame.",
        "gem",
        "combat",
        Some(1),
        "permanent",
        "auto",
        Some("lifetime_kill_fame"),
        Some(1_000_000),
        25,
        false,
        false,
    ),
    (
        "fame_hunter_2",
        "Fame Hunter II",
        "10M kill fame.",
        "gem",
        "combat",
        Some(2),
        "permanent",
        "auto",
        Some("lifetime_kill_fame"),
        Some(10_000_000),
        50,
        false,
        false,
    ),
    (
        "fame_hunter_3",
        "Fame Hunter III",
        "100M kill fame.",
        "gem",
        "combat",
        Some(3),
        "permanent",
        "auto",
        Some("lifetime_kill_fame"),
        Some(100_000_000),
        100,
        false,
        false,
    ),
    (
        "reporting_for_duty_1",
        "Reporting for Duty I",
        "Fought in 10 battles.",
        "shield",
        "attendance",
        Some(1),
        "permanent",
        "auto",
        Some("lifetime_battles"),
        Some(10),
        25,
        false,
        false,
    ),
    (
        "reporting_for_duty_2",
        "Reporting for Duty II",
        "Fought in 50 battles.",
        "shield",
        "attendance",
        Some(2),
        "permanent",
        "auto",
        Some("lifetime_battles"),
        Some(50),
        50,
        false,
        false,
    ),
    (
        "reporting_for_duty_3",
        "Reporting for Duty III",
        "Fought in 200 battles.",
        "shield",
        "attendance",
        Some(3),
        "permanent",
        "auto",
        Some("lifetime_battles"),
        Some(200),
        100,
        false,
        false,
    ),
    (
        "reporting_for_duty_4",
        "Reporting for Duty IV",
        "Fought in 500 battles.",
        "shield",
        "attendance",
        Some(4),
        "permanent",
        "auto",
        Some("lifetime_battles"),
        Some(500),
        200,
        true,
        false,
    ),
    (
        "organizer_1",
        "Organizer I",
        "Ran 10 events to completion.",
        "flag",
        "leadership",
        Some(1),
        "permanent",
        "auto",
        Some("lifetime_events_organized"),
        Some(10),
        25,
        false,
        false,
    ),
    (
        "organizer_2",
        "Organizer II",
        "Ran 50 events to completion.",
        "flag",
        "leadership",
        Some(2),
        "permanent",
        "auto",
        Some("lifetime_events_organized"),
        Some(50),
        50,
        false,
        false,
    ),
    (
        "organizer_3",
        "Organizer III",
        "Ran 200 events to completion.",
        "flag",
        "leadership",
        Some(3),
        "permanent",
        "auto",
        Some("lifetime_events_organized"),
        Some(200),
        100,
        true,
        false,
    ),
    (
        "split_master_1",
        "Split Master I",
        "Organized 10 completed splits.",
        "scale",
        "leadership",
        Some(1),
        "permanent",
        "auto",
        Some("lifetime_splits_organized"),
        Some(10),
        25,
        false,
        false,
    ),
    (
        "split_master_2",
        "Split Master II",
        "Organized 50 completed splits.",
        "scale",
        "leadership",
        Some(2),
        "permanent",
        "auto",
        Some("lifetime_splits_organized"),
        Some(50),
        50,
        false,
        false,
    ),
    (
        "weapon_master_1",
        "Weapon Master I",
        "1 weapon certified by an officer.",
        "sword",
        "skill",
        Some(1),
        "permanent",
        "auto",
        Some("lifetime_certified_weapons"),
        Some(1),
        25,
        false,
        false,
    ),
    (
        "weapon_master_2",
        "Weapon Master II",
        "5 weapons certified by an officer.",
        "sword",
        "skill",
        Some(2),
        "permanent",
        "auto",
        Some("lifetime_certified_weapons"),
        Some(5),
        50,
        false,
        false,
    ),
    (
        "weapon_master_3",
        "Weapon Master III",
        "10 weapons certified by an officer.",
        "sword",
        "skill",
        Some(3),
        "permanent",
        "auto",
        Some("lifetime_certified_weapons"),
        Some(10),
        100,
        false,
        false,
    ),
    (
        "seasoned_1",
        "Seasoned I",
        "Earned XP in 1 season.",
        "hourglass",
        "loyalty",
        Some(1),
        "permanent",
        "auto",
        Some("lifetime_seasons"),
        Some(1),
        10,
        false,
        false,
    ),
    (
        "seasoned_2",
        "Seasoned II",
        "Earned XP in 3 seasons.",
        "hourglass",
        "loyalty",
        Some(2),
        "permanent",
        "auto",
        Some("lifetime_seasons"),
        Some(3),
        25,
        false,
        false,
    ),
    (
        "seasoned_3",
        "Seasoned III",
        "Earned XP in 5 seasons.",
        "hourglass",
        "loyalty",
        Some(3),
        "permanent",
        "auto",
        Some("lifetime_seasons"),
        Some(5),
        50,
        false,
        false,
    ),
    (
        "loyal_1",
        "Loyal: 1 year",
        "A member for one year.",
        "heart",
        "loyalty",
        Some(1),
        "permanent",
        "auto",
        Some("membership_days"),
        Some(365),
        25,
        false,
        false,
    ),
    (
        "loyal_2",
        "Loyal: 2 years",
        "A member for two years.",
        "heart",
        "loyalty",
        Some(2),
        "permanent",
        "auto",
        Some("membership_days"),
        Some(730),
        50,
        false,
        false,
    ),
    (
        "loyal_3",
        "Loyal: 3 years",
        "A member for three years.",
        "heart",
        "loyalty",
        Some(3),
        "permanent",
        "auto",
        Some("membership_days"),
        Some(1095),
        100,
        true,
        false,
    ),
    (
        "chatterbox",
        "Chatterbox",
        "10,000 messages that earned XP.",
        "message-circle",
        "community",
        None,
        "permanent",
        "auto",
        Some("lifetime_messages"),
        Some(10000),
        25,
        false,
        false,
    ),
    // Permanent, manual.
    (
        "castle_taker",
        "Castle Taker",
        "Took a castle with the guild.",
        "castle",
        "conquest",
        None,
        "permanent",
        "manual",
        None,
        None,
        100,
        true,
        false,
    ),
    (
        "castle_defender",
        "Castle Defender",
        "Defended a castle with the guild.",
        "castle",
        "conquest",
        None,
        "permanent",
        "manual",
        None,
        None,
        100,
        true,
        false,
    ),
    (
        "territory_conqueror",
        "Territory Conqueror",
        "Conquered a territory with the guild.",
        "map",
        "conquest",
        None,
        "permanent",
        "manual",
        None,
        None,
        150,
        true,
        false,
    ),
    (
        "crystal_champion",
        "Crystal Champion",
        "Won a Crystal League match.",
        "diamond",
        "conquest",
        None,
        "permanent",
        "manual",
        None,
        None,
        100,
        true,
        false,
    ),
    (
        "hellgate_hero",
        "Hellgate Hero",
        "Cleared a hard Hellgate.",
        "flame",
        "pve",
        None,
        "permanent",
        "manual",
        None,
        None,
        75,
        false,
        false,
    ),
    (
        "avalonian_delver",
        "Avalonian Delver",
        "Cleared an Avalonian Road dungeon.",
        "compass",
        "pve",
        None,
        "permanent",
        "manual",
        None,
        None,
        75,
        false,
        false,
    ),
    (
        "mammoth_hunter",
        "Mammoth Hunter",
        "Took part in a mammoth hunt.",
        "target",
        "pve",
        None,
        "permanent",
        "manual",
        None,
        None,
        50,
        false,
        false,
    ),
    (
        "founder",
        "Founder",
        "One of the founding members of the guild.",
        "landmark",
        "recognition",
        None,
        "permanent",
        "manual",
        None,
        None,
        0,
        true,
        false,
    ),
];

/// Migration for the achievement tables.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(AchievementDefinitions::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(AchievementDefinitions::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::Key)
                            .string_len(48)
                            .not_null()
                            .unique_key(),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::Name)
                            .string_len(60)
                            .not_null(),
                    )
                    .col(ColumnDef::new(AchievementDefinitions::Description).string_len(280))
                    .col(ColumnDef::new(AchievementDefinitions::Icon).string_len(40))
                    .col(
                        ColumnDef::new(AchievementDefinitions::Category)
                            .string_len(24)
                            .not_null(),
                    )
                    .col(ColumnDef::new(AchievementDefinitions::Tier).integer())
                    .col(
                        ColumnDef::new(AchievementDefinitions::Scope)
                            .string_len(12)
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::Kind)
                            .string_len(8)
                            .not_null(),
                    )
                    .col(ColumnDef::new(AchievementDefinitions::Metric).string_len(32))
                    .col(ColumnDef::new(AchievementDefinitions::Threshold).big_integer())
                    .col(
                        ColumnDef::new(AchievementDefinitions::XpReward)
                            .integer()
                            .not_null()
                            .default(0),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::Hidden)
                            .boolean()
                            .not_null()
                            .default(false),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::Repeatable)
                            .boolean()
                            .not_null()
                            .default(false),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::Announce)
                            .boolean()
                            .not_null()
                            .default(false),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::ArchivedAt)
                            .timestamp_with_time_zone(),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::BackfilledAt)
                            .timestamp_with_time_zone(),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .col(
                        ColumnDef::new(AchievementDefinitions::UpdatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .col(ColumnDef::new(AchievementDefinitions::UpdatedByUserId).big_integer())
                    .to_owned(),
            )
            .await?;

        manager
            .create_table(
                Table::create()
                    .table(UserAchievements::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(UserAchievements::Id)
                            .big_integer()
                            .not_null()
                            .auto_increment()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(UserAchievements::UserId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(UserAchievements::DefinitionId)
                            .big_integer()
                            .not_null(),
                    )
                    .col(ColumnDef::new(UserAchievements::SeasonId).big_integer())
                    .col(
                        ColumnDef::new(UserAchievements::EarnedAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(UserAchievements::Source)
                            .string_len(12)
                            .not_null(),
                    )
                    .col(ColumnDef::new(UserAchievements::GrantedByUserId).big_integer())
                    .col(ColumnDef::new(UserAchievements::Reason).string_len(280))
                    .col(
                        ColumnDef::new(UserAchievements::GrantKey)
                            .string_len(96)
                            .not_null()
                            .unique_key(),
                    )
                    .col(
                        ColumnDef::new(UserAchievements::XpAwarded)
                            .big_integer()
                            .not_null()
                            .default(0),
                    )
                    .col(ColumnDef::new(UserAchievements::RevokedAt).timestamp_with_time_zone())
                    .col(ColumnDef::new(UserAchievements::RevokedByUserId).big_integer())
                    .col(ColumnDef::new(UserAchievements::RevokeReason).string_len(280))
                    .col(
                        ColumnDef::new(UserAchievements::Blocked)
                            .boolean()
                            .not_null()
                            .default(false),
                    )
                    .col(
                        ColumnDef::new(UserAchievements::AnnounceState)
                            .string_len(12)
                            .not_null()
                            .default("none"),
                    )
                    .col(
                        ColumnDef::new(UserAchievements::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .default(Expr::current_timestamp()),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .from(UserAchievements::Table, UserAchievements::DefinitionId)
                            .to(AchievementDefinitions::Table, AchievementDefinitions::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_user_achievements_user")
                    .table(UserAchievements::Table)
                    .col(UserAchievements::UserId)
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("idx_user_achievements_announce")
                    .table(UserAchievements::Table)
                    .col(UserAchievements::AnnounceState)
                    .to_owned(),
            )
            .await?;

        manager
            .alter_table(
                Table::alter()
                    .table(ProgressionSettings::Table)
                    .add_column(
                        ColumnDef::new(ProgressionSettings::DiscordAchievementsChannelId)
                            .string_len(20),
                    )
                    .to_owned(),
            )
            .await?;

        let db = manager.get_connection();
        for (
            key,
            name,
            description,
            icon,
            category,
            tier,
            scope,
            kind,
            metric,
            threshold,
            xp,
            announce,
            repeatable,
        ) in CATALOG
        {
            let insert = Query::insert()
                .into_table(AchievementDefinitions::Table)
                .columns([
                    AchievementDefinitions::Key,
                    AchievementDefinitions::Name,
                    AchievementDefinitions::Description,
                    AchievementDefinitions::Icon,
                    AchievementDefinitions::Category,
                    AchievementDefinitions::Tier,
                    AchievementDefinitions::Scope,
                    AchievementDefinitions::Kind,
                    AchievementDefinitions::Metric,
                    AchievementDefinitions::Threshold,
                    AchievementDefinitions::XpReward,
                    AchievementDefinitions::Announce,
                    AchievementDefinitions::Repeatable,
                ])
                .values_panic([
                    (*key).into(),
                    (*name).into(),
                    (*description).into(),
                    (*icon).into(),
                    (*category).into(),
                    (*tier).into(),
                    (*scope).into(),
                    (*kind).into(),
                    metric.map(str::to_owned).into(),
                    (*threshold).into(),
                    (*xp).into(),
                    (*announce).into(),
                    (*repeatable).into(),
                ])
                .to_owned();
            manager.exec_stmt(insert).await?;
        }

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
        db.execute_unprepared("DELETE FROM progression_xp_ledger WHERE source = 'achievement'")
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(ProgressionSettings::Table)
                    .drop_column(ProgressionSettings::DiscordAchievementsChannelId)
                    .to_owned(),
            )
            .await?;
        manager
            .drop_table(Table::drop().table(UserAchievements::Table).to_owned())
            .await?;
        manager
            .drop_table(
                Table::drop()
                    .table(AchievementDefinitions::Table)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum ProgressionSettings {
    Table,
    DiscordAchievementsChannelId,
}

#[derive(DeriveIden)]
enum AchievementDefinitions {
    Table,
    Id,
    Key,
    Name,
    Description,
    Icon,
    Category,
    Tier,
    Scope,
    Kind,
    Metric,
    Threshold,
    XpReward,
    Hidden,
    Repeatable,
    Announce,
    ArchivedAt,
    BackfilledAt,
    CreatedAt,
    UpdatedAt,
    UpdatedByUserId,
}

#[derive(DeriveIden)]
enum UserAchievements {
    Table,
    Id,
    UserId,
    DefinitionId,
    SeasonId,
    EarnedAt,
    Source,
    GrantedByUserId,
    Reason,
    GrantKey,
    XpAwarded,
    RevokedAt,
    RevokedByUserId,
    RevokeReason,
    Blocked,
    AnnounceState,
    CreatedAt,
}
