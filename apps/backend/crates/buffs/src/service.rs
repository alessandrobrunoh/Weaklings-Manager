//! Buff catalog, assignments, and the lookups other modules use.

use std::collections::HashMap;

use chrono::{DateTime, Duration, FixedOffset, Utc};
use rust_decimal::Decimal;
use rust_decimal::prelude::FromPrimitive;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, Condition, ConnectionTrait,
    DatabaseConnection, EntityTrait, QueryFilter, QueryOrder,
};

use backend_core::errors::AppError;
use backend_entities::buffs::{buff_assignment, buff_definition};
use backend_identity::audit::service::AuditService;
use backend_identity::users::display_name;

use super::models::{
    AssignBuffRequest, BuffAssignmentView, BuffDefinitionView, CreateBuffDefinitionRequest,
    RevokeBuffRequest, UpdateBuffAssignmentRequest, UpdateBuffDefinitionRequest, UserBuffsView,
};
use super::resolver::{self, ActiveBuff, Resolved, Stacking, Target};

/// Key of the Caller's Cut rule definition.
pub const CALLERS_CUT: &str = "callers_cut";
/// Key of the definition personal XP multipliers set by an officer live in.
pub const LEGACY_XP_MULTIPLIER: &str = "legacy_xp_multiplier";
/// Key of the XP debuff a warn applies.
pub const WARN_XP_PENALTY: &str = "warn_xp_penalty";
/// Key of the split bonus for playing a weapon an officer certified the member on.
pub const CERTIFIED_WEAPON: &str = "certified_weapon";

/// Whether a definition is driven by a rule (Caller's Cut, Certified Weapon, personal multiplier,
/// warns) rather than assigned by hand. Seeded catalogue buffs also carry a key but stay
/// assignable.
pub fn is_system(key: Option<&str>) -> bool {
    matches!(
        key,
        Some(CALLERS_CUT | CERTIFIED_WEAPON | LEGACY_XP_MULTIPLIER | WARN_XP_PENALTY)
    )
}

/// Whether a system definition is a split rule an admin may switch off, by setting its value to
/// 0 or archiving it. The XP rules hold per-assignment values and must stay live.
fn is_switchable_rule(key: Option<&str>) -> bool {
    matches!(key, Some(CALLERS_CUT | CERTIFIED_WEAPON))
}

/// Largest magnitude any single buff may have, in percent.
const MAX_ABS_PERCENT: i64 = 400;

/// Who is acting and what they may do.
#[derive(Debug, Clone, Copy)]
pub struct Actor {
    pub user_id: i64,
    /// Holds `buffs.manage`: any definition, any value within the caps.
    pub can_manage: bool,
}

/// Active buffs of every user in `user_ids` at `now`, keyed by user.
pub async fn active_buffs<C: ConnectionTrait>(
    db: &C,
    user_ids: &[i64],
    now: DateTime<FixedOffset>,
) -> Result<HashMap<i64, Vec<ActiveBuff>>, AppError> {
    if user_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = buff_assignment::Entity::find()
        .filter(buff_assignment::Column::UserId.is_in(user_ids.iter().copied()))
        .filter(active_condition(now))
        .order_by_asc(buff_assignment::Column::Id)
        .all(db)
        .await?;
    let definitions = definitions_by_id(db).await?;
    let mut out: HashMap<i64, Vec<ActiveBuff>> = HashMap::new();
    for row in rows {
        let Some(definition) = definitions.get(&row.definition_id) else {
            continue;
        };
        let Some(buff) = active_buff(&row, definition) else {
            continue;
        };
        out.entry(row.user_id).or_default().push(buff);
    }
    Ok(out)
}

/// One member's resolved total on `target` at `now`.
pub async fn resolve_for<C: ConnectionTrait>(
    db: &C,
    user_id: i64,
    target: Target,
    now: DateTime<FixedOffset>,
) -> Result<Resolved, AppError> {
    let buffs = active_buffs(db, &[user_id], now)
        .await?
        .remove(&user_id)
        .unwrap_or_default();
    Ok(resolver::resolve(&buffs, target))
}

/// The member's XP multiplier from buffs (`1.0` with none), never negative.
pub async fn xp_multiplier<C: ConnectionTrait>(
    db: &C,
    user_id: i64,
    now: DateTime<FixedOffset>,
) -> Result<Decimal, AppError> {
    Ok(resolve_for(db, user_id, Target::XpMultiplier, now)
        .await?
        .factor())
}

/// The definition a system rule relies on.
pub async fn definition_by_key<C: ConnectionTrait>(
    db: &C,
    key: &str,
) -> Result<Option<buff_definition::Model>, AppError> {
    Ok(buff_definition::Entity::find()
        .filter(buff_definition::Column::Key.eq(key))
        .one(db)
        .await?)
}

