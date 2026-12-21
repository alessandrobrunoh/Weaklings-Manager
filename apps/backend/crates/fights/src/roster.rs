//! Guild roster of a battle or a Fight.
//!
//! Lists every member of our guild who took part: what they did (kills, deaths, assists, fame,
//! item power), the build they were seen wearing, and, when the battle belongs to an event, how
//! that build compares with the build of the roster seat they were assigned.
//!
//! The build comes from the stored kill feed. Gameinfo puts the full equipment of the killer,
//! the victim, every damage or heal participant and the killer's group members on each kill, so
//! a member is seen whenever they appear in one of those roles. A member who never did is listed
//! without a build ([`BuildVerdict::Unobserved`]).
//!
//! Builds are compared on the tier-less, enchantment-less item (`T8_2H_HOLYSTAFF@2` and
//! `T6_2H_HOLYSTAFF` are the same item): a guild cares that the right weapon and armor were
//! worn, not at which tier.

use std::collections::{HashMap, HashSet};

use axum::{Extension, Json, Router, extract::Path, routing::get};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use backend_albion_data::openalbion::service::{base_identifier, base_identifier_for_stored_item};
use backend_battles::battles::models::BattleKillEvent;
use backend_core::albion_common::FriendlySide;
use backend_core::errors::AppError;
use backend_core::responses::ApiResponse;
use backend_entities::albion::albion_link;
use backend_entities::battles::{
    BattlePlayer, Column as SnapshotColumn, Entity as SnapshotEntity, Model as Snapshot,
};
use backend_entities::comps::{build, build_item, comp_build};
use backend_entities::events::{
    event, event_battle, event_party, event_roster_assignment, fight, fight_battle,
};
use backend_entities::users as user;
use backend_identity::auth::{Permission, Permissions, UserContext};
use backend_identity::tenant::{ControlDb, CurrentTenantId};

/// Slots a build is judged on. Bag, potion, food and mount change freely and say nothing about
/// whether the member played the seat.
const JUDGED_SLOTS: [&str; 6] = ["weapon", "off_hand", "head", "armor", "shoes", "cape"];

/// Gameinfo equipment keys and the build slot each one fills.
const EQUIPMENT_SLOTS: [(&str, &str); 10] = [
    ("MainHand", "weapon"),
    ("OffHand", "off_hand"),
    ("Head", "head"),
    ("Armor", "armor"),
    ("Shoes", "shoes"),
    ("Cape", "cape"),
    ("Bag", "bag"),
    ("Potion", "potion"),
    ("Food", "food"),
    ("Mount", "mount"),
];

/// `GET /api/battles/{id}/roster`, merged into the battles router.
pub fn battle_router() -> Router {
    Router::new().route("/{id}/roster", get(get_battle_roster))
}

/// How a member's observed build compares with the build of their roster seat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum BuildVerdict {
    /// Same weapon and every judged slot of the seat's build.
    Exact,
    /// Same weapon; some armor, off-hand or cape piece differs.
    Similar,
    /// The weapon of another build of the event's comp: a real seat, not the assigned one.
    OtherBuild,
    /// A weapon no build of the event's comp uses.
    Wrong,
    /// Assigned a seat but never seen in the kill feed, so the build is unknown.
    Unobserved,
    /// Took part, but holds no seat on the event's roster.
    NoSeat,
    /// The battle is linked to no event: there is nothing to compare with.
    NoEvent,
}

/// One equipped item, as observed or as planned.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct RosterItem {
    /// Build slot: `weapon`, `off_hand`, `head`, `armor`, `shoes`, `cape`, `bag`, `potion`,
    /// `food` or `mount`.
    pub slot: String,
    /// Albion item identifier. Observed items keep tier and enchantment (`T8_2H_HOLYSTAFF@2`);
    /// planned items carry the build's stored item, tier-less when the catalog has no tier.
    pub item_type: String,
    /// Display name of a planned item (observed items carry none).
    pub name: Option<String>,
    /// Icon URL of a planned item (observed items are rendered from `item_type`).
    pub icon: Option<String>,
}

/// The build of the roster seat a member was assigned.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RosterAssignedBuild {
    pub build_id: i64,
    pub name: String,
    pub role: String,
    /// Name of the party that owns the seat, when the seat belongs to one.
    pub party_name: Option<String>,
    /// The build's main loadout.
    pub items: Vec<RosterItem>,
}

/// A build referred to by id and name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct RosterBuildRef {
    pub id: i64,
    pub name: String,
}

/// One guild member who took part.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct GuildRosterMember {
    /// Albion player id; `None` when the upstream sent none.
    pub albion_player_id: Option<String>,
    pub name: String,
    /// The member's account, matched through the Albion link (id first, then name).
    pub user_id: Option<i64>,
    pub username: Option<String>,
    /// Battles of the Fight the member appears in (always 1 for a battle).
    pub battles_present: i64,
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    pub kill_fame: i64,
    pub death_fame: i64,
    /// Highest average item power seen.
    pub item_power: f64,
    pub damage_done: f64,
    pub healing_done: f64,
    pub role: Option<String>,
    /// The build the member was seen wearing most; empty when never seen.
    pub loadout: Vec<RosterItem>,
    /// How that build was seen: `death`, `kill`, `assist` or `group`.
    pub loadout_source: Option<String>,
    /// Kill-feed appearances the build was read from.
    pub observations: i64,
    /// Every distinct weapon the member was seen with, when more than one (a swap mid-fight).
    pub weapons_seen: Vec<String>,
    pub assigned: Option<RosterAssignedBuild>,
    pub verdict: BuildVerdict,
    /// Judged slots of the assigned build the member wore something else in.
    pub mismatched_slots: Vec<String>,
    /// For [`BuildVerdict::OtherBuild`]: the comp build whose weapon the member used.
    pub matched_build: Option<RosterBuildRef>,
}

/// A member who held a roster seat but is not in any of the battles.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RosterAbsentMember {
    pub user_id: i64,
    pub username: String,
    pub build_name: Option<String>,
    pub party_name: Option<String>,
}

/// The event a roster is compared with.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RosterEventRef {
    pub id: i64,
    pub title: String,
}

