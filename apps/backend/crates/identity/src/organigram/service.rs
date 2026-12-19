//! The organigram behind `/api/admin/organigram` (officers) and `/api/organigram` (members): the
//! staff roles with the members holding them, the logistics units in the order the guild wants,
//! and who staffs (or leads) each unit with which role. Everything here is a view over the
//! existing roles and members plus two small tables; it never adds a Discord role. The Discord
//! check (`verify`) only reads roles, and clears the local ones of members who left the server.

use std::collections::{HashMap, HashSet};

use backend_core::errors::AppError;
use backend_entities::auth::role;
use backend_entities::logistics::{member, unit};
use backend_entities::users::{Column as UserColumn, Entity as UserEntity, Model as UserModel};
use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder, Set,
    TransactionTrait,
};

use super::models::{
    AddLogisticsMemberRequest, CreateLogisticsRequest, LogisticsMemberView, LogisticsView,
    OrganigramMemberView, OrganigramRoleView, OrganigramVerifyView, OrganigramView,
    UpdateLogisticsMemberRequest, UpdateLogisticsRequest,
};
use crate::users::display_name;
use crate::users::member_roles::{self, DiscordMemberApi};

/// Longest logistics name accepted.
const MAX_NAME_CHARS: usize = 60;
/// Longest logistics description accepted.
const MAX_DESCRIPTION_CHARS: usize = 280;
/// Longest icon name accepted.
const MAX_ICON_CHARS: usize = 40;
/// Longest member duty accepted.
const MAX_DUTY_CHARS: usize = 60;
/// Most members added to a unit in one request.
const MAX_MEMBERS_PER_ADD: usize = 25;

/// Reads and edits the organigram. Every write returns the whole organigram so the page replaces
/// its state with one payload.
#[derive(Clone, Copy, Debug)]
pub struct OrganigramService;

/// Who reads the organigram.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Audience {
    /// The officer page: blocked and departed members stay listed (flagged) so they can be
    /// cleaned up.
    Officers,
    /// The members' page: only active, unblocked members.
    Members,
}

impl OrganigramService {
    /// The officer view: the staff roles with their holders and the logistics units with their
    /// members, blocked and departed members included.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Database`] when a table cannot be read.
    pub async fn view(db: &DatabaseConnection) -> Result<OrganigramView, AppError> {
        Self::view_for(db, Audience::Officers).await
    }

    /// The organigram as `audience` sees it.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Database`] when a table cannot be read.
    pub async fn view_for(
        db: &DatabaseConnection,
        audience: Audience,
    ) -> Result<OrganigramView, AppError> {
        let all_roles = role::Entity::find().all(db).await?;
        let role_names: HashMap<&str, &str> = all_roles
            .iter()
            .map(|r| (r.id.as_str(), r.name.as_str()))
            .collect();
        let staff = staff_roles(&all_roles);

        let mut holders = UserEntity::find().filter(UserColumn::Active.eq(true));
        if audience == Audience::Members {
            holders = holders.filter(UserColumn::BlockedAt.is_null());
        }
        let active = holders.all(db).await?;
        let active_names = display_name::resolve_for_users(db, &active).await?;

        let roles = staff
            .into_iter()
            .map(|r| {
                let mut members: Vec<OrganigramMemberView> = active
                    .iter()
                    .filter(|u| u.role == r.name)
                    .map(|u| OrganigramMemberView {
                        user_id: u.id,
                        username: u.username.clone(),
                        display_name: display_of(u, &active_names),
                        blocked: u.blocked_at.is_some(),
                    })
                    .collect();
                members.sort_by(|a, b| {
                    a.display_name
                        .to_lowercase()
                        .cmp(&b.display_name.to_lowercase())
                });
                OrganigramRoleView {
                    role_id: r.id.clone(),
                    role_name: r.name.clone(),
                    priority: r.priority,
                    members,
                }
            })
            .collect();

        let units = unit::Entity::find()
            .order_by_asc(unit::Column::Position)
            .all(db)
            .await?;
        let assignments = member::Entity::find()
            .order_by_asc(member::Column::Position)
            .all(db)
            .await?;

        // Left members stay listed (dimmed on the page) so an officer can see and clear them.
        let user_ids: Vec<i64> = assignments.iter().map(|a| a.user_id).collect();
        let users: HashMap<i64, UserModel> = UserEntity::find()
            .filter(UserColumn::Id.is_in(user_ids))
            .all(db)
            .await?
            .into_iter()
            .map(|u| (u.id, u))
            .collect();
        let rows: Vec<UserModel> = users.values().cloned().collect();
        let names = display_name::resolve_for_users(db, &rows).await?;

        let logistics = units
            .into_iter()
            .map(|unit| {
                let mut members: Vec<LogisticsMemberView> = assignments
                    .iter()
                    .filter(|a| a.logistics_id == unit.id)
                    .filter_map(|a| {
                        let user = users.get(&a.user_id)?;
                        let listed = audience == Audience::Officers
                            || (user.active && user.blocked_at.is_none());
                        listed.then(|| LogisticsMemberView {
                            user_id: user.id,
                            username: user.username.clone(),
                            display_name: display_of(user, &names),
                            active: user.active,
                            blocked: user.blocked_at.is_some(),
                            is_lead: a.is_lead,
                            duty: a.duty.clone(),
                            role_id: a.role_id.clone(),
                            role_name: a
                                .role_id
                                .as_deref()
                                .and_then(|id| role_names.get(id).copied())
                                .map(str::to_string),
                        })
                    })
                    .collect();
                // Stable: leads first, each group keeps the order members were added in.
                members.sort_by_key(|m| !m.is_lead);
                LogisticsView {
                    id: unit.id,
                    name: unit.name,
                    description: unit.description,
                    icon: unit.icon,
                    position: unit.position,
                    members,
                }
            })
            .collect();

        Ok(OrganigramView { roles, logistics })
    }