/// The Caller's Cut as an [`ActiveBuff`], when the definition exists and is live.
pub async fn callers_cut<C: ConnectionTrait>(db: &C) -> Result<Option<ActiveBuff>, AppError> {
    rule_buff(db, CALLERS_CUT).await
}

/// The Certified Weapon bonus as an [`ActiveBuff`], when the definition exists and is live.
pub async fn certified_weapon<C: ConnectionTrait>(db: &C) -> Result<Option<ActiveBuff>, AppError> {
    rule_buff(db, CERTIFIED_WEAPON).await
}

/// A rule-driven definition as an [`ActiveBuff`]; `None` when it is missing, archived or 0.
async fn rule_buff<C: ConnectionTrait>(db: &C, key: &str) -> Result<Option<ActiveBuff>, AppError> {
    let Some(definition) = definition_by_key(db, key).await? else {
        return Ok(None);
    };
    if definition.archived_at.is_some() || definition.value_percent.is_zero() {
        return Ok(None);
    }
    Ok(Some(ActiveBuff {
        assignment_id: None,
        definition_id: definition.id,
        name: definition.name.clone(),
        icon: definition.icon.clone(),
        target: definition.target.parse().unwrap_or(Target::SplitWeight),
        stacking: definition.stacking.parse().unwrap_or(Stacking::Unique),
        value_percent: definition.value_percent,
        source: "rule".into(),
        expires_at: None,
    }))
}

/// Grants a rule-driven buff (warn, pass reward, admin multiplier). Skips silently when the
/// definition is missing. Returns the new assignment id.
#[allow(clippy::too_many_arguments)]
pub async fn grant_system<C: ConnectionTrait>(
    db: &C,
    user_id: i64,
    key_or_id: SystemDefinition<'_>,
    value_percent: Option<Decimal>,
    expires_at: Option<DateTime<FixedOffset>>,
    source: &str,
    source_ref: Option<String>,
    reason: &str,
    actor_user_id: Option<i64>,
) -> Result<Option<i64>, AppError> {
    let definition = match key_or_id {
        SystemDefinition::Key(key) => definition_by_key(db, key).await?,
        SystemDefinition::Id(id) => buff_definition::Entity::find_by_id(id).one(db).await?,
    };
    let Some(definition) = definition else {
        return Ok(None);
    };
    let now: DateTime<FixedOffset> = Utc::now().into();
    let expires_at = expires_at.or_else(|| {
        definition
            .default_duration_days
            .map(|days| now + Duration::days(i64::from(days)))
    });
    let row = buff_assignment::ActiveModel {
        user_id: Set(user_id),
        definition_id: Set(definition.id),
        value_percent: Set(value_percent.unwrap_or(definition.value_percent)),
        starts_at: Set(now),
        expires_at: Set(expires_at),
        source: Set(source.to_owned()),
        source_ref: Set(source_ref),
        reason: Set(truncate(reason, 280)),
        assigned_by_user_id: Set(actor_user_id),
        created_at: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await?;
    Ok(Some(row.id))
}

/// How a system grant names its definition.
#[derive(Debug, Clone, Copy)]
pub enum SystemDefinition<'a> {
    /// A stable key such as [`WARN_XP_PENALTY`].
    Key(&'a str),
    /// A catalog id, as stored on a Pass reward.
    Id(i64),
}

/// Revokes every live assignment created by `source`/`source_ref` (a warn being revoked).
pub async fn revoke_by_source<C: ConnectionTrait>(
    db: &C,
    source: &str,
    source_ref: &str,
    actor_user_id: Option<i64>,
    reason: &str,
) -> Result<u64, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let result = buff_assignment::Entity::update_many()
        .col_expr(buff_assignment::Column::RevokedAt, now.into())
        .col_expr(
            buff_assignment::Column::RevokedByUserId,
            actor_user_id.into(),
        )
        .col_expr(
            buff_assignment::Column::RevokeReason,
            Some(truncate(reason, 280)).into(),
        )
        .filter(buff_assignment::Column::Source.eq(source))
        .filter(buff_assignment::Column::SourceRef.eq(source_ref))
        .filter(buff_assignment::Column::RevokedAt.is_null())
        .exec(db)
        .await?;
    Ok(result.rows_affected)
}

