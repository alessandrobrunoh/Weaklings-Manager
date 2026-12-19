//! Request and response shapes of the organigram API.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// The whole organigram: the staff roles with the members holding them, and the logistics units
/// with their members.
#[derive(Debug, Serialize, ToSchema)]
pub struct OrganigramView {
    /// Staff roles in rank order (highest priority first), each with the active members whose
    /// highest role it is. Staff roles are the ones flagged "staff-eligible" (`grants_staff`); when
    /// none is flagged, every role except the default fallback and the generic staff ping role.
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
    /// Blocked from the panel. Only the officer view lists blocked members, so their stale role
    /// can be removed; the members' view leaves them out.
    pub blocked: bool,
}

/// One logistics unit with the members staffing it.
#[derive(Debug, Serialize, ToSchema)]
pub struct LogisticsView {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    /// Icon name from the page's curated list; `null` shows a generic one.
    pub icon: Option<String>,
    /// Display order, lowest first.
    pub position: i32,
    /// Leads first, then in the order they were added.
    pub members: Vec<LogisticsMemberView>,
}

/// One member of a logistics unit, with the role they hold there.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct LogisticsMemberView {
    pub user_id: i64,
    pub username: String,
    pub display_name: String,
    /// `false` once the member left the guild; the assignment stays until an officer removes it.
    /// The members' view leaves such members out.
    pub active: bool,
    /// Blocked from the panel; left out of the members' view.
    pub blocked: bool,
    /// Runs the unit: the person to ask first.
    pub is_lead: bool,
    /// What the member handles in the unit ("Silver withdrawals"); members pick a topic from
    /// these to find whom to ask.
    pub duty: Option<String>,
    /// The gestionale role the member holds in this unit; `null` until one is set.
    pub role_id: Option<String>,
    pub role_name: Option<String>,
}

/// Result of `POST /api/admin/organigram/verify`.
#[derive(Debug, Serialize, ToSchema)]
pub struct OrganigramVerifyView {
    /// The organigram after the check.
    pub organigram: OrganigramView,
    /// How many members were checked against Discord.
    pub checked: u32,
    /// Display names of the members Discord no longer knows. They were deactivated and lost their
    /// roles.
    pub departed: Vec<String>,
}

/// Body of `POST /api/admin/organigram/logistics`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateLogisticsRequest {
    /// Unit name, 1–60 characters, unique in the guild.
    pub name: String,
    /// Optional note, up to 280 characters.
    pub description: Option<String>,
    /// Optional icon name (lowercase letters, digits and dashes, up to 40 characters).
    #[serde(default)]
    pub icon: Option<String>,
}

/// Body of `PATCH /api/admin/organigram/logistics/{id}`. Only the fields sent change; an empty
/// `description` or `icon` clears it.
#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateLogisticsRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
}

/// Body of `PUT /api/admin/organigram/logistics/order`: every unit id, in the wanted order.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ReorderLogisticsRequest {
    pub ids: Vec<i64>,
}

/// Body of `POST /api/admin/organigram/logistics/{id}/members`: one or more members to add with
/// the same role. Members already in the unit are skipped.
#[derive(Debug, Deserialize, ToSchema)]
pub struct AddLogisticsMemberRequest {
    /// Members to add, 1–25.
    pub user_ids: Vec<i64>,
    /// Role the members hold in the unit; omitted or empty for none yet.
    pub role_id: Option<String>,
    /// Add them as leads of the unit.
    #[serde(default)]
    pub is_lead: bool,
}

/// Body of `PATCH /api/admin/organigram/logistics/{id}/members/{user_id}`. `role_id` is always
/// applied: `null` or an empty string clears it. `is_lead` and `duty` change only when sent; an
/// empty `duty` clears it.
#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateLogisticsMemberRequest {
    pub role_id: Option<String>,
    #[serde(default)]
    pub is_lead: Option<bool>,
    /// What the member handles, up to 60 characters.
    #[serde(default)]
    pub duty: Option<String>,
}