    /// Creates a logistics unit at the end of the order.
    ///
    /// # Errors
    ///
    /// `Validation` for an empty or too long name; `Conflict` for a taken name.
    pub async fn create_logistics(
        db: &DatabaseConnection,
        editor_user_id: i64,
        req: &CreateLogisticsRequest,
    ) -> Result<OrganigramView, AppError> {
        let name = normalize_name(&req.name)?;
        let description = normalize_description(req.description.as_deref())?;
        let icon = normalize_icon(req.icon.as_deref())?;
        ensure_name_available(db, &name, None).await?;

        let inserted = unit::ActiveModel {
            name: Set(name),
            description: Set(description),
            icon: Set(icon),
            position: Set(next_position(
                unit::Entity::find()
                    .order_by_desc(unit::Column::Position)
                    .one(db)
                    .await?
                    .map(|unit| unit.position),
            )),
            ..Default::default()
        }
        .insert(db)
        .await?;

        audit(
            db,
            "LOGISTICS_CREATE",
            Some(inserted.id),
            editor_user_id,
            serde_json::json!({
                "name": inserted.name,
                "description": inserted.description,
                "icon": inserted.icon,
            }),
        )
        .await;
        Self::view(db).await
    }

    /// Renames a unit or changes its description.
    ///
    /// # Errors
    ///
    /// `NotFound` for an unknown unit; `Validation`/`Conflict` as for create.
    pub async fn update_logistics(
        db: &DatabaseConnection,
        editor_user_id: i64,
        logistics_id: i64,
        req: &UpdateLogisticsRequest,
    ) -> Result<OrganigramView, AppError> {
        let existing = require_unit(db, logistics_id).await?;

        let next_name = match &req.name {
            Some(raw) => {
                let name = normalize_name(raw)?;
                ensure_name_available(db, &name, Some(existing.id)).await?;
                name
            }
            None => existing.name.clone(),
        };
        let next_description = match &req.description {
            Some(raw) => normalize_description(Some(raw))?,
            None => existing.description.clone(),
        };
        let next_icon = match &req.icon {
            Some(raw) => normalize_icon(Some(raw))?,
            None => existing.icon.clone(),
        };

        let mut active: unit::ActiveModel = existing.clone().into();
        active.name = Set(next_name.clone());
        active.description = Set(next_description.clone());
        active.icon = Set(next_icon.clone());
        active.update(db).await?;

        audit(
            db,
            "LOGISTICS_UPDATE",
            Some(existing.id),
            editor_user_id,
            serde_json::json!({
                "name": next_name,
                "description": next_description,
                "icon": next_icon,
            }),
        )
        .await;
        Self::view(db).await
    }

    /// Deletes a unit; its member assignments go with it (FK cascade).
    ///
    /// # Errors
    ///
    /// `NotFound` for an unknown unit.
    pub async fn delete_logistics(
        db: &DatabaseConnection,
        editor_user_id: i64,
        logistics_id: i64,
    ) -> Result<OrganigramView, AppError> {
        let existing = require_unit(db, logistics_id).await?;
        unit::Entity::delete_by_id(existing.id).exec(db).await?;

        audit(
            db,
            "LOGISTICS_DELETE",
            Some(existing.id),
            editor_user_id,
            serde_json::json!({ "name": existing.name }),
        )
        .await;
        Self::view(db).await
    }

