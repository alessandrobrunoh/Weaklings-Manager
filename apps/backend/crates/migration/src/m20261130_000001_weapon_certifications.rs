//! Officer weapon certifications, and the move from three declared levels to two.
//!
//! * `user_weapons` gains `certified`, `certified_by_user_id` and `certified_at`. A certified
//!   weapon is one an officer vouches the member can play; the member cannot set or clear it.
//! * Members now declare a weapon as `basic` (shown as "Base") or `main`. Every stored `good`
//!   becomes `basic`: certification is now the strong signal, so a self-declared "good" is not
//!   promoted to the member's main.
//! * `users.weapons.certify` is granted to the Admin and Officer roles and to every role that
//!   already manages members' weapons.

use sea_orm_migration::prelude::*;

/// The permission that lets an officer certify a member's weapon.
const CERTIFY_PERMISSION: &str = "users.weapons.certify";

/// Migration for weapon certifications.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // One column per statement: SQLite cannot add several in one ALTER TABLE.
        manager
            .alter_table(
                Table::alter()
                    .table(UserWeapons::Table)
                    .add_column(
                        ColumnDef::new(UserWeapons::Certified)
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
                    .table(UserWeapons::Table)
                    .add_column(ColumnDef::new(UserWeapons::CertifiedByUserId).big_integer())
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(UserWeapons::Table)
                    .add_column(
                        ColumnDef::new(UserWeapons::CertifiedAt).timestamp_with_time_zone(),
                    )
                    .to_owned(),
            )
            .await?;

        let db = manager.get_connection();
        db.execute_unprepared(
            "UPDATE user_weapons SET proficiency = 'basic' WHERE proficiency = 'good'",
        )
        .await?;
        db.execute_unprepared(&format!(
            "INSERT INTO role_permissions (role_id, permission) \
             SELECT DISTINCT id, '{CERTIFY_PERMISSION}' FROM roles \
             WHERE name IN ('Admin', 'Officer') \
             ON CONFLICT DO NOTHING"
        ))
        .await?;
        db.execute_unprepared(&format!(
            "INSERT INTO role_permissions (role_id, permission) \
             SELECT DISTINCT role_id, '{CERTIFY_PERMISSION}' FROM role_permissions \
             WHERE permission = 'users.weapons.manage' \
             ON CONFLICT DO NOTHING"
        ))
        .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(&format!(
                "DELETE FROM role_permissions WHERE permission = '{CERTIFY_PERMISSION}'"
            ))
            .await?;
        for column in [
            UserWeapons::CertifiedAt,
            UserWeapons::CertifiedByUserId,
            UserWeapons::Certified,
        ] {
            manager
                .alter_table(
                    Table::alter()
                        .table(UserWeapons::Table)
                        .drop_column(column)
                        .to_owned(),
                )
                .await?;
        }
        Ok(())
    }
}

#[derive(DeriveIden)]
enum UserWeapons {
    Table,
    Certified,
    CertifiedByUserId,
    CertifiedAt,
}

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, Database, DatabaseConnection, Statement};
    use sea_orm_migration::MigratorTrait;

    use super::*;

    async fn exec(db: &DatabaseConnection, sql: &str) {
        db.execute_unprepared(sql).await.expect(sql);
    }

    async fn strings(db: &DatabaseConnection, sql: &str) -> Vec<String> {
        db.query_all(Statement::from_string(db.get_database_backend(), sql.to_string()))
            .await
            .expect(sql)
            .into_iter()
            .map(|row| row.try_get_by_index::<String>(0).expect("string column"))
            .collect()
    }

    #[tokio::test]
    async fn good_becomes_basic_and_officers_get_the_certify_permission() {
        let db = Database::connect("sqlite::memory:").await.expect("db");
        let steps = crate::Migrator::migrations()
            .iter()
            .position(|migration| migration.name() == Migration.name())
            .expect("migration must be registered");
        let steps = <u32 as TryFrom<usize>>::try_from(steps).expect("step count");
        crate::Migrator::up(&db, Some(steps))
            .await
            .expect("preceding migrations");

        exec(
            &db,
            "INSERT INTO users (id, username, email, role, discord_role_ids, provisioned_via) \
             VALUES (1, 'member', 'member@example.invalid', 'Member', '[]', 'discord')",
        )
        .await;
        for (key, level) in [("weapon:A", "'good'"), ("weapon:B", "'main'"), ("weapon:C", "NULL")] {
            exec(
                &db,
                &format!(
                    "INSERT INTO user_weapons (user_id, weapon_key, proficiency, locked) \
                     VALUES (1, '{key}', {level}, false)"
                ),
            )
            .await;
        }
        exec(
            &db,
            "INSERT INTO roles (id, name, priority) VALUES ('custom', 'Quartermaster', 1)",
        )
        .await;
        exec(
            &db,
            "INSERT INTO role_permissions (role_id, permission) \
             VALUES ('custom', 'users.weapons.manage')",
        )
        .await;

        crate::Migrator::up(&db, Some(1))
            .await
            .expect("this migration");

        assert_eq!(
            strings(
                &db,
                "SELECT COALESCE(proficiency, '-') FROM user_weapons ORDER BY weapon_key"
            )
            .await,
            ["basic", "main", "-"]
        );
        assert_eq!(
            strings(
                &db,
                "SELECT CAST(certified AS TEXT) FROM user_weapons GROUP BY certified"
            )
            .await
            .len(),
            1,
            "every existing row starts uncertified"
        );
        let holders = strings(
            &db,
            "SELECT r.name FROM role_permissions rp JOIN roles r ON r.id = rp.role_id \
             WHERE rp.permission = 'users.weapons.certify' ORDER BY r.name",
        )
        .await;
        assert!(holders.iter().any(|name| name == "Quartermaster"), "{holders:?}");
        assert!(holders.iter().any(|name| name == "Admin"), "{holders:?}");
    }
}
