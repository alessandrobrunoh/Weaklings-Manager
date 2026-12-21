//! Who the Guild Pass counts.
//!
//! A member counts when they are still in the guild's Discord (`users.active`), hold the guild
//! role (when one is configured), are not blocked and are not exempt. Everyone else is left out
//! of every ranking, member count and reward list of the Pass, whatever XP their account holds.

use std::collections::HashSet;

use sea_orm::sea_query::Query;
use sea_orm::{ColumnTrait, Condition, DatabaseConnection};

use backend_core::errors::AppError;
use backend_entities::progression::{ProgressionAccountColumn, ProgressionSettingModel};
use backend_entities::users::{Column as UserColumn, Entity as UserEntity, Model as UserModel};
use backend_identity::albion::discord_guild_role::guild_role_id;

/// `users.discord_role_ids` of a guild member in the migrated test database, whose default `User`
/// role is linked to this Discord role.
#[cfg(test)]
pub(crate) const TEST_GUILD_MEMBER_ROLES: &str = r#"["222333444555666777"]"#;

/// The Pass membership rule, loaded once per request.
#[derive(Debug, Clone, Default)]
pub(crate) struct PassMembers {
    exempt: HashSet<i64>,
    /// The Discord role that marks a guild member. `None` when none is configured: then every
    /// active member counts.
    guild_role_id: Option<String>,
}

impl PassMembers {
    /// Reads the exemptions and the configured guild role.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Database`] when the settings, roles or members cannot be read.
    pub(crate) async fn load(
        db: &DatabaseConnection,
        settings: &ProgressionSettingModel,
    ) -> Result<Self, AppError> {
        Ok(Self {
            exempt: super::exempt::exempt_user_ids(db, settings).await?,
            // Only a snowflake can match a member's roles; anything else is treated as unset.
            guild_role_id: guild_role_id(db)
                .await?
                .filter(|id| id.chars().all(|c| c.is_ascii_digit())),
        })
    }

    /// Whether the member is exempt from the Pass.
    pub(crate) fn is_exempt(&self, user_id: i64) -> bool {
        self.exempt.contains(&user_id)
    }

    /// Whether the Pass counts this member.
    pub(crate) fn counts(&self, user: &UserModel) -> bool {
        user.active
            && user.blocked_at.is_none()
            && !self.is_exempt(user.id)
            && self.guild_role_id.as_deref().is_none_or(|role_id| {
                serde_json::from_str::<Vec<String>>(&user.discord_role_ids)
                    .unwrap_or_default()
                    .iter()
                    .any(|id| id == role_id)
            })
    }

    /// The same rule as [`Self::counts`], as a filter on progression accounts.
    pub(crate) fn accounts(&self) -> Condition {
        let mut members = Query::select()
            .column(UserColumn::Id)
            .from(UserEntity)
            .and_where(UserColumn::Active.eq(true))
            .and_where(UserColumn::BlockedAt.is_null())
            .to_owned();
        if let Some(role_id) = &self.guild_role_id {
            // `discord_role_ids` is a JSON array of quoted snowflakes, and a snowflake is digits
            // only, so the quoted id matches exactly that role and holds no LIKE wildcard.
            members.and_where(UserColumn::DiscordRoleIds.like(format!("%\"{role_id}\"%")));
        }
        Condition::all()
            .add(ProgressionAccountColumn::UserId.in_subquery(members))
            .add(ProgressionAccountColumn::UserId.is_not_in(self.exempt.iter().copied()))
    }
}
