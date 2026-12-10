//! Tabs become a first-class place: where they are (city island or hideout), whether they are
//! occupied, and which guild fee a split stored there pays.
//!
//! * `split_islands.kind` (`city` | `hideout`, default `city`) and `split_islands.zone` (free text,
//!   the hideout's zone). A hideout has no royal city: its `city` is stored as an empty string,
//!   because `ALTER COLUMN … DROP NOT NULL` is not portable to `SQLite`.
//! * `split_island_tabs.occupied` with who changed it and when. Tabs that hold an open split
//!   today start occupied.
//! * `guild_settings.city_split_fee` / `hideout_split_fee`: the guild fee a split takes from the
//!   location of its tab. Both start at the guild's current default fee, so nothing changes until
//!   an admin sets them.
//! * `splits.tabs.manage` (mark a tab free or occupied) goes to Admin and Officer.
//!
//! One `ALTER` per column keeps the migration SQLite-safe.

use sea_orm_migration::prelude::*;

/// Permissions seeded by this migration with the roles that receive them.
const PERMISSIONS: &[(&str, &str)] = &[("splits.tabs.manage", "'Admin', 'Officer'")];

/// Migration step adding tab locations, occupancy and per-location fees.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(SplitIslands::Table)
                    .add_column(
                        ColumnDef::new(SplitIslands::Kind)
                            .string()
                            .not_null()
                            .default("city"),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(SplitIslands::Table)
                    .add_column(ColumnDef::new(SplitIslands::Zone).string().null())
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(SplitIslandTabs::Table)
                    .add_column(
                        ColumnDef::new(SplitIslandTabs::Occupied)
                            .boolean()
                            .not_null()
                            .default(false),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(SplitIslandTabs::Table)
                    .add_column(
                        ColumnDef::new(SplitIslandTabs::StatusChangedAt)
                            .timestamp_with_time_zone()
                            .null(),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(SplitIslandTabs::Table)
                    .add_column(
                        ColumnDef::new(SplitIslandTabs::StatusChangedBy)
                            .big_integer()
                            .null(),
                    )
                    .to_owned(),
            )
            .await?;
        for column in [GuildSettings::CitySplitFee, GuildSettings::HideoutSplitFee] {
            manager
                .alter_table(
                    Table::alter()
                        .table(GuildSettings::Table)
                        .add_column(
                            ColumnDef::new(column)
                                .decimal_len(5, 2)
                                .not_null()
                                .default(15),
                        )
                        .to_owned(),
                )
                .await?;
        }

        let db = manager.get_connection();
        db.execute_unprepared(
            "UPDATE guild_settings SET city_split_fee = default_split_fee, \
             hideout_split_fee = default_split_fee",
        )
        .await?;
        db.execute_unprepared(
            "UPDATE split_island_tabs SET occupied = TRUE WHERE id IN (\
             SELECT island_tab_id FROM splits WHERE island_tab_id IS NOT NULL \
             AND status IN ('pending', 'awaiting_event') AND archived_at IS NULL)",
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
        for column in [GuildSettings::HideoutSplitFee, GuildSettings::CitySplitFee] {
            manager
                .alter_table(
                    Table::alter()
                        .table(GuildSettings::Table)
                        .drop_column(column)
                        .to_owned(),
                )
                .await?;
        }
        for column in [
            SplitIslandTabs::StatusChangedBy,
            SplitIslandTabs::StatusChangedAt,
            SplitIslandTabs::Occupied,
        ] {
            manager
                .alter_table(
                    Table::alter()
                        .table(SplitIslandTabs::Table)
                        .drop_column(column)
                        .to_owned(),
                )
                .await?;
        }
        for column in [SplitIslands::Zone, SplitIslands::Kind] {
            manager
                .alter_table(
                    Table::alter()
                        .table(SplitIslands::Table)
                        .drop_column(column)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}

#[derive(DeriveIden)]
enum SplitIslands {
    Table,
    Kind,
    Zone,
}

#[derive(DeriveIden)]
enum SplitIslandTabs {
    Table,
    Occupied,
    StatusChangedAt,
    StatusChangedBy,
}

#[derive(DeriveIden, Clone, Copy)]
enum GuildSettings {
    Table,
    CitySplitFee,
    HideoutSplitFee,
}