/// Members per verdict.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct RosterVerdictCounts {
    pub exact: i64,
    pub similar: i64,
    pub other_build: i64,
    pub wrong: i64,
    pub unobserved: i64,
    pub no_seat: i64,
    pub no_event: i64,
}

/// Our guild's roster of a battle or a Fight.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct GuildRosterView {
    /// Every battle the roster covers.
    pub battle_ids: Vec<i64>,
    /// The battles stored so far; members of the others are not known yet.
    pub stored_battle_ids: Vec<i64>,
    pub event: Option<RosterEventRef>,
    /// Members who took part, by kills then kill fame.
    pub members: Vec<GuildRosterMember>,
    /// Members with a roster seat who are in none of the battles.
    pub absent: Vec<RosterAbsentMember>,
    pub verdicts: RosterVerdictCounts,
}

/// Returns our guild's roster of one battle.
#[utoipa::path(
    get,
    path = "/api/battles/{id}/roster",
    tag = "battles",
    summary = "Guild roster of a battle",
    description = "Every member of our guild in the stored battle, with their figures, the \
        build read from the kill feed and, when the battle belongs to an event, how that build \
        compares with the build of their roster seat. A battle not stored yet has no members.",
    security(("session_cookie" = ["fights.view"])),
    params(("id" = i64, Path, description = "Battle id")),
    responses(
        (status = 200, description = "Guild roster", body = ApiResponse<GuildRosterView>),
        (status = 401, description = "Unauthorized", body = backend_core::errors::ProblemDetails),
        (status = 403, description = "Forbidden - lacks fights.view", body = backend_core::errors::ProblemDetails)
    )
)]
pub async fn get_battle_roster(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<DatabaseConnection>,
    Extension(ControlDb(control)): Extension<ControlDb>,
    Extension(CurrentTenantId(tenant_id)): Extension<CurrentTenantId>,
    Path(battle_id): Path<i64>,
) -> Result<Json<ApiResponse<GuildRosterView>>, AppError> {
    user.require(&perms, Permission::FightsView).await?;
    let side = load_side(&control, &tenant_id).await?;
    let event_id = battle_event_id(&db, battle_id).await?;
    let roster = build_roster(&db, &side, vec![battle_id], event_id).await?;
    Ok(Json(ApiResponse::new(roster)))
}