/// Replaces the officer-set personal XP multiplier of `user_id` (`1.0` removes it).
pub async fn set_personal_xp_multiplier<C: ConnectionTrait>(
    db: &C,
    user_id: i64,
    multiplier: Decimal,
    expires_at: Option<DateTime<FixedOffset>>,
    actor_user_id: i64,
    reason: &str,
) -> Result<(), AppError> {
    let Some(definition) = definition_by_key(db, LEGACY_XP_MULTIPLIER).await? else {
        return Err(AppError::Internal(
            "legacy_xp_multiplier buff definition missing".into(),
        ));
    };
    let now: DateTime<FixedOffset> = Utc::now().into();
    buff_assignment::Entity::update_many()
        .col_expr(buff_assignment::Column::RevokedAt, now.into())
        .col_expr(
            buff_assignment::Column::RevokedByUserId,
            Some(actor_user_id).into(),
        )
        .col_expr(
            buff_assignment::Column::RevokeReason,
            Some("Replaced by a new personal multiplier".to_owned()).into(),
        )
        .filter(buff_assignment::Column::UserId.eq(user_id))
        .filter(buff_assignment::Column::DefinitionId.eq(definition.id))
        .filter(buff_assignment::Column::RevokedAt.is_null())
        .exec(db)
        .await?;
    let percent = (multiplier - Decimal::ONE) * Decimal::from(100);
    if percent.is_zero() {
        return Ok(());
    }
    grant_system(
        db,
        user_id,
        SystemDefinition::Id(definition.id),
        Some(percent),
        expires_at,
        "legacy",
        None,
        reason,
        Some(actor_user_id),
    )
    .await?;
    Ok(())
}

/// Every definition, active ones first.
pub async fn list_definitions(
    db: &DatabaseConnection,
    include_archived: bool,
) -> Result<Vec<BuffDefinitionView>, AppError> {
    let mut query = buff_definition::Entity::find()
        .order_by_asc(buff_definition::Column::Target)
        .order_by_asc(buff_definition::Column::Name);
    if !include_archived {
        query = query.filter(buff_definition::Column::ArchivedAt.is_null());
    }
    let rows = query.all(db).await?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let active = buff_assignment::Entity::find()
        .filter(active_condition(now))
        .all(db)
        .await?;
    let mut counts: HashMap<i64, i64> = HashMap::new();
    for row in active {
        *counts.entry(row.definition_id).or_default() += 1;
    }
    Ok(rows
        .iter()
        .map(|row| definition_view(row, counts.get(&row.id).copied().unwrap_or(0)))
        .collect())
}

/// Adds a definition to the catalog.
pub async fn create_definition(
    db: &DatabaseConnection,
    actor_user_id: i64,
    req: &CreateBuffDefinitionRequest,
) -> Result<BuffDefinitionView, AppError> {
    let name = required_text(&req.name, "name", 60)?;
    let value = percent(req.value_percent, "value_percent")?;
    if value.is_zero() {
        return Err(AppError::Validation("value_percent must not be 0".into()));
    }
    let max = req
        .max_percent
        .map(|value| percent(value, "max_percent"))
        .transpose()?
        .map(|value| value.abs());
    validate_duration(req.default_duration_days)?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let row = buff_definition::ActiveModel {
        key: Set(None),
        name: Set(name),
        description: Set(optional_text(req.description.as_deref(), 280)),
        icon: Set(optional_text(req.icon.as_deref(), 40)),
        kind: Set(kind_for(value).into()),
        target: Set(req.target.as_str().into()),
        value_percent: Set(value),
        max_percent: Set(max),
        stacking: Set(req.stacking.as_str().into()),
        default_duration_days: Set(req.default_duration_days.filter(|days| *days > 0)),
        officer_assignable: Set(req.officer_assignable.unwrap_or(true)),
        archived_at: Set(None),
        created_at: Set(now),
        updated_at: Set(now),
        updated_by_user_id: Set(Some(actor_user_id)),
        ..Default::default()
    }
    .insert(db)
    .await?;
    audit(
        db,
        "BUFF_DEFINITION_CREATE",
        "BUFF_DEFINITION",
        row.id,
        actor_user_id,
        serde_json::json!({ "name": row.name, "target": row.target, "value_percent": row.value_percent.to_string() }),
    )
    .await;
    Ok(definition_view(&row, 0))
}