    /// Stores the wanted unit order: positions become 0..n in the given order.
    ///
    /// # Errors
    ///
    /// `Validation` unless `ids` lists every unit exactly once.
    pub async fn reorder(
        db: &DatabaseConnection,
        editor_user_id: i64,
        ids: &[i64],
    ) -> Result<OrganigramView, AppError> {
        let current: Vec<i64> = unit::Entity::find()
            .order_by_asc(unit::Column::Position)
            .all(db)
            .await?
            .into_iter()
            .map(|unit| unit.id)
            .collect();
        let wanted: HashSet<i64> = ids.iter().copied().collect();
        let complete = ids.len() == current.len() && wanted.len() == ids.len();
        if !complete {
            return Err(AppError::Validation(
                "ids must list every logistics unit exactly once".to_string(),
            ));
        }

        let txn = db.begin().await?;
        for (index, id) in ids.iter().enumerate() {
            unit::Entity::update_many()
                .col_expr(
                    unit::Column::Position,
                    Expr::value(
                        i32::try_from(index).map_err(|_| {
                            AppError::Internal("too many logistics units".to_string())
                        })?,
                    ),
                )
                .filter(unit::Column::Id.eq(*id))
                .exec(&txn)
                .await?;
        }
        txn.commit().await?;

        audit(
            db,
            "LOGISTICS_REORDER",
            None,
            editor_user_id,
            serde_json::json!({ "ids": ids }),
        )
        .await;
        Self::view(db).await
    }

    /// Adds one or more members to a unit, at the end of its list, all with the same role and
    /// lead flag. Members already in the unit are skipped.
    ///
    /// # Errors
    ///
    /// `NotFound` for an unknown unit or member; `Validation` for an empty or too long list or an
    /// unknown role; `Conflict` when every member already staffs the unit.
    pub async fn add_member(
        db: &DatabaseConnection,
        editor_user_id: i64,
        logistics_id: i64,
        req: &AddLogisticsMemberRequest,
    ) -> Result<OrganigramView, AppError> {
        let unit = require_unit(db, logistics_id).await?;
        let mut wanted: Vec<i64> = Vec::with_capacity(req.user_ids.len());
        for id in &req.user_ids {
            if !wanted.contains(id) {
                wanted.push(*id);
            }
        }
        if wanted.is_empty() || wanted.len() > MAX_MEMBERS_PER_ADD {
            return Err(AppError::Validation(format!(
                "pick between 1 and {MAX_MEMBERS_PER_ADD} members"
            )));
        }
        let found: HashSet<i64> = UserEntity::find()
            .filter(UserColumn::Id.is_in(wanted.clone()))
            .all(db)
            .await?
            .into_iter()
            .map(|user| user.id)
            .collect();
        if let Some(missing) = wanted.iter().find(|id| !found.contains(id)) {
            return Err(AppError::NotFound(format!("user {missing} not found")));
        }
        let role_id = parse_role_id(db, req.role_id.as_deref()).await?;

        let already: HashSet<i64> = member::Entity::find()
            .filter(member::Column::LogisticsId.eq(unit.id))
            .all(db)
            .await?
            .into_iter()
            .map(|row| row.user_id)
            .collect();
        let added: Vec<i64> = wanted
            .into_iter()
            .filter(|id| !already.contains(id))
            .collect();
        if added.is_empty() {
            return Err(AppError::Conflict(format!(
                "every member picked already staffs {}",
                unit.name
            )));
        }

        let mut position = next_position(
            member::Entity::find()
                .filter(member::Column::LogisticsId.eq(unit.id))
                .order_by_desc(member::Column::Position)
                .one(db)
                .await?
                .map(|row| row.position),
        );
        let txn = db.begin().await?;
        for user_id in &added {
            member::ActiveModel {
                logistics_id: Set(unit.id),
                user_id: Set(*user_id),
                role_id: Set(role_id.clone()),
                position: Set(position),
                is_lead: Set(req.is_lead),
                ..Default::default()
            }
            .insert(&txn)
            .await?;
            position += 1;
        }
        txn.commit().await?;

        audit(
            db,
            "LOGISTICS_MEMBER_ADD",
            Some(unit.id),
            editor_user_id,
            serde_json::json!({
                "user_ids": added,
                "role_id": role_id,
                "is_lead": req.is_lead,
            }),
        )
        .await;
        Self::view(db).await
    }

