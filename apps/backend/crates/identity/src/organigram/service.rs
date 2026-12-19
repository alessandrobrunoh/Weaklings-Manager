//! The organigram behind `/api/admin/organigram`: the staff roles with the members holding
//! them, the logistics units in the order the guild wants, and who staffs each unit with which
//! role. Everything here is a view over the existing roles and members plus two small tables;
//! it never changes a Discord role.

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
    OrganigramMemberView, OrganigramRoleView, OrganigramView, UpdateLogisticsMemberRequest,
    UpdateLogisticsRequest,
};
use crate::users::display_name;

/// Longest logistics name accepted.
const MAX_NAME_CHARS: usize = 60;
/// Longest logistics description accepted.
const MAX_DESCRIPTION_CHARS: usize = 280;

/// Reads and edits the organigram. Every write returns the whole organigram so the page replaces
/// its state with one payload.
#[derive(Clone, Copy, Debug)]
pub struct OrganigramService;

impl OrganigramService {
    /// The staff roles with their holders and the logistics units with their members.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Database`] when a table cannot be read.
    pub async fn view(db: &DatabaseConnection) -> Result<OrganigramView, AppError> {
        let all_roles = role::Entity::find().all(db).await?;
        let role_names: HashMap<&str, &str> = all_roles
            .iter()
            .map(|r| (r.id.as_str(), r.name.as_str()))
            .collect();

        let mut staff: Vec<&role::Model> = all_roles
            .iter()
            .filter(|r| !r.is_default && !r.is_staff)
            .collect();
        staff.sort_by(|a, b| {
            b.priority
                .cmp(&a.priority)
                .then_with(|| a.name.cmp(&b.name))
        });

        let active = UserEntity::find()
            .filter(UserColumn::Active.eq(true))
            .all(db)
            .await?;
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
            .map(|unit| LogisticsView {
                id: unit.id,
                name: unit.name,
                description: unit.description,
                position: unit.position,
                members: assignments
                    .iter()
                    .filter(|a| a.logistics_id == unit.id)
                    .filter_map(|a| {
                        let user = users.get(&a.user_id)?;
                        Some(LogisticsMemberView {
                            user_id: user.id,
                            username: user.username.clone(),
                            display_name: display_of(user, &names),
                            active: user.active,
                            role_id: a.role_id.clone(),
                            role_name: a
                                .role_id
                                .as_deref()
                                .and_then(|id| role_names.get(id).copied())
                                .map(str::to_string),
                        })
                    })
                    .collect(),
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
        ensure_name_available(db, &name, None).await?;

        let inserted = unit::ActiveModel {
            name: Set(name),
            description: Set(description),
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
            serde_json::json!({ "name": inserted.name, "description": inserted.description }),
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

        let mut active: unit::ActiveModel = existing.clone().into();
        active.name = Set(next_name.clone());
        active.description = Set(next_description.clone());
        active.update(db).await?;

        audit(
            db,
            "LOGISTICS_UPDATE",
            Some(existing.id),
            editor_user_id,
            serde_json::json!({ "name": next_name, "description": next_description }),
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

    /// Adds a member to a unit, at the end of its list.
    ///
    /// # Errors
    ///
    /// `NotFound` for an unknown unit or member; `Validation` for an unknown role; `Conflict`
    /// when the member already staffs the unit.
    pub async fn add_member(
        db: &DatabaseConnection,
        editor_user_id: i64,
        logistics_id: i64,
        req: &AddLogisticsMemberRequest,
    ) -> Result<OrganigramView, AppError> {
        let unit = require_unit(db, logistics_id).await?;
        let user = UserEntity::find_by_id(req.user_id)
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("user {} not found", req.user_id)))?;
        let role_id = parse_role_id(db, req.role_id.as_deref()).await?;

        let duplicate = member::Entity::find()
            .filter(member::Column::LogisticsId.eq(unit.id))
            .filter(member::Column::UserId.eq(user.id))
            .one(db)
            .await?
            .is_some();
        if duplicate {
            return Err(AppError::Conflict(format!(
                "{} already staffs {}",
                user.username, unit.name
            )));
        }

        member::ActiveModel {
            logistics_id: Set(unit.id),
            user_id: Set(user.id),
            role_id: Set(role_id.clone()),
            position: Set(next_position(
                member::Entity::find()
                    .filter(member::Column::LogisticsId.eq(unit.id))
                    .order_by_desc(member::Column::Position)
                    .one(db)
                    .await?
                    .map(|row| row.position),
            )),
            ..Default::default()
        }
        .insert(db)
        .await?;

        audit(
            db,
            "LOGISTICS_MEMBER_ADD",
            Some(unit.id),
            editor_user_id,
            serde_json::json!({ "user_id": user.id, "role_id": role_id }),
        )
        .await;
        Self::view(db).await
    }

    /// Sets or clears the role a member holds in a unit.
    ///
    /// # Errors
    ///
    /// `NotFound` for an unknown unit or assignment; `Validation` for an unknown role.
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

        let mut active: member::ActiveModel = existing.into();
        active.role_id = Set(role_id.clone());
        active.update(db).await?;

        audit(
            db,
            "LOGISTICS_MEMBER_UPDATE",
            Some(unit.id),
            editor_user_id,
            serde_json::json!({ "user_id": user_id, "role_id": role_id }),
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

    #[tokio::test]
    async fn units_are_created_in_order_and_reordered_by_id_list() {
        let db = seed_db().await;
        let first = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "  Hideout Logistics ".into(),
                description: Some(" Food and upkeep ".into()),
            },
        )
        .await
        .expect("create");
        assert_eq!(first.logistics[0].name, "Hideout Logistics");
        assert_eq!(
            first.logistics[0].description.as_deref(),
            Some("Food and upkeep")
        );

        let second = OrganigramService::create_logistics(
            &db,
            1,
            &CreateLogisticsRequest {
                name: "Crafting Logistics".into(),
                description: None,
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
                user_id: officer,
                role_id: Some("officer".into()),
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
                user_id: officer,
                role_id: None,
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

        let view = OrganigramService::update_logistics(
            &db,
            1,
            unit,
            &UpdateLogisticsRequest {
                name: Some("Economy".into()),
                description: None,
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