/// Edits or retires a definition. System definitions keep their key, target and stacking.
pub async fn update_definition(
    db: &DatabaseConnection,
    actor_user_id: i64,
    id: i64,
    req: &UpdateBuffDefinitionRequest,
) -> Result<BuffDefinitionView, AppError> {
    let existing = buff_definition::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("buff definition {id} not found")))?;
    let mut active: buff_definition::ActiveModel = existing.clone().into();
    if let Some(name) = &req.name {
        active.name = Set(required_text(name, "name", 60)?);
    }
    if let Some(description) = &req.description {
        active.description = Set(optional_text(Some(description), 280));
    }
    if let Some(icon) = &req.icon {
        active.icon = Set(optional_text(Some(icon), 40));
    }
    if let Some(value) = req.value_percent {
        let value = percent(value, "value_percent")?;
        if value.is_zero() && !is_switchable_rule(existing.key.as_deref()) {
            return Err(AppError::Validation("value_percent must not be 0".into()));
        }
        active.value_percent = Set(value);
        active.kind = Set(kind_for(value).into());
    }
    if let Some(max) = req.max_percent {
        active.max_percent = Set(if max == 0.0 {
            None
        } else {
            Some(percent(max, "max_percent")?.abs())
        });
    }
    if let Some(stacking) = req.stacking {
        if is_system(existing.key.as_deref()) {
            return Err(AppError::Validation(
                "the stacking of a system buff cannot change".into(),
            ));
        }
        active.stacking = Set(stacking.as_str().into());
    }
    if let Some(days) = req.default_duration_days {
        validate_duration(Some(days))?;
        active.default_duration_days = Set((days > 0).then_some(days));
    }
    if let Some(assignable) = req.officer_assignable {
        if is_system(existing.key.as_deref()) && assignable {
            return Err(AppError::Validation(
                "system buffs are applied by rules, not assigned by hand".into(),
            ));
        }
        active.officer_assignable = Set(assignable);
    }
    if let Some(archived) = req.archived {
        if is_system(existing.key.as_deref())
            && archived
            && !is_switchable_rule(existing.key.as_deref())
        {
            return Err(AppError::Validation(
                "system buffs cannot be retired".into(),
            ));
        }
        active.archived_at = Set(archived.then(|| Utc::now().into()));
    }
    active.updated_at = Set(Utc::now().into());
    active.updated_by_user_id = Set(Some(actor_user_id));
    let row = active.update(db).await?;
    audit(
        db,
        "BUFF_DEFINITION_UPDATE",
        "BUFF_DEFINITION",
        row.id,
        actor_user_id,
        serde_json::to_value(req).unwrap_or_default(),
    )
    .await;
    let count = buff_assignment::Entity::find()
        .filter(buff_assignment::Column::DefinitionId.eq(row.id))
        .filter(active_condition(Utc::now().into()))
        .all(db)
        .await?
        .len();
    Ok(definition_view(&row, i64::try_from(count).unwrap_or(0)))
}

/// Assignments, newest first, optionally for one member and only live ones.
pub async fn list_assignments(
    db: &DatabaseConnection,
    user_id: Option<i64>,
    active_only: bool,
) -> Result<Vec<BuffAssignmentView>, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut query = buff_assignment::Entity::find().order_by_desc(buff_assignment::Column::Id);
    if let Some(user_id) = user_id {
        query = query.filter(buff_assignment::Column::UserId.eq(user_id));
    }
    if active_only {
        query = query.filter(active_condition(now));
    }
    let rows = query.all(db).await?;
    assignment_views(db, &rows, now).await
}

/// Assigns a buff by hand.
///
/// Nobody can buff themselves. Without `buffs.manage` only `officer_assignable` definitions are
/// allowed, and only up to their `max_percent` (or their default when it has none).
pub async fn assign(
    db: &DatabaseConnection,
    actor: Actor,
    req: &AssignBuffRequest,
) -> Result<BuffAssignmentView, AppError> {
    if req.user_id == actor.user_id {
        return Err(AppError::Forbidden(
            "you cannot assign a buff to yourself".into(),
        ));
    }
    let reason = required_text(&req.reason, "reason", 280)?;
    let target_user = backend_entities::users::Entity::find_by_id(req.user_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("user {} not found", req.user_id)))?;
    let definition = buff_definition::Entity::find_by_id(req.definition_id)
        .one(db)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(format!("buff definition {} not found", req.definition_id))
        })?;
    if definition.archived_at.is_some() {
        return Err(AppError::Validation("this buff is retired".into()));
    }
    if is_system(definition.key.as_deref()) {
        return Err(AppError::Validation(
            "system buffs are applied by rules, not assigned by hand".into(),
        ));
    }
    if !actor.can_manage && !definition.officer_assignable {
        return Err(AppError::Forbidden(
            "only admins with buffs.manage can assign this buff".into(),
        ));
    }
    let value = match req.value_percent {
        Some(value) => percent(value, "value_percent")?,
        None => definition.value_percent,
    };
    check_value(&definition, value, actor.can_manage)?;

    let now: DateTime<FixedOffset> = Utc::now().into();
    let expires_at = if req.permanent {
        None
    } else if let Some(at) = req.expires_at.as_deref().filter(|at| !at.trim().is_empty()) {
        let at = parse_rfc3339(at, "expires_at")?;
        if at <= now {
            return Err(AppError::Validation(
                "expires_at must be in the future".into(),
            ));
        }
        Some(at)
    } else {
        definition
            .default_duration_days
            .map(|days| now + Duration::days(i64::from(days)))
    };
    if definition.stacking == Stacking::Unique.as_str() {
        buff_assignment::Entity::update_many()
            .col_expr(buff_assignment::Column::RevokedAt, now.into())
            .col_expr(
                buff_assignment::Column::RevokedByUserId,
                Some(actor.user_id).into(),
            )
            .col_expr(
                buff_assignment::Column::RevokeReason,
                Some("Replaced by a new assignment".to_owned()).into(),
            )
            .filter(buff_assignment::Column::UserId.eq(req.user_id))
            .filter(buff_assignment::Column::DefinitionId.eq(definition.id))
            .filter(active_condition(now))
            .exec(db)
            .await?;
    }
    let row = buff_assignment::ActiveModel {
        user_id: Set(target_user.id),
        definition_id: Set(definition.id),
        value_percent: Set(value),
        starts_at: Set(now),
        expires_at: Set(expires_at),
        source: Set("manual".into()),
        source_ref: Set(None),
        reason: Set(reason.clone()),
        assigned_by_user_id: Set(Some(actor.user_id)),
        created_at: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await?;
    audit(
        db,
        "BUFF_ASSIGN",
        "BUFF_ASSIGNMENT",
        row.id,
        actor.user_id,
        serde_json::json!({
            "target_user_id": row.user_id,
            "definition_id": definition.id,
            "name": definition.name,
            "value_percent": value.to_string(),
            "expires_at": expires_at.map(|at| at.to_rfc3339()),
            "reason": reason,
        }),
    )
    .await;
    Ok(assignment_views(db, &[row], now).await?.remove(0))
}

