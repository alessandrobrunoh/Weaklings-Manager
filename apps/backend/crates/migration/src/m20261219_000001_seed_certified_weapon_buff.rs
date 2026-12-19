//! Seeds the `certified_weapon` system buff.
//!
//! A member who plays a weapon an officer certified them on (seat build of the linked event, or
//! their primary sign-up build) gets a small split-weight bonus, paid by the other participants
//! like every split buff. The rule applies it, nobody assigns it by hand; an admin can tune the
//! value, set it to 0 or archive it to switch it off.

use sea_orm_migration::prelude::*;

/// Migration step seeding the certified weapon buff definition.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "INSERT INTO buff_definitions \
                 (key, name, description, icon, kind, target, value_percent, max_percent, stacking, \
                  default_duration_days, officer_assignable) VALUES \
                 ('certified_weapon', 'Certified Weapon', 'Paid on a split when you played a weapon an officer certified you on.', 'badge-check', 'buff', 'split_weight', 2, NULL, 'unique', NULL, FALSE) \
                 ON CONFLICT (key) DO NOTHING",
            )
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        db.execute_unprepared(
            "DELETE FROM buff_assignments WHERE definition_id IN \
             (SELECT id FROM buff_definitions WHERE key = 'certified_weapon')",
        )
        .await?;
        db.execute_unprepared("DELETE FROM buff_definitions WHERE key = 'certified_weapon'")
            .await?;
        Ok(())
    }
}