    /// Sets or clears the role a member holds in a unit, and their lead flag when sent.
    ///
    /// # Errors
    ///
    /// `NotFound` for an unknown unit or assignment; `Validation` for an unknown role or a duty
    /// over 60 characters.
    pub async fn update_member(
        db: &DatabaseConnection,
        editor_user_id: i64,
        logistics_id: i64,
        user_id: i64,
        req: &UpdateLogisticsMemberRequest,
    ) -> Result<OrganigramView, AppError> {
        let unit = require_unit(db, logistics_id).await?;
        let existing = member::Entity::find()
            .filter(member::Column::LogisticsId.eq(unit.id))
            .filter(member::Column::UserId.eq(user_id))
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("user {user_id} is not in {}", unit.name)))?;
        let role_id = parse_role_id(db, req.role_id.as_deref()).await?;

        let is_lead = req.is_lead.unwrap_or(existing.is_lead);
        let duty = match req.duty.as_deref() {
            Some(raw) => normalize_duty(raw)?,
            None => existing.duty.clone(),
        };

        let mut active: member::ActiveModel = existing.into();
        active.role_id = Set(role_id.clone());
        active.is_lead = Set(is_lead);
        active.duty = Set(duty.clone());
        active.update(db).await?;

        audit(
            db,
            "LOGISTICS_MEMBER_UPDATE",
            Some(unit.id),
            editor_user_id,
            serde_json::json!({
                "user_id": user_id,
                "role_id": role_id,
                "is_lead": is_lead,
                "duty": duty,
            }),
        )
        .await;
        Self::view(db).await
    }

    /// Removes a member from a unit.
    ///
    /// # Errors
    ///
    /// `NotFound` for an unknown unit or assignment.
    pub async fn remove_member(
        db: &DatabaseConnection,
        editor_user_id: i64,
        logistics_id: i64,
        user_id: i64,
    ) -> Result<OrganigramView, AppError> {
        let unit = require_unit(db, logistics_id).await?;
        let deleted = member::Entity::delete_many()
            .filter(member::Column::LogisticsId.eq(unit.id))
            .filter(member::Column::UserId.eq(user_id))
            .exec(db)
            .await?;
        if deleted.rows_affected == 0 {
            return Err(AppError::NotFound(format!(
                "user {user_id} is not in {}",
                unit.name
            )));
        }

        audit(
            db,
            "LOGISTICS_MEMBER_REMOVE",
            Some(unit.id),
            editor_user_id,
            serde_json::json!({ "user_id": user_id }),
        )
        .await;
        Self::view(db).await
    }
}

impl OrganigramService {
    /// Checks every active staff holder and unit member against Discord. Members who left the
    /// server are deactivated and lose their roles (so a departed Officer drops off the staff
    /// list); the others get their cached highest role refreshed from their Discord roles.
    ///
    /// # Errors
    ///
    /// `Database` when a table cannot be read; `UpstreamService` when Discord cannot be reached.
    pub async fn verify(
        db: &DatabaseConnection,
        discord: &impl DiscordMemberApi,
        editor_user_id: i64,
    ) -> Result<OrganigramVerifyView, AppError> {
        let all_roles = role::Entity::find().all(db).await?;
        let staff_names: HashSet<&str> = staff_roles(&all_roles)
            .iter()
            .map(|r| r.name.as_str())
            .collect();
        let unit_members: HashSet<i64> = member::Entity::find()
            .all(db)
            .await?
            .into_iter()
            .map(|row| row.user_id)
            .collect();
        let mut targets: Vec<UserModel> = UserEntity::find()
            .filter(UserColumn::Active.eq(true))
            .filter(UserColumn::DiscordId.is_not_null())
            .all(db)
            .await?
            .into_iter()
            .filter(|u| staff_names.contains(u.role.as_str()) || unit_members.contains(&u.id))
            .collect();
        targets.sort_by_key(|u| u.id);
        let names = display_name::resolve_for_users(db, &targets).await?;

        let mut departed = Vec::new();
        for user in &targets {
            if !member_roles::refresh_from_discord(db, discord, user.id, &all_roles).await? {
                departed.push(display_of(user, &names));
            }
        }
        let checked = u32::try_from(targets.len()).unwrap_or(u32::MAX);

        audit(
            db,
            "ORGANIGRAM_VERIFY",
            None,
            editor_user_id,
            serde_json::json!({ "checked": checked, "departed": departed }),
        )
        .await;
        Ok(OrganigramVerifyView {
            organigram: Self::view(db).await?,
            checked,
            departed,
        })
    }
}