/// Changes the value, expiry or reason of a live manual assignment.
pub async fn update_assignment(
    db: &DatabaseConnection,
    actor: Actor,
    id: i64,
    req: &UpdateBuffAssignmentRequest,
) -> Result<BuffAssignmentView, AppError> {
    let existing = buff_assignment::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("buff assignment {id} not found")))?;
    if existing.user_id == actor.user_id {
        return Err(AppError::Forbidden(
            "you cannot change your own buffs".into(),
        ));
    }
    if existing.revoked_at.is_some() {
        return Err(AppError::Validation("this assignment was revoked".into()));
    }
    if existing.source != "manual" && !actor.can_manage {
        return Err(AppError::Forbidden(
            "only admins can change buffs applied by rules".into(),
        ));
    }
    let definition = buff_definition::Entity::find_by_id(existing.definition_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::Internal("buff definition missing".into()))?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut active: buff_assignment::ActiveModel = existing.clone().into();
    if let Some(value) = req.value_percent {
        let value = percent(value, "value_percent")?;
        if definition.key.is_none() {
            check_value(&definition, value, actor.can_manage)?;
        }
        active.value_percent = Set(value);
    }
    if let Some(at) = &req.expires_at {
        active.expires_at = Set(if at.trim().is_empty() {
            None
        } else {
            let at = parse_rfc3339(at, "expires_at")?;
            if at <= now {
                return Err(AppError::Validation(
                    "expires_at must be in the future".into(),
                ));
            }
            Some(at)
        });
    }
    if let Some(reason) = &req.reason {
        active.reason = Set(required_text(reason, "reason", 280)?);
    }
    let row = active.update(db).await?;
    audit(
        db,
        "BUFF_UPDATE",
        "BUFF_ASSIGNMENT",
        row.id,
        actor.user_id,
        serde_json::json!({
            "target_user_id": row.user_id,
            "value_percent": row.value_percent.to_string(),
            "expires_at": row.expires_at.map(|at| at.to_rfc3339()),
            "reason": row.reason,
        }),
    )
    .await;
    Ok(assignment_views(db, &[row], now).await?.remove(0))
}

/// Ends an assignment early.
pub async fn revoke(
    db: &DatabaseConnection,
    actor: Actor,
    id: i64,
    req: &RevokeBuffRequest,
) -> Result<BuffAssignmentView, AppError> {
    let reason = required_text(&req.reason, "reason", 280)?;
    let existing = buff_assignment::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("buff assignment {id} not found")))?;
    if existing.user_id == actor.user_id {
        return Err(AppError::Forbidden(
            "you cannot change your own buffs".into(),
        ));
    }
    if existing.revoked_at.is_some() {
        return Err(AppError::Validation(
            "this assignment was already revoked".into(),
        ));
    }
    if existing.source != "manual" && !actor.can_manage {
        return Err(AppError::Forbidden(
            "only admins can revoke buffs applied by rules".into(),
        ));
    }
    let now: DateTime<FixedOffset> = Utc::now().into();
    let mut active: buff_assignment::ActiveModel = existing.into();
    active.revoked_at = Set(Some(now));
    active.revoked_by_user_id = Set(Some(actor.user_id));
    active.revoke_reason = Set(Some(reason.clone()));
    let row = active.update(db).await?;
    audit(
        db,
        "BUFF_REVOKE",
        "BUFF_ASSIGNMENT",
        row.id,
        actor.user_id,
        serde_json::json!({ "target_user_id": row.user_id, "reason": reason }),
    )
    .await;
    Ok(assignment_views(db, &[row], now).await?.remove(0))
}

