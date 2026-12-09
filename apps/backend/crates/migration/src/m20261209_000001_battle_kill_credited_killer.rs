//! Stores who really killed: the upstream `Killer` is only the last hit (often a healer or a
//! bystander), so analytics such as "who kills us, with what" read these columns instead.

use sea_orm_migration::prelude::*;

/// Adds the nullable `battle_kills.credited_*` columns. Kills stored earlier keep them empty
/// until their battle is derived again.
#[derive(DeriveMigrationName)]
pub struct Migration;

const COLUMNS: [BattleKills; 5] = [
    BattleKills::CreditedPlayerKey,
    BattleKills::CreditedPlayerName,
    BattleKills::CreditedGuildName,
    BattleKills::CreditedAllianceName,
    BattleKills::CreditedMainHandItemId,
];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // One column per statement: SQLite cannot add several in one ALTER TABLE.
        for column in COLUMNS {
            manager
                .alter_table(
                    Table::alter()
                        .table(BattleKills::Table)
                        .add_column(ColumnDef::new(column).string().null())
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        for column in COLUMNS {
            manager
                .alter_table(
                    Table::alter()
                        .table(BattleKills::Table)
                        .drop_column(column)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}

#[derive(DeriveIden, Clone, Copy)]
enum BattleKills {
    Table,
    CreditedPlayerKey,
    CreditedPlayerName,
    CreditedGuildName,
    CreditedAllianceName,
    CreditedMainHandItemId,
}
