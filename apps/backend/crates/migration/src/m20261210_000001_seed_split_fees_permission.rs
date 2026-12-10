//! Seeds `splits.fees.edit` onto the Admin role.
//!
//! The guild fee and the market tax of a split come from the guild settings. Only holders of
//! `splits.fees.edit` may type other values when creating or editing a split; everyone else gets
//! the guild defaults, enforced by the split routes. Admins keep the ability they had; Officers
//! and members lose it until an admin grants the permission in the matrix.

use sea_orm_migration::prelude::*;

/// Permissions seeded by this migration with the roles that receive them.
const PERMISSIONS: &[(&str, &str)] = &[("splits.fees.edit", "'Admin'")];

/// Migration step seeding the split fee override permission.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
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
        Ok(())
    }
}