/// A member's live buffs and their totals per target.
pub async fn user_buffs(db: &DatabaseConnection, user_id: i64) -> Result<UserBuffsView, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let buffs = active_buffs(db, &[user_id], now)
        .await?
        .remove(&user_id)
        .unwrap_or_default();
    let totals = resolver::resolve_all(&buffs);
    Ok(UserBuffsView {
        user_id,
        buffs,
        totals,
    })
}

fn active_condition(now: DateTime<FixedOffset>) -> Condition {
    Condition::all()
        .add(buff_assignment::Column::RevokedAt.is_null())
        .add(buff_assignment::Column::StartsAt.lte(now))
        .add(
            Condition::any()
                .add(buff_assignment::Column::ExpiresAt.is_null())
                .add(buff_assignment::Column::ExpiresAt.gt(now)),
        )
}

async fn definitions_by_id<C: ConnectionTrait>(
    db: &C,
) -> Result<HashMap<i64, buff_definition::Model>, AppError> {
    Ok(buff_definition::Entity::find()
        .all(db)
        .await?
        .into_iter()
        .map(|row| (row.id, row))
        .collect())
}

fn active_buff(
    row: &buff_assignment::Model,
    definition: &buff_definition::Model,
) -> Option<ActiveBuff> {
    Some(ActiveBuff {
        assignment_id: Some(row.id),
        definition_id: definition.id,
        name: definition.name.clone(),
        icon: definition.icon.clone(),
        target: definition.target.parse().ok()?,
        stacking: definition.stacking.parse().ok()?,
        value_percent: row.value_percent,
        source: row.source.clone(),
        expires_at: row.expires_at.map(|at| at.to_rfc3339()),
    })
}

async fn assignment_views(
    db: &DatabaseConnection,
    rows: &[buff_assignment::Model],
    now: DateTime<FixedOffset>,
) -> Result<Vec<BuffAssignmentView>, AppError> {
    let definitions = definitions_by_id(db).await?;
    let mut ids: Vec<i64> = rows.iter().map(|row| row.user_id).collect();
    ids.extend(rows.iter().filter_map(|row| row.assigned_by_user_id));
    ids.sort_unstable();
    ids.dedup();
    let names = display_name::resolve_by_ids(db, &ids).await?;
    Ok(rows
        .iter()
        .map(|row| {
            let definition = definitions.get(&row.definition_id);
            BuffAssignmentView {
                id: row.id,
                user_id: row.user_id,
                username: names
                    .get(&row.user_id)
                    .cloned()
                    .unwrap_or_else(|| "Unknown".into()),
                definition_id: row.definition_id,
                name: definition.map_or_else(|| "Unknown".into(), |d| d.name.clone()),
                icon: definition.and_then(|d| d.icon.clone()),
                kind: definition
                    .map_or_else(|| kind_for(row.value_percent).into(), |d| d.kind.clone()),
                target: definition
                    .and_then(|d| d.target.parse().ok())
                    .unwrap_or(Target::SplitWeight),
                value_percent: row.value_percent,
                starts_at: row.starts_at.to_rfc3339(),
                expires_at: row.expires_at.map(|at| at.to_rfc3339()),
                source: row.source.clone(),
                source_ref: row.source_ref.clone(),
                reason: row.reason.clone(),
                assigned_by_user_id: row.assigned_by_user_id,
                assigned_by: row
                    .assigned_by_user_id
                    .and_then(|id| names.get(&id).cloned()),
                created_at: row.created_at.to_rfc3339(),
                revoked_at: row.revoked_at.map(|at| at.to_rfc3339()),
                revoked_by_user_id: row.revoked_by_user_id,
                revoke_reason: row.revoke_reason.clone(),
                active: row.revoked_at.is_none()
                    && row.starts_at <= now
                    && row.expires_at.is_none_or(|at| at > now),
            }
        })
        .collect())
}

fn definition_view(row: &buff_definition::Model, active_count: i64) -> BuffDefinitionView {
    BuffDefinitionView {
        id: row.id,
        key: row.key.clone(),
        name: row.name.clone(),
        description: row.description.clone(),
        icon: row.icon.clone(),
        kind: row.kind.clone(),
        target: row.target.parse().unwrap_or(Target::SplitWeight),
        value_percent: row.value_percent,
        max_percent: row.max_percent,
        stacking: row.stacking.parse().unwrap_or(Stacking::Stack),
        default_duration_days: row.default_duration_days,
        officer_assignable: row.officer_assignable,
        system: is_system(row.key.as_deref()),
        archived_at: row.archived_at.map(|at| at.to_rfc3339()),
        active_count,
    }
}