/// Returns our guild's roster across every battle of a Fight.
#[utoipa::path(
    get,
    path = "/api/fights/{id}/roster",
    tag = "fights",
    summary = "Guild roster of a Fight",
    description = "Every member of our guild across the Fight's stored battles, with their \
        summed figures, how many battles they were in, the build they were seen with most and, \
        when the Fight belongs to an event, how that build compares with their roster seat.",
    security(("session_cookie" = ["fights.view"])),
    params(("id" = i64, Path, description = "Fight id")),
    responses(
        (status = 200, description = "Guild roster", body = ApiResponse<GuildRosterView>),
        (status = 401, description = "Unauthorized", body = backend_core::errors::ProblemDetails),
        (status = 403, description = "Forbidden - lacks fights.view", body = backend_core::errors::ProblemDetails),
        (status = 404, description = "Fight not found", body = backend_core::errors::ProblemDetails)
    )
)]
pub async fn get_fight_roster(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<DatabaseConnection>,
    Extension(ControlDb(control)): Extension<ControlDb>,
    Extension(CurrentTenantId(tenant_id)): Extension<CurrentTenantId>,
    Path(fight_id): Path<i64>,
) -> Result<Json<ApiResponse<GuildRosterView>>, AppError> {
    user.require(&perms, Permission::FightsView).await?;
    let side = load_side(&control, &tenant_id).await?;
    let model = fight::Entity::find_by_id(fight_id)
        .one(&db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Fight {fight_id} not found")))?;
    let battle_ids = fight_battle::Entity::find()
        .filter(fight_battle::Column::FightId.eq(fight_id))
        .order_by_asc(fight_battle::Column::SequenceNumber)
        .all(&db)
        .await?
        .into_iter()
        .map(|segment| segment.battle_id)
        .collect();
    let roster = build_roster(&db, &side, battle_ids, model.event_id).await?;
    Ok(Json(ApiResponse::new(roster)))
}

async fn load_side(
    control: &DatabaseConnection,
    tenant_id: &str,
) -> Result<FriendlySide, AppError> {
    match backend_identity::albion_scope::load_friendly_side(control, tenant_id).await {
        Ok(side) => Ok(side),
        Err(backend_identity::albion_scope::AlbionScopeError::NotConfigured) => {
            Ok(FriendlySide::default())
        }
        Err(backend_identity::albion_scope::AlbionScopeError::Database(err)) => {
            Err(AppError::Database(err))
        }
    }
}

/// The event of a battle: its Fight's event, else the event that linked the battle.
async fn battle_event_id(db: &DatabaseConnection, battle_id: i64) -> Result<Option<i64>, AppError> {
    if let Some(segment) = fight_battle::Entity::find()
        .filter(fight_battle::Column::BattleId.eq(battle_id))
        .one(db)
        .await?
        && let Some(model) = fight::Entity::find_by_id(segment.fight_id).one(db).await?
        && model.event_id.is_some()
    {
        return Ok(model.event_id);
    }
    Ok(event_battle::Entity::find()
        .filter(event_battle::Column::AlbionbbBattleId.eq(battle_id.to_string()))
        .one(db)
        .await?
        .map(|link| link.event_id))
}

/// Builds the roster of `battle_ids`, compared with `event_id`'s roster when there is one.
async fn build_roster(
    db: &DatabaseConnection,
    side: &FriendlySide,
    battle_ids: Vec<i64>,
    event_id: Option<i64>,
) -> Result<GuildRosterView, AppError> {
    let snapshots = if battle_ids.is_empty() {
        Vec::new()
    } else {
        SnapshotEntity::find()
            .filter(SnapshotColumn::BattleId.is_in(battle_ids.clone()))
            .all(db)
            .await?
    };
    let mut stored_battle_ids = snapshots.iter().map(|s| s.battle_id).collect::<Vec<_>>();
    stored_battle_ids.sort_unstable();

    let mut members = collect_members(&snapshots, side);
    let identity = Identity::load(db).await?;
    for member in &mut members {
        if let Some((user_id, username)) =
            identity.resolve(member.albion_player_id.as_deref(), &member.name)
        {
            member.user_id = Some(user_id);
            member.username = Some(username.to_string());
        }
    }

    let plan = match event_id {
        Some(event_id) => EventPlan::load(db, event_id).await?,
        None => None,
    };
    let mut absent = Vec::new();
    if let Some(plan) = &plan {
        for (user_id, seat) in &plan.seats {
            let Some(member) = members.iter_mut().find(|m| m.user_id == Some(*user_id)) else {
                absent.push(RosterAbsentMember {
                    user_id: *user_id,
                    username: identity.username(*user_id).unwrap_or_default().to_string(),
                    build_name: plan.builds.get(&seat.build_id).map(|b| b.name.clone()),
                    party_name: seat.party_name.clone(),
                });
                continue;
            };
            member.assigned = plan
                .builds
                .get(&seat.build_id)
                .map(|b| RosterAssignedBuild {
                    build_id: b.id,
                    name: b.name.clone(),
                    role: b.role.clone(),
                    party_name: seat.party_name.clone(),
                    items: b.items.clone(),
                });
        }
        absent.sort_by_key(|member| member.username.to_lowercase());
    }

    let mut verdicts = RosterVerdictCounts::default();
    for member in &mut members {
        let judgement = match &plan {
            None => Judgement::of(BuildVerdict::NoEvent),
            Some(plan) => judge(
                &member.loadout,
                member.assigned.as_ref().map(|a| &a.items[..]),
                &plan.comp_weapons,
            ),
        };
        member.verdict = judgement.verdict;
        member.mismatched_slots = judgement.mismatched_slots;
        member.matched_build = judgement.matched_build;
        let counter = match member.verdict {
            BuildVerdict::Exact => &mut verdicts.exact,
            BuildVerdict::Similar => &mut verdicts.similar,
            BuildVerdict::OtherBuild => &mut verdicts.other_build,
            BuildVerdict::Wrong => &mut verdicts.wrong,
            BuildVerdict::Unobserved => &mut verdicts.unobserved,
            BuildVerdict::NoSeat => &mut verdicts.no_seat,
            BuildVerdict::NoEvent => &mut verdicts.no_event,
        };
        *counter += 1;
    }

    Ok(GuildRosterView {
        battle_ids,
        stored_battle_ids,
        event: plan.map(|plan| plan.event),
        members,
        absent,
        verdicts,
    })
}

// ---------------------------------------------------------------------------------------------
// Members and observed builds
// ---------------------------------------------------------------------------------------------

/// The key a player is rolled up by: the Albion id, else the lower-cased name.
fn player_key(id: &str, name: &str) -> String {
    let id = id.trim();
    if id.is_empty() {
        format!("name:{}", name.trim().to_lowercase())
    } else {
        format!("id:{id}")
    }
}

/// One sighting of a player's equipment in the kill feed.
#[derive(Debug, Clone, PartialEq)]
struct Observation {
    /// Kill time (RFC 3339), so the latest sighting wins among equals.
    time: String,
    source: &'static str,
    items: Vec<RosterItem>,
}

impl Observation {
    fn weapon(&self) -> Option<String> {
        self.items
            .iter()
            .find(|item| item.slot == "weapon")
            .map(|item| base_identifier(&item.item_type))
    }
}

/// Reads the equipment of one kill-feed entry (`Killer`, `Victim`, a participant or a group
/// member).
fn equipment_items(entry: &Value) -> Vec<RosterItem> {
    let Some(equipment) = entry.get("Equipment").filter(|e| e.is_object()) else {
        return Vec::new();
    };
    EQUIPMENT_SLOTS
        .iter()
        .filter_map(|(key, slot)| {
            let item_type = equipment.get(*key)?.get("Type")?.as_str()?.trim();
            (!item_type.is_empty()).then(|| RosterItem {
                slot: (*slot).to_string(),
                item_type: item_type.to_string(),
                name: None,
                icon: None,
            })
        })
        .collect()
}

/// Every equipment sighting of the kills, keyed by [`player_key`].
fn observations_by_player(kills: &[BattleKillEvent]) -> HashMap<String, Vec<Observation>> {
    let mut seen = HashMap::<String, Vec<Observation>>::new();
    for kill in kills {
        let mut entries: Vec<(&Value, &'static str)> = Vec::new();
        if let Some(victim) = kill.raw.get("Victim") {
            entries.push((victim, "death"));
        }
        if let Some(killer) = kill.raw.get("Killer") {
            entries.push((killer, "kill"));
        }
        for (list, source) in [("Participants", "assist"), ("GroupMembers", "group")] {
            if let Some(Value::Array(people)) = kill.raw.get(list) {
                entries.extend(people.iter().map(|person| (person, source)));
            }
        }
        // A killer is listed again among the participants and group members: keep the
        // first (most telling) role per kill.
        let mut in_this_kill = HashSet::new();
        for (entry, source) in entries {
            let name = entry
                .get("Name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if name.trim().is_empty() {
                continue;
            }
            let id = entry.get("Id").and_then(Value::as_str).unwrap_or_default();
            let key = player_key(id, name);
            if !in_this_kill.insert(key.clone()) {
                continue;
            }
            let items = equipment_items(entry);
            if items.is_empty() {
                continue;
            }
            seen.entry(key).or_default().push(Observation {
                time: kill.time.clone(),
                source,
                items,
            });
        }
    }
    seen
}

/// The build that stands for a player: the weapon seen most often, and of the sightings with
/// that weapon the latest one with the most items. Also returns every distinct weapon seen.
fn pick_loadout(observations: &[Observation]) -> Option<(&Observation, Vec<String>)> {
    let mut counts = HashMap::<Option<String>, usize>::new();
    for observation in observations {
        *counts.entry(observation.weapon()).or_default() += 1;
    }
    let top_weapon = counts
        .iter()
        .max_by(|(wa, ca), (wb, cb)| ca.cmp(cb).then_with(|| wb.cmp(wa)))
        .map(|(weapon, _)| weapon.clone())?;
    let picked = observations
        .iter()
        .filter(|o| o.weapon() == top_weapon)
        .max_by(|a, b| {
            a.items
                .len()
                .cmp(&b.items.len())
                .then_with(|| a.time.cmp(&b.time))
        })?;
    let mut weapons = counts.into_keys().flatten().collect::<Vec<_>>();
    weapons.sort();
    Some((picked, weapons))
}

/// Whether a battle player belongs to our guild. An alliance tenant has no guild of its own,
/// so its friendly guilds count.
fn is_ours(side: &FriendlySide, player: &BattlePlayer) -> bool {
    if side.has_own_guild() {
        side.is_own(&player.guild_id)
    } else {
        side.contains(&player.guild_id, &player.guild_name)
    }
}

/// Our guild's players across the snapshots, rolled up per player, with their observed build.
fn collect_members(snapshots: &[Snapshot], side: &FriendlySide) -> Vec<GuildRosterMember> {
    let mut members = HashMap::<String, GuildRosterMember>::new();
    let mut observations = HashMap::<String, Vec<Observation>>::new();
    for snapshot in snapshots {
        let players: Vec<BattlePlayer> =
            serde_json::from_str(&snapshot.players_json).unwrap_or_default();
        let kills: Vec<BattleKillEvent> =
            serde_json::from_str(&snapshot.kills_json).unwrap_or_default();
        let mut battle_observations = observations_by_player(&kills);
        for player in players.iter().filter(|player| is_ours(side, player)) {
            let key = player_key(&player.id, &player.name);
            // Sightings are keyed by id when the feed has one, so look the name up too.
            let mut sightings = battle_observations.remove(&key).unwrap_or_default();
            sightings.extend(
                battle_observations
                    .remove(&player_key("", &player.name))
                    .unwrap_or_default(),
            );
            observations
                .entry(key.clone())
                .or_default()
                .extend(sightings);
            let member = members.entry(key).or_insert_with(|| GuildRosterMember {
                albion_player_id: Some(player.id.trim().to_string()).filter(|id| !id.is_empty()),
                name: player.name.clone(),
                user_id: None,
                username: None,
                battles_present: 0,
                kills: 0,
                deaths: 0,
                assists: 0,
                kill_fame: 0,
                death_fame: 0,
                item_power: 0.0,
                damage_done: 0.0,
                healing_done: 0.0,
                role: None,
                loadout: Vec::new(),
                loadout_source: None,
                observations: 0,
                weapons_seen: Vec::new(),
                assigned: None,
                verdict: BuildVerdict::NoEvent,
                mismatched_slots: Vec::new(),
                matched_build: None,
            });
            member.battles_present += 1;
            member.kills += player.kills;
            member.deaths += player.deaths;
            member.assists += player.assists;
            member.kill_fame += player.kill_fame;
            member.death_fame += player.death_fame;
            member.item_power = member.item_power.max(player.item_power);
            member.damage_done += player.damage_done;
            member.healing_done += player.healing_done;
            if member.role.is_none() {
                member.role.clone_from(&player.role);
            }
        }
    }
    let mut members = members
        .into_iter()
        .map(|(key, mut member)| {
            let sightings = observations.remove(&key).unwrap_or_default();
            member.observations = i64::try_from(sightings.len()).unwrap_or(i64::MAX);
            if let Some((picked, weapons)) = pick_loadout(&sightings) {
                member.loadout.clone_from(&picked.items);
                member.loadout_source = Some(picked.source.to_string());
                if weapons.len() > 1 {
                    member.weapons_seen = weapons;
                }
            }
            member
        })
        .collect::<Vec<_>>();
    members.sort_by(|a, b| {
        b.kills
            .cmp(&a.kills)
            .then_with(|| b.kill_fame.cmp(&a.kill_fame))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    members
}

// ---------------------------------------------------------------------------------------------
// Comparison with the event's roster
// ---------------------------------------------------------------------------------------------

/// The outcome of [`judge`].
#[derive(Debug, Clone, PartialEq, Eq)]
struct Judgement {
    verdict: BuildVerdict,
    mismatched_slots: Vec<String>,
    matched_build: Option<RosterBuildRef>,
}

impl Judgement {
    const fn of(verdict: BuildVerdict) -> Self {
        Self {
            verdict,
            mismatched_slots: Vec::new(),
            matched_build: None,
        }
    }
}

/// Tier-less base of each judged slot of a loadout.
fn judged_bases(items: &[RosterItem]) -> HashMap<&str, String> {
    items
        .iter()
        .filter(|item| JUDGED_SLOTS.contains(&item.slot.as_str()) && !item.item_type.is_empty())
        .map(|item| (item.slot.as_str(), base_identifier(&item.item_type)))
        .collect()
}

/// Compares an observed loadout with the assigned build's items.
///
/// `comp_weapons` maps each tier-less weapon of the event's comps to one build that uses it.
fn judge(
    observed: &[RosterItem],
    assigned: Option<&[RosterItem]>,
    comp_weapons: &HashMap<String, RosterBuildRef>,
) -> Judgement {
    let Some(assigned) = assigned else {
        return Judgement::of(BuildVerdict::NoSeat);
    };
    if observed.is_empty() {
        return Judgement::of(BuildVerdict::Unobserved);
    }
    let seen = judged_bases(observed);
    let planned = judged_bases(assigned);
    if let Some(planned_weapon) = planned.get("weapon")
        && seen.get("weapon") != Some(planned_weapon)
    {
        let matched = seen
            .get("weapon")
            .and_then(|weapon| comp_weapons.get(weapon));
        return Judgement {
            verdict: if matched.is_some() {
                BuildVerdict::OtherBuild
            } else {
                BuildVerdict::Wrong
            },
            mismatched_slots: vec!["weapon".to_string()],
            matched_build: matched.cloned(),
        };
    }
    let mismatched_slots = JUDGED_SLOTS
        .iter()
        .filter(|slot| **slot != "weapon")
        .filter(|slot| {
            planned
                .get(**slot)
                .is_some_and(|want| seen.get(**slot) != Some(want))
        })
        .map(|slot| (*slot).to_string())
        .collect::<Vec<_>>();
    Judgement {
        verdict: if mismatched_slots.is_empty() {
            BuildVerdict::Exact
        } else {
            BuildVerdict::Similar
        },
        mismatched_slots,
        matched_build: None,
    }
}

/// A build of the event, with its main loadout.
struct PlannedBuild {
    id: i64,
    name: String,
    role: String,
    items: Vec<RosterItem>,
}

/// A member's seat on the event roster.
struct PlannedSeat {
    build_id: i64,
    party_name: Option<String>,
}

/// What the event planned: who sits where, the builds involved and the comps' weapons.
struct EventPlan {
    event: RosterEventRef,
    /// Seats by user id.
    seats: Vec<(i64, PlannedSeat)>,
    builds: HashMap<i64, PlannedBuild>,
    comp_weapons: HashMap<String, RosterBuildRef>,
}

/// Build id and party id of a roster seat key: `party:<party>:build:<build>:<n>` or the
/// comp-level `build:<build>:<n>`.
fn parse_seat_key(key: &str) -> Option<(i64, Option<i64>)> {
    let parts = key.split(':').collect::<Vec<_>>();
    match parts.as_slice() {
        ["party", party_id, "build", build_id, _] => {
            Some((build_id.parse().ok()?, Some(party_id.parse().ok()?)))
        }
        ["build", build_id, _] => Some((build_id.parse().ok()?, None)),
        _ => None,
    }
}

impl EventPlan {
    async fn load(db: &DatabaseConnection, event_id: i64) -> Result<Option<Self>, AppError> {
        let Some(model) = event::Entity::find_by_id(event_id).one(db).await? else {
            return Ok(None);
        };
        let parties = event_party::Entity::find()
            .filter(event_party::Column::EventId.eq(event_id))
            .all(db)
            .await?;
        let party_names = parties
            .iter()
            .map(|party| {
                let name = party
                    .name
                    .clone()
                    .filter(|name| !name.trim().is_empty())
                    .unwrap_or_else(|| format!("Party {}", party.position + 1));
                (party.id, name)
            })
            .collect::<HashMap<_, _>>();
        let mut seats = Vec::new();
        for assignment in event_roster_assignment::Entity::find()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .all(db)
            .await?
        {
            let Some((build_id, party_id)) = parse_seat_key(&assignment.seat_key) else {
                continue;
            };
            seats.push((
                assignment.user_id,
                PlannedSeat {
                    build_id,
                    party_name: party_id.and_then(|id| party_names.get(&id).cloned()),
                },
            ));
        }

        let mut comp_ids = parties
            .iter()
            .map(|party| party.comp_id)
            .collect::<Vec<_>>();
        comp_ids.extend(model.comp_id);
        comp_ids.sort_unstable();
        comp_ids.dedup();
        let comp_build_ids = if comp_ids.is_empty() {
            Vec::new()
        } else {
            comp_build::Entity::find()
                .filter(comp_build::Column::CompId.is_in(comp_ids))
                .all(db)
                .await?
                .into_iter()
                .map(|row| row.build_id)
                .collect::<Vec<_>>()
        };
        let mut build_ids = comp_build_ids.clone();
        build_ids.extend(seats.iter().map(|(_, seat)| seat.build_id));
        build_ids.sort_unstable();
        build_ids.dedup();
        let builds = load_builds(db, &build_ids).await?;

        let mut comp_weapons = HashMap::new();
        let mut ordered = comp_build_ids;
        ordered.sort_unstable();
        ordered.dedup();
        for build_id in ordered {
            let Some(build) = builds.get(&build_id) else {
                continue;
            };
            if let Some(weapon) = build
                .items
                .iter()
                .find(|item| item.slot == "weapon" && !item.item_type.is_empty())
            {
                comp_weapons
                    .entry(base_identifier(&weapon.item_type))
                    .or_insert_with(|| RosterBuildRef {
                        id: build.id,
                        name: build.name.clone(),
                    });
            }
        }

        Ok(Some(Self {
            event: RosterEventRef {
                id: model.id,
                title: model.title,
            },
            seats,
            builds,
            comp_weapons,
        }))
    }
}

/// Loads builds with their main loadout. Each item is identified by its catalog base.
async fn load_builds(
    db: &DatabaseConnection,
    build_ids: &[i64],
) -> Result<HashMap<i64, PlannedBuild>, AppError> {
    if build_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut builds = build::Entity::find()
        .filter(build::Column::Id.is_in(build_ids.to_vec()))
        .all(db)
        .await?
        .into_iter()
        .map(|model| {
            (
                model.id,
                PlannedBuild {
                    id: model.id,
                    name: model.name,
                    role: model.role,
                    items: Vec::new(),
                },
            )
        })
        .collect::<HashMap<_, _>>();
    for item in build_item::Entity::find()
        .filter(build_item::Column::BuildId.is_in(build_ids.to_vec()))
        .filter(build_item::Column::Loadout.eq("main"))
        .order_by_asc(build_item::Column::Id)
        .all(db)
        .await?
    {
        let Some(build) = builds.get_mut(&item.build_id) else {
            continue;
        };
        // `openalbion_item_type` is the item's category (`weapon`, `armor`), not an identifier:
        // an item that resolves to none is shown but never compared.
        let item_type = base_identifier_for_stored_item(
            item.openalbion_item_id,
            item.openalbion_item_icon.as_deref(),
        )
        .unwrap_or_default();
        build.items.push(RosterItem {
            slot: item.slot,
            item_type,
            name: Some(item.openalbion_item_name),
            icon: item.openalbion_item_icon,
        });
    }
    Ok(builds)
}

/// Resolves a battle player to a member through the Albion link: the id wins, the character
/// name is the fallback (battle payloads do not always carry ids).
struct Identity {
    by_albion_id: HashMap<String, i64>,
    by_name: HashMap<String, i64>,
    usernames: HashMap<i64, String>,
}

impl Identity {
    async fn load(db: &DatabaseConnection) -> Result<Self, AppError> {
        let users = user::Entity::find().all(db).await?;
        let links = albion_link::Entity::find().all(db).await?;
        let by_discord = users
            .iter()
            .filter_map(|u| {
                u.discord_id
                    .as_deref()
                    .map(|discord| (discord.to_string(), u.id))
            })
            .collect::<HashMap<_, _>>();
        let mut by_albion_id = HashMap::new();
        let mut by_name = HashMap::new();
        for link in links {
            if let Some(user_id) = by_discord.get(&link.discord_id) {
                by_albion_id.insert(link.albion_player_id.clone(), *user_id);
                by_name.insert(link.albion_player_name.to_lowercase(), *user_id);
            }
        }
        Ok(Self {
            by_albion_id,
            by_name,
            usernames: users.into_iter().map(|u| (u.id, u.username)).collect(),
        })
    }

    fn resolve(&self, albion_id: Option<&str>, name: &str) -> Option<(i64, &str)> {
        let user_id = albion_id
            .and_then(|id| self.by_albion_id.get(id).copied())
            .or_else(|| self.by_name.get(&name.trim().to_lowercase()).copied())?;
        Some((user_id, self.username(user_id)?))
    }

    fn username(&self, user_id: i64) -> Option<&str> {
        self.usernames.get(&user_id).map(String::as_str)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(slot: &str, item_type: &str) -> RosterItem {
        RosterItem {
            slot: slot.to_string(),
            item_type: item_type.to_string(),
            name: None,
            icon: None,
        }
    }

    fn holy_build() -> Vec<RosterItem> {
        vec![
            item("weapon", "2H_HOLYSTAFF"),
            item("head", "HEAD_CLOTH_SET2"),
            item("armor", "ARMOR_CLOTH_SET2"),
            item("shoes", "SHOES_CLOTH_SET2"),
            item("cape", "CAPEITEM_FW_MARTLOCK"),
        ]
    }

    fn comp_weapons() -> HashMap<String, RosterBuildRef> {
        HashMap::from([(
            "2H_NATURESTAFF".to_string(),
            RosterBuildRef {
                id: 9,
                name: "Nature healer".to_string(),
            },
        )])
    }

    #[test]
    fn the_same_items_at_another_tier_are_an_exact_build() {
        let observed = vec![
            item("weapon", "T8_2H_HOLYSTAFF@2"),
            item("head", "T6_HEAD_CLOTH_SET2"),
            item("armor", "T7_ARMOR_CLOTH_SET2@1"),
            item("shoes", "T8_SHOES_CLOTH_SET2"),
            item("cape", "T6_CAPEITEM_FW_MARTLOCK"),
            item("potion", "T6_POTION_HEAL"),
        ];
        let judgement = judge(&observed, Some(&holy_build()), &comp_weapons());
        assert_eq!(judgement, Judgement::of(BuildVerdict::Exact));
    }

    #[test]
    fn the_right_weapon_in_other_armor_is_similar_and_names_the_slots() {
        let observed = vec![
            item("weapon", "T8_2H_HOLYSTAFF"),
            item("head", "T8_HEAD_PLATE_SET1"),
            item("armor", "T8_ARMOR_CLOTH_SET2"),
            item("shoes", "T8_SHOES_CLOTH_SET2"),
        ];
        let judgement = judge(&observed, Some(&holy_build()), &comp_weapons());
        assert_eq!(judgement.verdict, BuildVerdict::Similar);
        assert_eq!(judgement.mismatched_slots, vec!["head", "cape"]);
    }

    #[test]
    fn a_weapon_of_another_comp_build_is_told_apart_from_a_wrong_one() {
        let other = vec![item("weapon", "T8_2H_NATURESTAFF")];
        let judgement = judge(&other, Some(&holy_build()), &comp_weapons());
        assert_eq!(judgement.verdict, BuildVerdict::OtherBuild);
        assert_eq!(judgement.matched_build.map(|b| b.id), Some(9));

        let wrong = vec![item("weapon", "T8_MAIN_SWORD")];
        assert_eq!(
            judge(&wrong, Some(&holy_build()), &comp_weapons()).verdict,
            BuildVerdict::Wrong
        );
    }

    #[test]
    fn no_seat_and_no_sighting_have_their_own_verdicts() {
        let observed = vec![item("weapon", "T8_2H_HOLYSTAFF")];
        assert_eq!(
            judge(&observed, None, &comp_weapons()).verdict,
            BuildVerdict::NoSeat
        );
        assert_eq!(
            judge(&[], Some(&holy_build()), &comp_weapons()).verdict,
            BuildVerdict::Unobserved
        );
    }

    #[test]
    fn seat_keys_of_parties_and_comps_both_parse() {
        assert_eq!(parse_seat_key("party:3:build:41:2"), Some((41, Some(3))));
        assert_eq!(parse_seat_key("build:41:1"), Some((41, None)));
        assert_eq!(parse_seat_key("bench"), None);
    }

    fn kill(time: &str, raw: &Value) -> BattleKillEvent {
        serde_json::from_value(serde_json::json!({
            "event_id": 1,
            "time": time,
            "killer": {"id": "x", "name": "x", "guild_name": "g"},
            "victim": {"id": "y", "name": "y", "guild_name": "g"},
            "killer_item_power": 0.0,
            "victim_item_power": 0.0,
            "total_kill_fame": 0,
            "raw": raw,
        }))
        .expect("kill event")
    }

    fn person(id: &str, name: &str, weapon: &str) -> Value {
        serde_json::json!({
            "Id": id,
            "Name": name,
            "Equipment": {"MainHand": {"Type": weapon}, "Armor": {"Type": "T8_ARMOR_CLOTH_SET2"}, "OffHand": null}
        })
    }

    #[test]
    fn every_role_in_a_kill_is_a_sighting_and_the_most_used_weapon_wins() {
        let kills = vec![
            kill(
                "2026-12-20T15:00:00Z",
                &serde_json::json!({
                    "Killer": person("a", "Alpha", "T8_2H_HOLYSTAFF"),
                    "Victim": person("b", "Bravo", "T8_MAIN_SWORD"),
                    "Participants": [person("a", "Alpha", "T8_2H_HOLYSTAFF"), person("c", "Charlie", "T8_2H_AXE")],
                    "GroupMembers": [person("d", "Delta", "T8_2H_BOW")],
                }),
            ),
            kill(
                "2026-12-20T15:01:00Z",
                &serde_json::json!({
                    "Killer": person("c", "Charlie", "T8_2H_AXE"),
                    "Victim": person("a", "Alpha", "T8_2H_NATURESTAFF"),
                }),
            ),
            kill(
                "2026-12-20T15:02:00Z",
                &serde_json::json!({
                    "Killer": person("x", "Xray", "T8_MAIN_SWORD"),
                    "Victim": person("a", "Alpha", "T8_2H_HOLYSTAFF"),
                }),
            ),
        ];
        let seen = observations_by_player(&kills);
        let alpha = &seen["id:a"];
        assert_eq!(alpha.len(), 3, "the killer is counted once per kill");
        assert_eq!(seen["id:d"][0].source, "group");
        assert_eq!(seen["id:c"][0].source, "assist");

        let (picked, weapons) = pick_loadout(alpha).expect("a loadout");
        assert_eq!(picked.weapon().as_deref(), Some("2H_HOLYSTAFF"));
        assert_eq!(
            picked.source, "death",
            "the latest sighting with that weapon"
        );
        assert_eq!(weapons, vec!["2H_HOLYSTAFF", "2H_NATURESTAFF"]);
        assert!(
            picked.items.iter().all(|item| item.slot != "off_hand"),
            "an empty slot is no item"
        );
    }

    mod stored {
        use chrono::Utc;
        use sea_orm::{ActiveModelTrait, ActiveValue::Set};

        use super::super::*;
        use backend_entities::comps::{build_category, comp, comp_category};

        fn now() -> sea_orm::prelude::DateTimeWithTimeZone {
            Utc::now().into()
        }

        async fn insert_user(db: &DatabaseConnection, name: &str) -> i64 {
            user::ActiveModel {
                username: Set(name.to_string()),
                email: Set(format!("{name}@example.com")),
                role: Set("member".to_string()),
                discord_id: Set(Some(format!("discord-{name}"))),
                created_at: Set(now()),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert user")
            .id
        }

        async fn link(db: &DatabaseConnection, name: &str, albion_id: &str, albion_name: &str) {
            albion_link::ActiveModel {
                discord_id: Set(format!("discord-{name}")),
                albion_player_id: Set(albion_id.to_string()),
                albion_player_name: Set(albion_name.to_string()),
                linked_at: Set(now()),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert albion link");
        }

        /// A build whose items are known only by their render icon (no catalog id).
        async fn insert_build(
            db: &DatabaseConnection,
            category: i64,
            creator: i64,
            name: &str,
            items: &[(&str, &str)],
        ) -> i64 {
            let build_id = build::ActiveModel {
                name: Set(name.to_string()),
                role: Set("healer".to_string()),
                category_id: Set(category),
                version: Set(1),
                created_by: Set(creator),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert build")
            .id;
            for (slot, identifier) in items {
                build_item::ActiveModel {
                    build_id: Set(build_id),
                    loadout: Set("main".to_string()),
                    slot: Set((*slot).to_string()),
                    openalbion_item_type: Set((*slot).to_string()),
                    openalbion_item_id: Set(-1),
                    openalbion_item_name: Set(format!("{identifier} name")),
                    openalbion_item_icon: Set(Some(format!(
                        "https://render.albiononline.com/v1/item/{identifier}.png"
                    ))),
                    openalbion_item_tier: Set(None),
                    openalbion_item_quality: Set(4),
                    openalbion_item_enchantment: Set(0),
                    ..Default::default()
                }
                .insert(db)
                .await
                .expect("insert build item");
            }
            build_id
        }

        fn player(id: &str, name: &str, guild_id: &str, kills: i64, deaths: i64) -> Value {
            serde_json::json!({
                "id": id, "name": name, "guild_id": guild_id, "guild_name": guild_id,
                "kills": kills, "deaths": deaths, "kill_fame": kills * 100, "death_fame": 0,
                "item_power": 1400.0,
            })
        }

        fn feed_person(id: &str, name: &str, weapon: &str) -> Value {
            serde_json::json!({
                "Id": id, "Name": name,
                "Equipment": {"MainHand": {"Type": weapon}, "Armor": {"Type": "T8_ARMOR_CLOTH_SET2"}},
            })
        }

        fn feed_kill(id: i64, killer: &Value, victim: &Value) -> Value {
            serde_json::json!({
                "event_id": id,
                "time": format!("2026-12-20T15:0{id}:00Z"),
                "killer": {"id": killer["Id"], "name": killer["Name"]},
                "victim": {"id": victim["Id"], "name": victim["Name"]},
                "killer_item_power": 0.0, "victim_item_power": 0.0, "total_kill_fame": 100,
                "raw": {"Killer": killer, "Victim": victim},
            })
        }

        /// One battle of an event: a member in the seat's build, one who played another seat's
        /// weapon (matched by character name), one without a seat, one seated member who never
        /// came, and an enemy who is no member.
        #[tokio::test]
        #[allow(
            clippy::too_many_lines,
            reason = "one scenario: the event, its seats and the battle"
        )]
        async fn a_battle_roster_checks_each_member_against_their_seat() {
            let db = backend_migration::testkit::migrated_sqlite().await;
            let creator = insert_user(&db, "creator").await;
            let alice = insert_user(&db, "alice").await;
            let bob = insert_user(&db, "bob").await;
            let carol = insert_user(&db, "carol").await;
            link(&db, "alice", "pa", "Alice").await;
            // Linked under another id: resolved through the character name.
            link(&db, "bob", "pb-old", "Bobby").await;

            let build_category = build_category::ActiveModel {
                name: Set("Healers".to_string()),
                slug: Set("healers".to_string()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert build category")
            .id;
            let holy = insert_build(
                &db,
                build_category,
                creator,
                "Holy",
                &[
                    ("weapon", "T8_2H_HOLYSTAFF"),
                    ("armor", "T8_ARMOR_CLOTH_SET2"),
                ],
            )
            .await;
            let nature = insert_build(
                &db,
                build_category,
                creator,
                "Nature",
                &[("weapon", "T8_2H_NATURESTAFF")],
            )
            .await;
            let comp_category = comp_category::ActiveModel {
                name: Set("Comps".to_string()),
                slug: Set("comps".to_string()),
                description: Set(None),
                created_at: Set(now()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert comp category")
            .id;
            let comp_id = comp::ActiveModel {
                name: Set("Castle".to_string()),
                description: Set(None),
                category_id: Set(comp_category),
                version: Set(1),
                created_by: Set(creator),
                created_at: Set(now()),
                updated_at: Set(now()),
                parent_id: Set(None),
                archived_at: Set(None),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert comp")
            .id;
            for build_id in [holy, nature] {
                comp_build::ActiveModel {
                    comp_id: Set(comp_id),
                    build_id: Set(build_id),
                    quantity: Set(2),
                    ..Default::default()
                }
                .insert(&db)
                .await
                .expect("insert comp build");
            }
            let event_id = event::ActiveModel {
                title: Set("Castle call".to_string()),
                description: Set(None),
                call_to_arms: Set(false),
                regear: Set(true),
                comp_id: Set(Some(comp_id)),
                player_cap: Set(None),
                created_by: Set(creator),
                event_date_utc: Set(now()),
                mass_time_utc: Set(None),
                start_time_utc: Set(None),
                created_at: Set(now()),
                updated_at: Set(now()),
                status: Set("completed".to_string()),
                started_at: Set(None),
                stopped_at: Set(None),
                auto_stop_deadline: Set(None),
                link_status: Set("idle".to_string()),
                link_attempts: Set(0),
                link_last_error: Set(None),
                link_battles_completed_at: Set(None),
                discord_voice_channel_id: Set(None),
                roster_version: Set(0),
                archived_at: Set(None),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert event")
            .id;
            let party = event_party::ActiveModel {
                event_id: Set(event_id),
                position: Set(0),
                name: Set(Some("Heals".to_string())),
                comp_id: Set(comp_id),
                created_at: Set(now()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert party")
            .id;
            for (user_id, seat_key) in [
                (alice, format!("party:{party}:build:{holy}:1")),
                (bob, format!("party:{party}:build:{holy}:2")),
                (carol, format!("build:{nature}:1")),
            ] {
                backend_entities::events::event_participation::ActiveModel {
                    event_id: Set(event_id),
                    user_id: Set(user_id),
                    primary_build_id: Set(None),
                    secondary_build_id: Set(None),
                    tertiary_build_id: Set(None),
                    created_at: Set(now()),
                    updated_at: Set(now()),
                    ..Default::default()
                }
                .insert(&db)
                .await
                .expect("insert sign-up");
                event_roster_assignment::ActiveModel {
                    event_id: Set(event_id),
                    user_id: Set(user_id),
                    seat_key: Set(seat_key),
                    assigned_by: Set(creator),
                    assigned_at: Set(now()),
                    updated_at: Set(now()),
                }
                .insert(&db)
                .await
                .expect("insert roster assignment");
            }

            let players = serde_json::json!([
                player("pa", "Alice", "guild-1", 1, 0),
                player("pb", "Bobby", "guild-1", 0, 1),
                player("pd", "Dave", "guild-1", 0, 0),
                player("px", "Xeno", "guild-2", 1, 1),
            ]);
            let kills = serde_json::json!([
                feed_kill(
                    1,
                    &feed_person("pa", "Alice", "T6_2H_HOLYSTAFF@1"),
                    &feed_person("px", "Xeno", "T8_MAIN_SWORD")
                ),
                feed_kill(
                    2,
                    &feed_person("px", "Xeno", "T8_MAIN_SWORD"),
                    &feed_person("pb", "Bobby", "T8_2H_NATURESTAFF")
                ),
            ]);
            backend_entities::battles::ActiveModel {
                battle_id: Set(500),
                start_time: Set(now()),
                end_time: Set(Some(now())),
                total_players: Set(4),
                total_kills: Set(2),
                total_fame: Set(200),
                guilds_json: Set("[]".to_string()),
                players_json: Set(players.to_string()),
                kills_json: Set(kills.to_string()),
                losses_json: Set("{}".to_string()),
                fetched_at: Set(now()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert snapshot");

            let side = FriendlySide::new("guild-1", &[], &[]);
            let roster = build_roster(&db, &side, vec![500, 501], Some(event_id))
                .await
                .expect("roster builds");

            assert_eq!(roster.stored_battle_ids, vec![500]);
            assert_eq!(
                roster.event.as_ref().map(|e| e.title.as_str()),
                Some("Castle call")
            );
            let by_name = |name: &str| {
                roster
                    .members
                    .iter()
                    .find(|m| m.name == name)
                    .unwrap_or_else(|| panic!("{name} is listed"))
            };
            assert_eq!(roster.members.len(), 3, "the enemy is no member");

            let alice_row = by_name("Alice");
            assert_eq!(alice_row.username.as_deref(), Some("alice"));
            assert_eq!(
                alice_row.verdict,
                BuildVerdict::Exact,
                "tier and enchantment are ignored"
            );
            assert_eq!(alice_row.loadout_source.as_deref(), Some("kill"));
            let seat = alice_row.assigned.as_ref().expect("alice has a seat");
            assert_eq!(
                (seat.name.as_str(), seat.party_name.as_deref()),
                ("Holy", Some("Heals"))
            );

            let bob_row = by_name("Bobby");
            assert_eq!(
                bob_row.user_id,
                Some(bob),
                "matched through the character name"
            );
            assert_eq!(bob_row.verdict, BuildVerdict::OtherBuild);
            assert_eq!(bob_row.matched_build.as_ref().map(|b| b.id), Some(nature));

            let dave_row = by_name("Dave");
            assert_eq!(dave_row.verdict, BuildVerdict::NoSeat);
            assert!(dave_row.loadout.is_empty());

            assert_eq!(roster.absent.len(), 1);
            assert_eq!(roster.absent[0].username, "carol");
            assert_eq!(roster.absent[0].build_name.as_deref(), Some("Nature"));
            assert_eq!(roster.absent[0].party_name, None);
            assert_eq!(
                (
                    roster.verdicts.exact,
                    roster.verdicts.other_build,
                    roster.verdicts.no_seat
                ),
                (1, 1, 1)
            );

            let without_event = build_roster(&db, &side, vec![500], None)
                .await
                .expect("roster");
            assert!(
                without_event
                    .members
                    .iter()
                    .all(|m| m.verdict == BuildVerdict::NoEvent)
            );
            assert!(without_event.absent.is_empty());
        }
    }
}
