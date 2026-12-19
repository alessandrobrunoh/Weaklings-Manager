//! Request and response shapes of the organigram API.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// The whole organigram: the staff roles with the members holding them, and the logistics units
/// with their members.
#[derive(Debug, Serialize, ToSchema)]
pub struct OrganigramView {
    /// Roles in rank order (highest priority first), each with the active members whose highest
    /// role it is. The default fallback role and the generic staff ping role are left out.
    pub roles: Vec<OrganigramRoleView>,
    /// Logistics units in display order.
    pub logistics: Vec<LogisticsView>,
}

/// One staff role and the members currently holding it.
#[derive(Debug, Serialize, ToSchema)]
pub struct OrganigramRoleView {
    pub role_id: String,
    pub role_name: String,
    pub priority: i32,
    pub members: Vec<OrganigramMemberView>,
}

/// A member as shown on the organigram.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct OrganigramMemberView {
    pub user_id: i64,
    pub username: String,
    /// Linked Albion character name, else the username.
    pub display_name: String,
}

/// One logistics unit with the members staffing it.
#[derive(Debug, Serialize, ToSchema)]
pub struct LogisticsView {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    /// Display order, lowest first.
    pub position: i32,
    pub members: Vec<LogisticsMemberView>,
}

/// One member of a logistics unit, with the role they hold there.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct LogisticsMemberView {
    pub user_id: i64,
    pub username: String,
    pub display_name: String,
    /// `false` once the member left the guild; the assignment stays until an officer removes it.
    pub active: bool,
    /// The gestionale role the member holds in this unit; `null` until one is set.
    pub role_id: Option<String>,
    pub role_name: Option<String>,
}

/// Body of `POST /api/admin/organigram/logistics`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateLogisticsRequest {
    /// Unit name, 1–60 characters, unique in the guild.
    pub name: String,
    /// Optional note, up to 280 characters.
    pub description: Option<String>,
}

/// Body of `PATCH /api/admin/organigram/logistics/{id}`. Only the fields sent change; an empty
/// `description` clears it.
#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateLogisticsRequest {
    pub name: Option<String>,
    pub description: Option<String>,
}

/// Body of `PUT /api/admin/organigram/logistics/order`: every unit id, in the wanted order.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ReorderLogisticsRequest {
    pub ids: Vec<i64>,
}

/// Body of `POST /api/admin/organigram/logistics/{id}/members`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct AddLogisticsMemberRequest {
    pub user_id: i64,
    /// Role the member holds in the unit; omitted or empty for none yet.
    pub role_id: Option<String>,
}

/// Body of `PATCH /api/admin/organigram/logistics/{id}/members/{user_id}`. `null` or an empty
/// string clears the role.
#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateLogisticsMemberRequest {
    pub role_id: Option<String>,
}