fn check_value(
    definition: &buff_definition::Model,
    value: Decimal,
    can_manage: bool,
) -> Result<(), AppError> {
    if value.is_zero() {
        return Err(AppError::Validation("value_percent must not be 0".into()));
    }
    if value.is_sign_negative() != definition.value_percent.is_sign_negative() {
        return Err(AppError::Validation(
            "a buff cannot become a debuff (or the reverse); use another definition".into(),
        ));
    }
    if !can_manage {
        let limit = definition
            .max_percent
            .unwrap_or_else(|| definition.value_percent.abs());
        if value.abs() > limit {
            return Err(AppError::Forbidden(format!(
                "officers can assign at most {limit}% for this buff"
            )));
        }
    }
    Ok(())
}

fn kind_for(value: Decimal) -> &'static str {
    if value.is_sign_negative() {
        "debuff"
    } else {
        "buff"
    }
}

fn percent(value: f64, field: &str) -> Result<Decimal, AppError> {
    let decimal = Decimal::from_f64(value)
        .ok_or_else(|| AppError::Validation(format!("{field} must be a number")))?
        .round_dp(2);
    if decimal.abs() > Decimal::from(MAX_ABS_PERCENT) {
        return Err(AppError::Validation(format!(
            "{field} must be between -{MAX_ABS_PERCENT} and {MAX_ABS_PERCENT}"
        )));
    }
    Ok(decimal)
}

fn validate_duration(days: Option<i32>) -> Result<(), AppError> {
    if days.is_some_and(|days| !(0..=3650).contains(&days)) {
        return Err(AppError::Validation(
            "default_duration_days must be between 0 and 3650".into(),
        ));
    }
    Ok(())
}

fn required_text(value: &str, field: &str, max: usize) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > max {
        return Err(AppError::Validation(format!(
            "{field} must be 1-{max} characters"
        )));
    }
    Ok(trimmed.to_owned())
}

fn optional_text(value: Option<&str>, max: usize) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| truncate(value, max))
}

fn truncate(value: &str, max: usize) -> String {
    value.trim().chars().take(max).collect()
}

fn parse_rfc3339(value: &str, field: &str) -> Result<DateTime<FixedOffset>, AppError> {
    DateTime::parse_from_rfc3339(value)
        .map_err(|_| AppError::Validation(format!("{field} must be RFC 3339")))
}