/// The roles listed as staff: the ones flagged staff-eligible (`grants_staff`), or, when none is
/// flagged yet, every role except the default fallback and the generic staff ping role. Highest
/// priority first.
fn staff_roles(all: &[role::Model]) -> Vec<&role::Model> {
    let flagged: Vec<&role::Model> = all
        .iter()
        .filter(|r| r.grants_staff && !r.is_default && !r.is_staff)
        .collect();
    let mut staff = if flagged.is_empty() {
        all.iter()
            .filter(|r| !r.is_default && !r.is_staff)
            .collect()
    } else {
        flagged
    };
    staff.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then_with(|| a.name.cmp(&b.name))
    });
    staff
}

/// Trims the icon name; an empty one clears it. Only lowercase letters, digits and dashes.
fn normalize_icon(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(icon) = raw.map(str::trim).filter(|icon| !icon.is_empty()) else {
        return Ok(None);
    };
    let valid = icon.len() <= MAX_ICON_CHARS
        && icon
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !valid {
        return Err(AppError::Validation(format!(
            "icon must be up to {MAX_ICON_CHARS} lowercase letters, digits or dashes"
        )));
    }
    Ok(Some(icon.to_string()))
}

fn display_of(user: &UserModel, names: &HashMap<i64, String>) -> String {
    names
        .get(&user.id)
        .cloned()
        .unwrap_or_else(|| user.username.clone())
}

/// One past the highest position of the row found (0 when there is none).
fn next_position(highest: Option<i32>) -> i32 {
    highest.map_or(0, |position| position + 1)
}

async fn require_unit(db: &DatabaseConnection, logistics_id: i64) -> Result<unit::Model, AppError> {
    unit::Entity::find_by_id(logistics_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("logistics {logistics_id} not found")))
}

async fn ensure_name_available(
    db: &DatabaseConnection,
    name: &str,
    except_id: Option<i64>,
) -> Result<(), AppError> {
    let taken = unit::Entity::find().all(db).await?.into_iter().any(|unit| {
        unit.id != except_id.unwrap_or(i64::MIN) && unit.name.eq_ignore_ascii_case(name)
    });
    if taken {
        return Err(AppError::Conflict(format!(
            "logistics name {name} is already taken"
        )));
    }
    Ok(())
}

fn normalize_name(raw: &str) -> Result<String, AppError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(AppError::Validation(
            "logistics name is required".to_string(),
        ));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(AppError::Validation(format!(
            "logistics name must be at most {MAX_NAME_CHARS} characters"
        )));
    }
    Ok(name.to_string())
}

/// Trims the note; an empty one clears the field.
fn normalize_description(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(text) = raw.map(str::trim).filter(|text| !text.is_empty()) else {
        return Ok(None);
    };
    if text.chars().count() > MAX_DESCRIPTION_CHARS {
        return Err(AppError::Validation(format!(
            "logistics description must be at most {MAX_DESCRIPTION_CHARS} characters"
        )));
    }
    Ok(Some(text.to_string()))
}

/// Trims a member's duty; an empty one clears it.
fn normalize_duty(raw: &str) -> Result<Option<String>, AppError> {
    let text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().count() > MAX_DUTY_CHARS {
        return Err(AppError::Validation(format!(
            "a duty must be at most {MAX_DUTY_CHARS} characters"
        )));
    }
    Ok(Some(text))
}

/// An empty role id means "no role"; any other must be an existing gestionale role.
async fn parse_role_id(
    db: &DatabaseConnection,
    raw: Option<&str>,
) -> Result<Option<String>, AppError> {
    let Some(id) = raw.map(str::trim).filter(|id| !id.is_empty()) else {
        return Ok(None);
    };
    let known = role::Entity::find_by_id(id).one(db).await?.is_some();
    if !known {
        return Err(AppError::Validation(format!("unknown role {id}")));
    }
    Ok(Some(id.to_string()))
}

