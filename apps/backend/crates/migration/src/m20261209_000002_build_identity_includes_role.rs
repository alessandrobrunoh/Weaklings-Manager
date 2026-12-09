//! Adds the role to a build's identity.
//!
//! Until this migration a creator could hold one "Heavy Mace" per category, whatever its role.
//! Identity is now `(created_by, name, category_id, role, version)`, so the same creator can keep a
//! "Heavy Mace" tank next to a "Heavy Mace" support. Comps have no role and keep
//! `(created_by, name, category_id, version)`.
//!
//! Widening the unique index cannot create a duplicate, so `up` needs no pre-flight. Existing rows
//! are not rewritten: versions of one name that carry different roles (a role used to be edited on
//! one version only) now read as one group per role.
//!
//! `down` narrows the index again, so it first refuses when one creator holds the same name,
//! category and version under two roles, naming the rows to fix.

use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::{ConnectionTrait, Statement};

/// Migration step adding `role` to the builds identity index.
#[derive(DeriveMigrationName)]
pub struct Migration;

const TABLE: &str = "builds";
const OLD_INDEX: &str = "idx_builds_creator_name_category_version_unique";
const NEW_INDEX: &str = "idx_builds_creator_name_category_role_version_unique";

/// Fails the rollback when one creator holds the same `(name, category, version)` under two roles.
async fn assert_no_role_homonyms(manager: &SchemaManager<'_>) -> Result<(), DbErr> {
    let db = manager.get_connection();
    let backend = manager.get_database_backend();
    let rows = db
        .query_all(Statement::from_string(
            backend,
            format!("SELECT id, created_by, name, category_id, version FROM {TABLE}"),
        ))
        .await?;

    // The outgoing index compares names exactly, so the rollback check does too.
    let mut seen: std::collections::HashMap<(i64, String, i64, i32), i64> =
        std::collections::HashMap::new();
    let mut clashes: Vec<String> = Vec::new();
    for row in rows {
        let id: i64 = row.try_get_by_index(0)?;
        let created_by: i64 = row.try_get_by_index(1)?;
        let name: String = row.try_get_by_index(2)?;
        let category_id: i64 = row.try_get_by_index(3)?;
        let version: i32 = row.try_get_by_index(4)?;
        let key = (created_by, name.clone(), category_id, version);
        if let Some(first) = seen.get(&key) {
            clashes.push(format!(
                "#{first} and #{id} both named {name:?} v{version} by user {created_by}"
            ));
        } else {
            seen.insert(key, id);
        }
    }

    if clashes.is_empty() {
        return Ok(());
    }

    Err(DbErr::Custom(format!(
        "cannot make {TABLE} unique by (created_by, name, category, version) again: {} build(s) \
         share a name under different roles — {}. Rename or delete them, then re-run the rollback.",
        clashes.len(),
        clashes.join("; ")
    )))
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_index(
                Index::drop()
                    .name(OLD_INDEX)
                    .table(Alias::new(TABLE))
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name(NEW_INDEX)
                    .table(Alias::new(TABLE))
                    .col(Alias::new("created_by"))
                    .col(Alias::new("name"))
                    .col(Alias::new("category_id"))
                    .col(Alias::new("role"))
                    .col(Alias::new("version"))
                    .unique()
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        assert_no_role_homonyms(manager).await?;
        manager
            .drop_index(
                Index::drop()
                    .name(NEW_INDEX)
                    .table(Alias::new(TABLE))
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name(OLD_INDEX)
                    .table(Alias::new(TABLE))
                    .col(Alias::new("created_by"))
                    .col(Alias::new("name"))
                    .col(Alias::new("category_id"))
                    .col(Alias::new("version"))
                    .unique()
                    .to_owned(),
            )
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{Database, DatabaseConnection};
    use sea_orm_migration::{MigrationName, MigratorTrait};

    async fn db_before_this_migration() -> DatabaseConnection {
        let db = Database::connect("sqlite::memory:")
            .await
            .expect("failed to connect to the test database");
        let all = crate::Migrator::migrations();
        let steps = all
            .iter()
            .position(|migration| migration.name() == Migration.name())
            .expect("this migration must be registered in the migrator");
        crate::Migrator::up(&db, Some(steps as u32))
            .await
            .expect("failed to run the preceding migrations");

        for statement in [
            "INSERT INTO users (id, username, email, role, created_at) VALUES (1, 'alice', \
             'alice@example.com', 'Admin', '2026-12-09T00:00:00+00:00')",
            "INSERT INTO build_categories (id, name, slug, created_at) VALUES (1, 'Mace', \
             'mace', '2026-12-09T00:00:00+00:00')",
        ] {
            let backend = db.get_database_backend();
            db.execute(Statement::from_string(backend, statement.to_string()))
                .await
                .expect("failed to seed the migration test fixtures");
        }

        db
    }

    async fn insert_build(
        db: &DatabaseConnection,
        id: i64,
        role: &str,
        version: i32,
    ) -> Result<(), DbErr> {
        let backend = db.get_database_backend();
        db.execute(Statement::from_string(
            backend,
            format!(
                "INSERT INTO builds (id, name, role, category_id, created_by, created_at, \
                 updated_at, version) VALUES ({id}, 'Heavy Mace', '{role}', 1, 1, \
                 '2026-12-09T00:00:00+00:00', '2026-12-09T00:00:00+00:00', {version})"
            ),
        ))
        .await
        .map(|_| ())
    }

    #[tokio::test]
    async fn the_same_creator_may_reuse_a_name_under_another_role() {
        let db = db_before_this_migration().await;
        insert_build(&db, 1, "tank", 1).await.expect("first build");
        crate::Migrator::up(&db, Some(1))
            .await
            .expect("migration should apply");

        insert_build(&db, 2, "support", 1)
            .await
            .expect("another role is another identity");
        insert_build(&db, 3, "tank", 1)
            .await
            .expect_err("the same role and version is still a duplicate");
    }

    #[tokio::test]
    async fn rollback_refuses_role_homonyms() {
        let db = db_before_this_migration().await;
        crate::Migrator::up(&db, Some(1))
            .await
            .expect("migration should apply");
        insert_build(&db, 1, "tank", 1).await.expect("tank");
        insert_build(&db, 2, "support", 1).await.expect("support");

        let error = crate::Migrator::down(&db, Some(1))
            .await
            .expect_err("a role homonym must stop the rollback");
        let message = error.to_string();
        assert!(
            message.contains("#1") && message.contains("#2"),
            "{message}"
        );
    }

    #[tokio::test]
    async fn rollback_applies_without_role_homonyms() {
        let db = db_before_this_migration().await;
        crate::Migrator::up(&db, Some(1))
            .await
            .expect("migration should apply");
        insert_build(&db, 1, "tank", 1).await.expect("tank");
        insert_build(&db, 2, "tank", 2).await.expect("tank v2");

        crate::Migrator::down(&db, Some(1))
            .await
            .expect("rollback should apply");
    }
}