async fn audit(
    db: &DatabaseConnection,
    action: &str,
    entity_type: &str,
    entity_id: i64,
    actor_user_id: i64,
    details: serde_json::Value,
) {
    let _ = AuditService::log(
        db,
        action,
        Some(entity_type),
        Some(entity_id),
        Some(actor_user_id),
        Some(details),
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_migration::testkit::migrated_sqlite;

    async fn insert_user(db: &DatabaseConnection, id: i64) {
        backend_entities::users::ActiveModel {
            id: Set(id),
            username: Set(format!("user{id}")),
            email: Set(format!("user{id}@example.test")),
            role: Set("User".into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert user");
    }

    async fn definition(db: &DatabaseConnection, key: &str) -> buff_definition::Model {
        definition_by_key(db, key).await.unwrap().unwrap()
    }

    fn officer(user_id: i64) -> Actor {
        Actor {
            user_id,
            can_manage: false,
        }
    }

    fn request(user_id: i64, definition_id: i64, value: Option<f64>) -> AssignBuffRequest {
        AssignBuffRequest {
            user_id,
            definition_id,
            value_percent: value,
            expires_at: None,
            permanent: false,
            reason: "good work".into(),
        }
    }

    #[tokio::test]
    async fn officers_cannot_buff_themselves_or_exceed_the_limit() {
        let db = migrated_sqlite().await;
        insert_user(&db, 1).await;
        insert_user(&db, 2).await;
        let share = definition(&db, "veterans_share").await;

        let own = assign(&db, officer(1), &request(1, share.id, None)).await;
        assert!(matches!(own, Err(AppError::Forbidden(_))));
        let over = assign(&db, officer(1), &request(2, share.id, Some(15.0))).await;
        assert!(matches!(over, Err(AppError::Forbidden(_))));
        let flipped = assign(&db, officer(1), &request(2, share.id, Some(-5.0))).await;
        assert!(matches!(flipped, Err(AppError::Validation(_))));

        let ok = assign(&db, officer(1), &request(2, share.id, Some(10.0)))
            .await
            .unwrap();
        assert!(ok.active);
        assert!(ok.expires_at.is_some(), "the default duration applies");
        let admin = Actor {
            user_id: 1,
            can_manage: true,
        };
        let system = definition(&db, CALLERS_CUT).await;
        assert!(
            assign(&db, admin, &request(2, system.id, None))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn split_rules_can_be_switched_off_but_never_assigned() {
        let db = migrated_sqlite().await;
        insert_user(&db, 1).await;
        insert_user(&db, 2).await;
        let admin = Actor {
            user_id: 1,
            can_manage: true,
        };
        let certified = definition(&db, CERTIFIED_WEAPON).await;
        assert!(is_system(certified.key.as_deref()));
        assert!(!certified.officer_assignable);
        assert_eq!(certified.value_percent, Decimal::from(2));
        assert!(
            assign(&db, admin, &request(2, certified.id, None))
                .await
                .is_err(),
            "the rule applies it, nobody assigns it"
        );
        let bonus = certified_weapon(&db)
            .await
            .unwrap()
            .expect("live by default");
        assert_eq!(bonus.value_percent, Decimal::from(2));
        assert_eq!(bonus.source, "rule");
        assert_eq!(bonus.assignment_id, None);

        let tuned = UpdateBuffDefinitionRequest {
            value_percent: Some(0.0),
            ..Default::default()
        };
        update_definition(&db, 1, certified.id, &tuned)
            .await
            .unwrap();
        assert!(
            certified_weapon(&db).await.unwrap().is_none(),
            "0 switches it off"
        );
        let restored = UpdateBuffDefinitionRequest {
            value_percent: Some(2.0),
            ..Default::default()
        };
        update_definition(&db, 1, certified.id, &restored)
            .await
            .unwrap();
        let archive = UpdateBuffDefinitionRequest {
            archived: Some(true),
            ..Default::default()
        };
        update_definition(&db, 1, certified.id, &archive)
            .await
            .unwrap();
        assert!(certified_weapon(&db).await.unwrap().is_none(), "archived");
        let assignable = UpdateBuffDefinitionRequest {
            officer_assignable: Some(true),
            ..Default::default()
        };
        assert!(matches!(
            update_definition(&db, 1, certified.id, &assignable).await,
            Err(AppError::Validation(_))
        ));

        // XP rules hold per-assignment values: they can be neither retired nor zeroed.
        let warn = definition(&db, WARN_XP_PENALTY).await;
        assert!(matches!(
            update_definition(&db, 1, warn.id, &archive).await,
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            update_definition(&db, 1, warn.id, &tuned).await,
            Err(AppError::Validation(_))
        ));
    }

    #[tokio::test]
    async fn revoked_and_expired_buffs_stop_counting() {
        let db = migrated_sqlite().await;
        insert_user(&db, 1).await;
        insert_user(&db, 2).await;
        let boost = definition(&db, "xp_boost").await;
        let assigned = assign(&db, officer(1), &request(2, boost.id, None))
            .await
            .unwrap();
        let now: DateTime<FixedOffset> = Utc::now().into();
        assert_eq!(
            xp_multiplier(&db, 2, now).await.unwrap(),
            Decimal::new(125, 2)
        );
        assert_eq!(
            xp_multiplier(&db, 2, now + Duration::days(8))
                .await
                .unwrap(),
            Decimal::ONE,
            "expired after the 7-day default"
        );
        revoke(
            &db,
            officer(1),
            assigned.id,
            &RevokeBuffRequest {
                reason: "done".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(xp_multiplier(&db, 2, now).await.unwrap(), Decimal::ONE);
    }

    #[tokio::test]
    async fn warn_penalties_stack_and_revoke_by_source() {
        let db = migrated_sqlite().await;
        insert_user(&db, 2).await;
        for warn in ["10", "11"] {
            grant_system(
                &db,
                2,
                SystemDefinition::Key(WARN_XP_PENALTY),
                Some(Decimal::from(-25)),
                None,
                "warn",
                Some(warn.into()),
                "warned",
                Some(1),
            )
            .await
            .unwrap();
        }
        let now: DateTime<FixedOffset> = Utc::now().into();
        assert_eq!(
            xp_multiplier(&db, 2, now).await.unwrap(),
            Decimal::new(50, 2)
        );
        assert_eq!(
            revoke_by_source(&db, "warn", "10", Some(1), "revoked")
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            xp_multiplier(&db, 2, now).await.unwrap(),
            Decimal::new(75, 2)
        );
    }

    #[tokio::test]
    async fn personal_multiplier_replaces_the_previous_one() {
        let db = migrated_sqlite().await;
        insert_user(&db, 2).await;
        set_personal_xp_multiplier(&db, 2, Decimal::new(15, 1), None, 1, "event host")
            .await
            .unwrap();
        set_personal_xp_multiplier(&db, 2, Decimal::from(2), None, 1, "double")
            .await
            .unwrap();
        // Assignments start when they are written, so read with a clock taken afterwards.
        assert_eq!(
            xp_multiplier(&db, 2, Utc::now().into()).await.unwrap(),
            Decimal::from(2)
        );
        set_personal_xp_multiplier(&db, 2, Decimal::ONE, None, 1, "reset")
            .await
            .unwrap();
        assert_eq!(
            xp_multiplier(&db, 2, Utc::now().into()).await.unwrap(),
            Decimal::ONE
        );
    }
}
