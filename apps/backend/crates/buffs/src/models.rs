//! Request/response DTOs for buffs.

use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::resolver::{ActiveBuff, Resolved, Stacking, Target};

/// A catalog entry.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BuffDefinitionView {
    pub id: i64,
    /// Stable key of a system definition (`callers_cut`, `warn_xp_penalty`, ...).
    pub key: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    /// `buff` or `debuff`.
    pub kind: String,
    pub target: Target,
    /// Default percent; negative for debuffs.
    #[schema(value_type = String, example = "5")]
    pub value_percent: Decimal,
    /// Largest magnitude an officer may assign.
    #[schema(value_type = Option<String>, example = "10")]
    pub max_percent: Option<Decimal>,
    pub stacking: Stacking,
    pub default_duration_days: Option<i32>,
    pub officer_assignable: bool,
    /// System definitions are driven by rules and cannot be assigned by hand.
    pub system: bool,
    pub archived_at: Option<String>,
    /// Members holding it right now.
    pub active_count: i64,
}

/// Body to create a definition.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateBuffDefinitionRequest {
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub target: Target,
    /// Default percent; negative makes it a debuff.
    pub value_percent: f64,
    pub max_percent: Option<f64>,
    pub stacking: Stacking,
    pub default_duration_days: Option<i32>,
    pub officer_assignable: Option<bool>,
}

/// Partial update of a definition. `max_percent`/`default_duration_days` set to 0 clear them.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateBuffDefinitionRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub value_percent: Option<f64>,
    pub max_percent: Option<f64>,
    pub stacking: Option<Stacking>,
    pub default_duration_days: Option<i32>,
    pub officer_assignable: Option<bool>,
    /// `true` retires the definition, `false` restores it.
    pub archived: Option<bool>,
}

/// One assignment, with its definition's display data.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BuffAssignmentView {
    pub id: i64,
    pub user_id: i64,
    pub username: String,
    pub definition_id: i64,
    pub name: String,
    pub icon: Option<String>,
    pub kind: String,
    pub target: Target,
    #[schema(value_type = String, example = "5")]
    pub value_percent: Decimal,
    pub starts_at: String,
    pub expires_at: Option<String>,
    pub source: String,
    pub source_ref: Option<String>,
    pub reason: String,
    pub assigned_by_user_id: Option<i64>,
    pub assigned_by: Option<String>,
    pub created_at: String,
    pub revoked_at: Option<String>,
    pub revoked_by_user_id: Option<i64>,
    pub revoke_reason: Option<String>,
    /// Not revoked, started, and not expired.
    pub active: bool,
}

/// Body to assign a buff.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AssignBuffRequest {
    pub user_id: i64,
    pub definition_id: i64,
    /// Overrides the definition's default, within its limit.
    pub value_percent: Option<f64>,
    /// RFC 3339; defaults to now + the definition's duration.
    pub expires_at: Option<String>,
    /// Ignore the definition's default duration and keep it until revoked.
    #[serde(default)]
    pub permanent: bool,
    /// Required.
    pub reason: String,
}

/// Partial update of an active assignment.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateBuffAssignmentRequest {
    pub value_percent: Option<f64>,
    /// RFC 3339; an empty string removes the expiry.
    pub expires_at: Option<String>,
    pub reason: Option<String>,
}

/// Body to revoke an assignment.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RevokeBuffRequest {
    /// Required.
    pub reason: String,
}

/// A member's active buffs and what they add up to per target.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct UserBuffsView {
    pub user_id: i64,
    pub buffs: Vec<ActiveBuff>,
    pub totals: Vec<Resolved>,
}