async fn audit(
    db: &DatabaseConnection,
    action: &str,
    entity_id: Option<i64>,
    user_id: i64,
    details: serde_json::Value,
) {
    let _ = crate::audit::service::AuditService::log(
        db,
        action,
        Some("LOGISTICS"),
        entity_id,
        Some(user_id),
        Some(details),
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_entities::users::ActiveModel as UserActiveModel;
    use sea_orm::ActiveModelTrait;

    async fn seed_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    async fn insert_role(db: &DatabaseConnection, id: &str, name: &str, priority: i32) {
        role::ActiveModel {
            id: Set(id.to_string()),
            name: Set(name.to_string()),
            priority: Set(priority),
            discord_role_id: Set(None),
            is_default: Set(false),
            is_staff: Set(false),
            grants_staff: Set(false),
        }
        .insert(db)
        .await
        .expect("role");
    }

    async fn insert_user(db: &DatabaseConnection, username: &str, role: &str, active: bool) -> i64 {
        UserActiveModel {
            username: Set(username.to_string()),
            email: Set(format!("{username}@example.com")),
            role: Set(role.to_string()),
            active: Set(active),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("user")
        .id
    }

    #[tokio::test]
    async fn view_lists_staff_roles_with_active_holders_only() {
        let db = seed_db().await;
        insert_role(&db, "gm", "Guild Master", 100).await;
        insert_role(&db, "officer", "Officer", 50).await;
        insert_role(&db, "member", "Member", 0).await;
        let _gm = insert_user(&db, "boss", "Guild Master", true).await;
        let _left = insert_user(&db, "gone", "Officer", false).await;
        let _officer = insert_user(&db, "keeper", "Officer", true).await;

        let view = OrganigramService::view(&db).await.expect("view");

        // The seeded roles are part of the list too; ours come out in priority order.
        let by_name: HashMap<&str, &OrganigramRoleView> = view
            .roles
            .iter()
            .map(|r| (r.role_name.as_str(), r))
            .collect();
        let positions: Vec<usize> = ["Guild Master", "Officer", "Member"]
            .iter()
            .map(|name| {
                view.roles
                    .iter()
                    .position(|r| r.role_name == *name)
                    .expect("role")
            })
            .collect();
        assert!(positions[0] < positions[1] && positions[1] < positions[2]);
        assert_eq!(by_name["Guild Master"].members[0].username, "boss");
        // The officer who left is not listed as staff anymore.
        assert_eq!(by_name["Officer"].members[0].username, "keeper");
        assert_eq!(by_name["Officer"].members.len(), 1);
        assert!(view.logistics.is_empty());
    }

    async fn flag_staff(db: &DatabaseConnection, id: &str, discord_role_id: &str) {
        let row = role::Entity::find_by_id(id.to_string())
            .one(db)
            .await
            .unwrap()
            .unwrap();
        let mut active: role::ActiveModel = row.into();
        active.grants_staff = Set(true);
        active.discord_role_id = Set(Some(discord_role_id.to_string()));
        active.update(db).await.expect("flag");
    }

    async fn set_discord(db: &DatabaseConnection, user_id: i64, discord_id: &str) {
        let row = UserEntity::find_by_id(user_id)
            .one(db)
            .await
            .unwrap()
            .unwrap();
        let mut active: UserActiveModel = row.into();
        active.discord_id = Set(Some(discord_id.to_string()));
        active.update(db).await.expect("discord id");
    }

    #[tokio::test]
    async fn flagged_staff_roles_win_and_members_never_see_blocked_or_departed_people() {
        let db = seed_db().await;
        insert_role(&db, "gm", "Guild Master", 100).await;
        insert_role(&db, "officer", "Officer", 50).await;
        insert_role(&db, "member", "Member", 0).await;
        flag_staff(&db, "gm", "900").await;
        flag_staff(&db, "officer", "901").await;
        insert_user(&db, "boss", "Guild Master", true).await;
        let blocked = insert_user(&db, "banned", "Officer", true).await;
        let row = UserEntity::find_by_id(blocked)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        let mut active: UserActiveModel = row.into();
        active.blocked_at = Set(Some(chrono::Utc::now().fixed_offset()));
        active.update(&db).await.unwrap();

        let officers = OrganigramService::view(&db).await.expect("view");
        let names: Vec<&str> = officers
            .roles
            .iter()
            .map(|r| r.role_name.as_str())
            .collect();
        assert_eq!(names, ["Guild Master", "Officer"]);
        assert!(officers.roles[1].members[0].blocked);

        let members = OrganigramService::view_for(&db, Audience::Members)
            .await
            .expect("members view");
        assert!(members.roles[1].members.is_empty());
    }

    #[tokio::test]
    async fn verify_drops_staff_who_left_discord_and_refreshes_the_others() {
        let db = seed_db().await;
        insert_role(&db, "officer", "Officer", 50).await;
        flag_staff(&db, "officer", "901").await;
        let stays = insert_user(&db, "stays", "Officer", true).await;
        let quits = insert_user(&db, "quits", "Officer", true).await;
        set_discord(&db, stays, "1001").await;
        set_discord(&db, quits, "1002").await;
        let discord = member_roles::FakeDiscord::new();
        discord.join("1001", &["901"]);
        discord.leave("1002");

        let result = OrganigramService::verify(&db, &discord, 1)
            .await
            .expect("verify");
        assert_eq!(result.checked, 2);
        assert_eq!(result.departed, ["quits"]);
        let officers: Vec<&str> = result.organigram.roles[0]
            .members
            .iter()
            .map(|m| m.username.as_str())
            .collect();
        assert_eq!(officers, ["stays"]);
        let gone = UserEntity::find_by_id(quits)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert!(!gone.active);
        assert_ne!(gone.role, "Officer");
    }

    #[tokio::test]
    async fn units_are_created_in_order_and_reordered_by_id_list() {
        let db = seed_db().await;
        let first = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "  Hideout Logistics ".into(),
                description: Some(" Food and upkeep ".into()),
                icon: Some("home".into()),
            },
        )
        .await
        .expect("create");
        assert_eq!(first.logistics[0].name, "Hideout Logistics");
        assert_eq!(
            first.logistics[0].description.as_deref(),
            Some("Food and upkeep")
        );
        assert_eq!(first.logistics[0].icon.as_deref(), Some("home"));
        let bad_icon = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "Bad".into(),
                description: None,
                icon: Some("<script>".into()),
            },
        )
        .await;
        assert!(matches!(bad_icon, Err(AppError::Validation(_))));

        let second = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "Crafting Logistics".into(),
                description: None,
                icon: None,
            },
        )
        .await
        .expect("create");
        let ids: Vec<(i64, i32)> = second
            .logistics
            .iter()
            .map(|u| (u.id, u.position))
            .collect();
        assert_eq!(ids.len(), 2);
        assert_eq!(ids[0].1, 0);
        assert_eq!(ids[1].1, 1);

        let taken = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "hideout logistics".into(),
                description: None,
                icon: None,
            },
        )
        .await;
        assert!(matches!(taken, Err(AppError::Conflict(_))));

        let swapped = OrganigramService::reorder(&db, 1, &[ids[1].0, ids[0].0])
            .await
            .expect("reorder");
        assert_eq!(swapped.logistics[0].name, "Crafting Logistics");
        assert_eq!(swapped.logistics[0].position, 0);
        assert_eq!(swapped.logistics[1].position, 1);

        let partial = OrganigramService::reorder(&db, 1, &[ids[0].0]).await;
        assert!(matches!(partial, Err(AppError::Validation(_))));
    }

    #[tokio::test]
    async fn members_carry_a_role_that_survives_the_role_being_deleted() {
        let db = seed_db().await;
        insert_role(&db, "officer", "Officer", 50).await;
        let officer = insert_user(&db, "keeper", "Officer", true).await;

        let view = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "Economy Logistics".into(),
                description: None,
                icon: None,
            },
        )
        .await
        .expect("create");
        let unit = view.logistics[0].id;

        let view = OrganigramService::add_member(
            &db,
            1,
            unit,
            &AddLogisticsMemberRequest {
                user_ids: vec![officer],
                role_id: Some("officer".into()),
                is_lead: false,
            },
        )
        .await
        .expect("add");
        assert_eq!(
            view.logistics[0].members[0].role_name.as_deref(),
            Some("Officer")
        );
        assert!(view.logistics[0].members[0].active);

        let again = OrganigramService::add_member(
            &db,
            1,
            unit,
            &AddLogisticsMemberRequest {
                user_ids: vec![officer],
                role_id: None,
                is_lead: false,
            },
        )
        .await;
        assert!(matches!(again, Err(AppError::Conflict(_))));

        let unknown = OrganigramService::update_member(
            &db,
            1,
            unit,
            officer,
            &UpdateLogisticsMemberRequest {
                role_id: Some("nope".into()),
                is_lead: None,
                duty: None,
            },
        )
        .await;
        assert!(matches!(unknown, Err(AppError::Validation(_))));

        role::Entity::delete_by_id("officer".to_string())
            .exec(&db)
            .await
            .expect("delete role");
        let view = OrganigramService::view(&db).await.expect("view");
        assert_eq!(view.logistics[0].members.len(), 1);
        assert!(view.logistics[0].members[0].role_id.is_none());

        let view = OrganigramService::remove_member(&db, 1, unit, officer)
            .await
            .expect("remove");
        assert!(view.logistics[0].members.is_empty());
        let missing = OrganigramService::remove_member(&db, 1, unit, officer).await;
        assert!(matches!(missing, Err(AppError::NotFound(_))));
    }

    #[tokio::test]
    async fn a_member_duty_is_tidied_kept_when_not_sent_and_capped() {
        let db = seed_db().await;
        let banker = insert_user(&db, "banker", "Member", true).await;
        let view = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "Treasury".into(),
                description: None,
                icon: None,
            },
        )
        .await
        .expect("create");
        let unit = view.logistics[0].id;
        OrganigramService::add_member(
            &db,
            1,
            unit,
            &AddLogisticsMemberRequest {
                user_ids: vec![banker],
                role_id: None,
                is_lead: false,
            },
        )
        .await
        .expect("add");
        let update = |duty: Option<String>| UpdateLogisticsMemberRequest {
            role_id: None,
            is_lead: None,
            duty,
        };
        let duty_of = |view: &OrganigramView| view.logistics[0].members[0].duty.clone();

        let set = OrganigramService::update_member(
            &db,
            1,
            unit,
            banker,
            &update(Some("  Silver   withdrawals ".into())),
        )
        .await
        .expect("set");
        assert_eq!(duty_of(&set).as_deref(), Some("Silver withdrawals"));
        let kept = OrganigramService::update_member(&db, 1, unit, banker, &update(None))
            .await
            .expect("keep");
        assert_eq!(duty_of(&kept).as_deref(), Some("Silver withdrawals"));
        let long =
            OrganigramService::update_member(&db, 1, unit, banker, &update(Some("x".repeat(61))))
                .await;
        assert!(matches!(long, Err(AppError::Validation(_))));
        let cleared =
            OrganigramService::update_member(&db, 1, unit, banker, &update(Some(" ".into())))
                .await
                .expect("clear");
        assert_eq!(duty_of(&cleared), None);
    }

    #[tokio::test]
    async fn several_members_are_added_at_once_and_leads_come_first() {
        let db = seed_db().await;
        let officer = insert_user(&db, "keeper", "Officer", true).await;
        let view = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "PvE Logistics".into(),
                description: None,
                icon: None,
            },
        )
        .await
        .expect("create");
        let unit = view.logistics[0].id;
        OrganigramService::add_member(
            &db,
            1,
            unit,
            &AddLogisticsMemberRequest {
                user_ids: vec![officer],
                role_id: None,
                is_lead: false,
            },
        )
        .await
        .expect("add");

        // The one already in the unit is skipped, duplicates collapse.
        let helper = insert_user(&db, "helper", "Member", true).await;
        let chief = insert_user(&db, "chief", "Member", true).await;
        let view = OrganigramService::add_member(
            &db,
            1,
            unit,
            &AddLogisticsMemberRequest {
                user_ids: vec![officer, helper, chief, helper],
                role_id: None,
                is_lead: false,
            },
        )
        .await
        .expect("add several");
        assert_eq!(view.logistics[0].members.len(), 3);
        let view = OrganigramService::update_member(
            &db,
            1,
            unit,
            chief,
            &UpdateLogisticsMemberRequest {
                role_id: None,
                is_lead: Some(true),
                duty: None,
            },
        )
        .await
        .expect("lead");
        let order: Vec<&str> = view.logistics[0]
            .members
            .iter()
            .map(|m| m.username.as_str())
            .collect();
        assert_eq!(order, ["chief", "keeper", "helper"]);
        assert!(view.logistics[0].members[0].is_lead);
        let too_many = OrganigramService::add_member(
            &db,
            1,
            unit,
            &AddLogisticsMemberRequest {
                user_ids: Vec::new(),
                role_id: None,
                is_lead: false,
            },
        )
        .await;
        assert!(matches!(too_many, Err(AppError::Validation(_))));

        let view = OrganigramService::update_logistics(
            &db,
            1,
            unit,
            &UpdateLogisticsRequest {
                name: Some("Economy".into()),
                description: None,
                icon: None,
            },
        )
        .await
        .expect("update");
        assert_eq!(view.logistics[0].name, "Economy");

        let view = OrganigramService::delete_logistics(&db, 1, unit)
            .await
            .expect("delete");
        assert!(view.logistics.is_empty());
    }
}
