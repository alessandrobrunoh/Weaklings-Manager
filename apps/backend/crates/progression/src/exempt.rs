//! Members exempt from the Guild Pass.
//!
//! Officers list gestionale roles and single members in the progression settings. A member is
//! exempt when they are on the member list, or hold one of the listed roles: either as their
//! highest role (`users.role`) or through the role's linked Discord role. Exempt members earn no
//! XP and are left out of every ranking, member count and reward of the Pass.

use std::collections::HashSet;

use backend_core::errors::AppError;
use backend_entities::auth::role;
use backend_entities::progression::ProgressionSettingModel;
use backend_entities::users::{Column as UserColumn, Entity as UserEntity, Model as UserModel};
use sea_orm::{ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter};

/// The exemption lists as stored in the settings.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exemptions {
    pub role_ids: Vec<String>,
    pub user_ids: Vec<i64>,
}

impl Exemptions {
    /// Reads both JSON lists; a malformed list counts as empty.
    #[must_use]
    pub fn from_settings(settings: &ProgressionSettingModel) -> Self {
        Self {
            role_ids: serde_json::from_str(&settings.pass_exempt_role_ids_json).unwrap_or_default(),
            user_ids: serde_json::from_str(&settings.pass_exempt_user_ids_json).unwrap_or_default(),
        }
    }

    fn is_empty(&self) -> bool {
        self.role_ids.is_empty() && self.user_ids.is_empty()
    }
}

/// The roles an exemption matches on: their names and linked Discord role ids.
struct RoleMatch {
    names: HashSet<String>,
    discord_ids: HashSet<String>,
}

impl RoleMatch {
    async fn load<C: ConnectionTrait>(db: &C, role_ids: &[String]) -> Result<Self, AppError> {
        if role_ids.is_empty() {
            return Ok(Self {
                names: HashSet::new(),
                discord_ids: HashSet::new(),
            });
        }
        let roles = role::Entity::find()
            .filter(role::Column::Id.is_in(role_ids.iter().cloned()))
            .all(db)
            .await?;
        Ok(Self {
            names: roles.iter().map(|r| r.name.clone()).collect(),
            discord_ids: roles
                .into_iter()
                .filter_map(|r| r.discord_role_id)
                .collect(),
        })
    }

    fn matches(&self, user: &UserModel) -> bool {
        if self.names.contains(&user.role) {
            return true;
        }
        if self.discord_ids.is_empty() {
            return false;
        }
        serde_json::from_str::<Vec<String>>(&user.discord_role_ids)
            .unwrap_or_default()
            .iter()
            .any(|id| self.discord_ids.contains(id))
    }
}

/// Every exempt user id.
///
/// # Errors
///
/// Returns [`AppError::Database`] when the roles or members cannot be read.
pub async fn exempt_user_ids<C: ConnectionTrait>(
    db: &C,
    settings: &ProgressionSettingModel,
) -> Result<HashSet<i64>, AppError> {
    let exemptions = Exemptions::from_settings(settings);
    let mut exempt: HashSet<i64> = exemptions.user_ids.iter().copied().collect();
    if exemptions.role_ids.is_empty() {
        return Ok(exempt);
    }
    let roles = RoleMatch::load(db, &exemptions.role_ids).await?;
    for user in UserEntity::find().all(db).await? {
        if roles.matches(&user) {
            exempt.insert(user.id);
        }
    }
    Ok(exempt)
}

/// Whether one member is exempt.
///
/// # Errors
///
/// Returns [`AppError::Database`] when the roles cannot be read.
pub async fn is_exempt<C: ConnectionTrait>(
    db: &C,
    settings: &ProgressionSettingModel,
    user: &UserModel,
) -> Result<bool, AppError> {
    let exemptions = Exemptions::from_settings(settings);
    if exemptions.is_empty() {
        return Ok(false);
    }
    if exemptions.user_ids.contains(&user.id) {
        return Ok(true);
    }
    Ok(RoleMatch::load(db, &exemptions.role_ids)
        .await?
        .matches(user))
}

/// Checks the ids an officer submits: every role and member must exist. Returns the lists
/// deduplicated, in the order given.
///
/// # Errors
///
/// Returns [`AppError::Validation`] for an unknown role or member.
pub async fn validate<C: ConnectionTrait>(
    db: &C,
    role_ids: Option<&[String]>,
    user_ids: Option<&[i64]>,
) -> Result<(Option<Vec<String>>, Option<Vec<i64>>), AppError> {
    let roles = match role_ids {
        Some(ids) => {
            let mut seen = HashSet::new();
            let ids: Vec<String> = ids
                .iter()
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty() && seen.insert(id.clone()))
                .collect();
            let known: HashSet<String> = role::Entity::find()
                .filter(role::Column::Id.is_in(ids.clone()))
                .all(db)
                .await?
                .into_iter()
                .map(|r| r.id)
                .collect();
            if let Some(missing) = ids.iter().find(|id| !known.contains(*id)) {
                return Err(AppError::Validation(format!("unknown role {missing}")));
            }
            Some(ids)
        }
        None => None,
    };
    let users = match user_ids {
        Some(ids) => {
            let mut seen = HashSet::new();
            let ids: Vec<i64> = ids.iter().copied().filter(|id| seen.insert(*id)).collect();
            let known: HashSet<i64> = UserEntity::find()
                .filter(UserColumn::Id.is_in(ids.clone()))
                .all(db)
                .await?
                .into_iter()
                .map(|u| u.id)
                .collect();
            if let Some(missing) = ids.iter().find(|id| !known.contains(*id)) {
                return Err(AppError::Validation(format!("unknown member {missing}")));
            }
            Some(ids)
        }
        None => None,
    };
    Ok((roles, users))
}
