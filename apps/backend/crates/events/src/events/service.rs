//! Business logic for the events module.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::str::FromStr;

use sea_orm::prelude::DateTimeWithTimeZone;
use sea_orm::sea_query::{Expr, Func};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, Condition, ConnectionTrait, DatabaseConnection, EntityTrait,
    PaginatorTrait, QueryFilter, QueryOrder, QuerySelect, Set, TransactionTrait,
};

use chrono::{DateTime, Duration as ChronoDuration, Utc};

use super::models::{
    AddEventMemberRequest, AssignRosterSeatRequest, BattlePerformanceStats, BuildBattleStats,
    BuildChoices, BuildPerformanceView, CompPerformanceView, CreateEventRequest, CreateEventRosterRoleRequest,
    EventBattleView, EventCompBuildView, EventDetailView, EventFightView, EventParticipantView,
    EventRevision, EventRosterRoleView, EventRosterSeatView, EventRosterView, EventSignupBuildView,
    EventSignupOptionsView, EventSignupPartyView, EventSplitStats, EventSummary, EventView,
    OpponentPerformanceView, ParticipantWeaponView, ParticipateEventRequest, RosterVersionRequest,
    SignupAvailability, SwapRosterSeatsRequest, ThirdBuildChoice, UpdateEventBattlesRequest,
    UpdateEventRequest,
};
use backend_entities::events::{
    event, event_battle, event_completion_xp, event_discord_role, event_participation,
    event_roster_assignment, event_roster_role, fight, fight_battle,
};

use super::fight_grouping::{
    FIGHT_GROUPING_VERSION, FightEvidence, FightGroupingDecision, score_fight_grouping,
};
use super::lifecycle::{Cause, Transition, Transitioned, XpFilter, transition_in_txn};
use super::parties::{
    EventSeatPlan, concrete_signup_count, insert_first_party, load_event_parties,
    unseat_missing_seats,
};
use backend_albion_data::albionbb::client::{AlbionBbBattleSummary, AlbionBbBattlesFilters};
use backend_albion_data::albionbb::service::AlbionBbService;
use backend_battles::battles::models::BattleGuildSummary;
use backend_battles::fight_analytics::service::{FightAggregateStats, FightOutcomeView};
use backend_combat::fit::{self, FitStrategy};
use backend_combat::seats::EventSeatKey;
use backend_core::albion_common::{BattleLinkingContext, FriendlySide};
use backend_core::errors::AppError;
use backend_core::pagination::{PaginatedData, PaginationParams, SortOrder, resolve_sort_key};
use backend_core::ratios::{kill_death_ratio, ratio_percent};
use backend_entities::battles::{
    BattleLossEstimate, BattlePlayer, Column as GuildBattleSnapshotColumn,
    Entity as GuildBattleSnapshotEntity, GuildLossEstimate, PlayerLossEstimate,
};
use backend_entities::battles_evidence::battle_guild_stat;
use backend_entities::comps::{build, comp, comp_build};
use backend_entities::fight_analytics::fight_stat;
use backend_entities::splits::{split, split_participant};
use backend_entities::status::comps::{BuildLoadout, BuildRole};
use backend_entities::status::splits::SplitStatus;
use backend_identity::audit::service::AuditService;
use backend_identity::users::weapons::{self, UserWeaponSet};
use backend_splits::service::SplitService;

/// Hard cap on how long an event session can stay live before the background
/// worker auto-stops it. Tuned to 3 hours per product requirement.
pub(super) const MAX_SESSION_DURATION: ChronoDuration = ChronoDuration::hours(3);

/// Grace period after a session is stopped during which the linker keeps
/// re-fetching `AlbionBB` to absorb the upstream's slow ingestion (~30 minutes).
const LINK_GRACE_PERIOD: ChronoDuration = ChronoDuration::minutes(45);

/// How long roster completion XP waits for battle linking before it falls back to the roster.
///
/// Linking normally ends [`LINK_GRACE_PERIOD`] after the stop. A tenant without an Albion guild
/// never runs the linker, so its events would otherwise wait forever.
const ATTENDANCE_WAIT_LIMIT: ChronoDuration = ChronoDuration::hours(6);

/// Outbox status of a roster completion row waiting for the attendance check.
const AWAITING_ATTENDANCE: &str = "awaiting_attendance";

/// How long before the earliest start signal of an event (the Start press, the scheduled
/// start or the mass call) a battle may begin and still be linked to it. Officers press
/// Start after the first engagement, not before it.
const LINK_WINDOW_LEAD: ChronoDuration = ChronoDuration::minutes(30);

/// How long after the event stopped (or, while it is live, after now) a battle may begin
/// and still be linked to it. Officers press Stop after the last fight, not at its end.
const LINK_WINDOW_TRAIL: ChronoDuration = ChronoDuration::minutes(20);

/// Longest `link_last_error` text stored on an event row.
const LINK_ERROR_MAX_CHARS: usize = 500;

/// Upstream list pages the linker walks at most; a safety cap so an upstream pagination
/// regression cannot spin the worker forever.
const MAX_LINK_BATTLE_PAGES: u64 = 100;

/// Keep flash VOD posts behind the same undo window as Discord announcements.
fn vod_delivery_eligible() -> Condition {
    Condition::all()
        .add(event::Column::ArchivedAt.is_null())
        .add(event::Column::Status.ne("cancelled"))
        .add(
            Condition::any()
                .add(event::Column::EventKind.ne("flash"))
                .add(
                    event::Column::CreatedAt
                        .lte(Utc::now().fixed_offset() - ChronoDuration::seconds(30)),
                ),
        )
}

/// Returns the roster size at which an expansion becomes visible.
///
/// The existing roster model treats a participant as a concrete slot reservation. Using integer
/// division deliberately floors the percentage: a ten-slot comp expands at `7/10`, matching the
/// product rule and avoiding a surprising extra signup at `8/10`.
fn expansion_threshold(capacity: i64) -> i64 {
    (capacity.max(1).saturating_mul(3) / 4).max(1)
}

/// Parses `party:{party}:build:{id}:{n}` into the assigned build identifier.
fn assigned_build_id_from_seat_key(seat_key: &str) -> Option<i64> {
    EventSeatKey::parse(seat_key).map(|key| key.build_id)
}

/// Maps each assigned member to the build of the seat they occupy.
fn assigned_builds_by_user(
    assignments: impl IntoIterator<Item = event_roster_assignment::Model>,
) -> HashMap<i64, i64> {
    assignments
        .into_iter()
        .filter_map(|assignment| {
            assigned_build_id_from_seat_key(&assignment.seat_key)
                .map(|build_id| (assignment.user_id, build_id))
        })
        .collect()
}

/// Loads the builds with the given ids in one query. Missing ids are simply absent from the
/// map; callers decide whether that is an error.
pub(super) async fn load_builds_by_id<C: ConnectionTrait>(
    db: &C,
    mut build_ids: Vec<i64>,
) -> Result<HashMap<i64, build::Model>, AppError> {
    build_ids.sort_unstable();
    build_ids.dedup();
    if build_ids.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(build::Entity::find()
        .filter(build::Column::Id.is_in(build_ids))
        .all(db)
        .await
        .map_err(AppError::Database)?
        .into_iter()
        .map(|build| (build.id, build))
        .collect())
}

/// Name of the build a participant is assigned to, using the already-loaded builds. An
/// assignment to the participant's own primary build reuses `primary_build_name`.
fn resolve_assigned_build_name(
    assigned_build_id: Option<i64>,
    primary_build_id: Option<i64>,
    primary_build_name: &str,
    builds_by_id: &HashMap<i64, build::Model>,
) -> Result<Option<String>, AppError> {
    let Some(assigned_build_id) = assigned_build_id else {
        return Ok(None);
    };
    if Some(assigned_build_id) == primary_build_id {
        return Ok(Some(primary_build_name.to_string()));
    }
    builds_by_id
        .get(&assigned_build_id)
        .map(|build| Some(build.name.clone()))
        .ok_or_else(|| AppError::NotFound(format!("Build {assigned_build_id} not found")))
}

/// How a member's weapons answer for a build carrying `weapon_key`, for self-service signup.
///
/// A build without a weapon is never gated. A weapon an officer locked is refused outright; once
/// the member declared at least one weapon, only declared or officer-certified weapons are
/// allowed. A member with no declarations yet is not limited, which keeps signup working until
/// they fill in their weapons.
fn signup_availability(weapons: &UserWeaponSet, weapon_key: Option<&str>) -> SignupAvailability {
    let Some(weapon_key) = weapon_key else {
        return SignupAvailability::Allowed;
    };
    if weapons.is_locked(weapon_key) {
        SignupAvailability::Locked
    } else if weapons.has_declarations() && !weapons.plays(weapon_key) {
        SignupAvailability::NotDeclared
    } else {
        SignupAvailability::Allowed
    }
}

/// The display name of a weapon key for an error message, falling back to the key itself.
fn weapon_label(weapon_key: &str) -> String {
    backend_albion_data::openalbion::service::weapon_name_for_key(weapon_key)
        .map_or_else(|| weapon_key.to_string(), str::to_string)
}

/// Refuses a self-service signup whose builds carry a weapon the member may not pick.
///
/// Reads nothing beyond the member's own weapon rows when they have none, so the common case
/// costs a single query.
async fn ensure_weapons_allow_signup<C: ConnectionTrait>(
    db: &C,
    user_id: i64,
    build_ids: &[i64],
) -> Result<(), AppError> {
    if build_ids.is_empty() {
        return Ok(());
    }
    let sets = weapons::load_sets_for_users(db, &[user_id]).await?;
    let Some(set) = sets.get(&user_id) else {
        return Ok(());
    };
    let weapon_keys = backend_combat::seats::main_weapon_keys(db, build_ids).await?;
    for build_id in build_ids {
        let Some(weapon_key) = weapon_keys.get(build_id) else {
            continue;
        };
        match signup_availability(set, Some(weapon_key)) {
            SignupAvailability::Allowed => {}
            SignupAvailability::Locked => {
                return Err(AppError::Validation(format!(
                    "{} is locked for you by an officer, so you cannot sign up with this build",
                    weapon_label(weapon_key)
                )));
            }
            SignupAvailability::NotDeclared => {
                return Err(AppError::Validation(format!(
                    "{} is not one of the weapons you declared; add it to your weapons first",
                    weapon_label(weapon_key)
                )));
            }
        }
    }
    Ok(())
}

/// The weapon rows of one participant as the roster board shows them, sorted by key.
fn participant_weapon_views(rows: Option<&Vec<weapons::Model>>) -> Vec<ParticipantWeaponView> {
    let mut views: Vec<ParticipantWeaponView> = rows
        .into_iter()
        .flatten()
        .map(|row| ParticipantWeaponView {
            weapon_key: row.weapon_key.clone(),
            proficiency: row
                .proficiency
                .as_deref()
                .and_then(weapons::WeaponProficiency::parse),
            locked: row.locked,
            certified: row.certified && !row.locked,
        })
        .collect();
    views.sort_by(|left, right| left.weapon_key.cmp(&right.weapon_key));
    views
}

/// The pre-existing `auto_fill_roster` behaviour: first matching seat in signup order.
///
/// A participant takes the first available seat for their primary build, then their secondary, then
/// their third choice; a participant matching none is left for the officer to place by hand.
/// A seat whose weapon an officer locked for the participant is skipped, as if it were taken.
/// `available` is mutated in place so a later participant cannot double-book a seat this pass just
/// gave away.
fn greedy_placements(
    unassigned: &[event_participation::Model],
    available: &mut Vec<EventRosterSeatView>,
    weapons_by_user: &HashMap<i64, UserWeaponSet>,
) -> Vec<(i64, String)> {
    let mut placements = Vec::new();
    for participant in unassigned {
        let locked_seat = |seat: &EventRosterSeatView| {
            seat.weapon_key.as_deref().is_some_and(|weapon_key| {
                weapons_by_user
                    .get(&participant.user_id)
                    .is_some_and(|set| set.is_locked(weapon_key))
            })
        };
        let index = available
            .iter()
            .position(|seat| {
                Some(seat.build_id) == participant.primary_build_id && !locked_seat(seat)
            })
            .or_else(|| {
                available.iter().position(|seat| {
                    Some(seat.build_id) == participant.secondary_build_id && !locked_seat(seat)
                })
            })
            .or_else(|| {
                available.iter().position(|seat| {
                    Some(seat.build_id) == participant.tertiary_build_id && !locked_seat(seat)
                })
            });
        if let Some(index) = index {
            let seat = available.remove(index);
            placements.push((participant.user_id, seat.key));
        }
    }
    placements
}

/// Turns unassigned participants and open seats into the plain shapes [`fit::assign`] takes.
///
/// Generic over [`ConnectionTrait`] so it serves both the read-only preview (a plain connection)
/// and the write path (already inside a transaction) with one implementation.
async fn fit_inputs<C: sea_orm::ConnectionTrait>(
    db: &C,
    unassigned: &[event_participation::Model],
    available: &[EventRosterSeatView],
) -> Result<(Vec<fit::Member>, Vec<fit::Seat>), AppError> {
    let user_ids: Vec<i64> = unassigned.iter().map(|entry| entry.user_id).collect();
    let weapons_by_user = weapons::load_sets_for_users(db, &user_ids).await?;
    let members: Vec<fit::Member> = unassigned
        .iter()
        .map(|entry| fit::Member {
            user_id: entry.user_id,
            primary_build_id: entry.primary_build_id,
            secondary_build_id: entry.secondary_build_id,
            weapons: weapons_by_user
                .get(&entry.user_id)
                .map(fit::MemberWeapons::from_set)
                .unwrap_or_default(),
        })
        .collect();

    // Every seat of the same build shares one loadout; a comp with, say, twenty Polehammer seats
    // should not cost twenty queries for the identical answer.
    let mut items_by_build: HashMap<i64, Vec<backend_combat::ip::EquippedItem>> = HashMap::new();
    let mut seats = Vec::with_capacity(available.len());
    for seat in available {
        let items = if let Some(items) = items_by_build.get(&seat.build_id) {
            items.clone()
        } else {
            let items = backend_combat::service::CombatService::build_loadout(
                db,
                seat.build_id,
                BuildLoadout::Main,
            )
            .await?;
            items_by_build.insert(seat.build_id, items.clone());
            items
        };
        seats.push(fit::Seat {
            seat_key: seat.key.clone(),
            build_id: seat.build_id,
            items,
        });
    }

    Ok((members, seats))
}

/// Returns the comp resolution target while retaining the event's explicit planning override.
fn comp_resolution_target(participant_count: usize, player_cap: Option<i64>) -> usize {
    let cap_reached = player_cap
        .and_then(|cap| usize::try_from(cap).ok())
        .is_some_and(|cap| participant_count >= cap);
    participant_count.saturating_add(usize::from(cap_reached))
}

fn parse_event_timestamp(value: &str, field: &str) -> Result<DateTime<Utc>, AppError> {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|timestamp| timestamp.with_timezone(&Utc))
        .map_err(|error| AppError::Validation(format!("Invalid {field}: {error}")))
}

fn validate_event_times(mass: DateTime<Utc>, start: DateTime<Utc>) -> Result<(), AppError> {
    if mass > start {
        return Err(AppError::Validation(
            "mass_time_utc must be earlier than or equal to start_time_utc".to_string(),
        ));
    }
    Ok(())
}

pub(super) fn reject_if_event_archived(model: &event::Model) -> Result<(), AppError> {
    if model.archived_at.is_some() {
        return Err(AppError::Conflict(format!(
            "Event {} is archived",
            model.id
        )));
    }
    Ok(())
}

/// Who an event is for: Community when it pings the configured Community role and is not shared
/// with the alliance, Guild otherwise (also when no Community role is configured). Pinging the
/// Guild role together with the Community role still makes it Community: it is open to both.
fn event_audience(
    discord_role_ids: &[String],
    community_role_id: Option<&str>,
    ping_alliance: bool,
) -> &'static str {
    match community_role_id {
        Some(community) if !ping_alliance && discord_role_ids.iter().any(|id| id == community) => {
            event::AUDIENCE_COMMUNITY
        }
        _ => event::AUDIENCE_GUILD,
    }
}

/// The configured roles an event audience pings. A missing settings row reads as all unset.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct AudienceRoles {
    /// The guild's event role (`discord_event_role_id`).
    pub guild: Option<String>,
    /// The role of alliance members on this Discord (`discord_alliance_role_id`).
    pub alliance: Option<String>,
    /// The Community role (`discord_community_role_id`).
    pub community: Option<String>,
}

/// Reads the Guild, Alliance and Community roles from the tenant's settings.
pub(crate) async fn audience_roles(db: &impl ConnectionTrait) -> Result<AudienceRoles, AppError> {
    Ok(backend_entities::admin::Entity::find_by_id(1)
        .one(db)
        .await
        .map_err(AppError::Database)?
        .map(|settings| AudienceRoles {
            guild: settings.discord_event_role_id,
            alliance: settings.discord_alliance_role_id,
            community: settings.discord_community_role_id,
        })
        .unwrap_or_default())
}

/// Decides a new event's audience and the roles its announcement pings.
///
/// `requested` is the audience the creator picked; without one it is derived from the pinged
/// roles ([`event_audience`]). A Community event is open to everyone, so it pings the Guild,
/// Alliance and Community roles that are configured, in that order, then any other role picked.
/// A Call to Arms is always a Guild event, and so is an event shared with the alliance.
fn resolve_audience(
    requested: Option<&str>,
    role_ids: Vec<String>,
    roles: &AudienceRoles,
    ping_alliance: bool,
    call_to_arms: bool,
) -> Result<(&'static str, Vec<String>), AppError> {
    let community = roles.community.as_deref();
    let pings_community = community.is_some_and(|id| role_ids.iter().any(|role| role == id));
    let audience = match requested.map(str::trim) {
        None | Some("") => event_audience(&role_ids, community, ping_alliance),
        Some(event::AUDIENCE_GUILD) => {
            if pings_community {
                return Err(AppError::Validation(
                    "a Guild event cannot ping the Community role: make it a Community event"
                        .to_string(),
                ));
            }
            event::AUDIENCE_GUILD
        }
        Some(event::AUDIENCE_COMMUNITY) => {
            if community.is_none() {
                return Err(AppError::Validation(
                    "no Community role is configured: set it in the Discord settings first"
                        .to_string(),
                ));
            }
            if ping_alliance {
                return Err(AppError::Validation(
                    "a Community event cannot be shared with the alliance".to_string(),
                ));
            }
            event::AUDIENCE_COMMUNITY
        }
        Some(other) => {
            return Err(AppError::Validation(format!(
                "audience must be '{}' or '{}', got '{other}'",
                event::AUDIENCE_GUILD,
                event::AUDIENCE_COMMUNITY
            )));
        }
    };
    if audience == event::AUDIENCE_COMMUNITY && call_to_arms {
        return Err(AppError::Validation(
            "a Call to Arms is a Guild event: it cannot be a Community event".to_string(),
        ));
    }
    if audience != event::AUDIENCE_COMMUNITY {
        return Ok((audience, role_ids));
    }
    let mut pinged: Vec<String> = [&roles.guild, &roles.alliance, &roles.community]
        .into_iter()
        .flatten()
        .cloned()
        .collect();
    for role in role_ids {
        if !pinged.contains(&role) {
            pinged.push(role);
        }
    }
    Ok((audience, pinged))
}

/// Most numbers a minimum-sets value may join with `+`.
const MIN_SETS_MAX_PARTS: usize = 4;

/// Normalizes a minimum-sets value: one to four numbers from 1 to 99 joined by `+` (`1`, `1+2`),
/// spaces and leading zeros dropped. Empty means none.
pub(super) fn normalize_min_sets(value: Option<&str>) -> Result<Option<String>, AppError> {
    let compact: String = value
        .unwrap_or_default()
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();
    if compact.is_empty() {
        return Ok(None);
    }
    let invalid = || {
        AppError::Validation(format!(
            "min_sets must be up to {MIN_SETS_MAX_PARTS} numbers from 1 to 99 joined by '+', such as 1 or 1+2"
        ))
    };
    let parts = compact.split('+').collect::<Vec<_>>();
    if parts.len() > MIN_SETS_MAX_PARTS {
        return Err(invalid());
    }
    let numbers = parts
        .into_iter()
        .map(|part| {
            if part.is_empty() || part.len() > 3 || !part.chars().all(|c| c.is_ascii_digit()) {
                return Err(invalid());
            }
            match part.parse::<u8>() {
                Ok(number @ 1..=99) => Ok(number.to_string()),
                _ => Err(invalid()),
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(numbers.join("+")))
}

fn normalize_discord_role_ids(role_ids: Vec<String>) -> Result<Vec<String>, AppError> {
    let mut normalized = Vec::with_capacity(role_ids.len());
    let mut seen = HashSet::with_capacity(role_ids.len());

    for role_id in role_ids {
        let role_id = role_id.trim();
        if !role_id.chars().all(|character| character.is_ascii_digit())
            || !(17..=20).contains(&role_id.len())
        {
            return Err(AppError::Validation(
                "discord_role_ids must contain Discord snowflakes (17-20 digits)".to_string(),
            ));
        }
        if seen.insert(role_id.to_string()) {
            normalized.push(role_id.to_string());
        }
    }

    Ok(normalized)
}

fn event_view_from_parts(
    model: event::Model,
    comp_name: Option<String>,
    created_by_username: String,
    discord_role_ids: Vec<String>,
) -> EventView {
    let start_time_utc = model.start_time_utc.unwrap_or(model.event_date_utc);
    let mass_time_utc = model
        .mass_time_utc
        .unwrap_or(start_time_utc - ChronoDuration::minutes(30));
    EventView {
        id: model.id,
        title: model.title,
        description: model.description,
        call_to_arms: model.call_to_arms,
        event_kind: model.event_kind,
        audience: model.audience,
        min_sets: model.min_sets,
        discord_role_ids,
        regear: model.regear,
        discord_voice_channel_id: model.discord_voice_channel_id,
        comp_id: model.comp_id,
        comp_name,
        player_cap: model.player_cap,
        created_by: model.created_by,
        created_by_username,
        caller_user_id: model.caller_user_id.unwrap_or(model.created_by),
        event_date_utc: start_time_utc.to_rfc3339(),
        mass_time_utc: mass_time_utc.to_rfc3339(),
        start_time_utc: start_time_utc.to_rfc3339(),
        created_at: model.created_at.to_rfc3339(),
        updated_at: model.updated_at.to_rfc3339(),
        roster_version: model.roster_version,
        status: model.status,
        started_at: model.started_at.map(|time| time.to_rfc3339()),
        stopped_at: model.stopped_at.map(|time| time.to_rfc3339()),
        auto_stop_deadline: model.auto_stop_deadline.map(|time| time.to_rfc3339()),
        link_status: model.link_status,
        link_attempts: model.link_attempts,
        link_last_error: model.link_last_error,
        link_battles_completed_at: model
            .link_battles_completed_at
            .map(|time| time.to_rfc3339()),
        archived_at: model.archived_at.map(|time| time.to_rfc3339()),
        ping_alliance: model.ping_alliance,
        alliance_discord_message_id: model.alliance_discord_message_id,
        vod_forum_post_enabled: model.vod_forum_post_enabled,
        vod_forum_post_status: model.vod_forum_post_status,
        vod_forum_thread_id: model.vod_forum_thread_id,
        discord_delivery: model.discord_delivery,
        alliance_discord_channel_id: None,
        alliance_discord_role_ids: Vec::new(),
        origin_guild_id: None,
        is_link: model.source_tenant_id.is_some(),
        source_tenant_id: model.source_tenant_id,
        source_event_id: model.source_event_id,
        source_tenant_name: None,
    }
}

/// Alliance Discord channel and roles resolved from the alliance tenant's guild settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlliancePingTargets {
    /// Guild tenant that owns the event.
    pub origin_guild_id: String,
    /// Alliance Discord events channel snowflake.
    pub channel_id: Option<String>,
    /// Alliance Discord event-ping role snowflakes.
    pub role_ids: Vec<String>,
}

/// Copies alliance Discord routing onto an event that opted into `ping_alliance`.
pub fn apply_alliance_ping_targets(view: &mut EventView, targets: &AlliancePingTargets) {
    if !view.ping_alliance {
        view.alliance_discord_channel_id = None;
        view.alliance_discord_role_ids = Vec::new();
        view.origin_guild_id = None;
        return;
    }
    view.origin_guild_id = Some(targets.origin_guild_id.clone());
    view.alliance_discord_channel_id = targets.channel_id.clone();
    view.alliance_discord_role_ids = targets.role_ids.clone();
}

/// Loads alliance events-channel and event-role settings for a guild tenant.
///
/// # Errors
///
/// Returns a database error when the control plane query fails.
pub async fn load_alliance_ping_targets(
    control: &DatabaseConnection,
    registry: &backend_identity::tenant::TenantRegistry,
    origin_guild_id: &str,
) -> Result<AlliancePingTargets, AppError> {
    use sea_orm::{ConnectionTrait, Statement};

    let mut targets = AlliancePingTargets {
        origin_guild_id: origin_guild_id.to_string(),
        channel_id: None,
        role_ids: Vec::new(),
    };
    let row = control
        .query_one(Statement::from_sql_and_values(
            control.get_database_backend(),
            "SELECT m.alliance_tenant_id \
             FROM alliance_memberships m \
             WHERE m.guild_tenant_id = $1 AND m.status = 'active'",
            [origin_guild_id.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Ok(targets);
    };
    let alliance_id: String = row.try_get_by_index(0)?;
    let alliance = match registry.get_or_load(&alliance_id).await {
        Ok(ctx) => ctx,
        Err(error) => {
            tracing::warn!(alliance_id, error = %error, "could not load alliance tenant for event ping");
            return Ok(targets);
        }
    };
    match backend_identity::admin::service::AdminService::get_guild_settings(&alliance.db).await {
        Ok(settings) => {
            targets.channel_id = settings.discord_events_channel_id;
            if let Some(role_id) = settings.discord_event_role_id.filter(|id| !id.is_empty()) {
                targets.role_ids = vec![role_id];
            }
        }
        Err(error) => {
            tracing::warn!(alliance_id, error = %error, "could not load alliance guild settings for event ping");
        }
    }
    Ok(targets)
}

/// An event's extra roster roles in the order they were added, which is the order their seats
/// are appended to the roster.
pub(super) async fn load_extra_roster_roles<C: ConnectionTrait>(
    db: &C,
    event_id: i64,
) -> Result<Vec<event_roster_role::Model>, AppError> {
    event_roster_role::Entity::find()
        .filter(event_roster_role::Column::EventId.eq(event_id))
        .order_by_asc(event_roster_role::Column::Id)
        .all(db)
        .await
        .map_err(AppError::Database)
}

async fn load_event_roster_roles(
    db: &DatabaseConnection,
    event_id: i64,
) -> Result<Vec<EventRosterRoleView>, AppError> {
    let extra_roles = load_extra_roster_roles(db, event_id).await?;
    let build_ids: Vec<i64> = extra_roles.iter().map(|role| role.build_id).collect();
    // Two queries for every role together, instead of one build lookup per role.
    let builds_by_id = load_builds_by_id(db, build_ids.clone()).await?;
    let weapon_keys = backend_combat::seats::main_weapon_keys(db, &build_ids).await?;

    let mut roles = Vec::with_capacity(extra_roles.len() + 1);
    roles.push(EventRosterRoleView {
        id: None,
        build_id: None,
        name: "Fill".to_string(),
        is_fill: true,
        weapon_key: None,
        party_id: None,
    });

    for role in extra_roles {
        let build = builds_by_id
            .get(&role.build_id)
            .ok_or_else(|| AppError::NotFound(format!("Build {} not found", role.build_id)))?;
        roles.push(EventRosterRoleView {
            id: Some(role.id),
            build_id: Some(role.build_id),
            name: build.name.clone(),
            is_fill: false,
            weapon_key: weapon_keys.get(&role.build_id).cloned(),
            party_id: role.party_id,
        });
    }

    Ok(roles)
}

/// Incremental accumulator for opponent analytics, built from the canonical evidence tables
/// (`battle_guild_stats`, `fights`) rather than the (about-to-be-dropped) `event_battles`
/// denormalized `opponent_*`/`is_win` columns.
#[derive(Debug, Clone, Default)]
struct OpponentRollup {
    guild_id: Option<String>,
    guild_name: String,
    battles: i64,
    wins: i64,
    losses: i64,
    guild_kill_fame: i64,
    opponent_kill_fame: i64,
}

/// Resolves "the opponent" for one battle: the non-friendly `battle_guild_stat` row with the
/// highest `kill_fame`.
///
/// This mirrors the old write-side rule in `linked_battle_snapshot`/`apply_canonical_snapshot_metrics`
/// (`.max_by_key(|guild| guild.kill_fame)`), which documented no explicit tie-break of its own —
/// it relied on whatever order the upstream API happened to return, which is not a real tie-break
/// rule. Ties here are broken by ascending `guild_id` instead, so the choice is reproducible.
fn select_battle_opponent(rows: &[battle_guild_stat::Model]) -> Option<&battle_guild_stat::Model> {
    rows.iter().filter(|row| !row.is_friendly).max_by(|a, b| {
        a.kill_fame
            .cmp(&b.kill_fame)
            // Reversed so that, on a kill_fame tie, the *smaller* guild_id wins under `max_by`.
            .then_with(|| b.guild_id.cmp(&a.guild_id))
    })
}

/// Resolves each raw `AlbionBB` battle id to the Fight it belongs to and that Fight's stored
/// outcome (`"victory"|"defeat"|"draw"|"unknown"`), via `fight_battles.battle_id -> fight_id ->
/// fights.outcome` (`fight_battles.battle_id` is unique table-wide). A battle id with no
/// `fight_battles` row yet (evidence not linked) is absent from the map.
async fn fight_membership_by_battle_id(
    db: &DatabaseConnection,
    battle_ids: &[i64],
) -> Result<HashMap<i64, (i64, String)>, AppError> {
    if battle_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let fight_id_by_battle: HashMap<i64, i64> = fight_battle::Entity::find()
        .filter(fight_battle::Column::BattleId.is_in(battle_ids.to_vec()))
        .all(db)
        .await
        .map_err(AppError::Database)?
        .into_iter()
        .map(|row| (row.battle_id, row.fight_id))
        .collect();

    let fight_ids: Vec<i64> = {
        let mut ids: Vec<i64> = fight_id_by_battle.values().copied().collect();
        ids.sort_unstable();
        ids.dedup();
        ids
    };
    let outcome_by_fight: HashMap<i64, String> = if fight_ids.is_empty() {
        HashMap::new()
    } else {
        fight::Entity::find()
            .filter(fight::Column::Id.is_in(fight_ids))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .map(|row| (row.id, row.outcome))
            .collect()
    };

    Ok(fight_id_by_battle
        .into_iter()
        .filter_map(|(battle_id, fight_id)| {
            outcome_by_fight
                .get(&fight_id)
                .map(|outcome| (battle_id, (fight_id, outcome.clone())))
        })
        .collect())
}

/// Resolves each raw `AlbionBB` battle id to its canonical Fight's outcome
/// (`"victory"|"defeat"|"draw"|"unknown"`). A battle id with no `fight_battles` row yet
/// (evidence not linked) resolves to `"unknown"` — the same value an actually-computed-but-
/// undecided fight would report; both mean "no verdict available" to a caller.
async fn outcome_by_battle_id(
    db: &DatabaseConnection,
    battle_ids: &[i64],
) -> Result<HashMap<i64, String>, AppError> {
    let membership = fight_membership_by_battle_id(db, battle_ids).await?;
    Ok(battle_ids
        .iter()
        .map(|&battle_id| {
            let outcome = membership
                .get(&battle_id)
                .map_or_else(|| "unknown".to_string(), |(_, outcome)| outcome.clone());
            (battle_id, outcome)
        })
        .collect())
}

/// The whole friendly side's numbers for one battle.
///
/// "Friendly" means the tenant's own guild plus its allies, the same side `fight_stats` (and so
/// the event headline stats) already sums. Event analytics therefore always report that combined
/// side, never one arbitrary friendly row.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct FriendlyTotals {
    players: i64,
    kills: i64,
    deaths: i64,
    kill_fame: i64,
}

/// Sums every friendly `battle_guild_stat` row of one battle (own guild and allies together), so
/// the result does not depend on the order the database returns the rows in. `None` when the
/// battle has no friendly row at all (evidence not hydrated yet).
fn friendly_totals(rows: &[battle_guild_stat::Model]) -> Option<FriendlyTotals> {
    let friendly = rows
        .iter()
        .filter(|row| row.is_friendly)
        .collect::<Vec<_>>();
    if friendly.is_empty() {
        return None;
    }
    Some(
        friendly
            .into_iter()
            .fold(FriendlyTotals::default(), |totals, row| FriendlyTotals {
                players: totals.players + i64::from(row.players),
                kills: totals.kills + i64::from(row.kills),
                deaths: totals.deaths + i64::from(row.deaths),
                kill_fame: totals.kill_fame + row.kill_fame,
            }),
    )
}

/// Loads `battle_guild_stat` rows for a set of raw `AlbionBB` battle ids, grouped by battle id.
async fn battle_guild_stats_by_battle_id(
    db: &DatabaseConnection,
    battle_ids: &[i64],
) -> Result<HashMap<i64, Vec<battle_guild_stat::Model>>, AppError> {
    if battle_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let rows = battle_guild_stat::Entity::find()
        .filter(battle_guild_stat::Column::BattleId.is_in(battle_ids.to_vec()))
        .all(db)
        .await
        .map_err(AppError::Database)?;

    let mut grouped: HashMap<i64, Vec<battle_guild_stat::Model>> = HashMap::new();
    for row in rows {
        grouped.entry(row.battle_id).or_default().push(row);
    }
    Ok(grouped)
}

/// Aggregates opponent analytics for a scope of raw `AlbionBB` battle ids (an event's battles, a
/// comp's battles, ...), replacing `event_battles`' denormalized `opponent_*`/`is_win` columns
/// with the canonical evidence tables.
///
/// A battle with no non-friendly `battle_guild_stat` row (e.g. every guild present is
/// friendly/allied) or no friendly row at all (evidence not hydrated) contributes nothing to any
/// rollup — not an error, not a fabricated opponent.
///
/// `battles`/`wins`/`losses` are counted per **Fight**, the same unit as the headline
/// `total_battles`/`wins`/`losses`: a three-segment victory over one guild is one fight and one
/// win, not three. A Fight whose segments name different main opponents counts once for each of
/// them. The verdict is the Fight's stored outcome: `"victory"` is a win, `"defeat"` a loss, and
/// a `"draw"` or `"unknown"` fight still counts toward `battles` (we did fight this guild) but
/// toward neither `wins` nor `losses` — collapsing "we don't know" into "we lost" would be a
/// real accuracy regression. A battle with no Fight yet counts as a Fight of its own.
///
/// Kill fame is summed over every segment. Our side's fame is the whole friendly side (own guild
/// plus allies, see [`friendly_totals`]).
async fn opponent_rollups_for_battles(
    db: &DatabaseConnection,
    battle_ids: &[i64],
) -> Result<Vec<OpponentRollup>, AppError> {
    if battle_ids.is_empty() {
        return Ok(Vec::new());
    }

    let stats_by_battle = battle_guild_stats_by_battle_id(db, battle_ids).await?;
    let fight_by_battle = fight_membership_by_battle_id(db, battle_ids).await?;

    let mut rollups: HashMap<String, OpponentRollup> = HashMap::new();
    // One entry per (fight, opponent) already counted toward `battles`/`wins`/`losses`. A battle
    // without a Fight is keyed by its own id, so it never collides with a real Fight.
    let mut counted: HashSet<((bool, i64), String)> = HashSet::new();
    let mut seen_battles: HashSet<i64> = HashSet::new();
    for &battle_id in battle_ids {
        if !seen_battles.insert(battle_id) {
            continue;
        }
        let Some(rows) = stats_by_battle.get(&battle_id) else {
            continue;
        };
        let Some(friendly) = friendly_totals(rows) else {
            continue;
        };
        let Some(opponent) = select_battle_opponent(rows) else {
            continue;
        };

        // `guild_id` can be empty on messy upstream payloads, so fall back to the name to still
        // group repeat opponents together instead of scattering them under distinct empty-id rows.
        let key = if opponent.guild_id.is_empty() {
            format!("name:{}", opponent.guild_name)
        } else {
            opponent.guild_id.clone()
        };
        let fight_key = fight_by_battle
            .get(&battle_id)
            .map_or((false, battle_id), |(fight_id, _)| (true, *fight_id));
        let first_for_fight = counted.insert((fight_key, key.clone()));
        let rollup = rollups.entry(key).or_insert_with(|| OpponentRollup {
            guild_id: (!opponent.guild_id.is_empty()).then(|| opponent.guild_id.clone()),
            guild_name: opponent.guild_name.clone(),
            ..Default::default()
        });

        rollup.guild_kill_fame += friendly.kill_fame;
        rollup.opponent_kill_fame += opponent.kill_fame;
        if first_for_fight {
            rollup.battles += 1;
            match fight_by_battle
                .get(&battle_id)
                .map(|(_, outcome)| outcome.as_str())
            {
                Some("victory") => rollup.wins += 1,
                Some("defeat") => rollup.losses += 1,
                _ => {}
            }
        }
    }

    Ok(rollups.into_values().collect())
}

/// Compact battle snapshot derived from `AlbionBB` for event analytics.
///
/// Used to carry only the two `event_battles` columns still populated this way
/// (`guild_players_count`/`battle_total_players`) — kills/deaths/fame, win/loss, and opponent
/// identity now come from the canonical evidence tables (`battle_guild_stats`, `fights`) at read
/// time instead of being written here (see `opponent_rollups_for_battles`, `outcome_by_battle_id`,
/// `to_event_battle_view`).
#[derive(Debug, Clone)]
struct LinkedBattleSnapshot {
    guild_players_count: i64,
    battle_total_players: i64,
}

/// Ranks the most relevant opponents for a scope of raw `AlbionBB` battle ids, from the
/// canonical evidence tables (see [`opponent_rollups_for_battles`]).
pub async fn build_top_opponents(
    db: &DatabaseConnection,
    battle_ids: &[i64],
) -> Result<Vec<OpponentPerformanceView>, AppError> {
    let rollups = opponent_rollups_for_battles(db, battle_ids).await?;

    let mut opponents: Vec<OpponentPerformanceView> = rollups
        .into_iter()
        .map(|rollup| OpponentPerformanceView {
            guild_id: rollup.guild_id,
            guild_name: rollup.guild_name,
            battles: rollup.battles,
            wins: rollup.wins,
            losses: rollup.losses,
            guild_kill_fame: rollup.guild_kill_fame,
            opponent_kill_fame: rollup.opponent_kill_fame,
        })
        .collect();

    opponents.sort_by(|left, right| {
        right
            .battles
            .cmp(&left.battles)
            .then(right.opponent_kill_fame.cmp(&left.opponent_kill_fame))
    });
    opponents.truncate(5);
    Ok(opponents)
}

/// Builds the persisted analytics snapshot for a battle summary.
fn linked_battle_snapshot(
    battle: &AlbionBbBattleSummary,
    context: &BattleLinkingContext,
) -> LinkedBattleSnapshot {
    // The whole friendly side (own guild plus allies), not whichever friendly guild the payload
    // happens to list first.
    let guild_players_count = battle
        .guilds
        .iter()
        .filter(|guild| context.is_friendly_guild(&guild.id, &guild.name))
        .map(|guild| guild.players)
        .sum();

    LinkedBattleSnapshot {
        guild_players_count,
        battle_total_players: battle.total_players,
    }
}

/// Applies the same analytics snapshot to both newly linked and refreshed rows.
fn apply_battle_snapshot(
    row: &mut event_battle::ActiveModel,
    snapshot: &LinkedBattleSnapshot,
) -> Result<(), AppError> {
    row.guild_players_count = Set(i32::try_from(snapshot.guild_players_count).map_err(|e| {
        AppError::Validation(format!(
            "Guild player count does not fit database column: {e}"
        ))
    })?);
    row.battle_total_players = Set(Some(i32::try_from(snapshot.battle_total_players).map_err(
        |e| {
            AppError::Validation(format!(
                "Battle player count does not fit database column: {e}"
            ))
        },
    )?));
    Ok(())
}

/// Grouping method written by the manual merge/move/split endpoints. An officer's decision:
/// automatic grouping never merges, flags or un-flags such a fight.
const MANUAL_GROUPING_METHOD: &str = "manual";

/// Ensures the initial one-Battle-per-Fight mapping exists for an Event.
///
/// This is intentionally idempotent: historical data predates the `fights` tables,
/// while newly linked Battles can arrive after the migration has run. A raw Battle
/// may belong to only one Fight globally, so a Battle whose Fight already belongs to a
/// different Event is skipped (and logged) rather than silently reassigned.
///
/// A Battle that already sits in an event-less ("orphan") Fight, usually one the sync worker
/// grouped before the linker ran, attaches that Fight to the Event only when every segment of it
/// is one of the Event's linked battles. Otherwise the segments the Event does not own are split
/// into an orphan Fight of their own first (see [`attach_orphan_fight_to_event`]).
async fn ensure_seed_fights_for_event(
    db: &DatabaseConnection,
    event_id: i64,
    battle_rows: &[event_battle::Model],
) -> Result<(), AppError> {
    let mut parsed = Vec::with_capacity(battle_rows.len());
    for battle in battle_rows {
        let battle_id = battle.albionbb_battle_id.parse::<i64>().map_err(|error| {
            AppError::Validation(format!(
                "Event {event_id} has an invalid AlbionBB battle id '{}': {error}",
                battle.albionbb_battle_id
            ))
        })?;
        parsed.push((battle_id, battle));
    }
    // The caller may pass only the battles it just linked, so segments are judged against
    // everything the Event owns.
    let mut event_battle_ids = event_battle::Entity::find()
        .filter(event_battle::Column::EventId.eq(event_id))
        .all(db)
        .await
        .map_err(AppError::Database)?
        .into_iter()
        .filter_map(|row| row.albionbb_battle_id.parse::<i64>().ok())
        .collect::<HashSet<_>>();
    event_battle_ids.extend(parsed.iter().map(|(battle_id, _)| *battle_id));

    for (battle_id, battle) in parsed {
        if let Some(link) = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(battle_id))
            .one(db)
            .await
            .map_err(AppError::Database)?
        {
            let existing_fight = fight::Entity::find_by_id(link.fight_id)
                .one(db)
                .await
                .map_err(AppError::Database)?
                .ok_or_else(|| {
                    AppError::Internal(format!(
                        "Fight segment {} references missing fight {}",
                        link.id, link.fight_id
                    ))
                })?;
            match existing_fight.event_id {
                Some(existing_event_id) if existing_event_id != event_id => {
                    tracing::warn!(
                        event_id,
                        battle_id,
                        existing_event_id,
                        "skipping a battle whose fight already belongs to another event"
                    );
                }
                Some(_) => {}
                None => {
                    attach_orphan_fight_to_event(db, existing_fight, event_id, &event_battle_ids)
                        .await?;
                }
            }
            continue;
        }

        let created = fight::ActiveModel {
            event_id: Set(Some(event_id)),
            started_at: Set(battle.battle_started_at),
            ended_at: Set(None),
            grouping_method: Set("seeded".to_string()),
            ..Default::default()
        }
        .insert(db)
        .await
        .map_err(AppError::Database)?;
        fight_battle::ActiveModel {
            fight_id: Set(created.id),
            battle_id: Set(battle_id),
            sequence_number: Set(1),
            ..Default::default()
        }
        .insert(db)
        .await
        .map_err(AppError::Database)?;
        let _ = backend_battles::fight_analytics::writer::recompute_fight_analytics(db, created.id)
            .await;
    }
    Ok(())
}

/// Earliest start and latest known end across the given segments' snapshots.
///
/// Reads only the two timestamp columns. A segment without a snapshot contributes nothing.
async fn segments_time_span<C: ConnectionTrait>(
    db: &C,
    segments: &[fight_battle::Model],
) -> Result<(Option<DateTimeWithTimeZone>, Option<DateTimeWithTimeZone>), AppError> {
    let battle_ids = segments
        .iter()
        .map(|segment| segment.battle_id)
        .collect::<Vec<_>>();
    if battle_ids.is_empty() {
        return Ok((None, None));
    }
    let rows = GuildBattleSnapshotEntity::find()
        .select_only()
        .column(GuildBattleSnapshotColumn::StartTime)
        .column(GuildBattleSnapshotColumn::EndTime)
        .filter(GuildBattleSnapshotColumn::BattleId.is_in(battle_ids))
        .into_tuple::<(DateTimeWithTimeZone, Option<DateTimeWithTimeZone>)>()
        .all(db)
        .await
        .map_err(AppError::Database)?;
    let started = rows.iter().map(|(start, _)| *start).min();
    let ended = rows.iter().filter_map(|(_, end)| *end).max();
    Ok((started, ended))
}

/// Attaches an event-less Fight to an Event without dragging in Battles the Event never linked.
///
/// When every segment is one of `event_battle_ids` the whole Fight is attached. Otherwise the
/// segments outside the Event move into a new orphan Fight (later regrouped by
/// [`group_orphan_fights`] only with other orphans of the same event scope) and the Event keeps
/// the original Fight with the segments it owns. Everything happens in one transaction.
async fn attach_orphan_fight_to_event(
    db: &DatabaseConnection,
    orphan: fight::Model,
    event_id: i64,
    event_battle_ids: &HashSet<i64>,
) -> Result<(), AppError> {
    let txn = db.begin().await.map_err(AppError::Database)?;
    // Re-read inside the transaction: another writer may have attached or merged it meanwhile.
    let Some(orphan) = fight::Entity::find_by_id(orphan.id)
        .one(&txn)
        .await
        .map_err(AppError::Database)?
    else {
        return Ok(());
    };
    if orphan.event_id.is_some() {
        return Ok(());
    }
    let segments = fight_battle::Entity::find()
        .filter(fight_battle::Column::FightId.eq(orphan.id))
        .order_by_asc(fight_battle::Column::SequenceNumber)
        .all(&txn)
        .await
        .map_err(AppError::Database)?;
    let (inside, outside): (Vec<_>, Vec<_>) = segments
        .into_iter()
        .partition(|segment| event_battle_ids.contains(&segment.battle_id));

    let orphan_id = orphan.id;
    let was_manual = orphan.grouping_method == MANUAL_GROUPING_METHOD;
    let fallback_started_at = orphan.started_at;
    let mut kept: fight::ActiveModel = orphan.into();
    let mut split_off_id = None;
    if !outside.is_empty() {
        let (outside_start, outside_end) = segments_time_span(&txn, &outside).await?;
        let (inside_start, inside_end) = segments_time_span(&txn, &inside).await?;
        let split_off = fight::ActiveModel {
            event_id: Set(None),
            started_at: Set(outside_start.unwrap_or(fallback_started_at)),
            ended_at: Set(outside_end),
            grouping_method: Set("seeded".to_string()),
            ..Default::default()
        }
        .insert(&txn)
        .await
        .map_err(AppError::Database)?;
        for (index, segment) in outside.into_iter().enumerate() {
            let mut active: fight_battle::ActiveModel = segment.into();
            active.fight_id = Set(split_off.id);
            active.sequence_number = Set(i32::try_from(index).unwrap_or(i32::MAX) + 1);
            active.update(&txn).await.map_err(AppError::Database)?;
        }
        for (index, segment) in inside.into_iter().enumerate() {
            let sequence = i32::try_from(index).unwrap_or(i32::MAX) + 1;
            if segment.sequence_number != sequence {
                let mut active: fight_battle::ActiveModel = segment.into();
                active.sequence_number = Set(sequence);
                active.update(&txn).await.map_err(AppError::Database)?;
            }
        }
        kept.started_at = Set(inside_start.unwrap_or(fallback_started_at));
        kept.ended_at = Set(inside_end);
        if !was_manual {
            // The grouping evidence covered segments this Fight no longer holds.
            kept.grouping_method = Set("seeded".to_string());
            kept.grouping_confidence = Set(0.0);
            kept.needs_review = Set(false);
        }
        split_off_id = Some(split_off.id);
    }
    kept.event_id = Set(Some(event_id));
    kept.updated_at = Set(Utc::now().into());
    kept.update(&txn).await.map_err(AppError::Database)?;
    txn.commit().await.map_err(AppError::Database)?;

    for fight_id in std::iter::once(orphan_id).chain(split_off_id) {
        let _ =
            backend_battles::fight_analytics::writer::recompute_fight_analytics(db, fight_id).await;
    }
    Ok(())
}

/// Returns whether the globally canonical Battle is linked to a different Event.
async fn battle_is_assigned_to_another_event(
    db: &DatabaseConnection,
    event_id: i64,
    battle_id: i64,
) -> Result<bool, AppError> {
    let Some(link) = fight_battle::Entity::find()
        .filter(fight_battle::Column::BattleId.eq(battle_id))
        .one(db)
        .await
        .map_err(AppError::Database)?
    else {
        return Ok(false);
    };
    let existing_fight = fight::Entity::find_by_id(link.fight_id)
        .one(db)
        .await
        .map_err(AppError::Database)?
        .ok_or_else(|| {
            AppError::Internal(format!(
                "Fight segment {} references missing fight {}",
                link.id, link.fight_id
            ))
        })?;
    Ok(matches!(
        existing_fight.event_id,
        Some(existing_event_id) if existing_event_id != event_id
    ))
}

/// Conservatively merges adjacent seeded Battles from one Event when hydrated evidence proves
/// that they are segments of the same real engagement. Ambiguous candidates remain separate and
/// are persisted as requiring officer review.
async fn automatically_group_event_fights(
    db: &DatabaseConnection,
    event_id: i64,
    context: Option<&BattleLinkingContext>,
) -> Result<(), AppError> {
    let Some(context) = context else {
        return Ok(());
    };
    let fights = fight::Entity::find()
        .filter(fight::Column::EventId.eq(event_id))
        .order_by_asc(fight::Column::StartedAt)
        .all(db)
        .await
        .map_err(AppError::Database)?;
    if fights.len() < 2 {
        return Ok(());
    }
    let fight_ids = fights.iter().map(|fight| fight.id).collect::<Vec<_>>();
    group_fights_by_adjacent_evidence(db, fight_ids, Some(event_id), context, false).await
}

/// Seeds the Fights of an Event's linked battles and groups adjacent ones.
///
/// The one write the event page performs. Event-scoped grouping has no other caller, so a freshly
/// linked Event is only grouped once somebody reads it. Failures are logged and skipped (never
/// surfaced as an error): another writer racing us, or a battle owned by another event, must not
/// turn a read into a 409/500.
pub async fn sync_event_fights(
    db: &DatabaseConnection,
    event_id: i64,
    battle_rows: &[event_battle::Model],
    context: Option<&BattleLinkingContext>,
) {
    if let Err(error) = ensure_seed_fights_for_event(db, event_id, battle_rows).await {
        tracing::warn!(event_id, %error, "could not seed fights for the event, skipping");
        return;
    }
    if let Err(error) = automatically_group_event_fights(db, event_id, context).await {
        tracing::warn!(event_id, %error, "could not group the event's fights, skipping");
    }
}

/// The friendly side as a [`FriendlySide`], so grouping evidence resolves guilds and players the
/// same way outcomes and analytics do.
fn friendly_side_for(context: &BattleLinkingContext) -> FriendlySide {
    FriendlySide::new(
        context.guild_id().unwrap_or_default(),
        &context.allied_guild_ids(),
        &context.allied_guild_names(),
    )
}

/// Identity of a guild for grouping evidence: its id, or its lower-cased name when the payload
/// has no id. Never blank, so two guilds without ids cannot "overlap" as `""`.
fn guild_evidence_key(guild: &BattleGuildSummary) -> Option<String> {
    let id = guild.id.trim();
    if !id.is_empty() {
        return Some(format!("id:{id}"));
    }
    let name = guild.name.trim();
    (!name.is_empty()).then(|| format!("name:{}", name.to_ascii_lowercase()))
}

/// Identity of a player for grouping evidence, mirroring the fights module's
/// `player_rollup_key`: `AlbionBB` exposes no player id, so a blank id falls back to the
/// lower-cased name qualified by guild (two guilds can share a display name). Never blank.
fn player_evidence_key(player: &BattlePlayer) -> String {
    let id = player.id.trim();
    if id.is_empty() {
        format!(
            "name:{}|{}",
            player.name.trim().to_ascii_lowercase(),
            player.guild_name.trim().to_ascii_lowercase()
        )
    } else {
        format!("id:{id}")
    }
}

/// One event's active window: from the Start press until the Stop press (open-ended while live).
#[derive(Debug, Clone)]
struct EventWindow {
    event_id: i64,
    from: DateTime<Utc>,
    to: Option<DateTime<Utc>>,
}

/// Which event, if any, each battle in an orphan-grouping pass belongs to.
///
/// A battle linked in `event_battles` belongs to that event; otherwise it belongs to the event
/// whose window contains its start. Orphan grouping never merges across two different scopes
/// (inside a window and outside it, or two different events), because the event would then claim
/// a battle it never linked.
#[derive(Debug, Default)]
struct OrphanEventScope {
    linked: HashMap<i64, i64>,
    windows: Vec<EventWindow>,
}

impl OrphanEventScope {
    /// The event owning this battle, `None` when it is outside every event.
    fn event_of(&self, battle_id: i64, started_at: DateTime<Utc>) -> Option<i64> {
        if let Some(event_id) = self.linked.get(&battle_id) {
            return Some(*event_id);
        }
        self.windows
            .iter()
            .find(|window| window.from <= started_at && window.to.is_none_or(|to| started_at <= to))
            .map(|window| window.event_id)
    }
}

/// Loads the event links and windows relevant to a set of orphan battles.
async fn load_orphan_event_scope(
    db: &DatabaseConnection,
    battle_ids: &[i64],
    earliest_start: Option<DateTime<Utc>>,
) -> Result<OrphanEventScope, AppError> {
    let mut scope = OrphanEventScope::default();
    if battle_ids.is_empty() {
        return Ok(scope);
    }
    let raw_ids = battle_ids
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    for row in event_battle::Entity::find()
        .filter(event_battle::Column::AlbionbbBattleId.is_in(raw_ids))
        .all(db)
        .await
        .map_err(AppError::Database)?
    {
        if let Ok(battle_id) = row.albionbb_battle_id.parse::<i64>() {
            scope.linked.insert(battle_id, row.event_id);
        }
    }
    if let Some(earliest_start) = earliest_start {
        let events = event::Entity::find()
            .filter(event::Column::StartedAt.is_not_null())
            .filter(
                Condition::any()
                    .add(event::Column::StoppedAt.is_null())
                    .add(event::Column::StoppedAt.gte(earliest_start)),
            )
            .order_by_asc(event::Column::StartedAt)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        scope.windows = events
            .into_iter()
            .filter_map(|model| {
                Some(EventWindow {
                    event_id: model.id,
                    from: model.started_at?.with_timezone(&Utc),
                    to: model.stopped_at.map(|time| time.with_timezone(&Utc)),
                })
            })
            .collect();
    }
    Ok(scope)
}

/// Merges `right_fight_id` into `left_fight_id` in one transaction: the right fight's segments
/// are appended to the left, the left fight's grouping metadata is refreshed and the right fight
/// is deleted. Returns `false` (and changes nothing) when either fight has vanished or they
/// belong to different events, which happens when another writer raced this pass.
async fn auto_merge_fights(
    db: &DatabaseConnection,
    left_fight_id: i64,
    right_fight_id: i64,
    score: f64,
    right_ended_at: Option<DateTime<Utc>>,
    keep_needs_review: bool,
) -> Result<bool, AppError> {
    let txn = db.begin().await.map_err(AppError::Database)?;
    let left = fight::Entity::find_by_id(left_fight_id)
        .one(&txn)
        .await
        .map_err(AppError::Database)?;
    let right = fight::Entity::find_by_id(right_fight_id)
        .one(&txn)
        .await
        .map_err(AppError::Database)?;
    let (Some(left), Some(right)) = (left, right) else {
        tracing::warn!(
            left_fight_id,
            right_fight_id,
            "skipping an automatic merge: a fight is gone"
        );
        txn.rollback().await.map_err(AppError::Database)?;
        return Ok(false);
    };
    if left.event_id != right.event_id {
        tracing::warn!(
            left_fight_id,
            right_fight_id,
            "skipping an automatic merge: the fights belong to different events"
        );
        txn.rollback().await.map_err(AppError::Database)?;
        return Ok(false);
    }

    let moved_segments = fight_battle::Entity::find()
        .filter(fight_battle::Column::FightId.eq(right_fight_id))
        .order_by_asc(fight_battle::Column::SequenceNumber)
        .all(&txn)
        .await
        .map_err(AppError::Database)?;
    let sequence_offset = i32::try_from(
        fight_battle::Entity::find()
            .filter(fight_battle::Column::FightId.eq(left_fight_id))
            .count(&txn)
            .await
            .map_err(AppError::Database)?,
    )
    .unwrap_or(i32::MAX);
    for (index, segment) in moved_segments.into_iter().enumerate() {
        let mut active: fight_battle::ActiveModel = segment.into();
        active.fight_id = Set(left_fight_id);
        active.sequence_number =
            Set(sequence_offset + i32::try_from(index).unwrap_or(i32::MAX) + 1);
        active.update(&txn).await.map_err(AppError::Database)?;
    }
    let ended_at: Option<DateTimeWithTimeZone> = right_ended_at.map(Into::into).or(left.ended_at);
    let mut winner: fight::ActiveModel = left.into();
    winner.grouping_method = Set("automatic".to_string());
    winner.grouping_confidence = Set(score);
    winner.grouping_version = Set(FIGHT_GROUPING_VERSION.to_string());
    winner.needs_review = Set(keep_needs_review);
    winner.ended_at = Set(ended_at);
    winner.updated_at = Set(Utc::now().into());
    winner.update(&txn).await.map_err(AppError::Database)?;
    fight::Entity::delete_by_id(right_fight_id)
        .exec(&txn)
        .await
        .map_err(AppError::Database)?;
    txn.commit().await.map_err(AppError::Database)?;
    Ok(true)
}

/// Given a set of already-selected fight ids (the caller decides the scope — one Event's
/// fights, or every orphan fight in a lookback window), loads their segments and snapshots,
/// builds chronologically sorted evidence across ALL of them combined, and applies
/// [`score_fight_grouping`] to every chronologically-adjacent pair, mutating
/// `fight_battles`/`fights` exactly as [`automatically_group_event_fights`] always has.
///
/// `evidence_event_id` is stamped onto every [`FightEvidence`] built here — `Some(event_id)`
/// for the per-event caller, `None` for the orphan-fights caller (those fights have no event by
/// definition, and `score_fight_grouping`'s hard-reject only fires when both sides have a
/// *different* `Some` event id — two `None`s contribute zero to `event_score` but are never
/// hard-rejected, so grouping still succeeds on timing + identity overlap + size).
///
/// `respect_event_windows` is set for the orphan caller: a pair is then only considered when both
/// battles belong to the same event scope (see [`OrphanEventScope`]).
///
/// Evidence keys never come from blank ids: guilds fall back to their name and players to
/// `name|guild` (see [`guild_evidence_key`], [`player_evidence_key`]), and a player counts as
/// friendly through the battle's own guild rows ([`FriendlySide::for_battle`]). Fights grouped
/// manually are left alone.
///
/// A `NeedsReview` pair flags both fights. A fight compared in this pass but flagged by none of
/// its pairs has a stale `needs_review` cleared.
#[allow(
    clippy::too_many_lines,
    reason = "evidence gathering plus the AutoMerge/NeedsReview/Separate state machine; splitting \
        it further would separate steps that only make sense read together"
)]
async fn group_fights_by_adjacent_evidence(
    db: &DatabaseConnection,
    fight_ids: Vec<i64>,
    evidence_event_id: Option<i64>,
    context: &BattleLinkingContext,
    respect_event_windows: bool,
) -> Result<(), AppError> {
    let manual_fights = fight::Entity::find()
        .filter(fight::Column::Id.is_in(fight_ids.clone()))
        .filter(fight::Column::GroupingMethod.eq(MANUAL_GROUPING_METHOD))
        .all(db)
        .await
        .map_err(AppError::Database)?
        .into_iter()
        .map(|fight| fight.id)
        .collect::<HashSet<_>>();
    let segments = fight_battle::Entity::find()
        .filter(fight_battle::Column::FightId.is_in(fight_ids))
        .all(db)
        .await
        .map_err(AppError::Database)?;
    let battle_ids = segments
        .iter()
        .map(|segment| segment.battle_id)
        .collect::<Vec<_>>();
    let snapshots = GuildBattleSnapshotEntity::find()
        .filter(GuildBattleSnapshotColumn::BattleId.is_in(battle_ids.clone()))
        .all(db)
        .await
        .map_err(AppError::Database)?;
    let snapshots = snapshots
        .into_iter()
        .map(|snapshot| (snapshot.battle_id, snapshot))
        .collect::<HashMap<_, _>>();
    let scope = if respect_event_windows {
        let earliest_start = snapshots
            .values()
            .map(|snapshot| snapshot.start_time.with_timezone(&Utc))
            .min();
        Some(load_orphan_event_scope(db, &battle_ids, earliest_start).await?)
    } else {
        None
    };
    let mut fight_by_battle = segments
        .iter()
        .map(|segment| (segment.battle_id, segment.fight_id))
        .collect::<HashMap<_, _>>();
    let side = friendly_side_for(context);
    let mut scope_by_battle = HashMap::<i64, Option<i64>>::new();
    let mut evidence = Vec::new();
    for segment in segments {
        let Some(snapshot) = snapshots.get(&segment.battle_id) else {
            continue;
        };
        let guilds = serde_json::from_str::<Vec<BattleGuildSummary>>(&snapshot.guilds_json)
            .unwrap_or_default();
        let players =
            serde_json::from_str::<Vec<BattlePlayer>>(&snapshot.players_json).unwrap_or_default();
        let battle_side = side.for_battle(
            guilds
                .iter()
                .map(|guild| (guild.id.as_str(), guild.name.as_str())),
        );
        let started_at = snapshot.start_time.with_timezone(&Utc);
        if let Some(scope) = &scope {
            scope_by_battle.insert(
                segment.battle_id,
                scope.event_of(segment.battle_id, started_at),
            );
        }
        evidence.push((
            segment.battle_id,
            FightEvidence {
                event_id: evidence_event_id,
                started_at: Some(started_at),
                ended_at: snapshot.end_time.map(|time| time.with_timezone(&Utc)),
                friendly_guild_ids: guilds
                    .iter()
                    .filter(|guild| battle_side.contains(&guild.id, &guild.name))
                    .filter_map(guild_evidence_key)
                    .collect::<BTreeSet<_>>(),
                opponent_guild_ids: guilds
                    .iter()
                    .filter(|guild| !battle_side.contains(&guild.id, &guild.name))
                    .filter_map(guild_evidence_key)
                    .collect::<BTreeSet<_>>(),
                player_ids: players
                    .iter()
                    .filter(|player| battle_side.contains(&player.guild_id, &player.guild_name))
                    .map(player_evidence_key)
                    .collect::<BTreeSet<_>>(),
                size: usize::try_from(snapshot.total_players).ok(),
            },
        ));
    }
    evidence.sort_by_key(|(_, evidence)| evidence.started_at);

    // Fights flagged for review by a pair in this pass, and fights compared without being merged.
    let mut flagged = HashSet::<i64>::new();
    let mut evaluated = HashSet::<i64>::new();
    for pair in evidence.windows(2) {
        let (left_battle_id, left) = &pair[0];
        let (right_battle_id, right) = &pair[1];
        let Some(&left_fight_id) = fight_by_battle.get(left_battle_id) else {
            continue;
        };
        let Some(&right_fight_id) = fight_by_battle.get(right_battle_id) else {
            continue;
        };
        if left_fight_id == right_fight_id {
            continue;
        }
        if manual_fights.contains(&left_fight_id) || manual_fights.contains(&right_fight_id) {
            continue;
        }
        if scope_by_battle.get(left_battle_id) != scope_by_battle.get(right_battle_id) {
            continue;
        }
        let result = score_fight_grouping(left, right);
        match result.decision {
            FightGroupingDecision::AutoMerge => {
                let merged = auto_merge_fights(
                    db,
                    left_fight_id,
                    right_fight_id,
                    result.score,
                    right.ended_at,
                    flagged.contains(&left_fight_id),
                )
                .await?;
                if !merged {
                    continue;
                }
                for fight_id in fight_by_battle.values_mut() {
                    if *fight_id == right_fight_id {
                        *fight_id = left_fight_id;
                    }
                }
                flagged.remove(&right_fight_id);
                evaluated.remove(&right_fight_id);
                let _ = backend_battles::fight_analytics::writer::recompute_fight_analytics(
                    db,
                    left_fight_id,
                )
                .await;
            }
            FightGroupingDecision::NeedsReview => {
                for fight_id in [left_fight_id, right_fight_id] {
                    let Some(candidate) = fight::Entity::find_by_id(fight_id)
                        .one(db)
                        .await
                        .map_err(AppError::Database)?
                    else {
                        continue;
                    };
                    let mut candidate: fight::ActiveModel = candidate.into();
                    candidate.grouping_confidence = Set(result.score);
                    candidate.grouping_version = Set(FIGHT_GROUPING_VERSION.to_string());
                    candidate.needs_review = Set(true);
                    candidate.updated_at = Set(Utc::now().into());
                    candidate.update(db).await.map_err(AppError::Database)?;
                    flagged.insert(fight_id);
                }
            }
            FightGroupingDecision::Separate => {
                evaluated.insert(left_fight_id);
                evaluated.insert(right_fight_id);
            }
        }
    }

    // A flag set by an earlier pass is stale once every comparison this pass settled on
    // "separate". Manually grouped fights keep whatever the officer decided.
    let stale = evaluated.difference(&flagged).copied().collect::<Vec<_>>();
    if !stale.is_empty() {
        fight::Entity::update_many()
            .col_expr(fight::Column::NeedsReview, Expr::value(false))
            .filter(fight::Column::Id.is_in(stale))
            .filter(fight::Column::NeedsReview.eq(true))
            .filter(fight::Column::GroupingMethod.ne(MANUAL_GROUPING_METHOD))
            .exec(db)
            .await
            .map_err(AppError::Database)?;
    }
    Ok(())
}

/// How far back [`group_orphan_fights`] looks for un-evented fights each pass. Bounded
/// deliberately: an orphan fight that has already been compared against its chronological
/// neighbors and found no match will never gain a new neighbor unless a fresh nearby battle
/// arrives — which, past this window, it won't — so re-scanning old orphans forever would be
/// pure waste. New orphan segments the sync worker just persisted are exactly what this window
/// needs to catch.
const ORPHAN_LOOKBACK: ChronoDuration = ChronoDuration::hours(48);

/// Groups fights that were seeded without an event attached (the sync worker collects battles
/// nobody has linked to a CTA yet) — otherwise these remain permanent `seeded` singletons even
/// when they are minutes-apart segments of the same real engagement with full guild/player
/// overlap. Reuses the exact same deterministic scoring and AutoMerge/NeedsReview/Separate
/// policy as [`automatically_group_event_fights`] via [`group_fights_by_adjacent_evidence`].
///
/// Two orphans are only merged when they fall in the same event scope: both outside every event,
/// or both owned by the same event (linked in `event_battles`, or inside its Start..Stop window).
/// Otherwise the event would later claim the part of the merged fight it never linked.
///
/// Returns how many fight rows were merged away (removed) by this pass.
pub async fn group_orphan_fights(
    db: &DatabaseConnection,
    context: &BattleLinkingContext,
    now: DateTime<Utc>,
) -> Result<usize, AppError> {
    let fights = fight::Entity::find()
        .filter(fight::Column::EventId.is_null())
        .filter(fight::Column::StartedAt.gte(now - ORPHAN_LOOKBACK))
        .order_by_asc(fight::Column::StartedAt)
        .all(db)
        .await
        .map_err(AppError::Database)?;
    if fights.len() < 2 {
        return Ok(0);
    }
    let before = fights.len();
    let fight_ids = fights.iter().map(|fight| fight.id).collect::<Vec<_>>();
    group_fights_by_adjacent_evidence(db, fight_ids.clone(), None, context, true).await?;
    let after = fight::Entity::find()
        .filter(fight::Column::Id.is_in(fight_ids))
        .count(db)
        .await
        .map_err(AppError::Database)?;
    let after = usize::try_from(after).unwrap_or(usize::MAX);
    Ok(before.saturating_sub(after))
}

/// Builds stable canonical Fight views while preserving every raw Battle ID for drill-down.
async fn build_event_fight_views(
    db: &DatabaseConnection,
    event_id: i64,
) -> Result<Vec<EventFightView>, AppError> {
    let fights = fight::Entity::find()
        .filter(fight::Column::EventId.eq(event_id))
        .order_by_asc(fight::Column::StartedAt)
        .all(db)
        .await
        .map_err(AppError::Database)?;
    let fight_ids = fights.iter().map(|fight| fight.id).collect::<Vec<_>>();
    let segments = if fight_ids.is_empty() {
        Vec::new()
    } else {
        fight_battle::Entity::find()
            .filter(fight_battle::Column::FightId.is_in(fight_ids))
            .order_by_asc(fight_battle::Column::SequenceNumber)
            .all(db)
            .await
            .map_err(AppError::Database)?
    };
    let mut battle_ids_by_fight = HashMap::<i64, Vec<String>>::new();
    for segment in segments {
        battle_ids_by_fight
            .entry(segment.fight_id)
            .or_default()
            .push(segment.battle_id.to_string());
    }
    let stats_by_fight = if fights.is_empty() {
        HashMap::new()
    } else {
        fight_stat::Entity::find()
            .filter(fight_stat::Column::FightId.is_in(fights.iter().map(|fight| fight.id)))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .map(|row| (row.fight_id, row))
            .collect::<HashMap<_, _>>()
    };
    Ok(fights
        .into_iter()
        .map(|fight| {
            let battle_ids = battle_ids_by_fight.remove(&fight.id).unwrap_or_default();
            let segment_count = i64::try_from(battle_ids.len()).unwrap_or(i64::MAX);
            let stats = stats_by_fight.get(&fight.id);
            EventFightView {
                id: fight.id,
                started_at: fight.started_at.to_rfc3339(),
                ended_at: fight.ended_at.map(|time| time.to_rfc3339()),
                grouping_method: fight.grouping_method,
                grouping_confidence: fight.grouping_confidence,
                needs_review: fight.needs_review,
                battle_ids,
                outcome: FightOutcomeView::from_stored(
                    &fight.outcome,
                    fight.outcome_method.as_deref(),
                    segment_count,
                ),
                stats: stats.map(FightAggregateStats::from),
                segment_count,
                total_players: stats.map(|row| i64::from(row.unique_friendly_players)),
                total_kills: stats.map(|row| row.friendly_kills),
                total_fame: stats.map(|row| row.friendly_kill_fame),
            }
        })
        .collect())
}

/// Replaces stale event-link summary metrics with hydrated canonical snapshot data.
///
/// The event linker receives a compact `AlbionBB` list payload; the persisted battle
/// snapshot is hydrated from the detail endpoint and is therefore authoritative when
/// present. The original row remains the fallback for historical data not yet hydrated.
async fn apply_canonical_snapshot_metrics(
    db: &DatabaseConnection,
    battle_rows: Vec<event_battle::Model>,
    context: Option<&BattleLinkingContext>,
) -> Result<Vec<event_battle::Model>, AppError> {
    let battle_ids = battle_rows
        .iter()
        .filter_map(|battle| battle.albionbb_battle_id.parse::<i64>().ok())
        .collect::<Vec<_>>();
    if battle_ids.is_empty() {
        return Ok(battle_rows);
    }

    let snapshots = GuildBattleSnapshotEntity::find()
        .filter(GuildBattleSnapshotColumn::BattleId.is_in(battle_ids))
        .all(db)
        .await
        .map_err(AppError::Database)?;
    let snapshots_by_battle = snapshots
        .into_iter()
        .map(|snapshot| (snapshot.battle_id, snapshot))
        .collect::<HashMap<_, _>>();

    Ok(battle_rows
        .into_iter()
        .map(|mut battle| {
            let Some(battle_id) = battle.albionbb_battle_id.parse::<i64>().ok() else {
                return battle;
            };
            let Some(snapshot) = snapshots_by_battle.get(&battle_id) else {
                return battle;
            };
            let Ok(guilds) = serde_json::from_str::<Vec<BattleGuildSummary>>(&snapshot.guilds_json)
            else {
                tracing::warn!(battle_id, "skipping malformed canonical guild snapshot");
                return battle;
            };
            let Some(context) = context else {
                return battle;
            };
            let mut friendly_guilds = guilds
                .iter()
                .filter(|guild| context.is_friendly_guild(&guild.id, &guild.name))
                .peekable();
            if friendly_guilds.peek().is_none() {
                return battle;
            }
            // The whole friendly side (own guild plus allies), independent of row order.
            let friendly_players: i64 = friendly_guilds.map(|guild| guild.players).sum();

            battle.guild_players_count = i32::try_from(friendly_players).unwrap_or(i32::MAX);
            battle.battle_total_players =
                Some(i32::try_from(snapshot.total_players).unwrap_or(i32::MAX));
            battle
        })
        .collect())
}

/// Aggregates persisted battle loss estimates for an event.
async fn build_event_loss_estimate(
    db: &DatabaseConnection,
    battle_rows: &[event_battle::Model],
) -> Result<BattleLossEstimate, AppError> {
    let battle_ids = battle_rows
        .iter()
        .filter_map(|battle| battle.albionbb_battle_id.parse::<i64>().ok())
        .collect::<Vec<_>>();
    if battle_ids.is_empty() {
        return Ok(BattleLossEstimate::default());
    }

    let snapshots = GuildBattleSnapshotEntity::find()
        .filter(GuildBattleSnapshotColumn::BattleId.is_in(battle_ids))
        .all(db)
        .await
        .map_err(AppError::Database)?;

    let mut total = BattleLossEstimate::default();
    let mut players: HashMap<String, PlayerLossEstimate> = HashMap::new();
    let mut guilds: HashMap<String, GuildLossEstimate> = HashMap::new();

    for snapshot in snapshots {
        let estimate: BattleLossEstimate =
            serde_json::from_str(&snapshot.losses_json).map_err(|error| {
                AppError::Internal(format!("Failed to parse battle loss snapshot: {error}"))
            })?;
        total.total_estimated_loss += estimate.total_estimated_loss;
        total.priced_items += estimate.priced_items;
        total.total_items += estimate.total_items;

        for player in estimate.players {
            let rollup = players
                .entry(player.player_name.clone())
                .or_insert_with(|| PlayerLossEstimate {
                    player_name: player.player_name.clone(),
                    guild_name: player.guild_name.clone(),
                    ..Default::default()
                });
            rollup.estimated_loss += player.estimated_loss;
            rollup.deaths += player.deaths;
            rollup.priced_items += player.priced_items;
            rollup.total_items += player.total_items;
        }

        for guild in estimate.guilds {
            let rollup =
                guilds
                    .entry(guild.guild_name.clone())
                    .or_insert_with(|| GuildLossEstimate {
                        guild_name: guild.guild_name.clone(),
                        ..Default::default()
                    });
            rollup.estimated_loss += guild.estimated_loss;
            rollup.deaths += guild.deaths;
            rollup.priced_items += guild.priced_items;
            rollup.total_items += guild.total_items;
        }
    }

    total.players = players.into_values().collect();
    total
        .players
        .sort_by_key(|player| std::cmp::Reverse(player.estimated_loss));
    total.guilds = guilds.into_values().collect();
    total
        .guilds
        .sort_by_key(|guild| std::cmp::Reverse(guild.estimated_loss));
    Ok(total)
}

/// Builds loot/economy rollups from splits attached to an event.
fn build_split_stats(splits: &[split::Model], participant_entries: i64) -> EventSplitStats {
    let mut stats = EventSplitStats {
        total_splits: splits.len() as i64,
        participant_entries,
        ..Default::default()
    };

    for split in splits {
        stats.estimated_market_value += split.estimated_market_value;
        stats.repair_value += split.repair_value;
        stats.bags_value += split.bags_value;
        if let Some(net_value) = split.net_value {
            stats.completed_net_value += net_value;
        }

        match SplitStatus::from_str(&split.status) {
            Ok(SplitStatus::Pending | SplitStatus::AwaitingEvent) => stats.pending_splits += 1,
            Ok(SplitStatus::Completed) => stats.completed_splits += 1,
            Ok(SplitStatus::NotCompleted) => stats.not_completed_splits += 1,
            Ok(SplitStatus::Lost) => stats.lost_splits += 1,
            Err(_) => {}
        }
    }

    stats
}

/// Deduplicates user-provided battle IDs while preserving the order officers typed.
fn normalize_battle_ids(raw_battle_ids: &[String]) -> Result<Vec<String>, AppError> {
    if raw_battle_ids.len() > 50 {
        return Err(AppError::Validation(
            "A maximum of 50 battles can be linked to one event at once".to_string(),
        ));
    }

    let mut seen = HashSet::new();
    let mut battle_ids = Vec::new();
    for raw_battle_id in raw_battle_ids {
        let battle_id = raw_battle_id.trim();
        if battle_id.is_empty() {
            continue;
        }
        if seen.insert(battle_id.to_string()) {
            battle_ids.push(battle_id.to_string());
        }
    }

    Ok(battle_ids)
}

/// The UTC window `[start, end]` in which a battle counts as part of an event.
///
/// It opens [`LINK_WINDOW_LEAD`] before the earliest of the Start press (`started_at`), the
/// scheduled start (`start_time_utc`, or its alias `event_date_utc` when unset) and the mass
/// call (`mass_time_utc`), and closes [`LINK_WINDOW_TRAIL`] after `stopped_at`, or after `now`
/// while the session is still live.
pub(crate) fn link_window(
    model: &event::Model,
    now: DateTime<Utc>,
) -> (DateTime<Utc>, DateTime<Utc>) {
    let signals = [
        model.started_at,
        Some(model.start_time_utc.unwrap_or(model.event_date_utc)),
        model.mass_time_utc,
    ];
    let earliest = signals
        .into_iter()
        .flatten()
        .map(|signal| signal.with_timezone(&Utc))
        .min()
        .unwrap_or(now);
    let latest = model
        .stopped_at
        .map_or(now, |stopped| stopped.with_timezone(&Utc));
    (earliest - LINK_WINDOW_LEAD, latest + LINK_WINDOW_TRAIL)
}

/// Battles listed upstream for a guild, plus the error that cut the walk short, if any.
struct GuildBattleWalk {
    /// Every battle fetched before the walk ended, newest page first.
    battles: Vec<AlbionBbBattleSummary>,
    /// The upstream failure that stopped the walk; `battles` still holds what came before it.
    error: Option<AppError>,
}

/// Walks the guild's `AlbionBB` battle list, newest first, until a page holds only battles that
/// began before `oldest`.
///
/// `AlbionBB` returns a raw array without pagination metadata, so the walk also ends at an
/// empty page, at a page with no new ids, past the last page (a 404 after page 1) and after
/// [`MAX_LINK_BATTLE_PAGES`]. A failed page ends the walk but keeps the earlier pages.
///
/// The shared guild battle catalog is not used here: it walks a fixed number of pages with a
/// player-count filter the linker must not apply, while this walk usually stops after one or
/// two pages.
async fn fetch_guild_battles_since(
    albionbb: &AlbionBbService,
    server: Option<&str>,
    guild_id: &str,
    oldest: DateTime<Utc>,
) -> GuildBattleWalk {
    let mut battles = Vec::new();
    let mut seen_battle_ids = HashSet::new();
    for page in 1..=MAX_LINK_BATTLE_PAGES {
        let filters = AlbionBbBattlesFilters {
            guild_id: Some(guild_id.to_string()),
            page: Some(page),
            ..Default::default()
        };
        let (page_battles, last_page) = match albionbb.get_battles(server, &filters).await {
            Ok((page_battles, meta)) => (page_battles, meta.exhausted),
            Err(AppError::NotFound(_)) if page > 1 => break,
            Err(error) => {
                return GuildBattleWalk {
                    battles,
                    error: Some(error),
                };
            }
        };
        if page_battles.is_empty() {
            break;
        }
        // Unparseable start times are never "older": keep walking rather than lose battles.
        let entirely_older = page_battles.iter().all(|battle| {
            DateTime::parse_from_rfc3339(&battle.start_time)
                .is_ok_and(|started| started.with_timezone(&Utc) < oldest)
        });
        let mut added_on_page = 0;
        for battle in page_battles {
            if seen_battle_ids.insert(battle.id) {
                battles.push(battle);
                added_on_page += 1;
            }
        }
        if added_on_page == 0 || entirely_older || last_page {
            break;
        }
    }
    GuildBattleWalk {
        battles,
        error: None,
    }
}

/// Links the listed battles that began inside `window` to the event, then seeds their fights.
///
/// A battle already assigned to another event stays with it, so overlapping events never fight
/// over the same battle; the caller visits events in `started_at` order to make that
/// deterministic. Returns how many `event_battles` rows were inserted.
async fn link_window_battles(
    db: &DatabaseConnection,
    event_id: i64,
    context: &BattleLinkingContext,
    window: (DateTime<Utc>, DateTime<Utc>),
    battles: Vec<AlbionBbBattleSummary>,
) -> Result<usize, AppError> {
    let (window_start, window_end) = window;
    let mut inserted = 0usize;
    for battle in battles {
        let started = match DateTime::parse_from_rfc3339(&battle.start_time) {
            Ok(dt) => dt.with_timezone(&Utc),
            Err(_) => continue,
        };
        if started < window_start || started > window_end {
            continue;
        }

        let snapshot = linked_battle_snapshot(&battle, context);
        if battle_is_assigned_to_another_event(db, event_id, battle.id).await? {
            // Expected whenever the padded windows of two events overlap.
            tracing::debug!(
                event_id,
                battle_id = battle.id,
                "Battle is already assigned to another event, skipping"
            );
            continue;
        }

        let existing = event_battle::Entity::find()
            .filter(event_battle::Column::EventId.eq(event_id))
            .filter(event_battle::Column::AlbionbbBattleId.eq(battle.id.to_string()))
            .one(db)
            .await
            .map_err(AppError::Database)?;

        if let Some(existing) = existing {
            let mut row: event_battle::ActiveModel = existing.into();
            apply_battle_snapshot(&mut row, &snapshot)?;
            row.fetched_at = Set(Utc::now().into());
            row.update(db).await.map_err(AppError::Database)?;
            continue;
        }

        let mut row = event_battle::ActiveModel {
            event_id: Set(event_id),
            albionbb_battle_id: Set(battle.id.to_string()),
            battle_started_at: Set(started.into()),
            fetched_at: Set(Utc::now().into()),
            ..Default::default()
        };
        apply_battle_snapshot(&mut row, &snapshot)?;
        row.insert(db).await.map_err(AppError::Database)?;
        inserted += 1;
    }

    let linked_battles = event_battle::Entity::find()
        .filter(event_battle::Column::EventId.eq(event_id))
        .all(db)
        .await
        .map_err(AppError::Database)?;
    ensure_seed_fights_for_event(db, event_id, &linked_battles).await?;

    Ok(inserted)
}

/// Service layer coordinating events operations.
#[derive(Debug, Clone)]
pub struct EventService;

impl EventService {
    /// Returns only newly requested VOD forum deliveries. Legacy events are not
    /// selected because their migration state is `not_requested`.
    pub async fn pending_vod_forum_posts(
        &self,
        db: &DatabaseConnection,
    ) -> Result<Vec<EventView>, AppError> {
        let models = event::Entity::find()
            .filter(event::Column::VodForumPostEnabled.eq(true))
            .filter(event::Column::VodForumPostStatus.eq("pending"))
            .filter(vod_delivery_eligible())
            .order_by_asc(event::Column::Id)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        self.to_event_views(db, models).await
    }

    /// Archived events with a recorded VOD post that still needs deletion.
    pub async fn archived_vod_forum_posts(
        &self,
        db: &DatabaseConnection,
    ) -> Result<Vec<EventView>, AppError> {
        let models = event::Entity::find()
            .filter(event::Column::ArchivedAt.is_not_null())
            .filter(event::Column::VodForumPostStatus.eq("created"))
            .filter(event::Column::VodForumThreadId.is_not_null())
            .order_by_asc(event::Column::Id)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        self.to_event_views(db, models).await
    }

    /// Acknowledge deletion only for the exact recorded thread of an archived event.
    pub async fn record_vod_forum_post_deleted(
        &self,
        db: &DatabaseConnection,
        id: i64,
        thread_id: &str,
    ) -> Result<bool, AppError> {
        let result = event::Entity::update_many()
            .col_expr(event::Column::VodForumPostStatus, Expr::value("deleted"))
            .filter(event::Column::Id.eq(id))
            .filter(event::Column::ArchivedAt.is_not_null())
            .filter(event::Column::VodForumPostStatus.eq("created"))
            .filter(event::Column::VodForumThreadId.eq(thread_id))
            .exec(db)
            .await
            .map_err(AppError::Database)?;
        Ok(result.rows_affected == 1)
    }

    /// Claims a pending delivery before making the non-idempotent Discord call.
    /// A claimed `attempted` delivery is deliberately never automatically retried.
    pub async fn claim_vod_forum_post(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<bool, AppError> {
        let result = event::Entity::update_many()
            .col_expr(event::Column::VodForumPostStatus, Expr::value("attempted"))
            .filter(event::Column::Id.eq(id))
            .filter(event::Column::VodForumPostEnabled.eq(true))
            .filter(event::Column::VodForumPostStatus.eq("pending"))
            .filter(vod_delivery_eligible())
            .exec(db)
            .await
            .map_err(AppError::Database)?;
        Ok(result.rows_affected == 1)
    }

    /// Records the successful Discord thread id. Failed/ambiguous attempts stay
    /// `attempted`, preventing a later poll from creating a duplicate post.
    pub async fn record_vod_forum_post_created(
        &self,
        db: &DatabaseConnection,
        id: i64,
        thread_id: String,
    ) -> Result<bool, AppError> {
        let result = event::Entity::update_many()
            .col_expr(event::Column::VodForumPostStatus, Expr::value("created"))
            .col_expr(event::Column::VodForumThreadId, Expr::value(thread_id))
            .filter(event::Column::Id.eq(id))
            .filter(event::Column::VodForumPostStatus.eq("attempted"))
            .exec(db)
            .await
            .map_err(AppError::Database)?;
        Ok(result.rows_affected == 1)
    }

    /// Requeues an ambiguous delivery after an operator verifies no post exists.
    /// The caller must stop bot workers before reconciliation.
    pub async fn retry_vod_forum_post(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<bool, AppError> {
        let result = event::Entity::update_many()
            .col_expr(event::Column::VodForumPostStatus, Expr::value("pending"))
            .filter(event::Column::Id.eq(id))
            .filter(event::Column::VodForumPostEnabled.eq(true))
            .filter(event::Column::VodForumPostStatus.eq("attempted"))
            .filter(vod_delivery_eligible())
            .exec(db)
            .await
            .map_err(AppError::Database)?;
        Ok(result.rows_affected == 1)
    }

    /// Creates a new service instance.
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    /// Returns the durable assignment snapshot for an event.
    pub async fn get_roster(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
    ) -> Result<EventRosterView, AppError> {
        let event_model = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .order_by_asc(event_participation::Column::CreatedAt)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let concrete = participations
            .iter()
            .filter(|p| p.primary_build_id.is_some())
            .count();
        let plan = self.seat_plan(db, &event_model, concrete).await?;
        let mut seats: Vec<EventRosterSeatView> = plan.seats().cloned().collect();
        let assignments = event_roster_assignment::Entity::find()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let assigned_build_by_user = assigned_builds_by_user(assignments.iter().cloned());
        let participant_user_ids: Vec<i64> =
            participations.iter().map(|entry| entry.user_id).collect();
        // One query for every participant's weapons.
        let weapon_rows_by_user = weapons::load_rows_for_users(db, &participant_user_ids).await?;

        // Hydrated in a fixed number of queries (users, display names, builds) instead of
        // several lookups per participant: every roster read is repeated by every open client
        // after each seat change, so the cost must not grow with the roster size.
        let participant_users = backend_entities::users::Entity::find()
            .filter(backend_entities::users::Column::Id.is_in(participant_user_ids.iter().copied()))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let display_names =
            backend_identity::users::display_name::resolve_for_users(db, &participant_users)
                .await?;
        let users_by_id: HashMap<i64, backend_entities::users::Model> = participant_users
            .into_iter()
            .map(|user| (user.id, user))
            .collect();
        let builds_by_id = load_builds_by_id(
            db,
            participations
                .iter()
                .flat_map(|p| [p.primary_build_id, p.secondary_build_id, p.tertiary_build_id])
                .flatten()
                .chain(
                    participations
                        .iter()
                        .filter_map(|p| assigned_build_by_user.get(&p.user_id).copied()),
                )
                .collect(),
        )
        .await?;
        let build_name_of = |id: i64| -> Result<String, AppError> {
            builds_by_id
                .get(&id)
                .map(|build| build.name.clone())
                .ok_or_else(|| AppError::NotFound(format!("Build {id} not found")))
        };

        let mut participants = HashMap::new();
        for participation in participations {
            let user = users_by_id.get(&participation.user_id).ok_or_else(|| {
                AppError::NotFound(format!("User {} not found", participation.user_id))
            })?;
            let primary_build_name = match participation.primary_build_id {
                Some(id) => build_name_of(id)?,
                None => "Fill".to_string(),
            };
            let secondary_build_name = participation
                .secondary_build_id
                .map(build_name_of)
                .transpose()?;
            // The third choice has no foreign key: a deleted build reads as no third choice.
            let tertiary = participation.tertiary_build_id.and_then(|id| {
                builds_by_id
                    .get(&id)
                    .map(|build| (id, build.name.clone()))
            });
            let assigned_build_id = assigned_build_by_user.get(&participation.user_id).copied();
            let assigned_build_name = resolve_assigned_build_name(
                assigned_build_id,
                participation.primary_build_id,
                &primary_build_name,
                &builds_by_id,
            )?;
            participants.insert(
                participation.user_id,
                EventParticipantView {
                    user_id: participation.user_id,
                    username: display_names
                        .get(&participation.user_id)
                        .cloned()
                        .unwrap_or_else(|| user.username.clone()),
                    discord_id: user.discord_id.clone(),
                    primary_build_id: participation.primary_build_id,
                    primary_build_name,
                    secondary_build_id: participation.secondary_build_id,
                    secondary_build_name,
                    tertiary_build_id: tertiary.as_ref().map(|(id, _)| *id),
                    tertiary_build_name: tertiary.map(|(_, name)| name),
                    assigned_build_id,
                    assigned_build_name,
                    // Attributed by the router, which owns the control-plane connection.
                    guild: None,
                    weapons: participant_weapon_views(
                        weapon_rows_by_user.get(&participation.user_id),
                    ),
                },
            );
        }
        let assigned: HashMap<_, _> = assignments
            .into_iter()
            .map(|a| (a.seat_key, a.user_id))
            .collect();
        let mut assigned_users = HashSet::new();
        for seat in &mut seats {
            if let Some(user_id) = assigned.get(&seat.key) {
                seat.participant = participants.get(user_id).cloned();
                assigned_users.insert(*user_id);
            }
        }
        let bench = participants
            .into_iter()
            .filter_map(|(user_id, participant)| {
                (!assigned_users.contains(&user_id)).then_some(participant)
            })
            .collect();
        let filled: HashSet<&str> = seats
            .iter()
            .filter(|seat| seat.participant.is_some())
            .map(|seat| seat.key.as_str())
            .collect();
        let parties = plan.party_views(&filled);
        Ok(EventRosterView {
            event_id,
            roster_version: event_model.roster_version,
            active_comp_id: plan.first_comp().id,
            parties,
            seats,
            bench,
        })
    }

    pub(super) async fn advance_roster_version(
        &self,
        txn: &sea_orm::DatabaseTransaction,
        event_id: i64,
        expected: i64,
    ) -> Result<i64, AppError> {
        let result = event::Entity::update_many()
            .col_expr(
                event::Column::RosterVersion,
                Expr::col(event::Column::RosterVersion).add(1),
            )
            .filter(event::Column::Id.eq(event_id))
            .filter(event::Column::RosterVersion.eq(expected))
            .exec(txn)
            .await
            .map_err(AppError::Database)?;
        if result.rows_affected != 1 {
            return Err(AppError::Conflict("roster version is stale".to_string()));
        }
        Ok(expected + 1)
    }

    /// Assigns a signed-up participant to a canonical seat without changing preferences.
    pub async fn assign_roster_seat(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        seat_key: &str,
        request: AssignRosterSeatRequest,
        actor_id: i64,
    ) -> Result<i64, AppError> {
        let txn = db.begin().await.map_err(AppError::Database)?;
        let event_model = event::Entity::find_by_id(event_id)
            .one(&txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .all(&txn)
            .await
            .map_err(AppError::Database)?;
        if !participations
            .iter()
            .any(|entry| entry.user_id == request.user_id)
        {
            return Err(AppError::Validation(
                "user is not participating in this event".to_string(),
            ));
        }
        let concrete = participations
            .iter()
            .filter(|entry| entry.primary_build_id.is_some())
            .count();
        let plan = self.seat_plan(&txn, &event_model, concrete).await?;
        if !plan.seats().any(|seat| seat.key == seat_key) {
            return Err(AppError::Validation(format!(
                "invalid roster seat key: {seat_key}"
            )));
        }
        let version = self
            .advance_roster_version(&txn, event_id, request.expected_roster_version)
            .await?;
        event_roster_assignment::Entity::delete_many()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .filter(
                event_roster_assignment::Column::UserId
                    .eq(request.user_id)
                    .or(event_roster_assignment::Column::SeatKey.eq(seat_key)),
            )
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        event_roster_assignment::ActiveModel {
            event_id: Set(event_id),
            user_id: Set(request.user_id),
            seat_key: Set(seat_key.to_string()),
            assigned_by: Set(actor_id),
            assigned_at: Set(Utc::now().into()),
            updated_at: Set(Utc::now().into()),
        }
        .insert(&txn)
        .await
        .map_err(AppError::Database)?;
        txn.commit().await.map_err(AppError::Database)?;
        Ok(version)
    }

    /// Clears a seat assignment, returning its participant to the bench.
    pub async fn clear_roster_seat(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        seat_key: &str,
        request: RosterVersionRequest,
    ) -> Result<i64, AppError> {
        let txn = db.begin().await.map_err(AppError::Database)?;
        let event_model = event::Entity::find_by_id(event_id)
            .one(&txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .all(&txn)
            .await
            .map_err(AppError::Database)?;
        let concrete = participations
            .iter()
            .filter(|entry| entry.primary_build_id.is_some())
            .count();
        let plan = self.seat_plan(&txn, &event_model, concrete).await?;
        if !plan.seats().any(|seat| seat.key == seat_key) {
            return Err(AppError::Validation(format!(
                "invalid roster seat key: {seat_key}"
            )));
        }
        let version = self
            .advance_roster_version(&txn, event_id, request.expected_roster_version)
            .await?;
        let deleted = event_roster_assignment::Entity::delete_many()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .filter(event_roster_assignment::Column::SeatKey.eq(seat_key))
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        if deleted.rows_affected != 1 {
            return Err(AppError::NotFound(
                "roster seat assignment not found".to_string(),
            ));
        }
        txn.commit().await.map_err(AppError::Database)?;
        Ok(version)
    }

    /// Swaps the occupants of two seats in one transaction.
    pub async fn swap_roster_seats(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        request: SwapRosterSeatsRequest,
        actor_id: i64,
    ) -> Result<i64, AppError> {
        if request.source_seat_key == request.target_seat_key {
            return Err(AppError::Validation(
                "source and target roster seats must differ".to_string(),
            ));
        }
        let txn = db.begin().await.map_err(AppError::Database)?;
        let event_model = event::Entity::find_by_id(event_id)
            .one(&txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .all(&txn)
            .await
            .map_err(AppError::Database)?;
        let concrete = participations
            .iter()
            .filter(|entry| entry.primary_build_id.is_some())
            .count();
        let plan = self.seat_plan(&txn, &event_model, concrete).await?;
        if !plan.seats().any(|seat| seat.key == request.source_seat_key)
            || !plan.seats().any(|seat| seat.key == request.target_seat_key)
        {
            return Err(AppError::Validation("invalid roster seat key".to_string()));
        }
        let version = self
            .advance_roster_version(&txn, event_id, request.expected_roster_version)
            .await?;
        let assignments = event_roster_assignment::Entity::find()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .filter(event_roster_assignment::Column::SeatKey.is_in([
                request.source_seat_key.clone(),
                request.target_seat_key.clone(),
            ]))
            .all(&txn)
            .await
            .map_err(AppError::Database)?;
        event_roster_assignment::Entity::delete_many()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .filter(event_roster_assignment::Column::SeatKey.is_in([
                request.source_seat_key.clone(),
                request.target_seat_key.clone(),
            ]))
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        for assignment in assignments {
            let seat_key = if assignment.seat_key == request.source_seat_key {
                request.target_seat_key.clone()
            } else {
                request.source_seat_key.clone()
            };
            event_roster_assignment::ActiveModel {
                event_id: Set(event_id),
                user_id: Set(assignment.user_id),
                seat_key: Set(seat_key),
                assigned_by: Set(actor_id),
                assigned_at: Set(assignment.assigned_at),
                updated_at: Set(Utc::now().into()),
            }
            .insert(&txn)
            .await
            .map_err(AppError::Database)?;
        }
        txn.commit().await.map_err(AppError::Database)?;
        Ok(version)
    }

    /// Assigns unseated participants to matching primary then secondary seats.
    pub async fn auto_fill_roster(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        request: RosterVersionRequest,
        actor_id: i64,
    ) -> Result<(i64, Vec<String>), AppError> {
        let txn = db.begin().await.map_err(AppError::Database)?;
        let event_model = event::Entity::find_by_id(event_id)
            .one(&txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .order_by_asc(event_participation::Column::CreatedAt)
            .all(&txn)
            .await
            .map_err(AppError::Database)?;
        let concrete = participations
            .iter()
            .filter(|entry| entry.primary_build_id.is_some())
            .count();
        let plan = self.seat_plan(&txn, &event_model, concrete).await?;
        let assignments = event_roster_assignment::Entity::find()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .all(&txn)
            .await
            .map_err(AppError::Database)?;
        let seats: Vec<EventRosterSeatView> = plan.seats().cloned().collect();
        let seat_keys: HashSet<&str> = seats.iter().map(|seat| seat.key.as_str()).collect();
        // An assignment to a seat the roster no longer has (a removed extra role, a smaller comp
        // variant) already shows that member on the bench. Drop the row so they can be placed
        // again instead of being skipped as "already seated".
        let stale_seat_keys: Vec<String> = assignments
            .iter()
            .filter(|assignment| !seat_keys.contains(assignment.seat_key.as_str()))
            .map(|assignment| assignment.seat_key.clone())
            .collect();
        if !stale_seat_keys.is_empty() {
            event_roster_assignment::Entity::delete_many()
                .filter(event_roster_assignment::Column::EventId.eq(event_id))
                .filter(event_roster_assignment::Column::SeatKey.is_in(stale_seat_keys))
                .exec(&txn)
                .await
                .map_err(AppError::Database)?;
        }
        let live_assignments: Vec<_> = assignments
            .iter()
            .filter(|assignment| seat_keys.contains(assignment.seat_key.as_str()))
            .collect();
        let assigned_users: HashSet<_> = live_assignments
            .iter()
            .map(|assignment| assignment.user_id)
            .collect();
        let assigned_seats: HashSet<_> = live_assignments
            .iter()
            .map(|assignment| assignment.seat_key.as_str())
            .collect();
        let mut available: Vec<_> = seats
            .iter()
            .filter(|seat| !assigned_seats.contains(seat.key.as_str()))
            .cloned()
            .collect();
        let version = self
            .advance_roster_version(&txn, event_id, request.expected_roster_version)
            .await?;
        let unassigned: Vec<_> = participations
            .into_iter()
            .filter(|participant| !assigned_users.contains(&participant.user_id))
            .collect();

        let placements = match request.strategy.unwrap_or_default() {
            FitStrategy::Greedy => {
                let user_ids: Vec<i64> = unassigned.iter().map(|entry| entry.user_id).collect();
                let weapons_by_user = weapons::load_sets_for_users(&txn, &user_ids).await?;
                greedy_placements(&unassigned, &mut available, &weapons_by_user)
            }
            FitStrategy::BestFit => {
                self.best_fit_placements(&txn, &unassigned, &available)
                    .await?
            }
        };

        let mut changed = Vec::with_capacity(placements.len());
        for (user_id, seat_key) in placements {
            event_roster_assignment::ActiveModel {
                event_id: Set(event_id),
                user_id: Set(user_id),
                seat_key: Set(seat_key.clone()),
                assigned_by: Set(actor_id),
                assigned_at: Set(Utc::now().into()),
                updated_at: Set(Utc::now().into()),
            }
            .insert(&txn)
            .await
            .map_err(AppError::Database)?;
            changed.push(seat_key);
        }
        txn.commit().await.map_err(AppError::Database)?;
        Ok((version, changed))
    }

    /// Previews what `auto_fill_roster(strategy: best_fit)` would do, without writing
    /// anything or advancing the roster version.
    ///
    /// Read-only by design: an officer should be able to see the proposed assignment, compare it
    /// against the current roster, and only then decide to apply it.
    pub async fn get_roster_suggestions(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
    ) -> Result<fit::Assignment, AppError> {
        let event_model = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .order_by_asc(event_participation::Column::CreatedAt)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let concrete = participations
            .iter()
            .filter(|entry| entry.primary_build_id.is_some())
            .count();
        let plan = self.seat_plan(db, &event_model, concrete).await?;
        let assignments = event_roster_assignment::Entity::find()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let seats: Vec<EventRosterSeatView> = plan.seats().cloned().collect();
        let seat_keys: HashSet<&str> = seats.iter().map(|seat| seat.key.as_str()).collect();
        // Same rule as `auto_fill_roster`: a row for a seat that no longer exists does not seat
        // anyone.
        let live_assignments: Vec<_> = assignments
            .iter()
            .filter(|assignment| seat_keys.contains(assignment.seat_key.as_str()))
            .collect();
        let assigned_users: HashSet<_> = live_assignments
            .iter()
            .map(|assignment| assignment.user_id)
            .collect();
        let assigned_seats: HashSet<_> = live_assignments
            .iter()
            .map(|assignment| assignment.seat_key.as_str())
            .collect();
        let available: Vec<_> = seats
            .iter()
            .filter(|seat| !assigned_seats.contains(seat.key.as_str()))
            .cloned()
            .collect();
        let unassigned: Vec<_> = participations
            .into_iter()
            .filter(|participant| !assigned_users.contains(&participant.user_id))
            .collect();
        let (members, seats) = fit_inputs(db, &unassigned, &available).await?;
        Ok(fit::assign(&members, &seats))
    }

    /// Builds the [`fit::Member`]/[`fit::Seat`] shapes and solves the whole unassigned roster at
    /// once, favouring declared weapons and signup preference over first-come-first-served order.
    async fn best_fit_placements(
        &self,
        txn: &sea_orm::DatabaseTransaction,
        unassigned: &[event_participation::Model],
        available: &[EventRosterSeatView],
    ) -> Result<Vec<(i64, String)>, AppError> {
        let (members, seats) = fit_inputs(txn, unassigned, available).await?;
        Ok(fit::assign(&members, &seats)
            .placements
            .into_iter()
            .map(|placement| (placement.user_id, placement.seat_key))
            .collect())
    }

    /// Lists an event's roster roles, with the virtual unlimited-capacity `Fill` role first.
    pub async fn list_event_roster_roles(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
    ) -> Result<Vec<EventRosterRoleView>, AppError> {
        event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        load_event_roster_roles(db, event_id).await
    }

    /// Adds an existing build as an event-specific roster role.
    pub async fn create_event_roster_role(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        request: CreateEventRosterRoleRequest,
    ) -> Result<EventRosterRoleView, AppError> {
        event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let build = build::Entity::find_by_id(request.build_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Build {} not found", request.build_id)))?;

        if event_roster_role::Entity::find()
            .filter(event_roster_role::Column::EventId.eq(event_id))
            .filter(event_roster_role::Column::BuildId.eq(request.build_id))
            .one(db)
            .await
            .map_err(AppError::Database)?
            .is_some()
        {
            return Err(AppError::Conflict(format!(
                "Build {} is already an extra roster role for event {event_id}",
                request.build_id
            )));
        }

        // The extra seat goes to the requested party, or the last one.
        let parties = load_event_parties(db, event_id).await?;
        let party_id = match request.party_id {
            Some(party_id) => parties
                .iter()
                .find(|party| party.id == party_id)
                .map(|party| party.id)
                .ok_or_else(|| {
                    AppError::NotFound(format!(
                        "Party {party_id} was not found for event {event_id}"
                    ))
                })?,
            None => parties
                .last()
                .map(|party| party.id)
                .ok_or_else(|| AppError::Conflict(format!("Event {event_id} has no parties")))?,
        };

        let role = event_roster_role::ActiveModel {
            event_id: Set(event_id),
            build_id: Set(request.build_id),
            party_id: Set(Some(party_id)),
            ..Default::default()
        }
        .insert(db)
        .await
        .map_err(AppError::Database)?;

        let weapon_key = backend_combat::seats::main_weapon_keys(db, &[role.build_id])
            .await?
            .remove(&role.build_id);
        Ok(EventRosterRoleView {
            id: Some(role.id),
            build_id: Some(role.build_id),
            name: build.name,
            is_fill: false,
            weapon_key,
            party_id: role.party_id,
        })
    }

    /// Deletes an event-specific extra roster role.
    pub async fn delete_event_roster_role(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        role_id: i64,
    ) -> Result<(), AppError> {
        let role = event_roster_role::Entity::find_by_id(role_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Roster role {role_id} not found")))?;
        if role.event_id != event_id {
            return Err(AppError::NotFound(format!(
                "Roster role {role_id} was not found for event {event_id}"
            )));
        }
        let txn = db.begin().await.map_err(AppError::Database)?;
        let event_model = event::Entity::find_by_id(event_id)
            .one(&txn)
            .await
            .map_err(AppError::Database)?;
        // Flash masses have no roster, so there is no seat to remove.
        let plan_input = match event_model {
            Some(event_model) if !event_model.is_flash() => {
                let concrete = concrete_signup_count(&txn, event_id).await?;
                let before = self.seat_plan(&txn, &event_model, concrete).await?;
                Some((event_model, concrete, before.seat_keys()))
            }
            _ => None,
        };
        event_roster_role::Entity::delete_by_id(role_id)
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        // The seat the role added is gone; whoever sat there goes back to the bench rather than
        // silently reappearing on it if the same role is added again later.
        if let Some((event_model, concrete, before_keys)) = plan_input {
            let after_keys = self
                .seat_plan(&txn, &event_model, concrete)
                .await?
                .seat_keys();
            unseat_missing_seats(&txn, event_id, &before_keys, &after_keys).await?;
        }
        txn.commit().await.map_err(AppError::Database)?;
        Ok(())
    }

    /// Resolves the active composition (base or variant) using the 75% expansion threshold.
    pub async fn resolve_active_comp<C: ConnectionTrait>(
        &self,
        db: &C,
        base_comp_id: i64,
        target_size: usize,
    ) -> Result<(comp::Model, i64), AppError> {
        self.resolve_active_comp_with_extra_slots(db, base_comp_id, target_size, 0, None)
            .await
    }

    /// Resolves the active composition using parent-linked expansions and fixed-capacity extra
    /// roster roles.
    pub(super) async fn resolve_active_comp_with_extra_slots<C: ConnectionTrait>(
        &self,
        db: &C,
        base_comp_id: i64,
        target_size: usize,
        extra_roster_slots: usize,
        player_cap: Option<i64>,
    ) -> Result<(comp::Model, i64), AppError> {
        // Fetch base comp
        let base_comp = comp::Entity::find_by_id(base_comp_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Base comp {base_comp_id} not found")))?;

        // Build a complete capacity index up front, then traverse only descendants reachable from
        // the event's base comp. This supports arbitrary expansion depth without treating an
        // unrelated comp as an eligible tier.
        let capacities: HashMap<i64, i64> = comp_build::Entity::find()
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .fold(HashMap::new(), |mut totals, entry| {
                *totals.entry(entry.comp_id).or_default() += i64::from(entry.quantity);
                totals
            });
        let all_comps = comp::Entity::find()
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let mut children_by_parent = HashMap::<i64, Vec<comp::Model>>::new();
        for candidate in all_comps {
            if let Some(parent_id) = candidate.parent_id {
                children_by_parent
                    .entry(parent_id)
                    .or_default()
                    .push(candidate);
            }
        }

        let base_capacity = capacities.get(&base_comp.id).copied().unwrap_or_default();
        let mut reachable = vec![(base_comp, base_capacity)];
        let mut pending = vec![(base_comp_id, base_capacity)];
        let mut visited = HashSet::from([base_comp_id]);

        while let Some((parent_id, parent_capacity)) = pending.pop() {
            for child in children_by_parent
                .get(&parent_id)
                .cloned()
                .unwrap_or_default()
            {
                if !visited.insert(child.id) {
                    tracing::warn!(
                        base_comp_id,
                        parent_id,
                        child_id = child.id,
                        "skipping cyclic comp expansion relationship"
                    );
                    continue;
                }

                let child_capacity = capacities.get(&child.id).copied().unwrap_or_default();
                if child_capacity <= parent_capacity {
                    tracing::warn!(
                        base_comp_id,
                        parent_id,
                        child_id = child.id,
                        parent_capacity,
                        child_capacity,
                        "skipping non-growing comp expansion relationship"
                    );
                    continue;
                }

                pending.push((child.id, child_capacity));
                reachable.push((child, child_capacity));
            }
        }

        reachable.sort_by_key(|(candidate, capacity)| (*capacity, candidate.id));
        let target_size = target_size as i64;
        let extra_roster_slots = extra_roster_slots as i64;
        let mut active = reachable
            .first()
            .cloned()
            .expect("the base comp always provides one reachable comp");
        let mut forced = player_cap.is_some_and(|cap| target_size >= cap);

        // Expand one link at a time. This makes a chain deterministic and means that an event
        // configured on Comp2 can expose Comp3 without requiring the event to use Comp1.
        //
        // The walk keeps its own `seen` set rather than relying on the traversal above: that one
        // guards *reachability*, which stops before a comp is collected twice, while this one walks
        // `parent_id` links between comps that are already collected. A legacy cycle (A's parent is
        // B and B's parent is A) leaves both reachable, and without this guard `active` ping-pongs
        // between them forever — spinning a request thread at 100% CPU, not just a test.
        let mut seen = HashSet::from([active.0.id]);
        loop {
            let threshold = expansion_threshold(active.1 + extra_roster_slots);
            let should_expand = forced || target_size >= threshold;
            let next = reachable
                .iter()
                .filter(|(candidate, _)| candidate.parent_id == Some(active.0.id))
                .min_by_key(|(candidate, capacity)| (*capacity, candidate.id));
            let Some(next) = next else { break };
            if !should_expand {
                break;
            }
            if !seen.insert(next.0.id) {
                tracing::warn!(
                    base_comp_id,
                    from_comp_id = active.0.id,
                    to_comp_id = next.0.id,
                    "stopping a cyclic comp expansion chain"
                );
                break;
            }
            active = next.clone();
            forced = false;
        }
        Ok((active.0, active.1))
    }

    /// Returns the server-authoritative concrete build choices for a member's next signup.
    ///
    /// A member already in the roster keeps the current concrete-assignment count while changing
    /// choices. A member not yet registered is evaluated as one additional concrete signup, so
    /// Discord can show roles introduced by the tier that their selection would activate.
    pub async fn get_event_signup_options(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        user_id: i64,
    ) -> Result<EventSignupOptionsView, AppError> {
        let event = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let is_already_registered = participations
            .iter()
            .any(|participation| participation.user_id == user_id);
        let prospective_participant_count =
            participations.len() + usize::from(!is_already_registered);
        let prospective_target =
            comp_resolution_target(prospective_participant_count, event.player_cap);

        let plan = self.seat_plan(db, &event, prospective_target).await?;

        let member_weapons = weapons::load_sets_for_users(db, &[user_id])
            .await?
            .remove(&user_id)
            .unwrap_or_default();

        // One view per distinct build; the flat list sums its seats over every party and each
        // party group repeats it with that party's own seat count.
        let mut build_views = BTreeMap::<i64, EventSignupBuildView>::new();
        for seat in plan.seats() {
            if let Some(existing) = build_views.get_mut(&seat.build_id) {
                existing.quantity = existing.quantity.checked_add(1).ok_or_else(|| {
                    AppError::Internal(format!(
                        "signup slot quantity overflow for build {}",
                        seat.build_id
                    ))
                })?;
                continue;
            }
            let role = BuildRole::from_str(&seat.role)
                .map_err(|_| AppError::Internal(format!("Unknown build role: {}", seat.role)))?;
            let weapon_key = seat.weapon_key.clone();
            build_views.insert(
                seat.build_id,
                EventSignupBuildView {
                    build_id: seat.build_id,
                    name: seat.build_name.clone(),
                    role,
                    quantity: 1,
                    weapon_name: weapon_key
                        .as_deref()
                        .and_then(backend_albion_data::openalbion::service::weapon_name_for_key)
                        .map(str::to_string),
                    availability: signup_availability(&member_weapons, weapon_key.as_deref()),
                    weapon_key,
                },
            );
        }
        let parties = plan
            .parties
            .iter()
            .map(|layout| {
                let mut seat_counts = BTreeMap::<i64, i32>::new();
                for seat in &layout.seats {
                    *seat_counts.entry(seat.build_id).or_insert(0) += 1;
                }
                EventSignupPartyView {
                    party_id: layout.party.id,
                    position: layout.party.position,
                    name: layout.party.name.clone(),
                    comp_name: layout.active_comp.name.clone(),
                    builds: seat_counts
                        .into_iter()
                        .filter_map(|(build_id, quantity)| {
                            build_views.get(&build_id).map(|view| EventSignupBuildView {
                                quantity,
                                ..view.clone()
                            })
                        })
                        .collect(),
                }
            })
            .collect();

        let active_comp = plan.first_comp();
        Ok(EventSignupOptionsView {
            active_comp_id: active_comp.id,
            active_comp_name: active_comp.name.clone(),
            active_comp_capacity: plan.comp_capacity(),
            is_already_registered,
            builds: build_views.into_values().collect(),
            parties,
            has_declared_weapons: member_weapons.has_declarations(),
        })
    }

    /// Helper to convert `event::Model` to `EventView`.
    pub async fn to_event_view(
        &self,
        db: &DatabaseConnection,
        model: event::Model,
    ) -> Result<EventView, AppError> {
        self.to_event_views(db, vec![model])
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| AppError::Internal("event view vanished".into()))
    }

    /// Hydrates event list rows with a constant number of queries.
    async fn to_event_views(
        &self,
        db: &DatabaseConnection,
        models: Vec<event::Model>,
    ) -> Result<Vec<EventView>, AppError> {
        if models.is_empty() {
            return Ok(Vec::new());
        }

        let comp_ids = models
            .iter()
            .filter_map(|model| model.comp_id)
            .collect::<HashSet<_>>();
        let comps = comp::Entity::find()
            .filter(comp::Column::Id.is_in(comp_ids.into_iter().collect::<Vec<_>>()))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .map(|comp| (comp.id, comp.name))
            .collect::<HashMap<_, _>>();

        let creator_ids = models
            .iter()
            .map(|model| model.created_by)
            .collect::<Vec<_>>();
        let names = backend_identity::users::display_name::resolve_by_ids(db, &creator_ids).await?;

        let event_ids = models.iter().map(|model| model.id).collect::<Vec<_>>();
        let mut roles_by_event = HashMap::<i64, Vec<String>>::new();
        for role in event_discord_role::Entity::find()
            .filter(event_discord_role::Column::EventId.is_in(event_ids))
            .order_by_asc(event_discord_role::Column::EventId)
            .order_by_asc(event_discord_role::Column::SortOrder)
            .all(db)
            .await
            .map_err(AppError::Database)?
        {
            roles_by_event
                .entry(role.event_id)
                .or_default()
                .push(role.discord_role_id);
        }

        models
            .into_iter()
            .map(|model| {
                // The explicit kind is authoritative. A nullable comp is only
                // valid on flash rows; do not let malformed rows be guessed as
                // a different kind at the API boundary.
                if model.event_kind != event::KIND_FLASH
                    && model.event_kind != event::KIND_ORGANIZED
                {
                    return Err(AppError::Internal(format!(
                        "Event {} has unsupported kind '{}'",
                        model.id, model.event_kind
                    )));
                }
                if model.is_flash() && model.comp_id.is_some() {
                    return Err(AppError::Internal(format!(
                        "Flash event {} unexpectedly has a composition",
                        model.id
                    )));
                }
                if !model.is_flash() && model.comp_id.is_none() {
                    return Err(AppError::Internal(format!(
                        "Organized event {} is missing its composition",
                        model.id
                    )));
                }
                let comp_name = model
                    .comp_id
                    .map(|comp_id| {
                        comps
                            .get(&comp_id)
                            .cloned()
                            .ok_or_else(|| AppError::NotFound(format!("Comp {comp_id} not found")))
                    })
                    .transpose()?;
                let created_by_username = names
                    .get(&model.created_by)
                    .cloned()
                    .unwrap_or_else(|| "Unknown".to_string());
                let discord_role_ids = roles_by_event.remove(&model.id).unwrap_or_default();
                Ok(event_view_from_parts(
                    model,
                    comp_name,
                    created_by_username,
                    discord_role_ids,
                ))
            })
            .collect()
    }

    /// Status/roster fingerprints for the given ids. Missing ids are omitted.
    pub async fn list_event_revisions(
        &self,
        db: &DatabaseConnection,
        ids: &[i64],
    ) -> Result<Vec<EventRevision>, AppError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        Ok(event::Entity::find()
            .filter(event::Column::Id.is_in(ids.to_vec()))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .map(|model| EventRevision {
                id: model.id,
                roster_version: model.roster_version,
                updated_at: model.updated_at.to_rfc3339(),
                status: model.status,
                archived_at: model.archived_at.map(|time| time.to_rfc3339()),
            })
            .collect())
    }

    /// Lists every non-archived live event and every scheduled event that has not started yet.
    ///
    /// This feed is intentionally unpaginated: the Discord calendar must not omit upcoming events
    /// because old terminal events occupy an earlier page.
    pub async fn list_calendar_events(
        &self,
        db: &DatabaseConnection,
    ) -> Result<Vec<EventView>, AppError> {
        let now: sea_orm::prelude::DateTimeWithTimeZone = Utc::now().into();
        let scheduled_start_is_future = sea_orm::Condition::any()
            .add(event::Column::StartTimeUtc.gte(now))
            .add(
                sea_orm::Condition::all()
                    .add(event::Column::StartTimeUtc.is_null())
                    .add(event::Column::EventDateUtc.gte(now)),
            );
        let models = event::Entity::find()
            .filter(event::Column::ArchivedAt.is_null())
            .filter(
                sea_orm::Condition::any()
                    .add(event::Column::Status.eq("live"))
                    .add(
                        sea_orm::Condition::all()
                            .add(event::Column::Status.eq("scheduled"))
                            .add(scheduled_start_is_future),
                    ),
            )
            .order_by_asc(event::Column::StartTimeUtc)
            .order_by_asc(event::Column::Id)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        self.to_event_views(db, models).await
    }

    /// Lists paginated events.
    pub async fn list_events(
        &self,
        db: &DatabaseConnection,
        pagination: PaginationParams,
        filters: super::models::EventFilters,
    ) -> Result<PaginatedData<EventView>, AppError> {
        let page = pagination.offset_page();
        let limit = pagination.limit();

        let mut query = event::Entity::find();
        query = if filters.archived.unwrap_or(false) {
            query.filter(event::Column::ArchivedAt.is_not_null())
        } else {
            query.filter(event::Column::ArchivedAt.is_null())
        };

        if let Some(search) = filters.search
            && !search.trim().is_empty()
        {
            let pattern = format!("%{}%", search.trim());
            query = query.filter(
                sea_orm::Condition::any().add(
                    Expr::expr(Func::lower(Expr::col(event::Column::Title)))
                        .like(pattern.to_lowercase()),
                ),
            );
        }

        if let Some(date_from) = filters.date_from
            && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&date_from)
        {
            query = query.filter(event::Column::StartTimeUtc.gte(dt));
        }

        if let Some(date_to) = filters.date_to
            && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&date_to)
        {
            query = query.filter(event::Column::StartTimeUtc.lte(dt));
        }

        if let Some(status) = filters
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            query = query.filter(event::Column::Status.eq(status));
        }

        let sort_column = resolve_sort_key(
            filters.sort.as_deref(),
            &[
                ("event_date_utc", event::Column::StartTimeUtc),
                ("start_time_utc", event::Column::StartTimeUtc),
                ("mass_time_utc", event::Column::MassTimeUtc),
                ("title", event::Column::Title),
                ("created_at", event::Column::CreatedAt),
                ("status", event::Column::Status),
            ],
            event::Column::EventDateUtc,
        )?;
        // Event lists are chronological by default, with the newest event first.
        // An explicit `order=asc` still lets the calendar view browse forward from the oldest.
        let order = SortOrder::from_query(filters.order.as_deref());
        let query = match order {
            SortOrder::Asc => query.order_by_asc(sort_column),
            SortOrder::Desc => query.order_by_desc(sort_column),
        };

        let paginator = query.paginate(db, limit);

        let sea_orm::ItemsAndPagesNumber {
            number_of_items: total_items,
            number_of_pages: total_pages,
        } = paginator
            .num_items_and_pages()
            .await
            .map_err(AppError::Database)?;
        let current_page = page + 1;

        let models = paginator
            .fetch_page(page)
            .await
            .map_err(AppError::Database)?;
        let items = self.to_event_views(db, models).await?;

        Ok(PaginatedData::new(
            items,
            total_items,
            total_pages,
            current_page,
            limit,
        ))
    }

    /// Counts non-archived events by status and call-to-arms flag.
    ///
    /// Uses `COUNT` queries so the numbers stay correct however many events exist,
    /// unlike tallying a single page of `list_events`.
    pub async fn summarize_events(
        &self,
        db: &DatabaseConnection,
    ) -> Result<EventSummary, AppError> {
        let active = || event::Entity::find().filter(event::Column::ArchivedAt.is_null());
        let total = active().count(db).await.map_err(AppError::Database)?;
        let live = active()
            .filter(event::Column::Status.eq("live"))
            .count(db)
            .await
            .map_err(AppError::Database)?;
        let scheduled = active()
            .filter(event::Column::Status.eq("scheduled"))
            .count(db)
            .await
            .map_err(AppError::Database)?;
        let call_to_arms = active()
            .filter(event::Column::CallToArms.eq(true))
            .count(db)
            .await
            .map_err(AppError::Database)?;
        Ok(EventSummary {
            total,
            live,
            scheduled,
            call_to_arms,
        })
    }

    /// Gets detailed event information including participants and resolved active comp.
    pub async fn get_event_detail(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventDetailView, AppError> {
        self.get_event_detail_scoped(db, id, None).await
    }

    /// Gets event details while applying friendly-guild opponent filtering.
    ///
    /// Persisted battle rows may have been linked before alliance configuration existed. Applying
    /// the context at read time makes existing event analytics correct immediately after operators
    /// configure allied guild IDs/names, without requiring a destructive relink.
    ///
    /// # Example
    /// ```ignore
    /// let context = BattleLinkingContext::new("guild-id", &[], &["BetterGetBack".to_string()]);
    /// let detail = service.get_event_detail_with_context(&db, 1, &context).await?;
    /// ```
    pub async fn get_event_detail_with_context(
        &self,
        db: &DatabaseConnection,
        id: i64,
        context: &BattleLinkingContext,
    ) -> Result<EventDetailView, AppError> {
        self.get_event_detail_scoped(db, id, Some(context)).await
    }

    async fn get_event_detail_scoped(
        &self,
        db: &DatabaseConnection,
        id: i64,
        context: Option<&BattleLinkingContext>,
    ) -> Result<EventDetailView, AppError> {
        let event_model = event::Entity::find_by_id(id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {id} not found")))?;

        let event_view = self.to_event_view(db, event_model.clone()).await?;

        let roster_roles = load_event_roster_roles(db, id).await?;

        let participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(id))
            .order_by_asc(event_participation::Column::CreatedAt)
            .all(db)
            .await
            .map_err(AppError::Database)?;

        // Flash masses carry no comp: the detail is the plain participant
        // list the Discord card renders as "Coming".
        let plan = if event_model.is_flash() {
            None
        } else {
            Some(
                self.seat_plan(
                    db,
                    &event_model,
                    comp_resolution_target(participations.len(), event_model.player_cap),
                )
                .await?,
            )
        };
        let active_comp = plan.as_ref().map(|plan| plan.first_comp().clone());
        let active_capacity = plan.as_ref().map(EventSeatPlan::comp_capacity);
        let active_comp_builds: Vec<(i64, i32)> = plan
            .as_ref()
            .map(|plan| plan.comp_build_totals().into_iter().collect())
            .unwrap_or_default();

        let participant_user_ids: Vec<i64> = participations.iter().map(|p| p.user_id).collect();
        let weapon_rows_by_user = weapons::load_rows_for_users(db, &participant_user_ids).await?;

        let assignments = event_roster_assignment::Entity::find()
            .filter(event_roster_assignment::Column::EventId.eq(id))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let assigned_keys: HashSet<String> = assignments
            .iter()
            .map(|assignment| assignment.seat_key.clone())
            .collect();
        let assigned_build_by_user = assigned_builds_by_user(assignments);

        // Batched in place of the per-participant lookups this loop used to
        // make: one query for every user, one for every display name, one for
        // every distinct build name — regardless of roster size, instead of up
        // to five queries (user, display name, primary/secondary/assigned
        // build) for *each* participant. A hundred-signup event used to cost
        // on the order of 500 round-trips just to build this view.
        let display_names =
            backend_identity::users::display_name::resolve_by_ids(db, &participant_user_ids)
                .await?;
        let users_by_id: HashMap<i64, backend_entities::users::Model> =
            backend_entities::users::Entity::find()
                .filter(backend_entities::users::Column::Id.is_in(participant_user_ids))
                .all(db)
                .await
                .map_err(AppError::Database)?
                .into_iter()
                .map(|user| (user.id, user))
                .collect();

        let mut needed_build_ids: HashSet<i64> = active_comp_builds
            .iter()
            .map(|(build_id, _)| *build_id)
            .collect();
        for p in &participations {
            needed_build_ids.extend(p.primary_build_id);
            needed_build_ids.extend(p.secondary_build_id);
            needed_build_ids.extend(p.tertiary_build_id);
        }
        needed_build_ids.extend(assigned_build_by_user.values().copied());
        let build_names: HashMap<i64, String> = if needed_build_ids.is_empty() {
            HashMap::new()
        } else {
            build::Entity::find()
                .filter(build::Column::Id.is_in(needed_build_ids))
                .all(db)
                .await
                .map_err(AppError::Database)?
                .into_iter()
                .map(|b| (b.id, b.name))
                .collect()
        };
        let build_name = |build_id: i64| -> Result<String, AppError> {
            build_names
                .get(&build_id)
                .cloned()
                .ok_or_else(|| AppError::NotFound(format!("Build {build_id} not found")))
        };

        let mut participant_views = Vec::with_capacity(participations.len());
        for p in participations {
            let user = users_by_id
                .get(&p.user_id)
                .ok_or_else(|| AppError::NotFound(format!("User {} not found", p.user_id)))?;
            let username = display_names
                .get(&p.user_id)
                .cloned()
                .unwrap_or_else(|| user.username.clone());

            let primary_build_name = match p.primary_build_id {
                Some(build_id) => build_name(build_id)?,
                None => "Fill".to_string(),
            };
            let secondary_build_name = p.secondary_build_id.map(build_name).transpose()?;
            // The third choice has no foreign key: a deleted build reads as no third choice.
            let tertiary = p
                .tertiary_build_id
                .and_then(|id| build_names.get(&id).map(|name| (id, name.clone())));
            let assigned_build_id = assigned_build_by_user.get(&p.user_id).copied();
            // Mirrors `resolve_assigned_build_name`'s short-circuit: an
            // assignment to the participant's own primary build needs no
            // second lookup, it is already `primary_build_name`.
            let assigned_build_name = match assigned_build_id {
                None => None,
                Some(build_id) if Some(build_id) == p.primary_build_id => {
                    Some(primary_build_name.clone())
                }
                Some(build_id) => Some(build_name(build_id)?),
            };

            participant_views.push(EventParticipantView {
                user_id: p.user_id,
                username,
                discord_id: user.discord_id.clone(),
                primary_build_id: p.primary_build_id,
                primary_build_name,
                secondary_build_id: p.secondary_build_id,
                secondary_build_name,
                tertiary_build_id: tertiary.as_ref().map(|(id, _)| *id),
                tertiary_build_name: tertiary.map(|(_, name)| name),
                assigned_build_id,
                assigned_build_name,
                // Attributed by the router, which owns the control-plane connection.
                guild: None,
                weapons: participant_weapon_views(weapon_rows_by_user.get(&p.user_id)),
            });
        }

        let battle_rows = event_battle::Entity::find()
            .filter(event_battle::Column::EventId.eq(id))
            .order_by_asc(event_battle::Column::BattleStartedAt)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        // Logged-and-skipped on failure: reading an event must not 409/500 because of a write.
        sync_event_fights(db, id, &battle_rows, context).await;
        let battle_rows = apply_canonical_snapshot_metrics(db, battle_rows, context).await?;
        let stats = Self::build_performance_stats(db, &[id]).await?;
        let estimated_losses = build_event_loss_estimate(db, &battle_rows).await?;
        let fights = build_event_fight_views(db, id).await?;
        let battles = Self::to_event_battle_views(db, battle_rows).await?;

        let split_rows = split::Entity::find()
            .filter(split::Column::EventId.eq(id))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let split_ids: Vec<i64> = split_rows.iter().map(|split| split.id).collect();
        let participant_entries = if split_ids.is_empty() {
            0
        } else {
            split_participant::Entity::find()
                .filter(split_participant::Column::SplitId.is_in(split_ids))
                .count(db)
                .await
                .map_err(AppError::Database)? as i64
        };
        let split_stats = build_split_stats(&split_rows, participant_entries);
        let splits = SplitService::new().to_summaries(db, split_rows).await?;

        // `active_comp_builds` and `build_name` were already fetched above,
        // for the same comp — this used to re-run the same query and then
        // re-resolve every build name one-by-one a second time.
        let mut comp_build_views = active_comp_builds
            .into_iter()
            .map(|(build_id, quantity)| {
                Ok::<EventCompBuildView, AppError>(EventCompBuildView {
                    build_id,
                    name: build_name(build_id)?,
                    quantity,
                })
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        comp_build_views.sort_by_key(|entry| entry.build_id);
        let party_views = plan
            .as_ref()
            .map(|plan| {
                let filled: HashSet<&str> = plan
                    .seats()
                    .filter(|seat| assigned_keys.contains(&seat.key))
                    .map(|seat| seat.key.as_str())
                    .collect();
                plan.party_views(&filled)
            })
            .unwrap_or_default();

        Ok(EventDetailView {
            event: event_view,
            active_comp_id: active_comp.as_ref().map(|comp| comp.id),
            active_comp_name: active_comp.as_ref().map(|comp| comp.name.clone()),
            active_comp_capacity: active_capacity,
            roster_roles,
            parties: party_views,
            comp_builds: comp_build_views,
            participants: participant_views,
            fights,
            battles,
            stats,
            estimated_losses,
            splits,
            split_stats,
        })
    }

    /// Aggregates all linked battles for events using a composition.
    ///
    /// This powers the comp-level analytics page without depending on `AlbionBB`
    /// at read time; only snapshots already linked to completed/live events are
    /// used.
    pub async fn get_comp_performance(
        &self,
        db: &DatabaseConnection,
        comp_id: i64,
    ) -> Result<CompPerformanceView, AppError> {
        let comp_model = comp::Entity::find_by_id(comp_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Comp {comp_id} not found")))?;

        let event_models = event::Entity::find()
            .filter(event::Column::CompId.eq(comp_id))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let event_ids: Vec<i64> = event_models.iter().map(|model| model.id).collect();

        if event_ids.is_empty() {
            return Ok(CompPerformanceView {
                comp_id,
                comp_name: comp_model.name,
                events_with_battles: 0,
                stats: BattlePerformanceStats::default(),
            });
        }

        let battle_rows = event_battle::Entity::find()
            .filter(event_battle::Column::EventId.is_in(event_ids.clone()))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let events_with_battles = battle_rows
            .iter()
            .map(|battle| battle.event_id)
            .collect::<HashSet<_>>()
            .len() as i64;

        Ok(CompPerformanceView {
            comp_id,
            comp_name: comp_model.name,
            events_with_battles,
            stats: Self::build_performance_stats(db, &event_ids).await?,
        })
    }

    /// How one build version has performed, attributed to the players who actually ran it.
    ///
    /// The chain is: sign-ups naming this build version, then the battles of those events, then the
    /// stored battle snapshot's per-player rows, matched to the signed-up members through their
    /// linked Albion character name. That is deliberately narrower than "the events this build was
    /// in were won 62% of the time" — an event-level number is a property of the event, and would
    /// give every build in one fight the same score.
    ///
    /// Two coverage limits are reported rather than hidden: members with no linked Albion account
    /// cannot be matched at all, and `matched_players` is the real sample size behind the totals.
    pub async fn get_build_performance(
        &self,
        db: &DatabaseConnection,
        build_id: i64,
    ) -> Result<BuildPerformanceView, AppError> {
        use backend_entities::albion::albion_link;
        use backend_entities::battles as battle_snapshot;
        use backend_entities::comps::build;

        let build_model = build::Entity::find_by_id(build_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Build {build_id} not found")))?;

        let signups = event_participation::Entity::find()
            .filter(
                event_participation::Column::PrimaryBuildId
                    .eq(build_id)
                    .or(event_participation::Column::SecondaryBuildId.eq(build_id)),
            )
            .all(db)
            .await
            .map_err(AppError::Database)?;

        let signups_as_primary = signups
            .iter()
            .filter(|signup| signup.primary_build_id == Some(build_id))
            .count() as i64;
        let signups_as_secondary = signups
            .iter()
            .filter(|signup| signup.secondary_build_id == Some(build_id))
            .count() as i64;

        let view = |players_without_an_albion_link, stats| BuildPerformanceView {
            build_id,
            build_name: build_model.name.clone(),
            version: build_model.version,
            signups_as_primary,
            signups_as_secondary,
            players_without_an_albion_link,
            stats,
        };

        if signups.is_empty() {
            return Ok(view(0, None));
        }

        // The battle payload names players but does not carry their Albion id, so the join key is
        // the linked character name. Same two hops as `intel`: link -> discord id -> user id.
        let user_ids: HashSet<i64> = signups.iter().map(|signup| signup.user_id).collect();
        let discord_by_user: HashMap<i64, String> = backend_entities::users::Entity::find()
            .filter(backend_entities::users::Column::Id.is_in(user_ids.iter().copied()))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .filter_map(|user| user.discord_id.map(|discord| (user.id, discord)))
            .collect();
        let links = albion_link::Entity::find()
            .all(db)
            .await
            .map_err(AppError::Database)?;
        let name_by_discord: HashMap<String, String> = links
            .into_iter()
            .map(|link| (link.discord_id, link.albion_player_name.to_lowercase()))
            .collect();

        let mut expected_names: HashSet<String> = HashSet::new();
        for user_id in &user_ids {
            if let Some(name) = discord_by_user
                .get(user_id)
                .and_then(|discord| name_by_discord.get(discord))
            {
                expected_names.insert(name.clone());
            }
        }
        let players_without_an_albion_link = (user_ids.len() - expected_names.len()) as i64;

        let event_ids: Vec<i64> = signups.iter().map(|signup| signup.event_id).collect();
        let battles = event_battle::Entity::find()
            .filter(event_battle::Column::EventId.is_in(event_ids))
            .all(db)
            .await
            .map_err(AppError::Database)?;

        if battles.is_empty() || expected_names.is_empty() {
            return Ok(view(players_without_an_albion_link, None));
        }

        let snapshot_ids: Vec<i64> = battles
            .iter()
            .filter_map(|battle| battle.albionbb_battle_id.parse::<i64>().ok())
            .collect();
        let snapshots = battle_snapshot::Entity::find()
            .filter(battle_snapshot::Column::BattleId.is_in(snapshot_ids))
            .all(db)
            .await
            .map_err(AppError::Database)?;

        let mut stats = BuildBattleStats {
            events: 0,
            battles: 0,
            matched_players: 0,
            wins: 0,
            losses: 0,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
            death_fame: 0,
        };
        let mut counted_events: HashSet<i64> = HashSet::new();
        let event_id_by_battle: HashMap<i64, i64> = battles
            .iter()
            .filter_map(|battle| {
                battle
                    .albionbb_battle_id
                    .parse::<i64>()
                    .ok()
                    .map(|id| (id, battle.event_id))
            })
            .collect();
        let raw_battle_ids: Vec<i64> = event_id_by_battle.keys().copied().collect();
        let outcome_by_battle_raw = outcome_by_battle_id(db, &raw_battle_ids).await?;
        // (event_id, win?) per raw battle id. `win?` is `None` for a `"draw"` or
        // `"unknown"`-outcome fight — excluded from both `wins` and `losses`, not counted as a
        // loss, since collapsing "we don't know" into "we lost" would be a real accuracy
        // regression.
        let outcome_by_battle: HashMap<i64, (i64, Option<bool>)> = event_id_by_battle
            .into_iter()
            .map(|(battle_id, event_id)| {
                let is_win = match outcome_by_battle_raw.get(&battle_id).map(String::as_str) {
                    Some("victory") => Some(true),
                    Some("defeat") => Some(false),
                    _ => None,
                };
                (battle_id, (event_id, is_win))
            })
            .collect();

        for snapshot in &snapshots {
            let players: Vec<backend_entities::battles::BattlePlayer> =
                serde_json::from_str(&snapshot.players_json).unwrap_or_default();
            let ours: Vec<_> = players
                .iter()
                .filter(|player| expected_names.contains(&player.name.to_lowercase()))
                .collect();
            if ours.is_empty() {
                continue;
            }

            stats.battles += 1;
            stats.matched_players += ours.len() as i64;
            for player in ours {
                stats.kills += player.kills;
                stats.deaths += player.deaths;
                stats.kill_fame += player.kill_fame;
                stats.death_fame += player.death_fame;
            }
            if let Some((event_id, is_win)) = outcome_by_battle.get(&snapshot.battle_id) {
                counted_events.insert(*event_id);
                match is_win {
                    Some(true) => stats.wins += 1,
                    Some(false) => stats.losses += 1,
                    None => {}
                }
            }
        }

        stats.events = counted_events.len() as i64;
        if stats.battles == 0 {
            return Ok(view(players_without_an_albion_link, None));
        }
        Ok(view(players_without_an_albion_link, Some(stats)))
    }

    /// Converts a linked battle row into an API view, resolving win/loss and opponent identity
    /// from the canonical evidence tables (`fights.outcome`, `battle_guild_stats`) instead of the
    /// (about-to-be-dropped) `event_battles.is_win`/`opponent_*` columns.
    ///
    /// `outcome` is the segment's *Fight*-level outcome, not a per-segment verdict — Fase 0-5
    /// deliberately resolves win/loss at the Fight level, not per raw `AlbionBB` battle segment,
    /// so every segment belonging to the same multi-segment Fight honestly reports the same
    /// outcome here (they are the same real-world engagement). A segment with no linked Fight
    /// yet reports `"unknown"`.
    fn to_event_battle_view(
        battle: event_battle::Model,
        outcome_by_battle_id: &HashMap<i64, String>,
        guild_stats_by_battle_id: &HashMap<i64, Vec<battle_guild_stat::Model>>,
    ) -> EventBattleView {
        let raw_battle_id = battle.albionbb_battle_id.parse::<i64>().ok();
        let guild_stats = raw_battle_id.and_then(|id| guild_stats_by_battle_id.get(&id));
        // The whole friendly side (own guild plus allies), summed: the same figure the Fight's
        // `fight_stats` rolls up, and independent of the order the rows come back in.
        let friendly = guild_stats.and_then(|rows| friendly_totals(rows));
        let opponent = guild_stats.and_then(|rows| select_battle_opponent(rows));
        let outcome = raw_battle_id
            .and_then(|id| outcome_by_battle_id.get(&id))
            .cloned()
            .unwrap_or_else(|| "unknown".to_string());

        EventBattleView {
            id: battle.id,
            albionbb_battle_id: battle.albionbb_battle_id,
            battle_started_at: battle.battle_started_at.to_rfc3339(),
            guild_players_count: battle.guild_players_count,
            battle_total_players: battle.battle_total_players,
            fetched_at: battle.fetched_at.to_rfc3339(),
            guild_kills: friendly.map_or(0, |totals| totals.kills),
            guild_deaths: friendly.map_or(0, |totals| totals.deaths),
            guild_kill_fame: friendly.map_or(0, |totals| totals.kill_fame),
            outcome,
            opponent_guild_id: opponent
                .and_then(|row| (!row.guild_id.is_empty()).then(|| row.guild_id.clone())),
            opponent_guild_name: opponent.map(|row| row.guild_name.clone()),
            opponent_players_count: opponent.map(|row| row.players),
            opponent_kills: opponent.map(|row| i64::from(row.kills)),
            opponent_deaths: opponent.map(|row| i64::from(row.deaths)),
            opponent_kill_fame: opponent.map(|row| row.kill_fame),
        }
    }

    /// Batches the evidence lookups [`to_event_battle_view`] needs and converts a whole event's
    /// linked battle rows into API views in one pass.
    async fn to_event_battle_views(
        db: &DatabaseConnection,
        battle_rows: Vec<event_battle::Model>,
    ) -> Result<Vec<EventBattleView>, AppError> {
        let battle_ids: Vec<i64> = battle_rows
            .iter()
            .filter_map(|battle| battle.albionbb_battle_id.parse::<i64>().ok())
            .collect();
        let outcome_by_battle_id = outcome_by_battle_id(db, &battle_ids).await?;
        let guild_stats_by_battle_id = battle_guild_stats_by_battle_id(db, &battle_ids).await?;

        Ok(battle_rows
            .into_iter()
            .map(|battle| {
                Self::to_event_battle_view(battle, &outcome_by_battle_id, &guild_stats_by_battle_id)
            })
            .collect())
    }

    /// Builds analytics rollups for a scope of events (one event, or every event using a comp)
    /// from the canonical evidence tables, deduplicated by distinct Fight rather than by raw
    /// `AlbionBB` battle segment — a multi-segment Fight is one real engagement and must be
    /// counted once, not once per segment.
    ///
    /// `wins`/`losses` come from each distinct fight's `fights.outcome` (`"draw"`/`"unknown"`
    /// count toward `total_battles` but neither `wins` nor `losses`); kills/deaths/fame/player
    /// counts come from each fight's `fight_stats` row, contributing zero when that row does not
    /// exist yet (not an error — `fight_stats` is a best-effort recompute, not a guarantee).
    #[allow(
        clippy::cast_precision_loss,
        reason = "player_sum/total_battles are small real-world counts, never near f64's precision limit"
    )]
    pub async fn build_performance_stats(
        db: &DatabaseConnection,
        event_ids: &[i64],
    ) -> Result<BattlePerformanceStats, AppError> {
        if event_ids.is_empty() {
            return Ok(BattlePerformanceStats::default());
        }

        let fights = fight::Entity::find()
            .filter(fight::Column::EventId.is_in(event_ids.to_vec()))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        if fights.is_empty() {
            return Ok(BattlePerformanceStats::default());
        }

        let fight_ids: Vec<i64> = fights.iter().map(|fight| fight.id).collect();
        let stats_by_fight: HashMap<i64, fight_stat::Model> = fight_stat::Entity::find()
            .filter(fight_stat::Column::FightId.is_in(fight_ids.clone()))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .map(|row| (row.fight_id, row))
            .collect();

        let total_battles = i64::try_from(fights.len()).unwrap_or(i64::MAX);
        let wins = i64::try_from(
            fights
                .iter()
                .filter(|fight| fight.outcome == "victory")
                .count(),
        )
        .unwrap_or(i64::MAX);
        let losses = i64::try_from(
            fights
                .iter()
                .filter(|fight| fight.outcome == "defeat")
                .count(),
        )
        .unwrap_or(i64::MAX);

        let mut total_kills = 0i64;
        let mut total_deaths = 0i64;
        let mut total_kill_fame = 0i64;
        let mut player_sum = 0i64;
        for fight in &fights {
            if let Some(stat) = stats_by_fight.get(&fight.id) {
                total_kills += stat.friendly_kills;
                total_deaths += stat.friendly_deaths;
                total_kill_fame += stat.friendly_kill_fame;
                player_sum += i64::from(stat.unique_friendly_players);
            }
        }

        let battle_ids: Vec<i64> = fight_battle::Entity::find()
            .filter(fight_battle::Column::FightId.is_in(fight_ids))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .into_iter()
            .map(|row| row.battle_id)
            .collect();

        Ok(BattlePerformanceStats {
            total_battles,
            wins,
            losses,
            // `wins + losses`, not `total_battles`: a `"draw"`/`"unknown"`-outcome fight must
            // stay out of the rate's denominator, the same convention `intel::report`'s sibling
            // migration (`compute_comps`) applies — dividing by `total_battles` here would
            // silently treat every undecided fight as a loss for rate purposes.
            win_rate: ratio_percent(wins, wins + losses),
            total_kills,
            total_deaths,
            kill_death_ratio: kill_death_ratio(total_kills, total_deaths),
            total_kill_fame,
            average_guild_players: player_sum as f64 / total_battles as f64,
            top_opponents: build_top_opponents(db, &battle_ids).await?,
        })
    }

    /// Creates a new event, owned by this tenant.
    ///
    /// Links to events other tenants own are not created here: they are display rows made by
    /// [`super::links::insert_link_row`].
    pub async fn create_event(
        &self,
        db: &DatabaseConnection,
        creator_id: i64,
        req: CreateEventRequest,
    ) -> Result<EventView, AppError> {
        let discord_role_ids = normalize_discord_role_ids(req.discord_role_ids)?;
        if let Some(player_cap) = req.player_cap
            && player_cap <= 0
        {
            return Err(AppError::Validation(
                "player_cap must be greater than zero when provided".to_string(),
            ));
        }

        // The kind is the discriminant, never a NULL comp: organized events
        // must carry one, flash masses must not carry any comp-shaped option.
        let event_kind = req
            .event_kind
            .clone()
            .unwrap_or_else(|| event::KIND_ORGANIZED.to_string());
        if event_kind != event::KIND_ORGANIZED && event_kind != event::KIND_FLASH {
            return Err(AppError::Validation(format!(
                "event_kind must be '{}' or '{}', got '{event_kind}'",
                event::KIND_ORGANIZED,
                event::KIND_FLASH
            )));
        }
        if event_kind == event::KIND_FLASH {
            for (present, field) in [
                (req.comp_id.is_some(), "comp_id"),
                (req.create_split, "create_split"),
                (req.player_cap.is_some(), "player_cap"),
                (req.regear, "regear"),
                (req.call_to_arms, "call_to_arms"),
                (req.ping_alliance, "ping_alliance"),
                (normalize_min_sets(req.min_sets.as_deref())?.is_some(), "min_sets"),
            ] {
                if present {
                    return Err(AppError::Validation(format!(
                        "{field} is not supported for flash masses"
                    )));
                }
            }
        }
        let min_sets = normalize_min_sets(req.min_sets.as_deref())?;
        let comp_id = if event_kind == event::KIND_FLASH {
            None
        } else {
            Some(req.comp_id.ok_or_else(|| {
                AppError::Validation("comp_id is required for organized events".to_string())
            })?)
        };

        // Validate comp exists (organized events only)
        if let Some(comp_id) = comp_id {
            let comp_exists = comp::Entity::find_by_id(comp_id)
                .count(db)
                .await
                .map_err(AppError::Database)?
                > 0;

            if !comp_exists {
                return Err(AppError::NotFound(format!(
                    "Composition {comp_id} not found"
                )));
            }
        }

        if req.origin_guild_id.is_some() {
            // The router turns a member-guild locator into a local tab id; reaching the service
            // with one still set would resolve a foreign id against this tenant's catalog.
            return Err(AppError::Validation(
                "origin_guild_id must be resolved before the event is created".to_owned(),
            ));
        }

        let linked_split_tab = if req.create_split {
            let Some(island_tab_id) = req.island_tab_id else {
                return Err(AppError::Validation(
                    "island_tab_id is required when create_split is true".to_string(),
                ));
            };
            let tab = backend_splits::service::require_island_tab(db, island_tab_id).await?;
            // Loot already sits in an occupied tab (or another event reserved it): the new
            // event's split needs a free one. The create dialog only lists free tabs.
            if tab.occupied {
                return Err(AppError::Conflict(format!(
                    "island tab {island_tab_id} is occupied; pick a free tab"
                )));
            }
            Some(island_tab_id)
        } else {
            None
        };

        let start = req
            .start_time_utc
            .as_deref()
            .or(req.event_date_utc.as_deref())
            .ok_or_else(|| AppError::Validation("start_time_utc is required".to_string()))
            .and_then(|value| parse_event_timestamp(value, "start_time_utc"))?;
        let mass = req
            .mass_time_utc
            .as_deref()
            .map(|value| parse_event_timestamp(value, "mass_time_utc"))
            .transpose()?
            .unwrap_or(start - ChronoDuration::minutes(30));
        validate_event_times(mass, start)?;
        let (audience, discord_role_ids) = resolve_audience(
            req.audience.as_deref(),
            discord_role_ids,
            &audience_roles(db).await?,
            req.ping_alliance,
            req.call_to_arms,
        )?;

        // Keep the event invisible to delivery workers until its dependencies
        // (including the requested split) have been created successfully.
        let txn = db.begin().await.map_err(AppError::Database)?;
        let event_model = event::ActiveModel {
            title: Set(req.title),
            description: Set(req.description),
            call_to_arms: Set(req.call_to_arms),
            regear: Set(req.regear),
            event_kind: Set(event_kind),
            audience: Set(audience.to_string()),
            min_sets: Set(min_sets),
            comp_id: Set(comp_id),
            player_cap: Set(req.player_cap),
            created_by: Set(creator_id),
            event_date_utc: Set(start.into()),
            mass_time_utc: Set(Some(mass.into())),
            start_time_utc: Set(Some(start.into())),
            ping_alliance: Set(req.ping_alliance),
            discord_delivery: Set(backend_identity::admin::models::normalize_discord_delivery(
                &req.discord_delivery,
            )
            .map_err(AppError::Validation)?
            .to_string()),
            vod_forum_post_enabled: Set(req.vod_forum_post_enabled),
            vod_forum_post_status: Set(if req.vod_forum_post_enabled {
                "pending".to_string()
            } else {
                "not_requested".to_string()
            }),
            ..Default::default()
        }
        .insert(&txn)
        .await
        .map_err(AppError::Database)?;

        let event_id = event_model.id;
        // An organized event always has a first party holding the chosen comp.
        if let Some(comp_id) = comp_id {
            insert_first_party(&txn, event_id, comp_id).await?;
        }
        for (sort_order, discord_role_id) in discord_role_ids.into_iter().enumerate() {
            event_discord_role::ActiveModel {
                event_id: Set(event_id),
                discord_role_id: Set(discord_role_id),
                sort_order: Set(i32::try_from(sort_order).map_err(|_| {
                    AppError::Validation("too many Discord roles selected".to_string())
                })?),
            }
            .insert(&txn)
            .await
            .map_err(AppError::Database)?;
        }

        if let Some(island_tab_id) = linked_split_tab {
            create_linked_split(
                &txn,
                creator_id,
                event_id,
                &event_model.title,
                island_tab_id,
            )
            .await?;
        }
        txn.commit().await.map_err(AppError::Database)?;
        let event_view = self.to_event_view(db, event_model).await?;

        let _ = AuditService::log(
            db,
            "EVENT_CREATED",
            Some("EVENT"),
            Some(event_view.id),
            Some(creator_id),
            Some(serde_json::json!({
                "title": event_view.title,
                "comp_id": comp_id
            })),
        )
        .await;

        Ok(event_view)
    }

    /// Updates an existing event.
    pub async fn update_event(
        &self,
        db: &DatabaseConnection,
        id: i64,
        req: UpdateEventRequest,
    ) -> Result<EventView, AppError> {
        let event_model = event::Entity::find_by_id(id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {id} not found")))?;
        reject_if_event_archived(&event_model)?;
        if event_model.is_flash()
            && (req.call_to_arms == Some(true)
                || req.regear == Some(true)
                || req.ping_alliance == Some(true))
        {
            return Err(AppError::Conflict(
                "flash masses cannot be promoted to Call to Arms, regear, or alliance pings through event update"
                    .to_string(),
            ));
        }
        if req.call_to_arms == Some(true) && event_model.audience == event::AUDIENCE_COMMUNITY {
            return Err(AppError::Validation(
                "a Call to Arms is a Guild event: this event is a Community event".to_string(),
            ));
        }
        let min_sets = req
            .min_sets
            .as_deref()
            .map(|value| normalize_min_sets(Some(value)))
            .transpose()?;
        if event_model.is_flash() && min_sets.as_ref().is_some_and(Option::is_some) {
            return Err(AppError::Conflict(
                "min_sets is not supported for flash masses".to_string(),
            ));
        }

        let mut active: event::ActiveModel = event_model.clone().into();
        if let Some(min_sets) = min_sets {
            active.min_sets = Set(min_sets);
        }

        if let Some(title) = req.title {
            active.title = Set(title);
        }
        if let Some(description) = req.description {
            active.description = Set(Some(description));
        }
        if let Some(call_to_arms) = req.call_to_arms {
            active.call_to_arms = Set(call_to_arms);
        }
        if let Some(regear) = req.regear {
            active.regear = Set(regear);
        }
        if let Some(caller) = req.caller_user_id {
            // Caller's Cut on the linked split follows the caller; `0` resets it to the creator.
            if caller == 0 {
                active.caller_user_id = Set(Some(event_model.created_by));
            } else {
                backend_entities::users::Entity::find_by_id(caller)
                    .one(db)
                    .await
                    .map_err(AppError::Database)?
                    .ok_or_else(|| AppError::Validation(format!("user {caller} not found")))?;
                active.caller_user_id = Set(Some(caller));
            }
        }
        if let Some(ping_alliance) = req.ping_alliance {
            active.ping_alliance = Set(ping_alliance);
        }
        if let Some(message_id) = req.alliance_discord_message_id {
            let trimmed = message_id.trim();
            active.alliance_discord_message_id = Set(if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            });
        }
        // A comp different from the current one replaces the first party's comp.
        let mut comp_change = None;
        if let Some(comp_id) = req.comp_id {
            // Flash masses never gain a comp in place: the promote path (flash
            // → organized) is a dedicated flow, not an update.
            if event_model.is_flash() {
                return Err(AppError::Conflict(
                    "flash masses cannot receive a comp; promote the event instead".to_string(),
                ));
            }
            // Validate comp exists
            let comp_exists = comp::Entity::find_by_id(comp_id)
                .count(db)
                .await
                .map_err(AppError::Database)?
                > 0;
            if !comp_exists {
                return Err(AppError::NotFound(format!(
                    "Composition {comp_id} not found"
                )));
            }
            active.comp_id = Set(Some(comp_id));
            if event_model.comp_id != Some(comp_id) {
                comp_change = Some(comp_id);
            }
        }
        let current_start = event_model
            .start_time_utc
            .unwrap_or(event_model.event_date_utc)
            .with_timezone(&Utc);
        let current_mass = event_model
            .mass_time_utc
            .unwrap_or(event_model.event_date_utc - ChronoDuration::minutes(30))
            .with_timezone(&Utc);
        let start_changed = req.start_time_utc.is_some() || req.event_date_utc.is_some();
        let start = req
            .start_time_utc
            .as_deref()
            .or(req.event_date_utc.as_deref())
            .map(|value| parse_event_timestamp(value, "start_time_utc"))
            .transpose()?
            .unwrap_or(current_start);
        let mass = req
            .mass_time_utc
            .as_deref()
            .map(|value| parse_event_timestamp(value, "mass_time_utc"))
            .transpose()?
            .unwrap_or_else(|| {
                if start_changed {
                    start - ChronoDuration::minutes(30)
                } else {
                    current_mass
                }
            });
        validate_event_times(mass, start)?;
        active.event_date_utc = Set(start.into());
        active.mass_time_utc = Set(Some(mass.into()));
        active.start_time_utc = Set(Some(start.into()));
        // A schedule moved into the future re-arms the mass notice and the reminder (R22), so a
        // postponed event is announced again at its new time.
        if (mass != current_mass || start != current_start) && start > chrono::Utc::now() {
            active.mass_notified_at = Set(None);
            active.reminder_notified_at = Set(None);
        }

        active.updated_at = Set(chrono::Utc::now().into());

        let txn = db.begin().await.map_err(AppError::Database)?;
        let mut updated = active.update(&txn).await.map_err(AppError::Database)?;
        if let Some(comp_id) = comp_change {
            // Members whose seat still exists in the new comp keep it; the rest are unseated.
            self.set_first_party_comp(&txn, &event_model, comp_id)
                .await?;
            // The comp change moved the roster version; return the row as stored.
            updated = event::Entity::find_by_id(id)
                .one(&txn)
                .await
                .map_err(AppError::Database)?
                .ok_or_else(|| AppError::NotFound(format!("Event {id} not found")))?;
        }
        txn.commit().await.map_err(AppError::Database)?;
        self.to_event_view(db, updated).await
    }

    /// Archives an event so it disappears from default lists without deleting the row.
    ///
    /// Linked splits are archived in the same pass: previously, deleting an event only
    /// `SET NULL` on `splits.event_id`, leaving the loot split in the officer queue.
    ///
    /// `DELETE /api/events/{id}` calls this so existing clients keep working.
    pub async fn delete_event(&self, db: &DatabaseConnection, id: i64) -> Result<(), AppError> {
        self.archive_event(db, id).await?;
        Ok(())
    }

    /// Archives an event and every split still linked to it.
    ///
    /// Thin wrapper over [`Transition::Archive`]: `begin; transition_in_txn; commit`.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::NotFound`] when the event does not exist.
    pub async fn archive_event(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventView, AppError> {
        Ok(self
            .transition(db, id, Transition::Archive, Cause::Manual, None)
            .await?
            .view)
    }

    /// Restores an archived event and its linked archived splits to the active lists.
    ///
    /// Thin wrapper over [`Transition::Unarchive`].
    ///
    /// # Errors
    ///
    /// Returns [`AppError::NotFound`] when the event does not exist.
    pub async fn unarchive_event(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventView, AppError> {
        Ok(self
            .transition(db, id, Transition::Unarchive, Cause::Manual, None)
            .await?
            .view)
    }

    /// Applies one lifecycle [`Transition`] in its own transaction and hydrates the view.
    ///
    /// `begin; transition_in_txn; commit`, then (for a stop) retries the durable completion-XP
    /// awards. Call [`TransitionOutcome::after_commit`] on the result for legacy propagation to
    /// copies; the thin per-transition wrappers below skip it, as they always did.
    ///
    /// # Errors
    ///
    /// Whatever [`transition_in_txn`] returns; the transaction is rolled back in that case.
    pub async fn transition(
        &self,
        db: &DatabaseConnection,
        id: i64,
        transition: Transition,
        cause: Cause,
        actor: Option<&str>,
    ) -> Result<Transitioned, AppError> {
        let txn = db.begin().await.map_err(AppError::Database)?;
        let outcome = transition_in_txn(&txn, id, transition, cause, actor).await?;
        txn.commit().await.map_err(AppError::Database)?;

        if matches!(transition, Transition::Stop { .. }) {
            self.retry_event_completion_xp(db, id).await?;
        }
        let view = self.to_event_view(db, outcome.model.clone()).await?;
        Ok(Transitioned { outcome, view })
    }

    // --- Session lifecycle -------------------------------------------------

    /// Returns a scheduled event after validating that a manual Discord reminder is still valid.
    pub async fn prepare_event_reminder(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventView, AppError> {
        let model = event::Entity::find_by_id(id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {id} not found")))?;

        if model.status != "scheduled" {
            return Err(AppError::Conflict(format!(
                "Event {id} cannot be reminded (status={})",
                model.status
            )));
        }

        self.to_event_view(db, model).await
    }

    /// Persists the Discord voice channel created at Mass or Start.
    pub async fn bind_event_voice_channel(
        &self,
        db: &DatabaseConnection,
        id: i64,
        channel_id: &str,
    ) -> Result<EventView, AppError> {
        let channel_id = channel_id.trim();
        if !channel_id
            .chars()
            .all(|character| character.is_ascii_digit())
            || !(17..=20).contains(&channel_id.len())
        {
            return Err(AppError::Validation(
                "channel_id must be a Discord snowflake (17-20 digits)".to_string(),
            ));
        }

        let model = event::Entity::find_by_id(id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {id} not found")))?;
        // Mass provisions the voice channel while the event is still scheduled; Start reuses it
        // after the transition to live. Terminal statuses cannot receive a new binding.
        if model.status != "scheduled" && model.status != "live" {
            return Err(AppError::Conflict(format!(
                "Event {id} cannot bind a Discord voice channel (status={})",
                model.status
            )));
        }
        if let Some(existing_channel_id) = &model.discord_voice_channel_id {
            if existing_channel_id == channel_id {
                return self.to_event_view(db, model).await;
            }
            return Err(AppError::Conflict(format!(
                "Event {id} already has Discord voice channel {existing_channel_id}"
            )));
        }

        let mut active: event::ActiveModel = model.into();
        active.discord_voice_channel_id = Set(Some(channel_id.to_string()));
        active.updated_at = Set(Utc::now().into());
        let updated = active.update(db).await.map_err(AppError::Database)?;
        self.to_event_view(db, updated).await
    }

    /// Clears the stored Discord voice channel after a stopped event has been cleaned up.
    pub async fn clear_event_voice_channel(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventView, AppError> {
        let model = event::Entity::find_by_id(id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {id} not found")))?;
        if model.status != "stopped"
            && model.status != "auto_stopped"
            && model.status != "cancelled"
        {
            return Err(AppError::Conflict(format!(
                "Event {id} cannot clear a Discord voice channel (status={})",
                model.status
            )));
        }
        if model.discord_voice_channel_id.is_none() {
            return self.to_event_view(db, model).await;
        }

        let mut active: event::ActiveModel = model.into();
        active.discord_voice_channel_id = Set(None);
        active.updated_at = Set(Utc::now().into());
        let updated = active.update(db).await.map_err(AppError::Database)?;
        self.to_event_view(db, updated).await
    }

    /// Cancels an event before or during its session.
    ///
    /// Cancellation is idempotent. Completed sessions (`stopped`/`auto_stopped`) cannot be
    /// cancelled because they already represent a terminal outcome.
    pub async fn cancel_event(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventView, AppError> {
        Ok(self
            .transition(db, id, Transition::Cancel, Cause::Manual, None)
            .await?
            .view)
    }

    /// Restores a cancelled event to `scheduled` so officers can undo a mistaken cancel.
    ///
    /// Session timestamps and linker progress are cleared, matching a newly created event.
    /// Completed sessions (`stopped`/`auto_stopped`) stay terminal.
    pub async fn uncancel_event(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventView, AppError> {
        Ok(self
            .transition(db, id, Transition::Uncancel, Cause::Manual, None)
            .await?
            .view)
    }

    /// Marks an event session as live, recording `started_at = now` and computing the
    /// `auto_stop_deadline = now + MAX_SESSION_DURATION` (3 hours).
    ///
    /// Idempotent guard: rejects if already live. Re-opening a stopped session
    /// is not supported — creates a new event instead.
    pub async fn start_event(
        &self,
        db: &DatabaseConnection,
        id: i64,
    ) -> Result<EventView, AppError> {
        Ok(self
            .transition(db, id, Transition::Start, Cause::Manual, None)
            .await?
            .view)
    }

    /// Marks an event session as stopped. `auto=true` selects the `auto_stopped`
    /// status (used by the background worker when the deadline is hit); manual
    /// stops use `stopped`.
    ///
    /// Idempotent: stopping an already-stopped event is a no-op.
    pub async fn stop_event(
        &self,
        db: &DatabaseConnection,
        id: i64,
        auto: bool,
    ) -> Result<EventView, AppError> {
        self.stop_event_with_xp_policy(db, id, auto, true).await
    }

    /// Stops an event and atomically snapshots completion XP recipients.
    ///
    /// `award_xp` is the legacy form of [`XpFilter`]: false for alliance mirrors, where only
    /// the original guild event is authoritative for progression. The durable outbox pins its
    /// season and configured rates at the stop timestamp, so retries cannot drift.
    ///
    /// The linked-split roster sync runs inside the stop transaction in a SAVEPOINT: if it
    /// fails the event is still stopped and its splits are marked `needs_resync`.
    pub async fn stop_event_with_xp_policy(
        &self,
        db: &DatabaseConnection,
        id: i64,
        auto: bool,
        award_xp: bool,
    ) -> Result<EventView, AppError> {
        let transition = Transition::Stop {
            auto,
            xp: XpFilter::from_award_xp(award_xp),
        };
        Ok(self
            .transition(db, id, transition, Cause::Manual, None)
            .await?
            .view)
    }

    pub(super) async fn snapshot_event_completion_xp(
        txn: &sea_orm::DatabaseTransaction,
        event_id: i64,
        creator_id: i64,
        completed_at: chrono::DateTime<chrono::FixedOffset>,
    ) -> Result<(), AppError> {
        use backend_entities::progression::{progression_season, progression_setting};

        let season = progression_season::Entity::find()
            .filter(progression_season::Column::IsActive.eq(true))
            .filter(progression_season::Column::StartsAt.lte(completed_at))
            .filter(progression_season::Column::EndsAt.gt(completed_at))
            .one(txn)
            .await
            .map_err(AppError::Database)?;
        let settings = progression_setting::Entity::find_by_id(1)
            .one(txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::Internal("progression_settings singleton missing".into()))?;
        let participants = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .all(txn)
            .await
            .map_err(AppError::Database)?;

        let season_id = season.map(|row| row.id);
        let mut recipients = Vec::with_capacity(participants.len() + 1);
        recipients.push((
            creator_id,
            backend_entities::status::progression::XpSource::EventCreate,
            i64::from(settings.xp_event_create),
        ));
        recipients.extend(participants.into_iter().map(|participant| {
            (
                participant.user_id,
                backend_entities::status::progression::XpSource::EventComplete,
                i64::from(settings.xp_event_complete),
            )
        }));

        for (user_id, source, base_amount) in recipients {
            let status = match (season_id, base_amount > 0) {
                // Roster XP waits for the linked battles: a no-show must not be paid.
                (Some(_), true)
                    if source == backend_entities::status::progression::XpSource::EventComplete =>
                {
                    AWAITING_ATTENDANCE
                }
                (Some(_), true) => "pending",
                (Some(_), false) => "skipped_rate",
                (None, _) => "no_season",
            };
            event_completion_xp::ActiveModel {
                event_id: Set(event_id),
                user_id: Set(user_id),
                source: Set(source.as_str().to_string()),
                season_id: Set(season_id),
                base_amount: Set(base_amount),
                idempotency_key: Set(format!(
                    "event_completion:{event_id}:{}:{user_id}",
                    source.as_str()
                )),
                status: Set(status.to_string()),
                ..Default::default()
            }
            .insert(txn)
            .await
            .map_err(AppError::Database)?;
        }
        if season_id.is_some() {
            event::Entity::update_many()
                .col_expr(event::Column::AttendanceXpStatus, Expr::value("awaiting"))
                .filter(event::Column::Id.eq(event_id))
                .exec(txn)
                .await
                .map_err(AppError::Database)?;
        }
        Ok(())
    }

    /// Applies verified attendance to an event's completion XP once battle linking is over.
    ///
    /// Runs when the event's `attendance_xp_status` is `awaiting` and either the linker has
    /// finished (`completed` or `failed`) or [`ATTENDANCE_WAIT_LIMIT`] has passed since the stop.
    /// Attendees are the active members matched, through their Albion link, to a friendly player
    /// of the event's linked battles.
    ///
    /// * With attendees: each one gets `fight_attendance` XP (on the roster or not); roster rows
    ///   of attendees are released, roster rows of everyone else become `no_show`.
    /// * Without attendees (no battles, nothing hydrated, nobody linked): the roster rows are
    ///   released unchanged, so events without fights keep paying the roster.
    ///
    /// The attendance rate is read at resolution time; season pinning still comes from the stop.
    /// Returns whether this call resolved the event.
    ///
    /// # Errors
    /// Returns `AppError::Database` on any query failure.
    pub async fn resolve_event_attendance_xp(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
    ) -> Result<bool, AppError> {
        use backend_entities::progression::progression_setting;
        use backend_entities::status::progression::XpSource;

        let Some(model) = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
        else {
            return Ok(false);
        };
        if model.attendance_xp_status.as_deref() != Some("awaiting") {
            return Ok(false);
        }
        let linker_finished = matches!(model.link_status.as_str(), "completed" | "failed");
        let waited_too_long = model.stopped_at.is_none_or(|stopped| {
            Utc::now().signed_duration_since(stopped.with_timezone(&Utc)) > ATTENDANCE_WAIT_LIMIT
        });
        if !linker_finished && !waited_too_long {
            return Ok(false);
        }

        let attendees = verified_attendees(db, event_id).await?;
        let txn = db.begin().await.map_err(AppError::Database)?;
        // The status guard makes concurrent worker ticks resolve an event exactly once.
        let claimed = event::Entity::update_many()
            .col_expr(event::Column::AttendanceXpStatus, Expr::value("resolved"))
            .filter(event::Column::Id.eq(event_id))
            .filter(event::Column::AttendanceXpStatus.eq("awaiting"))
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        if claimed.rows_affected == 0 {
            return Ok(false);
        }

        let rows = event_completion_xp::Entity::find()
            .filter(event_completion_xp::Column::EventId.eq(event_id))
            .all(&txn)
            .await
            .map_err(AppError::Database)?;
        for row in rows.iter().filter(|row| row.status == AWAITING_ATTENDANCE) {
            let status = if attendees.is_empty() || attendees.contains(&row.user_id) {
                "pending"
            } else {
                "no_show"
            };
            event_completion_xp::Entity::update_many()
                .col_expr(event_completion_xp::Column::Status, Expr::value(status))
                .filter(event_completion_xp::Column::Id.eq(row.id))
                .exec(&txn)
                .await
                .map_err(AppError::Database)?;
        }

        let season_id = rows.iter().find_map(|row| row.season_id);
        if let Some(season_id) = season_id
            && !attendees.is_empty()
        {
            let rate = progression_setting::Entity::find_by_id(1)
                .one(&txn)
                .await
                .map_err(AppError::Database)?
                .map_or(0, |settings| i64::from(settings.xp_fight_attendance));
            let source = XpSource::FightAttendance.as_str();
            let already: HashSet<i64> = rows
                .iter()
                .filter(|row| row.source == source)
                .map(|row| row.user_id)
                .collect();
            for user_id in attendees.iter().filter(|id| !already.contains(id)) {
                event_completion_xp::ActiveModel {
                    event_id: Set(event_id),
                    user_id: Set(*user_id),
                    source: Set(source.to_string()),
                    season_id: Set(Some(season_id)),
                    base_amount: Set(rate),
                    idempotency_key: Set(format!("event_completion:{event_id}:{source}:{user_id}")),
                    status: Set(if rate > 0 { "pending" } else { "skipped_rate" }.to_string()),
                    ..Default::default()
                }
                .insert(&txn)
                .await
                .map_err(AppError::Database)?;
            }
        }
        txn.commit().await.map_err(AppError::Database)?;
        Ok(true)
    }

    /// Retries only completion rows whose season, recipient, and amount were
    /// captured at stop. Ledger idempotency handles simultaneous worker retries.
    pub async fn retry_event_completion_xp(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
    ) -> Result<(), AppError> {
        let pending = event_completion_xp::Entity::find()
            .filter(event_completion_xp::Column::EventId.eq(event_id))
            .filter(event_completion_xp::Column::Status.eq("pending"))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        for row in pending {
            let Some(season_id) = row.season_id else {
                continue;
            };
            let source = backend_entities::status::progression::XpSource::from_str(&row.source)
                .map_err(AppError::Internal)?;
            let spec = backend_progression::models::AwardSpec {
                user_id: row.user_id,
                source,
                base_amount: Some(row.base_amount),
                idempotency_key: row.idempotency_key.clone(),
                actor_user_id: None,
            };
            let outcome = backend_progression::service::ProgressionService::new()
                .award_in_season(db, spec, season_id)
                .await;
            match outcome {
                Ok(backend_progression::models::AwardOutcome::Applied { .. }) => {
                    event_completion_xp::Entity::update_many()
                        .col_expr(event_completion_xp::Column::Status, Expr::value("awarded"))
                        .filter(event_completion_xp::Column::Id.eq(row.id))
                        .filter(event_completion_xp::Column::Status.eq("pending"))
                        .exec(db)
                        .await
                        .map_err(AppError::Database)?;
                }
                Ok(backend_progression::models::AwardOutcome::Duplicate) => {
                    event_completion_xp::Entity::update_many()
                        .col_expr(
                            event_completion_xp::Column::Status,
                            Expr::value("duplicate"),
                        )
                        .filter(event_completion_xp::Column::Id.eq(row.id))
                        .filter(event_completion_xp::Column::Status.eq("pending"))
                        .exec(db)
                        .await
                        .map_err(AppError::Database)?;
                }
                Ok(backend_progression::models::AwardOutcome::SkippedRate) => {
                    event_completion_xp::Entity::update_many()
                        .col_expr(
                            event_completion_xp::Column::Status,
                            Expr::value("skipped_rate"),
                        )
                        .filter(event_completion_xp::Column::Id.eq(row.id))
                        .filter(event_completion_xp::Column::Status.eq("pending"))
                        .exec(db)
                        .await
                        .map_err(AppError::Database)?;
                }
                Ok(backend_progression::models::AwardOutcome::NoActiveSeason) => {
                    // A pinned season may be inactive now; award_in_season still
                    // accepts it. This branch only occurs if the season row vanished.
                    event_completion_xp::Entity::update_many()
                        .col_expr(
                            event_completion_xp::Column::Status,
                            Expr::value("no_season"),
                        )
                        .filter(event_completion_xp::Column::Id.eq(row.id))
                        .filter(event_completion_xp::Column::Status.eq("pending"))
                        .exec(db)
                        .await
                        .map_err(AppError::Database)?;
                }
                Ok(
                    backend_progression::models::AwardOutcome::Ineligible
                    | backend_progression::models::AwardOutcome::Cooldown,
                ) => {
                    event_completion_xp::Entity::update_many()
                        .col_expr(
                            event_completion_xp::Column::Status,
                            Expr::value("ineligible"),
                        )
                        .filter(event_completion_xp::Column::Id.eq(row.id))
                        .filter(event_completion_xp::Column::Status.eq("pending"))
                        .exec(db)
                        .await
                        .map_err(AppError::Database)?;
                }
                Err(error) => tracing::warn!(
                    event_id,
                    user_id = row.user_id,
                    error = %error,
                    "event completion XP remains pending for retry"
                ),
            }
        }
        Ok(())
    }

    /// Resolves attendance for events whose linking is over, then retries every durable pending
    /// event award in this tenant.
    pub async fn retry_pending_event_completion_xp(
        &self,
        db: &DatabaseConnection,
    ) -> Result<(), AppError> {
        let awaiting = event::Entity::find()
            .select_only()
            .column(event::Column::Id)
            .filter(event::Column::AttendanceXpStatus.eq("awaiting"))
            .into_tuple::<i64>()
            .all(db)
            .await
            .map_err(AppError::Database)?;
        for event_id in awaiting {
            if let Err(error) = self.resolve_event_attendance_xp(db, event_id).await {
                tracing::warn!(event_id, error = %error, "event attendance XP stays awaiting");
            }
        }
        let event_ids = event_completion_xp::Entity::find()
            .select_only()
            .column(event_completion_xp::Column::EventId)
            .filter(event_completion_xp::Column::Status.eq("pending"))
            .distinct()
            .into_tuple::<i64>()
            .all(db)
            .await
            .map_err(AppError::Database)?;
        for event_id in event_ids {
            self.retry_event_completion_xp(db, event_id).await?;
        }
        Ok(())
    }

    // --- Battle linker -----------------------------------------------------

    /// Links every `AlbionBB` battle for the guild that falls in the event's time window.
    ///
    /// The worker calls this repeatedly because `AlbionBB` can lag up to ~30m. The window is
    /// [`link_window`]: padded around the Start/Stop presses so a fight that began just before
    /// Start or ended just after Stop is still found. The listing is paginated newest first and
    /// walked only back to the window start; no player-count heuristic is applied, because the
    /// number of sign-ups is not a reliable indication of the actual fight size.
    ///
    /// A page that fails does not discard the battles found on earlier pages: they are linked
    /// first, the attempt is recorded on the event row (`link_attempts`, `link_last_error`,
    /// cleared again by the next clean attempt) and the upstream error is returned afterwards.
    ///
    /// # Errors
    /// Returns the upstream error of a failed page after linking what was found, or any
    /// database error raised while linking.
    pub async fn link_battles_for_event(
        db: &DatabaseConnection,
        albionbb: &AlbionBbService,
        context: &BattleLinkingContext,
        event_id: i64,
    ) -> Result<usize, AppError> {
        // Alliance tenants have no Albion guild of their own, so there is no
        // guild to query AlbionBB with. Mirrors never link battles; the
        // originating guild's event owns linking. Fail closed rather than
        // querying with a blank guild filter.
        let Some(context_guild_id) = context.guild_id() else {
            return Err(AppError::Validation(
                "alliance tenants have no Albion guild configuration; battles are linked on the originating guild event"
                    .to_owned(),
            ));
        };
        let model = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;

        if model.started_at.is_none() {
            return Err(AppError::Validation(format!(
                "Event {event_id} has not been started"
            )));
        }
        let window = link_window(&model, Utc::now());

        let walk =
            fetch_guild_battles_since(albionbb, context.server(), context_guild_id, window.0).await;
        let linked = link_window_battles(db, event_id, context, window, walk.battles).await;

        let failure = walk
            .error
            .as_ref()
            .map(ToString::to_string)
            .or_else(|| linked.as_ref().err().map(ToString::to_string));
        if let Err(error) = Self::record_link_attempt(db, event_id, failure.as_deref()).await {
            tracing::warn!(event_id, error = %error, "could not record the link attempt");
        }

        match walk.error {
            Some(upstream) => {
                if let Err(error) = linked {
                    tracing::warn!(
                        event_id,
                        error = %error,
                        "linking the pages fetched before the upstream failure also failed"
                    );
                }
                Err(upstream)
            }
            None => linked,
        }
    }

    /// Counts one linker attempt on the event row and stores (or clears) its error.
    ///
    /// A `pending` event is promoted to `in_progress`; any other `link_status` is left alone so
    /// a late tick cannot undo a finalisation or a cancellation that happened meanwhile.
    async fn record_link_attempt(
        db: &DatabaseConnection,
        event_id: i64,
        error: Option<&str>,
    ) -> Result<(), AppError> {
        let Some(model) = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
        else {
            return Ok(());
        };
        let next_link_attempts = model.link_attempts + 1;
        let promote = model.link_status == "pending";
        let mut active: event::ActiveModel = model.into();
        active.link_attempts = Set(next_link_attempts);
        if promote {
            active.link_status = Set("in_progress".to_string());
        }
        active.link_last_error =
            Set(error.map(|text| text.chars().take(LINK_ERROR_MAX_CHARS).collect()));
        active.updated_at = Set(Utc::now().into());
        active.update(db).await.map_err(AppError::Database)?;
        Ok(())
    }

    /// Replaces the manually linked battle set for an event.
    ///
    /// Officers can attach zero or more `AlbionBB` battles after reviewing what actually happened
    /// during the event. The method fetches each requested battle before changing the database so a
    /// temporary upstream failure does not wipe existing analytics.
    ///
    /// # Example
    /// ```rust,ignore
    /// # use backend_events::events::models::UpdateEventBattlesRequest;
    /// # use backend_events::events::service::EventService;
    /// # async fn example(
    /// #     db: &sea_orm::DatabaseConnection,
    /// #     albionbb: &backend_albion_data::albionbb::service::AlbionBbService,
    /// # ) -> Result<(), backend_core::errors::AppError> {
    /// let service = EventService::new();
    /// let request = UpdateEventBattlesRequest { battle_ids: vec!["123456789".to_string()] };
    /// let context = backend_core::albion_common::BattleLinkingContext::new(
    ///     "guild-id",
    ///     &[],
    ///     &["BetterGetBack".to_string()],
    /// );
    /// let detail = service
    ///     .replace_event_battles(db, albionbb, &context, Some("eu"), 1, request)
    ///     .await?;
    /// # Ok(())
    /// # }
    /// ```
    ///
    /// # Errors
    /// Returns validation errors for malformed IDs or battles that do not include the configured
    /// guild, not-found when the event/battle is missing, and upstream errors from `AlbionBB`.
    pub async fn replace_event_battles(
        &self,
        db: &DatabaseConnection,
        albionbb: &AlbionBbService,
        context: &BattleLinkingContext,
        server: Option<&str>,
        event_id: i64,
        req: UpdateEventBattlesRequest,
    ) -> Result<EventDetailView, AppError> {
        let event_exists = event::Entity::find_by_id(event_id)
            .count(db)
            .await
            .map_err(AppError::Database)?
            > 0;
        if !event_exists {
            return Err(AppError::NotFound(format!("Event {event_id} not found")));
        }

        let battle_ids = normalize_battle_ids(&req.battle_ids)?;
        let mut snapshots = Vec::with_capacity(battle_ids.len());
        for battle_id in &battle_ids {
            let parsed_battle_id = battle_id.parse::<i64>().map_err(|error| {
                AppError::Validation(format!("Invalid AlbionBB battle id '{battle_id}': {error}"))
            })?;
            let battle = albionbb
                .get_battle(server, parsed_battle_id)
                .await?
                .summary
                .clone();
            let snapshot = linked_battle_snapshot(&battle, context);
            if snapshot.guild_players_count == 0 {
                return Err(AppError::Validation(format!(
                    "Battle {battle_id} does not include the configured guild"
                )));
            }
            let started =
                chrono::DateTime::parse_from_rfc3339(&battle.start_time).map_err(|error| {
                    AppError::UpstreamService(format!(
                        "Battle {battle_id} has invalid start time '{}': {error}",
                        battle.start_time
                    ))
                })?;
            snapshots.push((battle_id.clone(), started, snapshot));
        }

        for battle_id in &battle_ids {
            let parsed_battle_id = battle_id.parse::<i64>().map_err(|error| {
                AppError::Validation(format!("Invalid AlbionBB battle id '{battle_id}': {error}"))
            })?;
            if battle_is_assigned_to_another_event(db, event_id, parsed_battle_id).await? {
                return Err(AppError::Conflict(format!(
                    "Battle {battle_id} is already assigned to another event"
                )));
            }
        }

        let active_battle_ids: std::collections::HashSet<i64> = snapshots
            .iter()
            .filter_map(|(id_str, _, _)| id_str.parse::<i64>().ok())
            .collect();

        let existing_fights = fight::Entity::find()
            .filter(fight::Column::EventId.eq(event_id))
            .all(db)
            .await
            .map_err(AppError::Database)?;

        for old_fight in existing_fights {
            let segments = fight_battle::Entity::find()
                .filter(fight_battle::Column::FightId.eq(old_fight.id))
                .all(db)
                .await
                .map_err(AppError::Database)?;

            let has_active_segment = segments
                .iter()
                .any(|segment| active_battle_ids.contains(&segment.battle_id));

            if !has_active_segment {
                if old_fight.grouping_method == "seeded" && segments.len() <= 1 {
                    fight::Entity::delete_by_id(old_fight.id)
                        .exec(db)
                        .await
                        .map_err(AppError::Database)?;
                } else {
                    let mut active: fight::ActiveModel = old_fight.into();
                    active.event_id = Set(None);
                    active.updated_at = Set(Utc::now().into());
                    active.update(db).await.map_err(AppError::Database)?;
                }
            }
        }

        event_battle::Entity::delete_many()
            .filter(event_battle::Column::EventId.eq(event_id))
            .exec(db)
            .await
            .map_err(AppError::Database)?;

        for (battle_id, started, snapshot) in snapshots {
            let mut row = event_battle::ActiveModel {
                event_id: Set(event_id),
                albionbb_battle_id: Set(battle_id),
                battle_started_at: Set(started),
                fetched_at: Set(Utc::now().into()),
                ..Default::default()
            };
            apply_battle_snapshot(&mut row, &snapshot)?;
            row.insert(db).await.map_err(AppError::Database)?;
        }

        let linked_battles = event_battle::Entity::find()
            .filter(event_battle::Column::EventId.eq(event_id))
            .all(db)
            .await
            .map_err(AppError::Database)?;
        ensure_seed_fights_for_event(db, event_id, &linked_battles).await?;

        Self::finalize_link(db, event_id, false).await?;
        self.get_event_detail_with_context(db, event_id, context)
            .await
    }

    /// Returns `true` when the linker should stop polling `AlbionBB` for this
    /// event. Policy: stopped sessions stop after `LINK_GRACE_PERIOD` past
    /// `stopped_at`; cancelled sessions are done at once (nothing is left to
    /// link); live sessions never auto-complete the linker (the worker keeps
    /// polling as long as the session is live).
    pub fn linker_is_done(model: &event::Model) -> bool {
        match model.status.as_str() {
            "stopped" | "auto_stopped" => {
                let stopped_at = match model.stopped_at {
                    Some(t) => t,
                    None => return true,
                };
                let elapsed = Utc::now().signed_duration_since(stopped_at.with_timezone(&Utc));
                elapsed > LINK_GRACE_PERIOD
            }
            "cancelled" | "completed" | "failed" => true,
            _ => false,
        }
    }

    /// Marks the linker as completed (or failed) on the event row.
    ///
    /// A failed finalisation keeps `link_last_error` so the reason stays visible; a completed
    /// one clears it, because whoever completes the link (the worker after a clean attempt or an
    /// officer replacing the battles by hand) has superseded the failure.
    pub async fn finalize_link(
        db: &DatabaseConnection,
        event_id: i64,
        failed: bool,
    ) -> Result<(), AppError> {
        let model = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        let mut active: event::ActiveModel = model.into();
        active.link_status = Set(if failed { "failed" } else { "completed" }.to_string());
        if !failed {
            active.link_last_error = Set(None);
        }
        active.link_battles_completed_at = Set(Some(Utc::now().into()));
        active.update(db).await.map_err(AppError::Database)?;
        Ok(())
    }

    /// Registers a user for an event or updates their builds.
    pub async fn participate(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        user_id: i64,
        req: ParticipateEventRequest,
    ) -> Result<EventDetailView, AppError> {
        self.participate_with_roster_version(db, event_id, user_id, req)
            .await
            .map(|(detail, _)| detail)
    }

    /// Registers a user and returns the post-commit roster revision for realtime delivery.
    pub async fn participate_with_roster_version(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        user_id: i64,
        req: ParticipateEventRequest,
    ) -> Result<(EventDetailView, i64), AppError> {
        let choices = BuildChoices::legacy(req.primary_build_id, req.secondary_build_id);
        choices.validate()?;
        self.participate_choices_with_roster_version(db, event_id, user_id, choices)
            .await
    }

    /// Registers a user with up to three ordered build choices and returns the post-commit roster
    /// revision for realtime delivery.
    pub async fn participate_choices_with_roster_version(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        user_id: i64,
        choices: BuildChoices,
    ) -> Result<(EventDetailView, i64), AppError> {
        // The member is signing themselves up, so the weapon rules apply.
        self.apply_participation(db, event_id, user_id, choices, true)
            .await
    }

    /// Adds an existing member to an event on behalf of the member making the request.
    ///
    /// This is the service entry point for the admin `Add a Member` action. It deliberately
    /// delegates to the same participation pipeline as self-service signup, so build membership,
    /// slot capacity, comp expansion, roster versioning, and XP idempotency cannot diverge.
    pub async fn add_member_with_roster_version(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        request: AddEventMemberRequest,
    ) -> Result<(EventDetailView, i64), AppError> {
        let target_user_id = request.user_id;
        let payload = super::models::SetParticipantRequest {
            primary_build_id: request.primary_build_id,
            secondary_build_id: request.secondary_build_id,
        };
        self.set_participant_with_roster_version(db, event_id, target_user_id, payload)
            .await
    }

    /// Officer/creator endpoint payload: same shape as `ParticipateEventRequest`
    /// but the target user is supplied by the route rather than the session.
    pub async fn set_participant(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        target_user_id: i64,
        req: super::models::SetParticipantRequest,
    ) -> Result<EventDetailView, AppError> {
        self.set_participant_with_roster_version(db, event_id, target_user_id, req)
            .await
            .map(|(detail, _)| detail)
    }

    /// Sets participation and returns the post-commit roster revision for realtime delivery.
    pub async fn set_participant_with_roster_version(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        target_user_id: i64,
        req: super::models::SetParticipantRequest,
    ) -> Result<(EventDetailView, i64), AppError> {
        // Make sure the target user exists so we fail fast with a 404 instead
        // of leaving an orphan participation row behind.
        let user_exists = backend_entities::users::Entity::find_by_id(target_user_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("User {target_user_id} not found")))?;
        let _ = user_exists;

        // An officer places the member, so the member's own weapon rules are not enforced; the
        // roster board shows a warning instead.
        // The officer form sends two choices; the member's own third choice is kept.
        let choices = BuildChoices::legacy(req.primary_build_id, req.secondary_build_id);
        choices.validate()?;
        self.apply_participation(db, event_id, target_user_id, choices, false)
            .await
    }

    /// Inserts (or updates) a single participation row after validating event,
    /// build existence, roster membership and primary slot availability.
    ///
    /// Shared by both the self-service `participate` and the officer-driven
    /// `set_participant` so the rules never drift between the two paths. `enforce_weapons` is
    /// `true` only for self-service signup: the member's declared and locked weapons then limit
    /// which builds they may pick, while an officer can place anyone anywhere.
    ///
    /// The choices are ordered (first, second, third) and never repeat a build. A third choice the
    /// request keeps (see [`ThirdBuildChoice::Keep`]) is dropped when it now repeats the first or
    /// second choice or no longer has a seat in the event.
    async fn apply_participation(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        user_id: i64,
        choices: BuildChoices,
        enforce_weapons: bool,
    ) -> Result<(EventDetailView, i64), AppError> {
        choices.validate()?;
        let primary_build_id = choices.primary;
        let secondary_build_id = choices.secondary;
        let requested_tertiary = match choices.tertiary {
            ThirdBuildChoice::Set(id) => id,
            ThirdBuildChoice::Keep => None,
        };
        // Validate event exists
        let event_model = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        reject_if_event_archived(&event_model)?;

        if event_model.status == "cancelled" {
            return Err(AppError::Conflict(format!("Event {event_id} is cancelled")));
        }

        // A missing primary build is the virtual, unlimited Fill role. Concrete build IDs remain
        // validated exactly as before.
        if let Some(primary_build_id) = primary_build_id {
            let primary_exists = build::Entity::find_by_id(primary_build_id)
                .count(db)
                .await
                .map_err(AppError::Database)?
                > 0;
            if !primary_exists {
                return Err(AppError::NotFound(format!(
                    "Primary build {primary_build_id} not found"
                )));
            }
        }

        if let Some(sec_id) = secondary_build_id {
            let secondary_exists = build::Entity::find_by_id(sec_id)
                .count(db)
                .await
                .map_err(AppError::Database)?
                > 0;
            if !secondary_exists {
                return Err(AppError::NotFound(format!(
                    "Secondary build {sec_id} not found"
                )));
            }
        }

        if let Some(third_id) = requested_tertiary {
            let tertiary_exists = build::Entity::find_by_id(third_id)
                .count(db)
                .await
                .map_err(AppError::Database)?
                > 0;
            if !tertiary_exists {
                return Err(AppError::NotFound(format!(
                    "Third build {third_id} not found"
                )));
            }
        }

        if enforce_weapons {
            ensure_weapons_allow_signup(db, user_id, &choices.explicit_ids()).await?;
        }

        // Fetch current participations
        let current_participations = event_participation::Entity::find()
            .filter(event_participation::Column::EventId.eq(event_id))
            .all(db)
            .await
            .map_err(AppError::Database)?;

        let existing = current_participations.iter().find(|p| p.user_id == user_id);
        let is_new = existing.is_none();

        // Fill does not claim a particular build slot, but every participant represents a player
        // who may require the next comp expansion. Updating an existing signup keeps the roster
        // size unchanged; a new signup grows it by one.
        let target_size = comp_resolution_target(
            current_participations.len() + usize::from(is_new),
            event_model.player_cap,
        );

        // Flash masses have binary participation: no build choices, no comp
        // machinery. A build id on a flash signup is a client contract
        // violation, not a silent default.
        if event_model.is_flash() && !choices.explicit_ids().is_empty() {
            return Err(AppError::Validation(
                "flash masses have binary participation; build choices are not accepted"
                    .to_string(),
            ));
        }

        // The seats of every party (comp seats plus extra roles) are the signup capacity. A
        // single-party event resolves its comp variant from the prospective signup count.
        let plan = if event_model.is_flash() {
            None
        } else {
            Some(self.seat_plan(db, &event_model, target_size).await?)
        };
        let comp_name = plan
            .as_ref()
            .map(|plan| plan.first_comp().name.clone())
            .unwrap_or_default();

        // Fill does not consume a build slot. A concrete primary build remains constrained by the
        // resolved comp and event-specific extra roster roles.
        if let Some(primary_build_id) = primary_build_id {
            let primary_slot_limit = plan
                .as_ref()
                .map_or(0, |plan| plan.seats_for_build(primary_build_id));
            if primary_slot_limit == 0 {
                return Err(AppError::Validation(format!(
                    "Primary build {primary_build_id} is not allowed in comp {comp_name} or its extra roster roles"
                )));
            }

            // A signup is a reservation until an officer assigns that player to a
            // concrete seat. Once assigned, the seat is authoritative: if the
            // officer moves the player from X to Y, X must become available again.
            let assignments = event_roster_assignment::Entity::find()
                .filter(event_roster_assignment::Column::EventId.eq(event_id))
                .all(db)
                .await
                .map_err(AppError::Database)?;
            let assigned_build_by_user = assigned_builds_by_user(assignments);
            let taken_count = current_participations
                .iter()
                .filter(|p| p.user_id != user_id)
                .filter(|p| {
                    assigned_build_by_user
                        .get(&p.user_id)
                        .copied()
                        .or(p.primary_build_id)
                        == Some(primary_build_id)
                })
                .count();
            if taken_count >= primary_slot_limit {
                return Err(AppError::Validation(format!(
                    "The primary role for build '{primary_build_id}' is already full (limit: {primary_slot_limit})"
                )));
            }
        }

        // Secondary builds do not consume a primary slot, but must be available from either source.
        if let Some(sec_id) = secondary_build_id {
            let in_roster = plan
                .as_ref()
                .is_some_and(|plan| plan.seats_for_build(sec_id) > 0);
            if !in_roster {
                return Err(AppError::Validation(format!(
                    "Secondary build {sec_id} is not allowed in comp {comp_name} or its extra roster roles"
                )));
            }
        }

        // The third choice follows the secondary's rule. A kept one is dropped quietly when it
        // repeats a new choice or lost its seats; a requested one must be valid.
        let has_seats = |build_id: i64| {
            plan.as_ref()
                .is_some_and(|plan| plan.seats_for_build(build_id) > 0)
        };
        let tertiary_build_id = match choices.tertiary {
            ThirdBuildChoice::Set(Some(third_id)) => {
                if !has_seats(third_id) {
                    return Err(AppError::Validation(format!(
                        "Third build {third_id} is not allowed in comp {comp_name} or its extra roster roles"
                    )));
                }
                Some(third_id)
            }
            ThirdBuildChoice::Set(None) => None,
            ThirdBuildChoice::Keep => existing
                .and_then(|p| p.tertiary_build_id)
                .filter(|id| Some(*id) != primary_build_id && Some(*id) != secondary_build_id)
                .filter(|id| has_seats(*id)),
        };

        // Persist the participation and its roster invalidation atomically. Locking the
        // event row here serializes concurrent sign-ups for the same event, so the
        // build-slot capacity re-check right below can't race with another
        // transaction that read the same pre-insert count (TOCTOU on the last slot).
        let txn = db.begin().await.map_err(AppError::Database)?;
        event::Entity::find_by_id(event_id)
            .lock_exclusive()
            .one(&txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;

        if let Some(primary_build_id) = primary_build_id {
            let primary_slot_limit = plan
                .as_ref()
                .map_or(0, |plan| plan.seats_for_build(primary_build_id));

            let fresh_participations = event_participation::Entity::find()
                .filter(event_participation::Column::EventId.eq(event_id))
                .all(&txn)
                .await
                .map_err(AppError::Database)?;
            let fresh_assignments = event_roster_assignment::Entity::find()
                .filter(event_roster_assignment::Column::EventId.eq(event_id))
                .all(&txn)
                .await
                .map_err(AppError::Database)?;
            let fresh_assigned_build_by_user = assigned_builds_by_user(fresh_assignments);
            let taken_count = fresh_participations
                .iter()
                .filter(|p| p.user_id != user_id)
                .filter(|p| {
                    fresh_assigned_build_by_user
                        .get(&p.user_id)
                        .copied()
                        .or(p.primary_build_id)
                        == Some(primary_build_id)
                })
                .count();
            if taken_count >= primary_slot_limit {
                return Err(AppError::Validation(format!(
                    "The primary role for build '{primary_build_id}' is already full (limit: {primary_slot_limit})"
                )));
            }
        }

        if let Some(p) = existing {
            let mut active: event_participation::ActiveModel = p.clone().into();
            active.primary_build_id = Set(primary_build_id);
            active.secondary_build_id = Set(secondary_build_id);
            active.tertiary_build_id = Set(tertiary_build_id);
            active.updated_at = Set(chrono::Utc::now().into());
            active.update(&txn).await.map_err(AppError::Database)?;
        } else {
            event_participation::ActiveModel {
                event_id: Set(event_id),
                user_id: Set(user_id),
                primary_build_id: Set(primary_build_id),
                secondary_build_id: Set(secondary_build_id),
                tertiary_build_id: Set(tertiary_build_id),
                ..Default::default()
            }
            .insert(&txn)
            .await
            .map_err(AppError::Database)?;
        }
        event::Entity::update_many()
            .col_expr(
                event::Column::RosterVersion,
                Expr::col(event::Column::RosterVersion).add(1),
            )
            .filter(event::Column::Id.eq(event_id))
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        let roster_version = event::Entity::find_by_id(event_id)
            .one(&txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?
            .roster_version;
        txn.commit().await.map_err(AppError::Database)?;

        // A linked split mirrors event sign-ups, including late joiners.
        SplitService::new()
            .sync_event_participants(db, event_id)
            .await?;

        Ok((self.get_event_detail(db, event_id).await?, roster_version))
    }

    /// Cancels user participation.
    pub async fn cancel_participation(
        &self,
        db: &DatabaseConnection,
        event_id: i64,
        user_id: i64,
    ) -> Result<(EventDetailView, i64, Option<String>), AppError> {
        let model = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?;
        reject_if_event_archived(&model)?;
        let txn = db.begin().await.map_err(AppError::Database)?;
        let assignment = event_roster_assignment::Entity::find()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .filter(event_roster_assignment::Column::UserId.eq(user_id))
            .one(&txn)
            .await
            .map_err(AppError::Database)?;
        event_roster_assignment::Entity::delete_many()
            .filter(event_roster_assignment::Column::EventId.eq(event_id))
            .filter(event_roster_assignment::Column::UserId.eq(user_id))
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        let deleted = event_participation::Entity::delete_many()
            .filter(event_participation::Column::EventId.eq(event_id))
            .filter(event_participation::Column::UserId.eq(user_id))
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        if deleted.rows_affected == 0 {
            return Err(AppError::NotFound(format!(
                "User {user_id} is not registered for event {event_id}"
            )));
        }
        event::Entity::update_many()
            .col_expr(
                event::Column::RosterVersion,
                Expr::col(event::Column::RosterVersion).add(1),
            )
            .filter(event::Column::Id.eq(event_id))
            .exec(&txn)
            .await
            .map_err(AppError::Database)?;
        let roster_version = event::Entity::find_by_id(event_id)
            .one(&txn)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound(format!("Event {event_id} not found")))?
            .roster_version;
        txn.commit().await.map_err(AppError::Database)?;
        SplitService::new()
            .sync_event_participants(db, event_id)
            .await?;
        Ok((
            self.get_event_detail(db, event_id).await?,
            roster_version,
            assignment.map(|row| row.seat_key),
        ))
    }
}

impl Default for EventService {
    fn default() -> Self {
        Self::new()
    }
}

/// Active, unblocked members found as friendly players in the event's linked battles.
///
/// A battle player matches an Albion link by player id when the payload carried one, otherwise
/// by case-insensitive name (the battle-detail player list often omits ids). The link's Discord
/// id then resolves the member. Battles that were never hydrated contribute nobody.
async fn verified_attendees<C: ConnectionTrait>(
    db: &C,
    event_id: i64,
) -> Result<HashSet<i64>, AppError> {
    use backend_entities::albion::albion_link;
    use backend_entities::battles_evidence::battle_player_stat;
    use backend_entities::users as user;

    let battle_ids: Vec<i64> = event_battle::Entity::find()
        .filter(event_battle::Column::EventId.eq(event_id))
        .all(db)
        .await
        .map_err(AppError::Database)?
        .iter()
        .filter_map(|row| row.albionbb_battle_id.parse::<i64>().ok())
        .collect();
    if battle_ids.is_empty() {
        return Ok(HashSet::new());
    }
    let players = battle_player_stat::Entity::find()
        .filter(battle_player_stat::Column::BattleId.is_in(battle_ids))
        .filter(battle_player_stat::Column::IsFriendly.eq(true))
        .all(db)
        .await
        .map_err(AppError::Database)?;
    if players.is_empty() {
        return Ok(HashSet::new());
    }

    let links = albion_link::Entity::find()
        .all(db)
        .await
        .map_err(AppError::Database)?;
    let by_id: HashMap<&str, &str> = links
        .iter()
        .map(|link| (link.albion_player_id.as_str(), link.discord_id.as_str()))
        .collect();
    let by_name: HashMap<String, &str> = links
        .iter()
        .map(|link| {
            (
                link.albion_player_name.to_lowercase(),
                link.discord_id.as_str(),
            )
        })
        .collect();
    let discord_ids: HashSet<String> = players
        .iter()
        .filter_map(|player| {
            player
                .player_id
                .as_deref()
                .and_then(|id| by_id.get(id).copied())
                .or_else(|| by_name.get(&player.player_name.to_lowercase()).copied())
        })
        .map(str::to_owned)
        .collect();
    if discord_ids.is_empty() {
        return Ok(HashSet::new());
    }

    Ok(user::Entity::find()
        .select_only()
        .column(user::Column::Id)
        .filter(user::Column::DiscordId.is_in(discord_ids))
        .filter(user::Column::Active.eq(true))
        .filter(user::Column::BlockedAt.is_null())
        .into_tuple::<i64>()
        .all(db)
        .await
        .map_err(AppError::Database)?
        .into_iter()
        .collect())
}

/// Creates an empty loot split already attached to an event.
///
/// Values start at zero and the roster starts empty: the split exists so the
/// link is in place, and the officer fills in the haul once the fight is over.
/// Participants are seeded from the event's sign-ups the first time the split
/// is updated, which is later than creation time and therefore more accurate.
/// Fee and market tax come from the guild settings, like a split created by hand.
async fn create_linked_split(
    db: &impl sea_orm::ConnectionTrait,
    creator_id: i64,
    event_id: i64,
    event_title: &str,
    island_tab_id: i64,
) -> Result<(), AppError> {
    use backend_entities::splits::split;
    use backend_entities::status::splits::SplitStatus;
    use sea_orm::prelude::Decimal;

    let (fee, market_tax) = backend_splits::service::guild_split_defaults(db).await?;
    split::ActiveModel {
        created_by: Set(creator_id),
        status: Set(SplitStatus::AwaitingEvent.to_string()),
        estimated_market_value: Set(Decimal::ZERO),
        fee: Set(fee),
        market_tax: Set(market_tax),
        repair_value: Set(Decimal::ZERO),
        bags_value: Set(Decimal::ZERO),
        note: Set(Some(format!("Auto-created for event: {event_title}"))),
        event_id: Set(Some(event_id)),
        island_tab_id: Set(Some(island_tab_id)),
        ..Default::default()
    }
    .insert(db)
    .await
    .map_err(AppError::Database)?;
    // The tab is now reserved for this event, like a split stored there by hand: it shows as
    // occupied and is freed when its last open split closes.
    occupy_island_tab(db, island_tab_id).await
}

/// Marks a tab occupied by a split (not by hand). No-op when it already is.
async fn occupy_island_tab(
    db: &impl sea_orm::ConnectionTrait,
    island_tab_id: i64,
) -> Result<(), AppError> {
    use backend_entities::splits::split_island_tab;

    split_island_tab::Entity::update_many()
        .filter(split_island_tab::Column::Id.eq(island_tab_id))
        .filter(split_island_tab::Column::Occupied.eq(false))
        .set(split_island_tab::ActiveModel {
            occupied: Set(true),
            status_changed_at: Set(Some(chrono::Utc::now().into())),
            status_changed_by: Set(None),
            ..Default::default()
        })
        .exec(db)
        .await
        .map_err(AppError::Database)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::models::EventFilters;
    use backend_albion_data::albionbb::client::AlbionBbGuild;
    use backend_entities::comps::{
        build::ActiveModel as BuildActiveModel,
        build_category::ActiveModel as BuildCategoryActiveModel,
        comp::ActiveModel as CompActiveModel, comp_build::ActiveModel as CompBuildActiveModel,
        comp_category::ActiveModel as CompCategoryActiveModel,
    };
    use backend_entities::users::ActiveModel as UserActiveModel;
    use sea_orm::ActiveValue::Set;

    use backend_core::testkit::queries::CountedDb;

    async fn seed_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    /// [`seed_db`] with every statement counted, for the query-count regressions.
    async fn seed_counted_db() -> CountedDb {
        let counted = CountedDb::sqlite_memory().await;
        backend_migration::testkit::apply_tenant_schema(&counted.connection()).await;
        counted
    }

    /// A fixed timestamp; the values are irrelevant to these assertions.
    fn ts() -> sea_orm::prelude::DateTimeWithTimeZone {
        chrono::Utc::now().into()
    }

    /// Seeds a member with a linked Albion character, so battle rows can be matched to them.
    async fn insert_linked_member(
        db: &DatabaseConnection,
        username: &str,
        albion_name: &str,
    ) -> i64 {
        let user = UserActiveModel {
            username: Set(username.to_string()),
            email: Set(format!("{username}@example.com")),
            role: Set("User".to_string()),
            discord_id: Set(Some(format!("discord-{username}"))),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert member")
        .id;

        backend_entities::albion::albion_link::ActiveModel {
            discord_id: Set(format!("discord-{username}")),
            albion_player_id: Set(format!("albion-{username}")),
            albion_player_name: Set(albion_name.to_string()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to link the member");
        user
    }

    /// Seeds an event, a battle and the snapshot that battle's per-player rows come from.
    ///
    /// Also seeds the canonical `fight`/`fight_battle` mapping the read side relies on for
    /// win/loss (`fights.outcome`, derived from `is_win`: `"victory"`/`"defeat"`) — `event_battles`
    /// no longer carries its own `is_win`/kills/deaths/fame columns at all.
    #[allow(clippy::too_many_arguments)]
    async fn insert_battle_with_players(
        db: &DatabaseConnection,
        event_id: i64,
        battle_id: i64,
        is_win: bool,
        players: &[(&str, i64, i64)],
    ) {
        event_battle::ActiveModel {
            event_id: Set(event_id),
            albionbb_battle_id: Set(battle_id.to_string()),
            battle_started_at: Set(ts()),
            guild_players_count: Set(players.len() as i32),
            fetched_at: Set(ts()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the battle");

        let players_json = serde_json::to_string(
            &players
                .iter()
                .map(|(name, kills, deaths)| {
                    serde_json::json!({
                        "id": *name,
                        "name": *name,
                        "guild_id": "g",
                        "guild_name": "Weaklings",
                        "kills": kills,
                        "deaths": deaths,
                        "kill_fame": kills * 1000,
                        "death_fame": deaths * 500,
                        "item_power": 1300.0
                    })
                })
                .collect::<Vec<_>>(),
        )
        .expect("failed to serialize the players");

        backend_entities::battles::ActiveModel {
            battle_id: Set(battle_id),
            start_time: Set(ts()),
            end_time: Set(None),
            total_players: Set(players.len() as i64),
            total_kills: Set(players.iter().map(|(_, kills, _)| kills).sum()),
            total_fame: Set(0),
            guilds_json: Set("[]".to_string()),
            players_json: Set(players_json),
            kills_json: Set("[]".to_string()),
            losses_json: Set(serde_json::to_string(&BattleLossEstimate::default())
                .expect("failed to serialize empty loss estimate")),
            fetched_at: Set(ts()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the battle snapshot");

        let fight = fight::ActiveModel {
            event_id: Set(Some(event_id)),
            started_at: Set(ts()),
            ended_at: Set(None),
            grouping_method: Set("seeded".to_string()),
            outcome: Set(if is_win { "victory" } else { "defeat" }.to_string()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the fight");

        fight_battle::ActiveModel {
            fight_id: Set(fight.id),
            battle_id: Set(battle_id),
            sequence_number: Set(1),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the fight segment");
    }

    /// Seeds a `guild_battle_snapshots` row plus a directly-created `fight`/`fight_battle`
    /// pair, bypassing any `event_battle` row. This is the shape `group_orphan_fights`'s tests
    /// need: an orphan fight has no event to seed it through `ensure_seed_fights_for_event`, so
    /// its fixtures must be built by hand. Passing `Some(event_id)` lets the same helper build
    /// the "already has an event" fixture the cross-pool test needs.
    ///
    /// Returns the created fight's id.
    #[allow(clippy::too_many_arguments)]
    async fn insert_fight_with_snapshot(
        db: &DatabaseConnection,
        event_id: Option<i64>,
        battle_id: i64,
        started_at: DateTime<Utc>,
        ended_at: DateTime<Utc>,
        friendly_guild_id: &str,
        opponent_guild_id: Option<&str>,
        player_ids: &[&str],
        total_players: i64,
    ) -> i64 {
        let mut guilds = vec![BattleGuildSummary {
            id: friendly_guild_id.to_string(),
            name: "Weaklings".to_string(),
            alliance_name: None,
            alliance_id: None,
            players: 10,
            kills: 5,
            deaths: 1,
            kill_fame: 1_000_000,
            winner: true,
            average_item_power: 1_400.0,
            is_friendly: false,
            is_own: false,
        }];
        if let Some(opponent_guild_id) = opponent_guild_id {
            guilds.push(BattleGuildSummary {
                id: opponent_guild_id.to_string(),
                name: "Black Order".to_string(),
                alliance_name: None,
                alliance_id: None,
                players: 10,
                kills: 1,
                deaths: 5,
                kill_fame: 500_000,
                winner: false,
                average_item_power: 1_390.0,
                is_friendly: false,
                is_own: false,
            });
        }
        let guilds_json = serde_json::to_string(&guilds).expect("guild snapshot should serialize");
        let players_json = serde_json::to_string(
            &player_ids
                .iter()
                .map(|id| {
                    serde_json::json!({
                        "id": *id,
                        "name": *id,
                        "guild_id": friendly_guild_id,
                        "guild_name": "Weaklings",
                        "kills": 1,
                        "deaths": 0,
                        "kill_fame": 1000,
                        "death_fame": 0,
                        "item_power": 1300.0
                    })
                })
                .collect::<Vec<_>>(),
        )
        .expect("players should serialize");

        backend_entities::battles::ActiveModel {
            battle_id: Set(battle_id),
            start_time: Set(started_at.into()),
            end_time: Set(Some(ended_at.into())),
            total_players: Set(total_players),
            total_kills: Set(0),
            total_fame: Set(0),
            guilds_json: Set(guilds_json),
            players_json: Set(players_json),
            kills_json: Set("[]".to_string()),
            losses_json: Set(serde_json::to_string(&BattleLossEstimate::default())
                .expect("failed to serialize empty loss estimate")),
            fetched_at: Set(ts()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the battle snapshot");

        let fight = fight::ActiveModel {
            event_id: Set(event_id),
            started_at: Set(started_at.into()),
            ended_at: Set(Some(ended_at.into())),
            grouping_method: Set("seeded".to_string()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the fight");

        fight_battle::ActiveModel {
            fight_id: Set(fight.id),
            battle_id: Set(battle_id),
            sequence_number: Set(1),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the fight segment");

        fight.id
    }

    /// Builds an in-memory `battle_guild_stat` row for tests that exercise
    /// [`select_battle_opponent`]/[`opponent_rollups_for_battles`] directly, without touching the
    /// database.
    #[allow(clippy::too_many_arguments)]
    fn battle_guild_stat_row(
        battle_id: i64,
        guild_id: &str,
        guild_name: &str,
        is_friendly: bool,
        kill_fame: i64,
    ) -> battle_guild_stat::Model {
        battle_guild_stat::Model {
            id: 0,
            battle_id,
            guild_id: guild_id.to_string(),
            guild_name: guild_name.to_string(),
            alliance_id: None,
            alliance_name: None,
            is_friendly,
            players: 10,
            kills: 5,
            deaths: 1,
            kill_fame,
            avg_item_power: 1_300.0,
            winner: false,
            created_at: ts(),
        }
    }

    /// Persists a `battle_guild_stat` row for a raw `AlbionBB` battle id.
    #[allow(clippy::too_many_arguments)]
    async fn insert_battle_guild_stat(
        db: &DatabaseConnection,
        battle_id: i64,
        guild_id: &str,
        guild_name: &str,
        is_friendly: bool,
        players: i32,
        kills: i32,
        deaths: i32,
        kill_fame: i64,
    ) {
        battle_guild_stat::ActiveModel {
            battle_id: Set(battle_id),
            guild_id: Set(guild_id.to_string()),
            guild_name: Set(guild_name.to_string()),
            alliance_id: Set(None),
            alliance_name: Set(None),
            is_friendly: Set(is_friendly),
            players: Set(players),
            kills: Set(kills),
            deaths: Set(deaths),
            kill_fame: Set(kill_fame),
            avg_item_power: Set(1_300.0),
            winner: Set(false),
            created_at: Set(ts()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the battle guild stat");
    }

    /// A minimal event owned by `creator`, enough to hang sign-ups and battles off.
    /// Gives an event inserted straight into the table its first party, like `create_event` does.
    async fn add_first_party(db: &DatabaseConnection, event_id: i64, comp_id: i64) -> i64 {
        crate::events::parties::insert_first_party(db, event_id, comp_id)
            .await
            .expect("first party")
            .id
    }

    /// The seat key of the `ordinal`-th seat of `build_id` in party `party_id`.
    fn seat_key(party_id: i64, build_id: i64, ordinal: i32) -> String {
        EventSeatKey {
            party_id,
            build_id,
            ordinal,
        }
        .render()
    }

    async fn insert_event(db: &DatabaseConnection, title: &str, creator: i64) -> i64 {
        let comp_category = create_comp_category(db, &format!("cat-{title}")).await;
        let comp_id = create_comp(db, title, comp_category, None, Vec::new()).await;
        let event_id = event::ActiveModel {
            title: Set(title.to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(creator),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert the event")
        .id;
        super::super::parties::insert_first_party(db, event_id, comp_id)
            .await
            .expect("failed to insert the first party");
        event_id
    }

    #[tokio::test]
    async fn summarize_events_counts_beyond_a_single_page_and_skips_archived() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let comp_category = create_comp_category(&db, "summary-cat").await;
        let comp_id = create_comp(&db, "summary-comp", comp_category, None, Vec::new()).await;

        // More events than the 100 rows the web client used to tally in the browser.
        let mut rows = Vec::new();
        for index in 0..130 {
            rows.push(event::ActiveModel {
                title: Set(format!("Event {index}")),
                comp_id: Set(Some(comp_id)),
                created_by: Set(author),
                event_date_utc: Set(ts()),
                status: Set(if index < 3 { "live" } else { "scheduled" }.to_string()),
                call_to_arms: Set(index % 10 == 0),
                ..Default::default()
            });
        }
        for row in rows {
            row.insert(&db).await.expect("failed to insert the event");
        }
        let archived = event::ActiveModel {
            title: Set("Archived live CTA".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(author),
            event_date_utc: Set(ts()),
            status: Set("live".to_string()),
            call_to_arms: Set(true),
            archived_at: Set(Some(ts())),
            ..Default::default()
        };
        archived
            .insert(&db)
            .await
            .expect("failed to insert the archived event");

        let summary = EventService::new().summarize_events(&db).await.unwrap();

        assert_eq!(
            summary,
            EventSummary {
                total: 130,
                live: 3,
                scheduled: 127,
                call_to_arms: 13,
            }
        );
    }

    #[tokio::test]
    async fn archiving_an_event_hides_it_and_archives_linked_splits() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Archive me", author).await;
        backend_entities::splits::split::ActiveModel {
            created_by: Set(author),
            status: Set("pending".to_string()),
            estimated_market_value: Set("100.00".parse().unwrap()),
            fee: Set("20.00".parse().unwrap()),
            repair_value: Set("0.00".parse().unwrap()),
            bags_value: Set("0.00".parse().unwrap()),
            event_id: Set(Some(event_id)),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("linked split");

        let service = EventService::new();
        let archived = service.archive_event(&db, event_id).await.unwrap();
        assert!(archived.archived_at.is_some());
        assert_eq!(
            event::Entity::find_by_id(event_id)
                .one(&db)
                .await
                .unwrap()
                .expect("event row must remain")
                .title,
            "Archive me"
        );

        let active = service
            .list_events(
                &db,
                PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                EventFilters::default(),
            )
            .await
            .unwrap();
        assert!(active.items.iter().all(|item| item.id != event_id));

        let hidden = service
            .list_events(
                &db,
                PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                EventFilters {
                    archived: Some(true),
                    ..EventFilters::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(hidden.items.len(), 1);
        assert_eq!(hidden.items[0].id, event_id);

        let split = backend_entities::splits::split::Entity::find()
            .filter(backend_entities::splits::split::Column::EventId.eq(event_id))
            .one(&db)
            .await
            .unwrap()
            .expect("split row must remain");
        assert!(split.archived_at.is_some());
        assert_eq!(split.event_id, Some(event_id));
    }

    #[tokio::test]
    async fn unarchiving_an_event_restores_linked_splits() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Bring back", author).await;
        backend_entities::splits::split::ActiveModel {
            created_by: Set(author),
            status: Set("pending".to_string()),
            estimated_market_value: Set("10.00".parse().unwrap()),
            fee: Set("20.00".parse().unwrap()),
            repair_value: Set("0.00".parse().unwrap()),
            bags_value: Set("0.00".parse().unwrap()),
            event_id: Set(Some(event_id)),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("linked split");
        let service = EventService::new();
        service.archive_event(&db, event_id).await.unwrap();
        let restored = service.unarchive_event(&db, event_id).await.unwrap();
        assert!(restored.archived_at.is_none());
        let split = backend_entities::splits::split::Entity::find()
            .filter(backend_entities::splits::split::Column::EventId.eq(event_id))
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert!(split.archived_at.is_none());
    }

    #[tokio::test]
    async fn restoring_event_requeues_only_confirmed_deleted_vod_posts() {
        let db = seed_db().await;
        let author = insert_user(&db, "vod-admin", "vod-admin@example.com").await;
        let event_id = insert_event(&db, "Restore VOD", author).await;
        let mut model: event::ActiveModel = event::Entity::find_by_id(event_id)
            .one(&db)
            .await
            .unwrap()
            .unwrap()
            .into();
        model.vod_forum_post_enabled = Set(true);
        model.vod_forum_post_status = Set("created".to_owned());
        model.vod_forum_thread_id = Set(Some("vod-thread".to_owned()));
        model.update(&db).await.unwrap();

        let service = EventService::new();
        service.archive_event(&db, event_id).await.unwrap();
        assert!(
            service
                .record_vod_forum_post_deleted(&db, event_id, "vod-thread")
                .await
                .unwrap()
        );
        let restored = service.unarchive_event(&db, event_id).await.unwrap();
        assert_eq!(restored.vod_forum_post_status, "pending");
        assert_eq!(restored.vod_forum_thread_id, None);

        // An ambiguous Discord create must not become a duplicate when restored.
        let mut attempted: event::ActiveModel = event::Entity::find_by_id(event_id)
            .one(&db)
            .await
            .unwrap()
            .unwrap()
            .into();
        attempted.archived_at = Set(Some(Utc::now().into()));
        attempted.vod_forum_post_status = Set("attempted".to_owned());
        attempted.update(&db).await.unwrap();
        let restored = service.unarchive_event(&db, event_id).await.unwrap();
        assert_eq!(restored.vod_forum_post_status, "attempted");
    }

    async fn sign_up(db: &DatabaseConnection, event_id: i64, user_id: i64, build_id: i64) {
        event_participation::ActiveModel {
            event_id: Set(event_id),
            user_id: Set(user_id),
            primary_build_id: Set(Some(build_id)),
            secondary_build_id: Set(None),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to sign the member up");
    }

    #[tokio::test]
    async fn participation_allows_an_extra_roster_build_once_beyond_comp_capacity() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let first_user = insert_user(&db, "first", "first@example.com").await;
        let second_user = insert_user(&db, "second", "second@example.com").await;
        let third_user = insert_user(&db, "third", "third@example.com").await;
        let build_category = create_build_category(&db, "Roster builds").await;
        let comp_build_id = create_build(&db, "Main Tank", build_category).await;
        let extra_build_id = create_build(&db, "Reserve Healer", build_category).await;
        let comp_category = create_comp_category(&db, "Roster comps").await;
        let comp_id = create_comp(
            &db,
            "One-slot comp",
            comp_category,
            None,
            vec![(comp_build_id, 1)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Roster event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(author),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("event should be created")
        .id;
        add_first_party(&db, event_id, comp_id).await;
        let service = EventService::new();
        service
            .create_event_roster_role(
                &db,
                event_id,
                CreateEventRosterRoleRequest {
                    build_id: extra_build_id,
                    party_id: None,
                },
            )
            .await
            .expect("extra role should be created");

        service
            .apply_participation(
                &db,
                event_id,
                first_user,
                BuildChoices::legacy(Some(comp_build_id), Some(extra_build_id)),
                true,
            )
            .await
            .expect("comp build and extra secondary should be allowed");
        service
            .apply_participation(&db, event_id, second_user, BuildChoices::legacy(Some(extra_build_id), None), true)
            .await
            .expect("one extra primary slot should be allowed beyond comp capacity");

        assert!(matches!(
            service
                .apply_participation(&db, event_id, third_user, BuildChoices::legacy(Some(extra_build_id), None), true)
                .await,
            Err(AppError::Validation(message)) if message.contains("already full")
        ));
    }

    #[tokio::test]
    async fn admin_add_member_uses_the_participation_invariants() {
        let db = seed_db().await;
        let creator = insert_user(&db, "creator", "creator@example.com").await;
        let member = insert_user(&db, "member", "member@example.com").await;
        let second_member = insert_user(&db, "second", "second@example.com").await;
        let build_category = create_build_category(&db, "Roster builds").await;
        let build_id = create_build(&db, "Main Tank", build_category).await;
        let unrelated_build = create_build(&db, "Unrelated Healer", build_category).await;
        let comp_category = create_comp_category(&db, "Roster comps").await;
        let comp_id = create_comp(
            &db,
            "One-slot comp",
            comp_category,
            None,
            vec![(build_id, 1)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Admin add event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(creator),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("event should be created")
        .id;
        add_first_party(&db, event_id, comp_id).await;
        let service = EventService::new();

        let (detail, version) = service
            .add_member_with_roster_version(
                &db,
                event_id,
                AddEventMemberRequest {
                    user_id: member,
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("admin should be able to add a valid member");
        assert_eq!(version, 1);
        assert_eq!(detail.participants.len(), 1);
        assert_eq!(detail.participants[0].user_id, member);

        let rejected = service
            .add_member_with_roster_version(
                &db,
                event_id,
                AddEventMemberRequest {
                    user_id: second_member,
                    primary_build_id: Some(unrelated_build),
                    secondary_build_id: None,
                },
            )
            .await;
        assert!(
            matches!(rejected, Err(AppError::Validation(message)) if message.contains("not allowed"))
        );
        assert_eq!(
            service
                .get_event_detail(&db, event_id)
                .await
                .expect("event should load")
                .participants
                .len(),
            1
        );

        let rejected_full = service
            .add_member_with_roster_version(
                &db,
                event_id,
                AddEventMemberRequest {
                    user_id: second_member,
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await;
        assert!(
            matches!(rejected_full, Err(AppError::Validation(message)) if message.contains("already full"))
        );
    }

    #[test]
    fn audience_is_community_only_when_the_community_role_is_pinged_locally() {
        const GUILD: &str = "111111111111111111";
        const HOMIE: &str = "222222222222222222";
        let roles = |ids: &[&str]| ids.iter().map(|id| (*id).to_string()).collect::<Vec<_>>();

        assert_eq!(event_audience(&roles(&[HOMIE]), Some(HOMIE), false), "community");
        assert_eq!(
            event_audience(&roles(&[GUILD, HOMIE]), Some(HOMIE), false),
            "community",
            "Guild and Community together are open to the community"
        );
        assert_eq!(event_audience(&roles(&[GUILD]), Some(HOMIE), false), "guild");
        assert_eq!(event_audience(&roles(&[]), Some(HOMIE), false), "guild");
        assert_eq!(
            event_audience(&roles(&[HOMIE]), None, false),
            "guild",
            "no Community role configured keeps every event Guild"
        );
        assert_eq!(
            event_audience(&roles(&[HOMIE]), Some(HOMIE), true),
            "guild",
            "an event shared with the alliance stays Guild"
        );
    }

    #[tokio::test]
    async fn create_event_stores_the_audience_from_the_pinged_roles() {
        const HOMIE: &str = "222222222222222222";
        let db = seed_db().await;
        let author = insert_user(&db, "audience-author", "audience-author@example.com").await;
        let service = EventService::new();
        let flash = |title: &str, roles: Vec<String>| CreateEventRequest {
            title: title.to_string(),
            description: None,
            call_to_arms: false,
            regear: false,
            event_kind: Some("flash".to_string()),
            audience: None,
            min_sets: None,
            comp_id: None,
            player_cap: None,
            event_date_utc: Some("2026-10-26T20:00:00Z".to_string()),
            mass_time_utc: Some("2026-10-26T20:00:00Z".to_string()),
            start_time_utc: Some("2026-10-26T20:00:00Z".to_string()),
            discord_role_ids: roles,
            create_split: false,
            island_tab_id: None,
            origin_guild_id: None,
            ping_alliance: false,
            vod_forum_post_enabled: false,
            discord_delivery: "message".to_string(),
        };

        // No Community role configured: pinging Homie is still a Guild event.
        let before = service
            .create_event(&db, author, flash("Before", vec![HOMIE.to_string()]))
            .await
            .expect("create before configuration");
        assert_eq!(before.audience, "guild");

        db.execute_unprepared(&format!(
            "UPDATE guild_settings SET discord_community_role_id = '{HOMIE}' WHERE id = 1"
        ))
        .await
        .unwrap();

        let community = service
            .create_event(&db, author, flash("Homies", vec![HOMIE.to_string()]))
            .await
            .expect("create community flash");
        assert_eq!(community.audience, "community");
        let guild = service
            .create_event(&db, author, flash("Guild", vec!["111111111111111111".to_string()]))
            .await
            .expect("create guild flash");
        assert_eq!(guild.audience, "guild");

        // Stored, not re-derived: clearing the setting does not move the announced event.
        db.execute_unprepared("UPDATE guild_settings SET discord_community_role_id = NULL WHERE id = 1")
            .await
            .unwrap();
        let reloaded = event::Entity::find_by_id(community.id)
            .one(&db)
            .await
            .unwrap()
            .expect("community event");
        assert_eq!(reloaded.audience, "community");
        assert_eq!(before.mass_time_utc, before.start_time_utc, "a flash may mass at its start");
    }

    #[test]
    fn community_events_ping_the_guild_alliance_and_community_roles() {
        const WEAK: &str = "111111111111111111";
        const ALLY: &str = "333333333333333333";
        const HOMIE: &str = "222222222222222222";
        const OTHER: &str = "444444444444444444";
        let roles = AudienceRoles {
            guild: Some(WEAK.to_string()),
            alliance: Some(ALLY.to_string()),
            community: Some(HOMIE.to_string()),
        };
        let ids = |ids: &[&str]| ids.iter().map(|id| (*id).to_string()).collect::<Vec<_>>();

        // Derived from the Community role: the other two roles are added, in order.
        let (audience, pinged) =
            resolve_audience(None, ids(&[HOMIE]), &roles, false, false).unwrap();
        assert_eq!(audience, "community");
        assert_eq!(pinged, ids(&[WEAK, ALLY, HOMIE]));

        // Picked explicitly with no role: the configured three, then any extra role picked.
        let (audience, pinged) =
            resolve_audience(Some("community"), ids(&[OTHER]), &roles, false, false).unwrap();
        assert_eq!(audience, "community");
        assert_eq!(pinged, ids(&[WEAK, ALLY, HOMIE, OTHER]));

        // A role left unset is skipped.
        let partial = AudienceRoles {
            alliance: None,
            ..roles.clone()
        };
        let (_, pinged) =
            resolve_audience(Some("community"), vec![], &partial, false, false).unwrap();
        assert_eq!(pinged, ids(&[WEAK, HOMIE]));

        // Guild events keep exactly the roles picked.
        let (audience, pinged) =
            resolve_audience(Some("guild"), ids(&[WEAK]), &roles, false, false).unwrap();
        assert_eq!(audience, "guild");
        assert_eq!(pinged, ids(&[WEAK]));
    }

    #[test]
    fn audience_rejects_community_calls_to_arms_and_mismatched_picks() {
        const HOMIE: &str = "222222222222222222";
        let roles = AudienceRoles {
            community: Some(HOMIE.to_string()),
            ..AudienceRoles::default()
        };
        let homie = || vec![HOMIE.to_string()];
        let rejects = |result: Result<(&'static str, Vec<String>), AppError>, needle: &str| {
            assert!(
                matches!(&result, Err(AppError::Validation(message)) if message.contains(needle)),
                "expected a validation error about {needle}, got {result:?}"
            );
        };

        rejects(resolve_audience(Some("community"), vec![], &roles, false, true), "Call to Arms");
        rejects(resolve_audience(None, homie(), &roles, false, true), "Call to Arms");
        rejects(resolve_audience(Some("guild"), homie(), &roles, false, false), "Community role");
        rejects(resolve_audience(Some("community"), vec![], &roles, true, false), "alliance");
        rejects(
            resolve_audience(Some("community"), vec![], &AudienceRoles::default(), false, false),
            "no Community role",
        );
        rejects(resolve_audience(Some("everyone"), vec![], &roles, false, false), "audience");

        // A Guild Call to Arms is fine.
        let (audience, _) = resolve_audience(Some("guild"), vec![], &roles, false, true).unwrap();
        assert_eq!(audience, "guild");
    }

    #[test]
    fn min_sets_accepts_numbers_joined_by_plus() {
        let ok = |value: &str| normalize_min_sets(Some(value)).unwrap();
        assert_eq!(ok("1"), Some("1".to_string()));
        assert_eq!(ok(" 1 + 2 "), Some("1+2".to_string()));
        assert_eq!(ok("01+2"), Some("1+2".to_string()));
        assert_eq!(ok("1+2+3+4"), Some("1+2+3+4".to_string()));
        assert_eq!(ok(""), None);
        assert_eq!(ok("   "), None);
        assert_eq!(normalize_min_sets(None).unwrap(), None);
        for invalid in ["0", "100", "1+", "+1", "1++2", "a", "1,2", "1+2+3+4+5", "-1"] {
            assert!(
                matches!(normalize_min_sets(Some(invalid)), Err(AppError::Validation(_))),
                "{invalid} must be rejected"
            );
        }
    }

    #[tokio::test]
    async fn create_event_stores_min_sets_and_pings_every_role_for_community() {
        const WEAK: &str = "111111111111111111";
        const ALLY: &str = "333333333333333333";
        const HOMIE: &str = "222222222222222222";
        let db = seed_db().await;
        let author = insert_user(&db, "min-sets-author", "min-sets-author@example.com").await;
        let category = create_comp_category(&db, "Min sets").await;
        let comp_id = create_comp(&db, "Min sets comp", category, None, vec![]).await;
        db.execute_unprepared(&format!(
            "UPDATE guild_settings SET discord_event_role_id = '{WEAK}', \
             discord_alliance_role_id = '{ALLY}', discord_community_role_id = '{HOMIE}' WHERE id = 1"
        ))
        .await
        .unwrap();
        let service = EventService::new();
        let request = |title: &str| CreateEventRequest {
            title: title.to_string(),
            description: None,
            call_to_arms: false,
            regear: false,
            event_kind: None,
            audience: None,
            min_sets: None,
            comp_id: Some(comp_id),
            player_cap: None,
            event_date_utc: Some("2026-10-26T20:00:00Z".to_string()),
            mass_time_utc: None,
            start_time_utc: None,
            discord_role_ids: vec![],
            create_split: false,
            island_tab_id: None,
            origin_guild_id: None,
            ping_alliance: false,
            vod_forum_post_enabled: false,
            discord_delivery: "message".to_string(),
        };

        let mut cta = request("CTA");
        cta.call_to_arms = true;
        cta.regear = true;
        cta.audience = Some("guild".to_string());
        cta.discord_role_ids = vec![WEAK.to_string()];
        cta.min_sets = Some("1 + 2".to_string());
        let cta = service.create_event(&db, author, cta).await.expect("create CTA");
        assert_eq!(cta.audience, "guild");
        assert_eq!(cta.min_sets.as_deref(), Some("1+2"));
        assert_eq!(cta.discord_role_ids, vec![WEAK.to_string()]);

        let mut community = request("Community");
        community.audience = Some("community".to_string());
        let community = service
            .create_event(&db, author, community)
            .await
            .expect("create community event");
        assert_eq!(community.audience, "community");
        assert_eq!(
            community.discord_role_ids,
            vec![WEAK.to_string(), ALLY.to_string(), HOMIE.to_string()]
        );
        assert_eq!(community.min_sets, None);

        let mut flash = request("Flash");
        flash.event_kind = Some("flash".to_string());
        flash.comp_id = None;
        flash.min_sets = Some("1".to_string());
        assert!(matches!(
            service.create_event(&db, author, flash).await,
            Err(AppError::Validation(message)) if message.contains("min_sets")
        ));

        // Editing: min sets change and clear; a Community event never becomes a Call to Arms.
        let update = |min_sets: Option<&str>, call_to_arms: Option<bool>| UpdateEventRequest {
            title: None,
            description: None,
            call_to_arms,
            regear: None,
            min_sets: min_sets.map(str::to_string),
            caller_user_id: None,
            comp_id: None,
            event_date_utc: None,
            mass_time_utc: None,
            start_time_utc: None,
            ping_alliance: None,
            alliance_discord_message_id: None,
        };
        let updated = service
            .update_event(&db, cta.id, update(Some("2"), None))
            .await
            .expect("change min sets");
        assert_eq!(updated.min_sets.as_deref(), Some("2"));
        let cleared = service
            .update_event(&db, cta.id, update(Some(""), None))
            .await
            .expect("clear min sets");
        assert_eq!(cleared.min_sets, None);
        assert!(matches!(
            service.update_event(&db, community.id, update(None, Some(true))).await,
            Err(AppError::Validation(message)) if message.contains("Call to Arms")
        ));
    }

    #[tokio::test]
    async fn flash_masses_are_binary_and_carry_no_comp() {
        let db = seed_db().await;
        let author = insert_user(&db, "flash-author", "flash-author@example.com").await;
        let member = insert_user(&db, "flash-member", "flash-member@example.com").await;
        let second_member = insert_user(&db, "flash-second", "flash-second@example.com").await;
        let build_category = create_build_category(&db, "Flash builds").await;
        let build = create_build(&db, "Great Fire Staff", build_category).await;
        let service = EventService::new();

        // Flash create: no comp, no comp-shaped options.
        let flash = service
            .create_event(
                &db,
                author,
                CreateEventRequest {
                    title: "Castle dive @ Mercer".to_string(),
                    description: Some("meet Caerleon gate".to_string()),
                    call_to_arms: false,
                    regear: false,
                    event_kind: Some("flash".to_string()),
                    audience: None,
                    min_sets: None,
                    comp_id: None,
                    player_cap: None,
                    event_date_utc: Some("2026-10-26T20:00:00Z".to_string()),
                    mass_time_utc: Some("2026-10-26T19:45:00Z".to_string()),
                    start_time_utc: Some("2026-10-26T20:00:00Z".to_string()),
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .expect("flash mass should create without a comp");
        assert_eq!(flash.event_kind, "flash");
        assert_eq!(flash.comp_id, None);
        assert_eq!(flash.comp_name, None);

        // Comp-shaped routes refuse flash masses explicitly (409), they do
        // not silently degrade.
        assert!(matches!(
            service
                .get_event_signup_options(&db, flash.id, member)
                .await,
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            service.get_roster(&db, flash.id).await,
            Err(AppError::Conflict(_))
        ));

        // Binary participation: a plain join works and lands as a name on
        // the list; a build choice is a contract violation.
        service
            .participate(
                &db,
                flash.id,
                member,
                ParticipateEventRequest {
                    primary_build_id: None,
                    secondary_build_id: None,
                },
            )
            .await
            .expect("binary join should work");
        assert!(matches!(
            service
                .participate(
                    &db,
                    flash.id,
                    second_member,
                    ParticipateEventRequest {
                        primary_build_id: Some(build),
                        secondary_build_id: None,
                    },
                )
                .await,
            Err(AppError::Validation(message)) if message.contains("binary")
        ));

        let detail = service
            .get_event_detail(&db, flash.id)
            .await
            .expect("flash detail should load");
        assert_eq!(detail.active_comp_id, None);
        assert_eq!(detail.active_comp_name, None);
        assert_eq!(detail.active_comp_capacity, None);
        assert!(detail.comp_builds.is_empty());
        assert_eq!(detail.participants.len(), 1);
        assert_eq!(detail.participants[0].primary_build_id, None);
    }

    #[tokio::test]
    async fn flash_create_rejects_comp_shaped_options_and_organized_requires_comp() {
        let db = seed_db().await;
        let author = insert_user(&db, "strict-author", "strict-author@example.com").await;
        let service = EventService::new();

        let base = |title: &str| CreateEventRequest {
            title: title.to_string(),
            description: None,
            call_to_arms: false,
            regear: false,
            event_kind: None,
            audience: None,
            min_sets: None,
            comp_id: None,
            player_cap: None,
            event_date_utc: Some("2026-10-26T20:00:00Z".to_string()),
            mass_time_utc: None,
            start_time_utc: None,
            discord_role_ids: vec![],
            create_split: false,
            island_tab_id: None,
            origin_guild_id: None,
            ping_alliance: false,
            vod_forum_post_enabled: true,
            discord_delivery: "message".to_string(),
        };

        let mut flash_with_comp = base("flash with comp");
        flash_with_comp.event_kind = Some("flash".to_string());
        flash_with_comp.comp_id = Some(1);
        assert!(matches!(
            service.create_event(&db, author, flash_with_comp).await,
            Err(AppError::Validation(message)) if message.contains("comp_id")
        ));

        let mut flash_with_split = base("flash with split");
        flash_with_split.event_kind = Some("flash".to_string());
        flash_with_split.create_split = true;
        assert!(matches!(
            service.create_event(&db, author, flash_with_split).await,
            Err(AppError::Validation(message)) if message.contains("create_split")
        ));

        let mut unknown_kind = base("unknown kind");
        unknown_kind.event_kind = Some("surprise".to_string());
        assert!(matches!(
            service.create_event(&db, author, unknown_kind).await,
            Err(AppError::Validation(message)) if message.contains("event_kind")
        ));

        // Organized stays the default and keeps requiring a comp: old
        // clients that never send event_kind observe the old contract.
        assert!(matches!(
            service.create_event(&db, author, base("organized no comp")).await,
            Err(AppError::Validation(message)) if message.contains("comp_id is required")
        ));
    }

    #[tokio::test]
    async fn signup_options_use_the_prospective_comp_without_double_counting_members() {
        let db = seed_db().await;
        let author = insert_user(&db, "author", "author@example.com").await;
        let build_category = create_build_category(&db, "Roster builds").await;
        let base_build = create_build(&db, "Base DPS", build_category).await;
        let expansion_build = create_build(&db, "Expansion Tank", build_category).await;
        let comp_category = create_comp_category(&db, "Roster comps").await;
        let base = create_comp(&db, "10-man", comp_category, None, vec![(base_build, 10)]).await;
        let expansion = create_comp(
            &db,
            "15-man",
            comp_category,
            Some(base),
            vec![(base_build, 10), (expansion_build, 5)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Signup options event".to_string()),
            comp_id: Set(Some(base)),
            created_by: Set(author),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("event should be created")
        .id;
        add_first_party(&db, event_id, base).await;

        let mut existing_member = None;
        for number in 0..10 {
            let member = insert_user(
                &db,
                &format!("member-{number}"),
                &format!("member-{number}@example.com"),
            )
            .await;
            sign_up(&db, event_id, member, base_build).await;
            if number == 0 {
                existing_member = Some(member);
            }
        }
        let prospective_member = insert_user(&db, "next", "next@example.com").await;
        let service = EventService::new();

        let options = service
            .get_event_signup_options(&db, event_id, prospective_member)
            .await
            .expect("a new concrete signup should resolve the expansion tier");
        assert_eq!(options.active_comp_id, expansion);
        assert_eq!(options.active_comp_capacity, 15);
        assert!(
            options
                .builds
                .iter()
                .any(|build| build.build_id == expansion_build)
        );
        assert!(!options.is_already_registered);

        let existing_options = service
            .get_event_signup_options(
                &db,
                event_id,
                existing_member.expect("existing member should be captured"),
            )
            .await
            .expect("an existing member must not force the next tier");
        assert_eq!(existing_options.active_comp_id, expansion);
        assert_eq!(existing_options.active_comp_capacity, 15);
        assert!(existing_options.is_already_registered);
    }

    #[tokio::test]
    async fn resolves_the_smallest_sufficient_comp_across_an_expansion_chain() {
        let db = seed_db().await;
        let _author = insert_user(&db, "author", "author@example.com").await;
        let build_category = create_build_category(&db, "Roster builds").await;
        let build_id = create_build(&db, "Main Tank", build_category).await;
        let comp_category = create_comp_category(&db, "Roster comps").await;
        let base = create_comp(&db, "10-man", comp_category, None, vec![(build_id, 10)]).await;
        let expansion = create_comp(
            &db,
            "15-man",
            comp_category,
            Some(base),
            vec![(build_id, 15)],
        )
        .await;
        let final_expansion = create_comp(
            &db,
            "20-man",
            comp_category,
            Some(expansion),
            vec![(build_id, 20)],
        )
        .await;
        let service = EventService::new();

        for (target_size, expected_id, expected_capacity) in [
            (7, expansion, 15),
            (10, expansion, 15),
            (11, final_expansion, 20),
            (16, final_expansion, 20),
            (21, final_expansion, 20),
        ] {
            let (active, capacity) = service
                .resolve_active_comp(&db, base, target_size)
                .await
                .expect("the chain should always resolve to the smallest sufficient comp or its final tier");
            assert_eq!(
                active.id, expected_id,
                "wrong comp for {target_size} concrete signups"
            );
            assert_eq!(capacity, expected_capacity);
        }

        // An event configured directly on the middle tier must still follow its own child chain.
        let (active, capacity) = service
            .resolve_active_comp(&db, expansion, 11)
            .await
            .expect("a middle-tier event should resolve its next expansion");
        assert_eq!(active.id, final_expansion);
        assert_eq!(capacity, 20);
    }

    #[tokio::test]
    async fn ignores_legacy_non_growing_or_cyclic_expansion_links() {
        let db = seed_db().await;
        let _author = insert_user(&db, "author", "author@example.com").await;
        let build_category = create_build_category(&db, "Roster builds").await;
        let build_id = create_build(&db, "Main Tank", build_category).await;
        let comp_category = create_comp_category(&db, "Roster comps").await;
        let base = create_comp(&db, "10-man", comp_category, None, vec![(build_id, 10)]).await;
        let invalid_child = create_comp(
            &db,
            "5-man legacy",
            comp_category,
            Some(base),
            vec![(build_id, 5)],
        )
        .await;
        let hidden_grandchild = create_comp(
            &db,
            "20-man behind invalid link",
            comp_category,
            Some(invalid_child),
            vec![(build_id, 20)],
        )
        .await;
        let cyclic_child = create_comp(
            &db,
            "15-man legacy",
            comp_category,
            Some(base),
            vec![(build_id, 15)],
        )
        .await;
        let base_model = comp::Entity::find_by_id(base)
            .one(&db)
            .await
            .expect("base should load")
            .expect("base should exist");
        let mut base_active: comp::ActiveModel = base_model.into();
        base_active.parent_id = Set(Some(cyclic_child));
        base_active
            .update(&db)
            .await
            .expect("legacy cycle should be seeded");

        let (active, capacity) = EventService::new()
            .resolve_active_comp(&db, base, 16)
            .await
            .expect("a cyclic legacy chain must not loop or fail resolution");

        assert_eq!(active.id, cyclic_child);
        assert_eq!(capacity, 15);
        assert_ne!(active.id, hidden_grandchild);
    }

    #[tokio::test]
    async fn fill_participation_is_unlimited_and_does_not_consume_a_build_slot() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let member = insert_user(&db, "member", "member@example.com").await;
        let build_category = create_build_category(&db, "Roster builds").await;
        let build_id = create_build(&db, "Main Tank", build_category).await;
        let comp_category = create_comp_category(&db, "Roster comps").await;
        let comp_id = create_comp(
            &db,
            "One-slot comp",
            comp_category,
            None,
            vec![(build_id, 1)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Fill event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(author),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("event should be created")
        .id;
        add_first_party(&db, event_id, comp_id).await;

        let detail = EventService::new()
            .participate(
                &db,
                event_id,
                member,
                ParticipateEventRequest {
                    primary_build_id: None,
                    secondary_build_id: None,
                },
            )
            .await
            .expect("Fill should be accepted without a build");

        assert_eq!(detail.participants.len(), 1);
        assert_eq!(detail.participants[0].primary_build_id, None);
        assert_eq!(detail.participants[0].primary_build_name, "Fill");
        assert_eq!(detail.comp_builds.len(), 1);
        assert_eq!(detail.comp_builds[0].build_id, build_id);
        assert_eq!(detail.comp_builds[0].quantity, 1);

        let regular_member = insert_user(&db, "regular", "regular@example.com").await;
        EventService::new()
            .participate(
                &db,
                event_id,
                regular_member,
                ParticipateEventRequest {
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("Fill must not consume the one available build slot");

        assert!(matches!(
            EventService::new()
                .participate(
                    &db,
                    event_id,
                    member,
                    ParticipateEventRequest {
                        primary_build_id: Some(build_id),
                        secondary_build_id: None,
                    },
                )
                .await,
            Err(AppError::Validation(message)) if message.contains("full")
        ));

        EventService::new()
            .participate(
                &db,
                event_id,
                regular_member,
                ParticipateEventRequest {
                    primary_build_id: None,
                    secondary_build_id: None,
                },
            )
            .await
            .expect("changing a build assignment to Fill should release its slot");
        let detail = EventService::new()
            .participate(
                &db,
                event_id,
                member,
                ParticipateEventRequest {
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("changing Fill to a build should claim an available slot");
        assert_eq!(detail.participants.len(), 2);
    }

    #[tokio::test]
    async fn fill_participants_advance_the_comp_expansion_without_claiming_build_slots() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let first_fill = insert_user(&db, "first-fill", "first-fill@example.com").await;
        let second_fill = insert_user(&db, "second-fill", "second-fill@example.com").await;
        let concrete_member = insert_user(&db, "concrete", "concrete@example.com").await;
        let build_category = create_build_category(&db, "Roster builds").await;
        let build_id = create_build(&db, "Main Tank", build_category).await;
        let comp_category = create_comp_category(&db, "Roster comps").await;
        let base = create_comp(
            &db,
            "One-player comp",
            comp_category,
            None,
            vec![(build_id, 1)],
        )
        .await;
        let expansion = create_comp(
            &db,
            "Two-player comp",
            comp_category,
            Some(base),
            vec![(build_id, 2)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Fill expansion event".to_string()),
            comp_id: Set(Some(base)),
            created_by: Set(author),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("event should be created")
        .id;
        add_first_party(&db, event_id, base).await;
        let service = EventService::new();

        let first_detail = service
            .participate(
                &db,
                event_id,
                first_fill,
                ParticipateEventRequest {
                    primary_build_id: None,
                    secondary_build_id: None,
                },
            )
            .await
            .expect("first Fill should be accepted");
        assert_eq!(first_detail.active_comp_id, Some(expansion));

        let signup_options = service
            .get_event_signup_options(&db, event_id, concrete_member)
            .await
            .expect("the next member should see the expansion comp before choosing a build");
        assert_eq!(signup_options.active_comp_id, expansion);

        let second_detail = service
            .participate(
                &db,
                event_id,
                second_fill,
                ParticipateEventRequest {
                    primary_build_id: None,
                    secondary_build_id: None,
                },
            )
            .await
            .expect("second Fill should activate the expansion");
        assert_eq!(second_detail.active_comp_id, Some(expansion));

        service
            .participate(
                &db,
                event_id,
                concrete_member,
                ParticipateEventRequest {
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("Fill participants must not claim the build slot");
    }

    #[tokio::test]
    async fn event_roster_roles_always_include_fill_and_prevent_duplicate_builds() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Roster event", author).await;
        let category = create_build_category(&db, "Roster builds").await;
        let build_id = create_build(&db, "Siege Bow", category).await;
        let service = EventService::new();

        assert!(matches!(
            service.list_event_roster_roles(&db, event_id).await,
            Ok(roles) if roles.len() == 1
                && roles[0].is_fill
                && roles[0].name == "Fill"
                && roles[0].id.is_none()
                && roles[0].build_id.is_none()
        ));

        let added = service
            .create_event_roster_role(
                &db,
                event_id,
                CreateEventRosterRoleRequest {
                    build_id,
                    party_id: None,
                },
            )
            .await
            .expect("existing build should be added as a roster role");
        assert_eq!(added.build_id, Some(build_id));
        assert!(!added.is_fill);

        assert!(matches!(
            service
                .create_event_roster_role(
                    &db,
                    event_id,
                    CreateEventRosterRoleRequest {
                        build_id,
                        party_id: None,
                    },
                )
                .await,
            Err(AppError::Conflict(_))
        ));

        let roles = service
            .list_event_roster_roles(&db, event_id)
            .await
            .expect("roster roles should list");
        assert!(roles[0].is_fill);
        assert_eq!(roles[1].id, added.id);

        service
            .delete_event_roster_role(&db, event_id, added.id.expect("persisted role id"))
            .await
            .expect("extra role should be removed");
        assert_eq!(
            service
                .list_event_roster_roles(&db, event_id)
                .await
                .expect("Fill should remain after removing an extra role")
                .len(),
            1
        );
    }

    /// An extra role is a seat officers can fill: it shows up on the roster, accepts an
    /// assignment, and taking it away sends its occupant back to the bench.
    #[tokio::test]
    #[allow(
        clippy::too_many_lines,
        reason = "one scenario: add, sign up, assign, remove, each checked on the roster"
    )]
    async fn extra_roster_roles_add_assignable_seats() {
        let db = seed_db().await;
        let officer = insert_user(&db, "officer", "officer@example.com").await;
        let member = insert_user(&db, "member", "member@example.com").await;
        let build_category = create_build_category(&db, "extra-seat-builds").await;
        let comp_build = create_build(&db, "Hallowfall", build_category).await;
        let extra_build = create_build(&db, "Siege Bow", build_category).await;
        let comp_category = create_comp_category(&db, "extra-seat-comps").await;
        let comp_id = create_comp(
            &db,
            "extra-seat-comp",
            comp_category,
            None,
            vec![(comp_build, 1)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Extra seat event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(officer),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert event")
        .id;
        let party_id = add_first_party(&db, event_id, comp_id).await;
        let service = EventService::new();

        let new_build_role = service
            .create_event_roster_role(
                &db,
                event_id,
                CreateEventRosterRoleRequest {
                    build_id: extra_build,
                    party_id: None,
                },
            )
            .await
            .expect("a build outside the comp becomes an extra role");
        service
            .create_event_roster_role(
                &db,
                event_id,
                CreateEventRosterRoleRequest {
                    build_id: comp_build,
                    party_id: None,
                },
            )
            .await
            .expect("a second copy of a comp build is also an extra role");

        let roster = service
            .get_roster(&db, event_id)
            .await
            .expect("roster loads");
        let keys: Vec<&str> = roster.seats.iter().map(|seat| seat.key.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                seat_key(party_id, comp_build, 1).as_str(),
                seat_key(party_id, extra_build, 1).as_str(),
                seat_key(party_id, comp_build, 2).as_str(),
            ],
        );
        assert_eq!(roster.seats[1].build_name, "Siege Bow");
        assert_eq!(
            (roster.seats[2].party_number, roster.seats[2].position),
            (1, 3)
        );

        service
            .participate_with_roster_version(
                &db,
                event_id,
                member,
                ParticipateEventRequest {
                    primary_build_id: Some(extra_build),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("members can sign up for the extra role");
        let roster = service
            .get_roster(&db, event_id)
            .await
            .expect("roster loads");
        let extra_key = seat_key(party_id, extra_build, 1);
        service
            .assign_roster_seat(
                &db,
                event_id,
                &extra_key,
                AssignRosterSeatRequest {
                    user_id: member,
                    expected_roster_version: roster.roster_version,
                },
                officer,
            )
            .await
            .expect("the extra seat accepts an assignment");
        let roster = service
            .get_roster(&db, event_id)
            .await
            .expect("roster loads");
        assert_eq!(
            roster
                .seats
                .iter()
                .find(|seat| seat.key == extra_key)
                .and_then(|seat| seat.participant.as_ref())
                .map(|participant| participant.user_id),
            Some(member)
        );

        service
            .delete_event_roster_role(&db, event_id, new_build_role.id.expect("persisted role id"))
            .await
            .expect("the extra role is removed");
        let roster = service
            .get_roster(&db, event_id)
            .await
            .expect("roster loads");
        assert!(roster.seats.iter().all(|seat| seat.key != extra_key));
        assert_eq!(
            roster.bench.iter().map(|p| p.user_id).collect::<Vec<_>>(),
            vec![member]
        );
        assert_eq!(
            event_roster_assignment::Entity::find()
                .filter(event_roster_assignment::Column::EventId.eq(event_id))
                .count(&db)
                .await
                .expect("assignments count"),
            0,
            "the removed seat's assignment row is deleted"
        );
    }

    #[tokio::test]
    async fn build_performance_separates_two_versions_of_the_same_build() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let category = create_build_category(&db, "Crystal").await;
        let v1 = create_build(&db, "Pole Hammer", category).await;
        let v2 = BuildActiveModel {
            name: Set("Pole Hammer".to_string()),
            role: Set("dps".to_string()),
            category_id: Set(category),
            version: Set(2),
            created_by: Set(author),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert v2")
        .id;

        let alice = insert_linked_member(&db, "alice", "Alice").await;
        let bob = insert_linked_member(&db, "bob", "Bob").await;
        let first = insert_event(&db, "Night one", author).await;
        let second = insert_event(&db, "Night two", author).await;
        sign_up(&db, first, alice, v1).await;
        sign_up(&db, second, bob, v2).await;
        insert_battle_with_players(&db, first, 1001, true, &[("Alice", 7, 1)]).await;
        insert_battle_with_players(&db, second, 1002, false, &[("Bob", 2, 3)]).await;

        let service = EventService::new();
        let first_stats = service
            .get_build_performance(&db, v1)
            .await
            .unwrap()
            .stats
            .expect("v1 has battle data");
        let second_stats = service
            .get_build_performance(&db, v2)
            .await
            .unwrap()
            .stats
            .expect("v2 has battle data");

        assert_eq!((first_stats.kills, first_stats.deaths), (7, 1));
        assert_eq!((second_stats.kills, second_stats.deaths), (2, 3));
        assert_eq!((first_stats.wins, first_stats.losses), (1, 0));
        assert_eq!((second_stats.wins, second_stats.losses), (0, 1));
    }

    #[tokio::test]
    async fn build_performance_counts_only_the_players_who_ran_that_build() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let category = create_build_category(&db, "Crystal").await;
        let hammer = create_build(&db, "Pole Hammer", category).await;
        let axe = create_build(&db, "Great Axe", category).await;

        let alice = insert_linked_member(&db, "alice", "Alice").await;
        let bob = insert_linked_member(&db, "bob", "Bob").await;
        let event = insert_event(&db, "One fight", author).await;
        sign_up(&db, event, alice, hammer).await;
        sign_up(&db, event, bob, axe).await;
        // Both fought in the same battle, so an event-level metric would score them identically.
        insert_battle_with_players(&db, event, 2001, true, &[("Alice", 9, 0), ("Bob", 1, 2)]).await;

        let service = EventService::new();
        let hammer_stats = service
            .get_build_performance(&db, hammer)
            .await
            .unwrap()
            .stats
            .unwrap();
        let axe_stats = service
            .get_build_performance(&db, axe)
            .await
            .unwrap()
            .stats
            .unwrap();

        assert_eq!((hammer_stats.kills, hammer_stats.deaths), (9, 0));
        assert_eq!((axe_stats.kills, axe_stats.deaths), (1, 2));
        assert_eq!(hammer_stats.matched_players, 1);
    }

    #[tokio::test]
    async fn build_performance_reports_the_members_it_could_not_match() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let category = create_build_category(&db, "Crystal").await;
        let hammer = create_build(&db, "Pole Hammer", category).await;

        let alice = insert_linked_member(&db, "alice", "Alice").await;
        let unlinked = insert_user(&db, "carol", "carol@example.com").await;
        let event = insert_event(&db, "One fight", author).await;
        sign_up(&db, event, alice, hammer).await;
        sign_up(&db, event, unlinked, hammer).await;
        insert_battle_with_players(&db, event, 3001, true, &[("Alice", 4, 0), ("Carol", 6, 0)])
            .await;

        let performance = EventService::new()
            .get_build_performance(&db, hammer)
            .await
            .unwrap();

        assert_eq!(
            performance.players_without_an_albion_link, 1,
            "a member with no Albion link cannot be matched and must be reported"
        );
        let stats = performance.stats.unwrap();
        assert_eq!(
            stats.kills, 4,
            "the unlinked member's kills are not attributable, so they are excluded"
        );
        assert_eq!(stats.matched_players, 1);
    }

    #[tokio::test]
    async fn build_performance_distinguishes_never_used_from_lost_every_time() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let category = create_build_category(&db, "Crystal").await;
        let unused = create_build(&db, "Pole Hammer", category).await;
        let lost = create_build(&db, "Great Axe", category).await;

        let alice = insert_linked_member(&db, "alice", "Alice").await;
        let event = insert_event(&db, "A loss", author).await;
        sign_up(&db, event, alice, lost).await;
        insert_battle_with_players(&db, event, 4001, false, &[("Alice", 0, 1)]).await;

        let service = EventService::new();
        let never_used = service.get_build_performance(&db, unused).await.unwrap();
        let lost_stats = service.get_build_performance(&db, lost).await.unwrap();

        assert!(
            never_used.stats.is_none(),
            "a build nobody ran must not read as a 0% win rate"
        );
        assert_eq!(never_used.signups_as_primary, 0);
        assert_eq!(lost_stats.stats.unwrap().losses, 1);
    }

    #[tokio::test]
    async fn event_detail_seeds_exactly_one_fight_for_each_linked_battle() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Canonical fight", author).await;
        insert_battle_with_players(&db, event_id, 425_654_502, true, &[("Alice", 2, 1)]).await;

        EventService::new()
            .get_event_detail(&db, event_id)
            .await
            .expect("event detail should seed its canonical fight");
        EventService::new()
            .get_event_detail(&db, event_id)
            .await
            .expect("seeding must be idempotent");

        let segment = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(425_654_502))
            .one(&db)
            .await
            .expect("fight segment query should succeed")
            .expect("linked battle should have one fight segment");
        let seeded_fight = fight::Entity::find_by_id(segment.fight_id)
            .one(&db)
            .await
            .expect("fight query should succeed")
            .expect("fight segment must reference an existing fight");

        assert_eq!(seeded_fight.event_id, Some(event_id));
        assert_eq!(
            fight_battle::Entity::find()
                .filter(fight_battle::Column::BattleId.eq(425_654_502))
                .count(&db)
                .await
                .expect("fight segment count should succeed"),
            1
        );
    }

    #[tokio::test]
    async fn event_detail_automatically_groups_matching_battle_segments() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Long engagement", author).await;
        let first_battle_id = 425_654_505;
        let second_battle_id = 425_654_506;
        insert_battle_with_players(&db, event_id, first_battle_id, true, &[("Alice", 3, 1)]).await;
        insert_battle_with_players(&db, event_id, second_battle_id, true, &[("Alice", 2, 0)]).await;

        let guilds = serde_json::to_string(&[
            BattleGuildSummary {
                id: "weaklings-id".to_string(),
                name: "Weaklings".to_string(),
                alliance_name: None,
                alliance_id: None,
                players: 14,
                kills: 5,
                deaths: 1,
                kill_fame: 1_000_000,
                winner: true,
                average_item_power: 1_400.0,
                is_friendly: false,
                is_own: false,
            },
            BattleGuildSummary {
                id: "opponent-id".to_string(),
                name: "Black Order".to_string(),
                alliance_name: None,
                alliance_id: None,
                players: 18,
                kills: 1,
                deaths: 5,
                kill_fame: 500_000,
                winner: false,
                average_item_power: 1_390.0,
                is_friendly: false,
                is_own: false,
            },
        ])
        .expect("guild snapshot should serialize");
        for battle_id in [first_battle_id, second_battle_id] {
            let snapshot = GuildBattleSnapshotEntity::find()
                .filter(GuildBattleSnapshotColumn::BattleId.eq(battle_id))
                .one(&db)
                .await
                .expect("snapshot query should succeed")
                .expect("snapshot should exist");
            let mut snapshot: backend_entities::battles::ActiveModel = snapshot.into();
            snapshot.guilds_json = Set(guilds.clone());
            snapshot.end_time = Set(Some((Utc::now() + ChronoDuration::minutes(5)).into()));
            snapshot
                .update(&db)
                .await
                .expect("snapshot update should succeed");
        }

        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        let detail = EventService::new()
            .get_event_detail_with_context(&db, event_id, &context)
            .await
            .expect("event detail should group matching segments");
        assert_eq!(detail.fights.len(), 1);
        assert_eq!(detail.fights[0].battle_ids.len(), 2);

        let fights = fight::Entity::find()
            .filter(fight::Column::EventId.eq(event_id))
            .all(&db)
            .await
            .expect("fight query should succeed");
        assert_eq!(fights.len(), 1);
        assert_eq!(fights[0].grouping_method, "automatic");
        assert!(!fights[0].needs_review);
        assert_eq!(
            fight_battle::Entity::find()
                .filter(fight_battle::Column::FightId.eq(fights[0].id))
                .count(&db)
                .await
                .expect("fight segment count should succeed"),
            2
        );
    }

    #[tokio::test]
    async fn group_orphan_fights_merges_close_overlapping_orphans() {
        let db = seed_db().await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);

        let first = insert_fight_with_snapshot(
            &db,
            None,
            900_000_001,
            now,
            now + ChronoDuration::minutes(10),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a", "player-b"],
            20,
        )
        .await;
        let second = insert_fight_with_snapshot(
            &db,
            None,
            900_000_002,
            now + ChronoDuration::minutes(8),
            now + ChronoDuration::minutes(18),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a", "player-b"],
            20,
        )
        .await;

        let merged = group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");
        assert_eq!(merged, 1);

        let remaining = fight::Entity::find()
            .filter(fight::Column::EventId.is_null())
            .filter(fight::Column::Id.is_in(vec![first, second]))
            .all(&db)
            .await
            .expect("fight query should succeed");
        assert_eq!(
            remaining.len(),
            1,
            "the two orphan segments must collapse onto one surviving fight"
        );
        assert_eq!(remaining[0].grouping_method, "automatic");
        assert!(!remaining[0].needs_review);
    }

    #[tokio::test]
    async fn group_orphan_fights_leaves_a_wide_gap_separate() {
        let db = seed_db().await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);

        insert_fight_with_snapshot(
            &db,
            None,
            900_000_010,
            now,
            now + ChronoDuration::minutes(10),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a"],
            20,
        )
        .await;
        insert_fight_with_snapshot(
            &db,
            None,
            900_000_011,
            now + ChronoDuration::minutes(31),
            now + ChronoDuration::minutes(41),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a"],
            20,
        )
        .await;

        let merged = group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");
        assert_eq!(merged, 0);

        let remaining = fight::Entity::find()
            .filter(fight::Column::EventId.is_null())
            .all(&db)
            .await
            .expect("fight query should succeed");
        assert_eq!(
            remaining.len(),
            2,
            "a gap beyond MAX_FIGHT_GAP must not merge"
        );
    }

    #[tokio::test]
    async fn group_orphan_fights_marks_partial_overlap_as_needing_review() {
        let db = seed_db().await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);

        let first = insert_fight_with_snapshot(
            &db,
            None,
            900_000_020,
            now,
            now + ChronoDuration::minutes(10),
            "weaklings-id",
            None,
            &["player-a", "player-b"],
            0,
        )
        .await;
        let second = insert_fight_with_snapshot(
            &db,
            None,
            900_000_021,
            now + ChronoDuration::minutes(12),
            now + ChronoDuration::minutes(22),
            "weaklings-id",
            None,
            &["player-a", "player-b"],
            0,
        )
        .await;

        let merged = group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");
        assert_eq!(merged, 0, "ambiguous evidence must not auto-merge");

        let fights = fight::Entity::find()
            .filter(fight::Column::Id.is_in(vec![first, second]))
            .all(&db)
            .await
            .expect("fight query should succeed");
        assert_eq!(
            fights.len(),
            2,
            "ambiguous candidates must remain separate rows"
        );
        assert!(
            fights.iter().all(|fight| fight.needs_review),
            "both sides of a NeedsReview pair must be flagged"
        );
    }

    #[tokio::test]
    async fn group_orphan_fights_excludes_fights_older_than_the_lookback() {
        let db = seed_db().await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        let window_edge = now - ORPHAN_LOOKBACK;

        let old = insert_fight_with_snapshot(
            &db,
            None,
            900_000_030,
            window_edge - ChronoDuration::minutes(5),
            window_edge + ChronoDuration::minutes(5),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a", "player-b"],
            20,
        )
        .await;
        let recent = insert_fight_with_snapshot(
            &db,
            None,
            900_000_031,
            window_edge + ChronoDuration::minutes(2),
            window_edge + ChronoDuration::minutes(12),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a", "player-b"],
            20,
        )
        .await;

        let merged = group_orphan_fights(&db, &context, now)
            .await
            .expect("grouping pass should succeed");
        assert_eq!(
            merged, 0,
            "the only fight inside the lookback window has nothing to pair with"
        );

        let old_fight = fight::Entity::find_by_id(old)
            .one(&db)
            .await
            .expect("fight query should succeed")
            .expect("the excluded fight must remain untouched");
        assert_eq!(old_fight.grouping_method, "seeded");
        assert!(!old_fight.needs_review);

        let still_present = fight::Entity::find()
            .filter(fight::Column::Id.is_in(vec![old, recent]))
            .count(&db)
            .await
            .expect("fight query should succeed");
        assert_eq!(
            still_present, 2,
            "the fight outside the lookback window must not be merged away, even though it \
             would have scored AutoMerge against the in-window fight if it had been considered"
        );
    }

    #[tokio::test]
    async fn group_orphan_fights_never_merges_across_the_event_boundary() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Has an event", author).await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);

        let evented = insert_fight_with_snapshot(
            &db,
            Some(event_id),
            900_000_040,
            now,
            now + ChronoDuration::minutes(10),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a", "player-b"],
            20,
        )
        .await;
        let orphan = insert_fight_with_snapshot(
            &db,
            None,
            900_000_041,
            now + ChronoDuration::minutes(8),
            now + ChronoDuration::minutes(18),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a", "player-b"],
            20,
        )
        .await;

        let merged = group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");
        assert_eq!(
            merged, 0,
            "an orphan pass must never merge an orphan with an event-scoped fight, even when \
             it would otherwise score AutoMerge"
        );

        let evented_fight = fight::Entity::find_by_id(evented)
            .one(&db)
            .await
            .expect("fight query should succeed")
            .expect("the evented fight must survive untouched");
        assert_eq!(evented_fight.event_id, Some(event_id));
        assert_eq!(evented_fight.grouping_method, "seeded");

        let orphan_fight = fight::Entity::find_by_id(orphan)
            .one(&db)
            .await
            .expect("fight query should succeed")
            .expect("the orphan fight must survive untouched");
        assert_eq!(orphan_fight.event_id, None);
        assert_eq!(orphan_fight.grouping_method, "seeded");
    }

    #[tokio::test]
    async fn event_detail_skips_a_battle_already_owned_by_another_event() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let first_event = insert_event(&db, "First event", author).await;
        let second_event = insert_event(&db, "Second event", author).await;
        let battle_id = 425_654_504;
        insert_battle_with_players(&db, first_event, battle_id, true, &[("Alice", 1, 0)]).await;

        EventService::new()
            .get_event_detail(&db, first_event)
            .await
            .expect("first event should claim its battle");
        event_battle::ActiveModel {
            event_id: Set(second_event),
            albionbb_battle_id: Set(battle_id.to_string()),
            battle_started_at: Set(ts()),
            guild_players_count: Set(1),
            fetched_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("second event link should be inserted");

        let detail = EventService::new()
            .get_event_detail(&db, second_event)
            .await
            .expect("reading an event must not fail because a battle belongs to another event");

        assert!(
            detail.fights.is_empty(),
            "the second event must not own the first event's fight"
        );
        let segments = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(battle_id))
            .all(&db)
            .await
            .expect("fight segment query should succeed");
        assert_eq!(
            segments.len(),
            1,
            "the skipped event must not create another fight membership"
        );
        let owner = fight::Entity::find_by_id(segments[0].fight_id)
            .one(&db)
            .await
            .expect("fight query should succeed")
            .expect("fight should exist");
        assert_eq!(owner.event_id, Some(first_event));
    }

    #[tokio::test]
    #[allow(
        clippy::too_many_lines,
        reason = "fixture setup for the zeroed-link-vs-hydrated-evidence scenario across event_battles, \
            guild_battle_snapshots, fights, fight_stats and battle_guild_stats; splitting it up would \
            separate steps that only make sense read together"
    )]
    async fn event_detail_prefers_hydrated_snapshot_metrics_over_zeroed_link_summary() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Hydrated event", author).await;
        let battle_id = 425_654_503;
        // The initial link summary is wrong on purpose (zeroed kills, `is_win: false`), the same
        // way a fresh link from AlbionBB's compact list payload used to be before the detail
        // endpoint hydrated it. `build_performance_stats` now reads `fights`/`fight_stats`
        // instead, so those — not `event_battles` — are what must carry the corrected, hydrated
        // numbers below.
        insert_battle_with_players(&db, event_id, battle_id, false, &[("Alice", 0, 0)]).await;

        let snapshot = GuildBattleSnapshotEntity::find()
            .filter(GuildBattleSnapshotColumn::BattleId.eq(battle_id))
            .one(&db)
            .await
            .expect("snapshot query should succeed")
            .expect("snapshot should exist");
        let mut snapshot: backend_entities::battles::ActiveModel = snapshot.into();
        snapshot.total_players = Set(42);
        snapshot.guilds_json = Set(serde_json::to_string(&vec![
            BattleGuildSummary {
                id: "configured-guild-id".to_string(),
                name: "Weaklings".to_string(),
                alliance_name: None,
                alliance_id: None,
                players: 14,
                kills: 11,
                deaths: 7,
                kill_fame: 2_700_000,
                winner: true,
                average_item_power: 1_400.0,
                is_friendly: false,
                is_own: false,
            },
            BattleGuildSummary {
                id: "enemy-id".to_string(),
                name: "Black Order".to_string(),
                alliance_name: None,
                alliance_id: None,
                players: 18,
                kills: 7,
                deaths: 11,
                kill_fame: 1_500_000,
                winner: false,
                average_item_power: 1_390.0,
                is_friendly: false,
                is_own: false,
            },
        ])
        .expect("guild snapshot should serialize"));
        snapshot
            .update(&db)
            .await
            .expect("snapshot update should succeed");

        // The canonical Fight/`fight_stats` evidence disagrees with the zeroed, `is_win: false`
        // link summary above — this is the "hydrated overrides zeroed" scenario, now expressed
        // through the tables `build_performance_stats` actually reads.
        let fight_id = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(battle_id))
            .one(&db)
            .await
            .expect("fight segment query should succeed")
            .expect("insert_battle_with_players should have seeded a fight segment")
            .fight_id;
        let fight_row = fight::Entity::find_by_id(fight_id)
            .one(&db)
            .await
            .expect("fight query should succeed")
            .expect("fight should exist");
        let mut fight_active: fight::ActiveModel = fight_row.into();
        fight_active.outcome = Set("victory".to_string());
        fight_active
            .update(&db)
            .await
            .expect("fight outcome update should succeed");

        fight_stat::ActiveModel {
            fight_id: Set(fight_id),
            segment_count: Set(1),
            unique_friendly_players: Set(14),
            unique_enemy_players: Set(18),
            friendly_kills: Set(11),
            friendly_deaths: Set(7),
            friendly_kill_fame: Set(2_700_000),
            enemy_kills: Set(7),
            enemy_deaths: Set(11),
            enemy_kill_fame: Set(1_500_000),
            avg_friendly_item_power: Set(1_400.0),
            avg_enemy_item_power: Set(1_390.0),
            friendly_estimated_loss: Set(0),
            enemy_estimated_loss: Set(0),
            computed_at: Set(ts()),
            created_at: Set(ts()),
            updated_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the fight stat");

        battle_guild_stat::ActiveModel {
            battle_id: Set(battle_id),
            guild_id: Set("configured-guild-id".to_string()),
            guild_name: Set("Weaklings".to_string()),
            alliance_id: Set(None),
            alliance_name: Set(None),
            is_friendly: Set(true),
            players: Set(14),
            kills: Set(11),
            deaths: Set(7),
            kill_fame: Set(2_700_000),
            avg_item_power: Set(1_400.0),
            winner: Set(true),
            created_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the friendly battle guild stat");
        battle_guild_stat::ActiveModel {
            battle_id: Set(battle_id),
            guild_id: Set("enemy-id".to_string()),
            guild_name: Set("Black Order".to_string()),
            alliance_id: Set(None),
            alliance_name: Set(None),
            is_friendly: Set(false),
            players: Set(18),
            kills: Set(7),
            deaths: Set(11),
            kill_fame: Set(1_500_000),
            avg_item_power: Set(1_390.0),
            winner: Set(false),
            created_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the enemy battle guild stat");

        let context = BattleLinkingContext::new("configured-guild-id", &[], &[]);
        let detail = EventService::new()
            .get_event_detail_with_context(&db, event_id, &context)
            .await
            .expect("event detail should use the hydrated snapshot");

        assert_eq!(detail.stats.total_kills, 11);
        assert_eq!(detail.stats.total_deaths, 7);
        assert_eq!(detail.stats.total_kill_fame, 2_700_000);
        assert_eq!(detail.stats.average_guild_players, 14.0);
        assert_eq!(detail.stats.wins, 1);

        // The fight carries the same stored outcome and friendly-side rollup the headline uses.
        assert_eq!(detail.fights.len(), 1);
        let fight_view = &detail.fights[0];
        assert_eq!(
            fight_view.outcome.outcome,
            backend_battles::battles::outcome::BattleOutcome::Victory
        );
        assert_eq!(fight_view.segment_count, 1);
        assert_eq!(fight_view.total_players, Some(14));
        assert_eq!(fight_view.total_kills, Some(11));
        assert_eq!(fight_view.total_fame, Some(2_700_000));
        let aggregate = fight_view
            .stats
            .as_ref()
            .expect("the fight has a fight_stats row");
        assert_eq!(aggregate.total_deaths, 7);
        assert_eq!(aggregate.total_players, 14);
        assert!((aggregate.kill_death_ratio - 11.0 / 7.0).abs() < 1e-9);
    }

    #[test]
    fn linked_battle_snapshot_uses_the_guild_name_when_the_list_payload_has_no_guild_id() {
        let context =
            BattleLinkingContext::new("configured-guild-id", &[], &["Weaklings".to_string()]);
        let battle = AlbionBbBattleSummary {
            id: 425_654_502,
            start_time: "2026-09-01T20:02:00Z".to_string(),
            end_time: "2026-09-01T20:12:00Z".to_string(),
            total_players: 42,
            total_kills: 18,
            total_fame: 4_200_000,
            guilds: vec![
                AlbionBbGuild {
                    id: String::new(),
                    name: "Weaklings".to_string(),
                    players: 14,
                    kills: 11,
                    deaths: 7,
                    kill_fame: 2_700_000,
                    winner: true,
                    alliance_name: None,
                    alliance_id: None,
                    average_item_power: 1_400.0,
                },
                AlbionBbGuild {
                    id: "enemy-id".to_string(),
                    name: "Black Order".to_string(),
                    players: 18,
                    kills: 7,
                    deaths: 11,
                    kill_fame: 1_500_000,
                    winner: false,
                    alliance_name: None,
                    alliance_id: None,
                    average_item_power: 1_390.0,
                },
            ],
        };

        let snapshot = linked_battle_snapshot(&battle, &context);

        assert_eq!(snapshot.guild_players_count, 14);
    }

    #[tokio::test]
    async fn build_performance_counts_secondary_sign_ups_too() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let category = create_build_category(&db, "Crystal").await;
        let hammer = create_build(&db, "Pole Hammer", category).await;
        let axe = create_build(&db, "Great Axe", category).await;

        let alice = insert_linked_member(&db, "alice", "Alice").await;
        let event = insert_event(&db, "One fight", author).await;
        event_participation::ActiveModel {
            event_id: Set(event),
            user_id: Set(alice),
            primary_build_id: Set(Some(hammer)),
            secondary_build_id: Set(Some(axe)),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();

        let performance = EventService::new()
            .get_build_performance(&db, axe)
            .await
            .unwrap();

        assert_eq!(performance.signups_as_secondary, 1);
        assert_eq!(performance.signups_as_primary, 0);
    }

    /// Every open client refetches the roster after each seat change, so one roster read must
    /// cost the same number of statements whether the event has 5 or 40 participants.
    #[tokio::test]
    async fn roster_read_query_count_does_not_grow_with_participants() {
        let counted = seed_counted_db().await;
        let db = counted.connection();
        let creator = insert_user(&db, "perf-creator", "perf-creator@example.com").await;
        let build_category = create_build_category(&db, "perf-builds").await;
        let mut build_ids = Vec::new();
        for n in 0..4 {
            build_ids.push(create_build(&db, &format!("perf-build-{n}"), build_category).await);
        }
        let comp_category = create_comp_category(&db, "perf-comps").await;
        let comp_id = create_comp(
            &db,
            "perf-comp",
            comp_category,
            None,
            // 20 per build leaves room for 10 primary sign-ups plus 10 seats assigned on it.
            build_ids.iter().map(|build_id| (*build_id, 20)).collect(),
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Forty seat event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(creator),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert event")
        .id;
        let party_id = add_first_party(&db, event_id, comp_id).await;

        let service = EventService::new();
        let mut seated = 0;
        let mut statements_per_read = Vec::new();
        for target in [5usize, 40] {
            while seated < target {
                let name = format!("perf-member-{seated}");
                let user_id = insert_user(&db, &name, &format!("{name}@example.com")).await;
                service
                    .participate_with_roster_version(
                        &db,
                        event_id,
                        user_id,
                        ParticipateEventRequest {
                            primary_build_id: Some(build_ids[seated % 4]),
                            secondary_build_id: None,
                        },
                    )
                    .await
                    .expect("participation should succeed");
                // Seated on the build after their own, so the assigned-build name is resolved too.
                event_roster_assignment::ActiveModel {
                    event_id: Set(event_id),
                    user_id: Set(user_id),
                    seat_key: Set(seat_key(
                        party_id,
                        build_ids[(seated + 1) % 4],
                        (seated / 4 + 1) as i32,
                    )),
                    assigned_by: Set(creator),
                    assigned_at: Set(ts()),
                    updated_at: Set(ts()),
                }
                .insert(&db)
                .await
                .expect("failed to assign the seat");
                seated += 1;
            }

            let before = counted.statements();
            let roster = service
                .get_roster(&db, event_id)
                .await
                .expect("roster should load");
            statements_per_read.push(counted.statements() - before);

            let filled = roster
                .seats
                .iter()
                .filter(|seat| seat.participant.is_some())
                .count();
            assert_eq!(filled, target, "every assigned participant takes a seat");
            assert_eq!(roster.bench.len(), 0);
            let seated_view = roster
                .seats
                .iter()
                .find_map(|seat| seat.participant.as_ref())
                .expect("a seated participant");
            assert!(seated_view.username.starts_with("perf-member-"));
            assert!(seated_view.assigned_build_name.is_some());
        }

        assert!(statements_per_read[0] > 0, "the counter must see the reads");
        assert_eq!(
            statements_per_read[0], statements_per_read[1],
            "statements per roster read: {statements_per_read:?}"
        );
        // 12 before weapons; participants' weapons and the seat builds' weapon keys are one
        // statement each, whatever the roster size; the party list is one more.
        assert!(
            statements_per_read[1] <= 15,
            "a 40-participant roster read took {} statements",
            statements_per_read[1]
        );
    }

    /// The VOD poller lists every pending event on each tick; hydrating the list must not cost
    /// several statements per event.
    #[tokio::test]
    async fn pending_vod_posts_query_count_does_not_grow_with_events() {
        let counted = seed_counted_db().await;
        let db = counted.connection();
        let creator = insert_user(&db, "vod-creator", "vod-creator@example.com").await;
        let build_category = create_build_category(&db, "vod-builds").await;
        let build_id = create_build(&db, "vod-build", build_category).await;
        let comp_category = create_comp_category(&db, "vod-comps").await;
        let comp_id = create_comp(&db, "vod-comp", comp_category, None, vec![(build_id, 1)]).await;

        let service = EventService::new();
        let mut inserted = 0;
        let mut statements_per_poll = Vec::new();
        for target in [5usize, 40] {
            while inserted < target {
                event::ActiveModel {
                    title: Set(format!("VOD event {inserted}")),
                    event_kind: Set(event::KIND_ORGANIZED.to_string()),
                    comp_id: Set(Some(comp_id)),
                    created_by: Set(creator),
                    event_date_utc: Set(ts()),
                    vod_forum_post_enabled: Set(true),
                    vod_forum_post_status: Set("pending".to_string()),
                    ..Default::default()
                }
                .insert(&db)
                .await
                .expect("failed to insert event");
                inserted += 1;
            }

            let before = counted.statements();
            let views = service
                .pending_vod_forum_posts(&db)
                .await
                .expect("pending posts should load");
            statements_per_poll.push(counted.statements() - before);
            assert_eq!(views.len(), target);
        }

        assert!(statements_per_poll[0] > 0, "the counter must see the polls");
        assert_eq!(
            statements_per_poll[0], statements_per_poll[1],
            "statements per poll: {statements_per_poll:?}"
        );
        assert!(
            statements_per_poll[1] <= 8,
            "a 40-event poll took {} statements",
            statements_per_poll[1]
        );
    }

    /// Gives a build a weapon whose base identifier `combat::ip` can resolve, via the icon URL —
    /// the same fallback `openalbion::service::base_identifier_for_stored_item` uses for rows
    /// written before the catalog id was stable, which is the shape a hand-built test row has.
    async fn insert_weapon_item(db: &DatabaseConnection, build_id: i64, identifier: &str) {
        backend_entities::comps::build_item::ActiveModel {
            build_id: Set(build_id),
            loadout: Set("main".to_string()),
            slot: Set("weapon".to_string()),
            openalbion_item_type: Set("weapon".to_string()),
            openalbion_item_id: Set(0),
            openalbion_item_name: Set(identifier.to_string()),
            openalbion_item_icon: Set(Some(format!(
                "https://render.albiononline.com/v1/item/{identifier}.png?quality=1&size=64"
            ))),
            openalbion_item_tier: Set(Some("8".to_string())),
            openalbion_item_quality: Set(4),
            openalbion_item_enchantment: Set(0),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert weapon item");
    }

    #[tokio::test]
    async fn auto_fill_roster_defaults_to_greedy_signup_order() {
        let db = seed_db().await;
        let officer = insert_user(&db, "officer", "officer@example.com").await;
        let member = insert_user(&db, "member", "member@example.com").await;
        let category = create_build_category(&db, "auto-fill-builds").await;
        let build_id = create_build(&db, "auto-fill-build", category).await;
        insert_weapon_item(&db, build_id, "T8_2H_POLEHAMMER").await;
        let comp_category = create_comp_category(&db, "auto-fill-comps").await;
        let comp_id = create_comp(
            &db,
            "auto-fill-comp",
            comp_category,
            None,
            vec![(build_id, 1)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Auto-fill event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(officer),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert event")
        .id;
        let party_id = add_first_party(&db, event_id, comp_id).await;

        let service = EventService::new();
        service
            .participate_with_roster_version(
                &db,
                event_id,
                member,
                ParticipateEventRequest {
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("participation should succeed");

        let (_, changed) = service
            .auto_fill_roster(
                &db,
                event_id,
                RosterVersionRequest {
                    expected_roster_version: 1,
                    strategy: None,
                },
                officer,
            )
            .await
            .expect("greedy auto-fill should succeed");

        assert_eq!(changed, vec![seat_key(party_id, build_id, 1)]);
        let roster = service
            .get_roster(&db, event_id)
            .await
            .expect("roster should load");
        assert_eq!(
            roster
                .seats
                .iter()
                .find_map(|seat| seat.participant.as_ref())
                .map(|p| p.user_id),
            Some(member)
        );
    }

    #[tokio::test]
    async fn auto_fill_roster_with_best_fit_seats_the_member_who_plays_the_weapon() {
        let db = seed_db().await;
        let officer = insert_user(&db, "fit-officer", "fit-officer@example.com").await;
        let novice = insert_user(&db, "novice", "novice@example.com").await;
        let expert = insert_user(&db, "expert", "expert@example.com").await;
        let category = create_build_category(&db, "best-fit-builds").await;
        let build_id = create_build(&db, "best-fit-build", category).await;
        insert_weapon_item(&db, build_id, "T8_2H_POLEHAMMER").await;
        let comp_category = create_comp_category(&db, "best-fit-comps").await;
        let comp_id = create_comp(
            &db,
            "best-fit-comp",
            comp_category,
            None,
            vec![(build_id, 1)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Best-fit event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(officer),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert event")
        .id;
        let party_id = add_first_party(&db, event_id, comp_id).await;

        insert_member_weapon(&db, expert, HAMMER_KEY, Some("main"), false).await;

        let service = EventService::new();
        // The novice signs up first and would win the seat under greedy first-fit; neither has a
        // build preference recorded, so only the declared weapon tells them apart.
        for user_id in [novice, expert] {
            service
                .participate_with_roster_version(
                    &db,
                    event_id,
                    user_id,
                    ParticipateEventRequest {
                        primary_build_id: None,
                        secondary_build_id: None,
                    },
                )
                .await
                .expect("participation should succeed");
        }

        let (_, changed) = service
            .auto_fill_roster(
                &db,
                event_id,
                RosterVersionRequest {
                    expected_roster_version: 2,
                    strategy: Some(backend_combat::fit::FitStrategy::BestFit),
                },
                officer,
            )
            .await
            .expect("best-fit auto-fill should succeed");

        assert_eq!(changed, vec![seat_key(party_id, build_id, 1)]);
        let roster = service
            .get_roster(&db, event_id)
            .await
            .expect("roster should load");
        assert_eq!(
            roster
                .seats
                .iter()
                .find_map(|seat| seat.participant.as_ref())
                .map(|p| p.user_id),
            Some(expert),
            "the member who plays the weapon should take the seat, not whoever signed up first"
        );
    }

    const HAMMER_KEY: &str = "weapon:2H_POLEHAMMER";
    const SWORD_KEY: &str = "weapon:MAIN_SWORD";

    /// An event whose comp has a Polehammer build, a Broadsword build and a build with no weapon
    /// (a mount), `quantity` seats each.
    struct WeaponEvent {
        event_id: i64,
        party_id: i64,
        officer: i64,
        hammer: i64,
        sword: i64,
        mount: i64,
    }

    async fn weapon_event(db: &DatabaseConnection, quantity: i32) -> WeaponEvent {
        let officer = insert_user(db, "weapon-officer", "weapon-officer@example.com").await;
        let category = create_build_category(db, "weapon-builds").await;
        let hammer = create_build(db, "weapon-hammer", category).await;
        insert_weapon_item(db, hammer, "T8_2H_POLEHAMMER").await;
        let sword = create_build(db, "weapon-sword", category).await;
        insert_weapon_item(db, sword, "T8_MAIN_SWORD").await;
        let mount = create_build(db, "weapon-mount", category).await;
        let comp_category = create_comp_category(db, "weapon-comps").await;
        let comp_id = create_comp(
            db,
            "weapon-comp",
            comp_category,
            None,
            vec![(hammer, quantity), (sword, quantity), (mount, quantity)],
        )
        .await;
        let event_id = event::ActiveModel {
            title: Set("Weapon event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(officer),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert event")
        .id;
        let party_id = add_first_party(db, event_id, comp_id).await;
        WeaponEvent {
            event_id,
            party_id,
            officer,
            hammer,
            sword,
            mount,
        }
    }

    /// Stores one `user_weapons` row: a declared level, an officer lock, or both.
    async fn insert_member_weapon(
        db: &DatabaseConnection,
        user_id: i64,
        weapon_key: &str,
        proficiency: Option<&str>,
        locked: bool,
    ) {
        weapons::ActiveModel {
            user_id: Set(user_id),
            weapon_key: Set(weapon_key.to_string()),
            proficiency: Set(proficiency.map(str::to_string)),
            locked: Set(locked),
            locked_by_user_id: Set(None),
            updated_at: Set(ts()),
            updated_by_user_id: Set(None),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to insert user weapon");
    }

    fn join(primary: Option<i64>, secondary: Option<i64>) -> ParticipateEventRequest {
        ParticipateEventRequest {
            primary_build_id: primary,
            secondary_build_id: secondary,
        }
    }

    fn availability_of(options: &EventSignupOptionsView, build_id: i64) -> SignupAvailability {
        options
            .builds
            .iter()
            .find(|build| build.build_id == build_id)
            .map(|build| build.availability)
            .expect("the build is offered")
    }

    #[tokio::test]
    async fn signup_options_report_weapon_availability() {
        let db = seed_db().await;
        let w = weapon_event(&db, 2).await;
        let service = EventService::new();
        let undeclared = insert_user(&db, "no-weapons", "no-weapons@example.com").await;
        let declared = insert_user(&db, "has-weapons", "has-weapons@example.com").await;
        let lock_only = insert_user(&db, "lock-only", "lock-only@example.com").await;
        let both = insert_user(&db, "declared-and-locked", "both@example.com").await;
        insert_member_weapon(&db, declared, HAMMER_KEY, Some("main"), false).await;
        insert_member_weapon(&db, lock_only, SWORD_KEY, None, true).await;
        insert_member_weapon(&db, both, HAMMER_KEY, Some("basic"), true).await;

        // No declarations: everything is allowed, and the hint flag says why.
        let options = service
            .get_event_signup_options(&db, w.event_id, undeclared)
            .await
            .unwrap();
        assert!(!options.has_declared_weapons);
        for build in &options.builds {
            assert_eq!(build.availability, SignupAvailability::Allowed);
        }
        let hammer = options
            .builds
            .iter()
            .find(|b| b.build_id == w.hammer)
            .unwrap();
        assert_eq!(hammer.weapon_key.as_deref(), Some(HAMMER_KEY));
        assert_eq!(hammer.weapon_name.as_deref(), Some("Polehammer"));
        let mount = options
            .builds
            .iter()
            .find(|b| b.build_id == w.mount)
            .unwrap();
        assert_eq!(mount.weapon_key, None);
        assert_eq!(mount.weapon_name, None);

        // Declared the hammer: the sword is "not declared"; a build with no weapon stays open.
        let options = service
            .get_event_signup_options(&db, w.event_id, declared)
            .await
            .unwrap();
        assert!(options.has_declared_weapons);
        assert_eq!(
            availability_of(&options, w.hammer),
            SignupAvailability::Allowed
        );
        assert_eq!(
            availability_of(&options, w.sword),
            SignupAvailability::NotDeclared
        );
        assert_eq!(
            availability_of(&options, w.mount),
            SignupAvailability::Allowed
        );

        // A lock with no declarations: only the locked weapon is closed.
        let options = service
            .get_event_signup_options(&db, w.event_id, lock_only)
            .await
            .unwrap();
        assert!(!options.has_declared_weapons);
        assert_eq!(
            availability_of(&options, w.hammer),
            SignupAvailability::Allowed
        );
        assert_eq!(
            availability_of(&options, w.sword),
            SignupAvailability::Locked
        );

        // Declared and locked: locked wins.
        let options = service
            .get_event_signup_options(&db, w.event_id, both)
            .await
            .unwrap();
        assert!(options.has_declared_weapons);
        assert_eq!(
            availability_of(&options, w.hammer),
            SignupAvailability::Locked
        );
        assert_eq!(
            availability_of(&options, w.sword),
            SignupAvailability::NotDeclared
        );

        // An officer certified the sword the member never declared: it counts as theirs.
        let vouched = insert_user(&db, "vouched", "vouched@example.com").await;
        insert_member_weapon(&db, vouched, HAMMER_KEY, Some("main"), false).await;
        weapons::ActiveModel {
            user_id: Set(vouched),
            weapon_key: Set(SWORD_KEY.to_string()),
            proficiency: Set(None),
            locked: Set(false),
            certified: Set(true),
            updated_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert certified weapon");
        let options = service
            .get_event_signup_options(&db, w.event_id, vouched)
            .await
            .unwrap();
        assert_eq!(
            availability_of(&options, w.sword),
            SignupAvailability::Allowed
        );
    }

    #[tokio::test]
    async fn self_signup_is_limited_to_declared_unlocked_weapons() {
        let db = seed_db().await;
        let w = weapon_event(&db, 2).await;
        let service = EventService::new();
        let declared = insert_user(&db, "has-weapons", "has-weapons@example.com").await;
        insert_member_weapon(&db, declared, HAMMER_KEY, Some("main"), false).await;

        let not_declared = service
            .participate_with_roster_version(&db, w.event_id, declared, join(Some(w.sword), None))
            .await;
        assert!(
            matches!(&not_declared, Err(AppError::Validation(message)) if message.contains("Broadsword")),
            "got {not_declared:?}"
        );
        let secondary = service
            .participate_with_roster_version(
                &db,
                w.event_id,
                declared,
                join(Some(w.hammer), Some(w.sword)),
            )
            .await;
        assert!(
            matches!(secondary, Err(AppError::Validation(_))),
            "the secondary build is gated too"
        );
        assert!(
            service
                .get_roster(&db, w.event_id)
                .await
                .unwrap()
                .bench
                .is_empty(),
            "a refused signup leaves nothing behind"
        );

        service
            .participate_with_roster_version(&db, w.event_id, declared, join(Some(w.hammer), None))
            .await
            .expect("a declared weapon is allowed");
        service
            .participate_with_roster_version(&db, w.event_id, declared, join(Some(w.mount), None))
            .await
            .expect("a build with no weapon is never gated");
        service
            .participate_with_roster_version(&db, w.event_id, declared, join(None, None))
            .await
            .expect("Fill is always allowed");

        // Zero declarations: any build is allowed.
        let newcomer = insert_user(&db, "newcomer", "newcomer@example.com").await;
        service
            .participate_with_roster_version(&db, w.event_id, newcomer, join(Some(w.sword), None))
            .await
            .expect("a member who has not declared anything may pick any build");

        // A lock closes its weapon even for a member with no declarations, and Fill stays open.
        let locked = insert_user(&db, "locked", "locked@example.com").await;
        insert_member_weapon(&db, locked, SWORD_KEY, None, true).await;
        let refused = service
            .participate_with_roster_version(&db, w.event_id, locked, join(Some(w.sword), None))
            .await;
        assert!(
            matches!(&refused, Err(AppError::Validation(message)) if message.contains("locked")),
            "got {refused:?}"
        );
        service
            .participate_with_roster_version(&db, w.event_id, locked, join(Some(w.hammer), None))
            .await
            .expect("other weapons stay open");
        service
            .participate_with_roster_version(&db, w.event_id, locked, join(None, None))
            .await
            .expect("Fill is allowed even with a lock");

        // Declared and locked at once: locked wins.
        let both = insert_user(&db, "both", "both@example.com").await;
        insert_member_weapon(&db, both, HAMMER_KEY, Some("main"), true).await;
        let refused = service
            .participate_with_roster_version(&db, w.event_id, both, join(Some(w.hammer), None))
            .await;
        assert!(
            matches!(&refused, Err(AppError::Validation(message)) if message.contains("locked")),
            "got {refused:?}"
        );
    }

    #[tokio::test]
    async fn officer_placement_is_not_gated_by_weapons() {
        let db = seed_db().await;
        let w = weapon_event(&db, 2).await;
        let service = EventService::new();
        let declared = insert_user(&db, "has-weapons", "has-weapons@example.com").await;
        let locked = insert_user(&db, "locked", "locked@example.com").await;
        insert_member_weapon(&db, declared, SWORD_KEY, Some("main"), false).await;
        insert_member_weapon(&db, locked, HAMMER_KEY, None, true).await;

        service
            .add_member_with_roster_version(
                &db,
                w.event_id,
                AddEventMemberRequest {
                    user_id: declared,
                    primary_build_id: Some(w.hammer),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("an officer can add a member on a weapon they did not declare");
        service
            .set_participant_with_roster_version(
                &db,
                w.event_id,
                locked,
                crate::events::models::SetParticipantRequest {
                    primary_build_id: Some(w.hammer),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("an officer can set a participant on a weapon locked for them");

        let version = service
            .get_roster(&db, w.event_id)
            .await
            .unwrap()
            .roster_version;
        service
            .assign_roster_seat(
                &db,
                w.event_id,
                &seat_key(w.party_id, w.hammer, 1),
                AssignRosterSeatRequest {
                    user_id: locked,
                    expected_roster_version: version,
                },
                w.officer,
            )
            .await
            .expect("seat assignment is not gated either");

        // The board warns instead: it carries the occupant's weapons and the seat's weapon.
        let roster = service.get_roster(&db, w.event_id).await.unwrap();
        let seat = roster
            .seats
            .iter()
            .find(|seat| seat.key == seat_key(w.party_id, w.hammer, 1))
            .unwrap();
        assert_eq!(seat.weapon_key.as_deref(), Some(HAMMER_KEY));
        let occupant = seat
            .participant
            .as_ref()
            .expect("the locked member sits there");
        assert_eq!(occupant.user_id, locked);
        assert_eq!(occupant.weapons.len(), 1);
        assert_eq!(occupant.weapons[0].weapon_key, HAMMER_KEY);
        assert!(occupant.weapons[0].locked);
        assert_eq!(occupant.weapons[0].proficiency, None);
        let bench_member = roster
            .bench
            .iter()
            .find(|participant| participant.user_id == declared)
            .expect("the other member waits on the bench");
        assert_eq!(bench_member.weapons[0].weapon_key, SWORD_KEY);
        assert_eq!(
            bench_member.weapons[0].proficiency,
            Some(backend_identity::users::weapons::WeaponProficiency::Main)
        );
        let mount_seat = roster
            .seats
            .iter()
            .find(|seat| seat.build_id == w.mount)
            .unwrap();
        assert_eq!(mount_seat.weapon_key, None);
    }

    #[tokio::test]
    async fn auto_fill_never_seats_a_member_on_a_weapon_locked_for_them() {
        for strategy in [
            backend_combat::fit::FitStrategy::Greedy,
            backend_combat::fit::FitStrategy::BestFit,
        ] {
            let db = seed_db().await;
            let w = weapon_event(&db, 1).await;
            let service = EventService::new();
            let locked = insert_user(&db, "locked", "locked@example.com").await;
            let other = insert_user(&db, "other", "other@example.com").await;
            insert_member_weapon(&db, locked, HAMMER_KEY, None, true).await;
            // The locked member signed up first, and still must not take the Polehammer seat.
            service
                .set_participant_with_roster_version(
                    &db,
                    w.event_id,
                    locked,
                    crate::events::models::SetParticipantRequest {
                        primary_build_id: Some(w.hammer),
                        secondary_build_id: None,
                    },
                )
                .await
                .unwrap();
            service
                .participate_with_roster_version(&db, w.event_id, other, join(Some(w.hammer), None))
                .await
                .expect_err("the single Polehammer slot is taken by the locked member");
            // Free the slot by switching the locked member to Fill, then let the other member in.
            service
                .set_participant_with_roster_version(
                    &db,
                    w.event_id,
                    locked,
                    crate::events::models::SetParticipantRequest {
                        primary_build_id: None,
                        secondary_build_id: Some(w.hammer),
                    },
                )
                .await
                .unwrap();
            service
                .participate_with_roster_version(&db, w.event_id, other, join(Some(w.hammer), None))
                .await
                .unwrap();

            let version = service
                .get_roster(&db, w.event_id)
                .await
                .unwrap()
                .roster_version;
            let (_, changed) = service
                .auto_fill_roster(
                    &db,
                    w.event_id,
                    RosterVersionRequest {
                        expected_roster_version: version,
                        strategy: Some(strategy),
                    },
                    w.officer,
                )
                .await
                .unwrap();

            let roster = service.get_roster(&db, w.event_id).await.unwrap();
            let hammer_seat = roster
                .seats
                .iter()
                .find(|seat| seat.key == seat_key(w.party_id, w.hammer, 1))
                .unwrap();
            assert_eq!(
                hammer_seat.participant.as_ref().map(|p| p.user_id),
                Some(other),
                "{strategy:?}: the member without the lock takes the seat (changed: {changed:?})"
            );
            assert!(
                roster
                    .seats
                    .iter()
                    .filter_map(|seat| seat.participant.as_ref().map(|p| (seat, p)))
                    .all(|(seat, p)| !(p.user_id == locked
                        && seat.weapon_key.as_deref() == Some(HAMMER_KEY))),
                "{strategy:?}: the locked member never sits on a Polehammer seat"
            );
        }
    }

    #[tokio::test]
    async fn best_fit_prefers_the_member_who_declared_the_seats_weapon() {
        let db = seed_db().await;
        let w = weapon_event(&db, 1).await;
        let service = EventService::new();
        // All sign up as Fill. The undeclared member signs up first, so only the declaration
        // can put the other one on the Polehammer.
        let undeclared = insert_user(&db, "undeclared", "undeclared@example.com").await;
        let main = insert_user(&db, "main", "main@example.com").await;
        let basic = insert_user(&db, "basic", "basic@example.com").await;
        insert_member_weapon(&db, main, HAMMER_KEY, Some("main"), false).await;
        insert_member_weapon(&db, basic, HAMMER_KEY, Some("basic"), false).await;
        for user_id in [undeclared, basic, main] {
            service
                .participate_with_roster_version(&db, w.event_id, user_id, join(None, None))
                .await
                .unwrap();
        }

        let suggestions = service
            .get_roster_suggestions(&db, w.event_id)
            .await
            .unwrap();
        let hammer_placement = suggestions
            .placements
            .iter()
            .find(|placement| placement.seat_key == seat_key(w.party_id, w.hammer, 1))
            .expect("the Polehammer seat is filled");
        assert_eq!(
            hammer_placement.user_id, main,
            "main beats basic beats undeclared"
        );

        let version = service
            .get_roster(&db, w.event_id)
            .await
            .unwrap()
            .roster_version;
        service
            .auto_fill_roster(
                &db,
                w.event_id,
                RosterVersionRequest {
                    expected_roster_version: version,
                    strategy: Some(backend_combat::fit::FitStrategy::BestFit),
                },
                w.officer,
            )
            .await
            .unwrap();
        let roster = service.get_roster(&db, w.event_id).await.unwrap();
        let seated = roster
            .seats
            .iter()
            .find(|seat| seat.key == seat_key(w.party_id, w.hammer, 1))
            .and_then(|seat| seat.participant.as_ref())
            .map(|participant| participant.user_id);
        assert_eq!(seated, Some(main));
    }

    #[tokio::test]
    async fn cancelling_participation_removes_assignment_before_rejoin() {
        let db = seed_db().await;
        let user_id = insert_user(&db, "roster-user", "roster-user@example.com").await;
        let build_category = create_build_category(&db, "roster-builds").await;
        let build_id = create_build(&db, "roster-build", build_category).await;
        let comp_category = create_comp_category(&db, "roster-comps").await;
        let comp_id =
            create_comp(&db, "roster-comp", comp_category, None, vec![(build_id, 1)]).await;
        let event_id = event::ActiveModel {
            title: Set("Roster event".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(user_id),
            event_date_utc: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert event")
        .id;
        let party_id = add_first_party(&db, event_id, comp_id).await;
        let service = EventService::new();
        let (_, joined_version) = service
            .participate_with_roster_version(
                &db,
                event_id,
                user_id,
                ParticipateEventRequest {
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("joining should invalidate the roster");
        assert_eq!(joined_version, 1);
        service
            .assign_roster_seat(
                &db,
                event_id,
                &seat_key(party_id, build_id, 1),
                AssignRosterSeatRequest {
                    user_id,
                    expected_roster_version: joined_version,
                },
                user_id,
            )
            .await
            .expect("assignment should succeed");
        let assigned_detail = service
            .get_event_detail(&db, event_id)
            .await
            .expect("event detail should load after assignment");
        assert_eq!(assigned_detail.event.roster_version, 2);
        assert_eq!(
            assigned_detail.participants[0].assigned_build_id,
            Some(build_id)
        );
        assert_eq!(
            assigned_detail.participants[0]
                .assigned_build_name
                .as_deref(),
            Some("roster-build")
        );
        let (_, roster_version, cleared_seat) = service
            .cancel_participation(&db, event_id, user_id)
            .await
            .expect("cancellation should succeed");
        assert_eq!(roster_version, 3);
        assert_eq!(cleared_seat, Some(seat_key(party_id, build_id, 1)));
        assert!(
            event_roster_assignment::Entity::find()
                .filter(event_roster_assignment::Column::EventId.eq(event_id))
                .filter(event_roster_assignment::Column::UserId.eq(user_id))
                .one(&db)
                .await
                .expect("assignment lookup should succeed")
                .is_none()
        );

        let (_, rejoined_version) = service
            .participate_with_roster_version(
                &db,
                event_id,
                user_id,
                ParticipateEventRequest {
                    primary_build_id: Some(build_id),
                    secondary_build_id: None,
                },
            )
            .await
            .expect("rejoining should invalidate the roster");
        assert_eq!(rejoined_version, 4);
        let roster = service
            .get_roster(&db, event_id)
            .await
            .expect("roster should load after rejoin");
        assert!(roster.seats.iter().all(|seat| seat.participant.is_none()));
        assert_eq!(roster.bench.len(), 1);
    }

    async fn insert_user(db: &DatabaseConnection, username: &str, email: &str) -> i64 {
        let user = UserActiveModel {
            username: Set(username.to_string()),
            email: Set(email.to_string()),
            role: Set("User".to_string()),
            ..Default::default()
        };
        user.insert(db).await.expect("Failed to insert user").id
    }

    async fn create_build_category(db: &DatabaseConnection, name: &str) -> i64 {
        let cat = BuildCategoryActiveModel {
            name: Set(name.to_string()),
            slug: Set(name.to_lowercase()),
            ..Default::default()
        };
        cat.insert(db)
            .await
            .expect("Failed to insert build category")
            .id
    }

    async fn create_build(db: &DatabaseConnection, name: &str, category_id: i64) -> i64 {
        let build = BuildActiveModel {
            name: Set(name.to_string()),
            role: Set("dps".to_string()),
            category_id: Set(category_id),
            created_by: Set(1),
            ..Default::default()
        };
        build.insert(db).await.expect("Failed to insert build").id
    }

    async fn create_comp_category(db: &DatabaseConnection, name: &str) -> i64 {
        let cat = CompCategoryActiveModel {
            name: Set(name.to_string()),
            slug: Set(name.to_lowercase()),
            ..Default::default()
        };
        cat.insert(db)
            .await
            .expect("Failed to insert comp category")
            .id
    }

    async fn create_comp(
        db: &DatabaseConnection,
        name: &str,
        category_id: i64,
        parent_id: Option<i64>,
        builds: Vec<(i64, i32)>,
    ) -> i64 {
        let comp = CompActiveModel {
            name: Set(name.to_string()),
            category_id: Set(category_id),
            parent_id: Set(parent_id),
            created_by: Set(1),
            ..Default::default()
        };
        let comp_id = comp.insert(db).await.expect("Failed to insert comp").id;

        for (build_id, qty) in builds {
            let cb = CompBuildActiveModel {
                comp_id: Set(comp_id),
                build_id: Set(build_id),
                quantity: Set(qty),
                ..Default::default()
            };
            cb.insert(db).await.expect("Failed to insert comp build");
        }

        comp_id
    }

    #[tokio::test]
    async fn failed_event_role_insert_rolls_back_event_and_vod_request() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        db.execute_unprepared(
            "CREATE TRIGGER reject_event_role BEFORE INSERT ON event_discord_roles \
             BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
        )
        .await
        .unwrap();

        let service = EventService::new();
        let result = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Failed flash".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: Some("flash".to_string()),
                    audience: None,
                    min_sets: None,
                    comp_id: None,
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec!["111111111111111111".to_string()],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await;

        assert!(result.is_err());
        assert_eq!(event::Entity::find().count(&db).await.unwrap(), 0);
        assert!(
            service
                .pending_vod_forum_posts(&db)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn test_create_event_success() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;

        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "ZvZ Castle Fight".to_string(),
                    description: Some("Fight for control".to_string()),
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: Some(10),
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![
                        "111111111111111111".to_string(),
                        "222222222222222222".to_string(),
                        "333333333333333333".to_string(),
                    ],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        assert_eq!(event.title, "ZvZ Castle Fight");
        assert_eq!(event.comp_id, Some(comp_id));
        assert_eq!(event.player_cap, Some(10));
        assert_eq!(event.mass_time_utc, "2026-07-20T19:30:00+00:00");
        assert_eq!(event.start_time_utc, "2026-07-20T20:00:00+00:00");
        assert_eq!(
            event.discord_role_ids,
            vec![
                "111111111111111111".to_string(),
                "222222222222222222".to_string(),
                "333333333333333333".to_string(),
            ]
        );
        assert!(!event.ping_alliance);
        assert!(event.vod_forum_post_enabled);
        assert_eq!(event.vod_forum_post_status, "pending");
        assert_eq!(event.alliance_discord_message_id, None);
        assert_eq!(event.alliance_discord_channel_id, None);
        assert!(event.alliance_discord_role_ids.is_empty());
        let persisted = event::Entity::find_by_id(event.id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(persisted.source_tenant_id, None);
        assert_eq!(persisted.source_event_id, None);

        let pending = service.pending_vod_forum_posts(&db).await.unwrap();
        assert_eq!(pending.len(), 1);
        event::ActiveModel {
            id: Set(event.id),
            status: Set("cancelled".to_string()),
            ..Default::default()
        }
        .update(&db)
        .await
        .unwrap();
        assert!(
            service
                .pending_vod_forum_posts(&db)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(!service.claim_vod_forum_post(&db, event.id).await.unwrap());

        event::ActiveModel {
            id: Set(event.id),
            status: Set("scheduled".to_string()),
            event_kind: Set("flash".to_string()),
            comp_id: Set(None),
            created_at: Set(Utc::now().fixed_offset()),
            ..Default::default()
        }
        .update(&db)
        .await
        .unwrap();
        assert!(
            service
                .pending_vod_forum_posts(&db)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(!service.claim_vod_forum_post(&db, event.id).await.unwrap());

        event::ActiveModel {
            id: Set(event.id),
            created_at: Set(Utc::now().fixed_offset() - ChronoDuration::seconds(31)),
            ..Default::default()
        }
        .update(&db)
        .await
        .unwrap();
        assert_eq!(service.pending_vod_forum_posts(&db).await.unwrap().len(), 1);
        event::ActiveModel {
            id: Set(event.id),
            event_kind: Set("organized".to_string()),
            comp_id: Set(Some(comp_id)),
            ..Default::default()
        }
        .update(&db)
        .await
        .unwrap();
        assert!(service.claim_vod_forum_post(&db, event.id).await.unwrap());
        assert!(!service.claim_vod_forum_post(&db, event.id).await.unwrap());
        assert!(
            service
                .pending_vod_forum_posts(&db)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(service.retry_vod_forum_post(&db, event.id).await.unwrap());
        assert!(!service.retry_vod_forum_post(&db, event.id).await.unwrap());
        assert!(service.claim_vod_forum_post(&db, event.id).await.unwrap());
        assert!(
            service
                .record_vod_forum_post_created(&db, event.id, "123456789012345678".to_string())
                .await
                .unwrap()
        );
        assert!(
            !service
                .record_vod_forum_post_created(&db, event.id, "987654321098765432".to_string())
                .await
                .unwrap()
        );
        let recorded = event::Entity::find_by_id(event.id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(recorded.vod_forum_post_status, "created");
        assert!(!service.retry_vod_forum_post(&db, event.id).await.unwrap());
        assert_eq!(
            recorded.vod_forum_thread_id.as_deref(),
            Some("123456789012345678")
        );
        assert!(
            service
                .archived_vod_forum_posts(&db)
                .await
                .unwrap()
                .is_empty()
        );
        service.archive_event(&db, event.id).await.unwrap();
        assert_eq!(
            service.archived_vod_forum_posts(&db).await.unwrap().len(),
            1
        );
        assert!(
            !service
                .record_vod_forum_post_deleted(&db, event.id, "wrong-thread")
                .await
                .unwrap()
        );
        assert!(
            service
                .record_vod_forum_post_deleted(&db, event.id, "123456789012345678")
                .await
                .unwrap()
        );
        assert!(
            service
                .archived_vod_forum_posts(&db)
                .await
                .unwrap()
                .is_empty()
        );
        service.unarchive_event(&db, event.id).await.unwrap();
        event::ActiveModel {
            id: Set(event.id),
            vod_forum_post_enabled: Set(false),
            vod_forum_post_status: Set("pending".to_string()),
            ..Default::default()
        }
        .update(&db)
        .await
        .unwrap();
        assert!(
            service
                .pending_vod_forum_posts(&db)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(!service.claim_vod_forum_post(&db, event.id).await.unwrap());
        assert_eq!(event.origin_guild_id, None);
    }

    #[tokio::test]
    async fn create_event_persists_ping_alliance() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;

        let event = EventService::new()
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Alliance ping".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: true,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        assert!(event.ping_alliance);
        assert_eq!(event.alliance_discord_channel_id, None);
        assert_eq!(event.origin_guild_id, None);

        let updated = EventService::new()
            .update_event(
                &db,
                event.id,
                UpdateEventRequest {
                    ping_alliance: Some(false),
                    alliance_discord_message_id: Some("123456789012345678".to_string()),
                    title: None,
                    description: None,
                    call_to_arms: None,
                    regear: None,
                    min_sets: None,
                    caller_user_id: None,
                    comp_id: None,
                    event_date_utc: None,
                    mass_time_utc: None,
                    start_time_utc: None,
                },
            )
            .await
            .unwrap();
        assert!(!updated.ping_alliance);
        assert_eq!(
            updated.alliance_discord_message_id.as_deref(),
            Some("123456789012345678")
        );
    }

    #[test]
    fn alliance_ping_targets_fill_only_when_flag_is_on() {
        let targets = AlliancePingTargets {
            origin_guild_id: "guild-1".to_string(),
            channel_id: Some("channel-ally".to_string()),
            role_ids: vec!["role-ally".to_string()],
        };
        let mut off = event_view_from_parts(
            event::Model {
                id: 1,
                title: "Off".to_string(),
                description: None,
                call_to_arms: false,
                regear: false,
                event_kind: "organized".to_string(),
                audience: "guild".to_string(),
                min_sets: None,
                comp_id: Some(1),
                player_cap: None,
                created_by: 1,
                event_date_utc: ts(),
                mass_time_utc: None,
                start_time_utc: None,
                created_at: ts(),
                updated_at: ts(),
                status: "scheduled".to_string(),
                started_at: None,
                stopped_at: None,
                auto_stop_deadline: None,
                link_status: "pending".to_string(),
                link_attempts: 0,
                link_last_error: None,
                link_battles_completed_at: None,
                attendance_xp_status: None,
                caller_user_id: None,
                discord_voice_channel_id: None,
                roster_version: 0,
                archived_at: None,
                ping_alliance: false,
                alliance_discord_message_id: None,
                vod_forum_post_enabled: false,
                discord_delivery: "message".to_string(),
                vod_forum_post_status: "not_requested".to_string(),
                vod_forum_thread_id: None,
                source_tenant_id: None,
                source_event_id: None,
                mass_notified_at: None,
                reminder_notified_at: None,
            },
            Some("comp".to_string()),
            "admin".to_string(),
            vec![],
        );
        apply_alliance_ping_targets(&mut off, &targets);
        assert_eq!(off.alliance_discord_channel_id, None);
        assert!(off.alliance_discord_role_ids.is_empty());
        assert_eq!(off.origin_guild_id, None);

        let mut on = off.clone();
        on.ping_alliance = true;
        apply_alliance_ping_targets(&mut on, &targets);
        assert_eq!(on.origin_guild_id.as_deref(), Some("guild-1"));
        assert_eq!(
            on.alliance_discord_channel_id.as_deref(),
            Some("channel-ally")
        );
        assert_eq!(on.alliance_discord_role_ids, vec!["role-ally".to_string()]);
    }

    #[test]
    fn event_times_require_mass_not_after_start() {
        let mass = parse_event_timestamp("2026-07-20T20:01:00Z", "mass_time_utc").unwrap();
        let start = parse_event_timestamp("2026-07-20T20:00:00Z", "start_time_utc").unwrap();
        let error = validate_event_times(mass, start).unwrap_err();
        assert!(error.to_string().contains("mass_time_utc"));
    }

    #[test]
    fn event_times_accept_equal_mass_and_start() {
        let timestamp = parse_event_timestamp("2026-07-20T20:00:00Z", "start_time_utc").unwrap();
        validate_event_times(timestamp, timestamp).unwrap();
    }

    #[tokio::test]
    async fn cancel_event_is_idempotent_and_rejects_completed_events() {
        let db = seed_db().await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let service = EventService::new();
        let event_id = insert_event(&db, "Cancelable", creator).await;

        let cancelled = service.cancel_event(&db, event_id).await.unwrap();
        assert_eq!(cancelled.status, "cancelled");
        let repeated = service.cancel_event(&db, event_id).await.unwrap();
        assert_eq!(repeated.status, "cancelled");

        let completed_id = insert_event(&db, "Completed", creator).await;
        service.start_event(&db, completed_id).await.unwrap();
        service.stop_event(&db, completed_id, false).await.unwrap();
        assert!(service.cancel_event(&db, completed_id).await.is_err());
    }

    #[tokio::test]
    async fn uncancel_event_restores_scheduled_and_rejects_other_statuses() {
        let db = seed_db().await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let service = EventService::new();
        let event_id = insert_event(&db, "Mistaken cancel", creator).await;

        service.cancel_event(&db, event_id).await.unwrap();
        let restored = service.uncancel_event(&db, event_id).await.unwrap();
        assert_eq!(restored.status, "scheduled");
        assert_eq!(restored.started_at, None);
        assert_eq!(restored.stopped_at, None);
        assert_eq!(restored.link_status, "pending");

        let started = service.start_event(&db, event_id).await.unwrap();
        assert_eq!(started.status, "live");

        assert!(service.uncancel_event(&db, event_id).await.is_err());
        service.stop_event(&db, event_id, false).await.unwrap();
        assert!(service.uncancel_event(&db, event_id).await.is_err());
    }

    #[tokio::test]
    async fn uncancel_event_clears_a_live_session_that_was_cancelled() {
        let db = seed_db().await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let service = EventService::new();
        let event_id = insert_event(&db, "Live then cancelled", creator).await;

        service.start_event(&db, event_id).await.unwrap();
        service.cancel_event(&db, event_id).await.unwrap();
        let restored = service.uncancel_event(&db, event_id).await.unwrap();
        assert_eq!(restored.status, "scheduled");
        assert_eq!(restored.started_at, None);
        assert_eq!(restored.stopped_at, None);
        assert_eq!(restored.link_status, "pending");
        assert_eq!(
            service.start_event(&db, event_id).await.unwrap().status,
            "live"
        );
    }

    #[test]
    fn expansion_threshold_uses_the_requested_seven_of_ten_boundary() {
        assert_eq!(expansion_threshold(1), 1);
        assert_eq!(expansion_threshold(10), 7);
        assert_eq!(expansion_threshold(15), 11);
        assert_eq!(expansion_threshold(20), 15);
    }

    #[test]
    fn player_cap_advances_to_the_next_expansion_without_becoming_a_hard_limit() {
        assert_eq!(comp_resolution_target(9, Some(10)), 9);
        assert_eq!(comp_resolution_target(10, Some(10)), 11);
        assert_eq!(comp_resolution_target(15, Some(10)), 16);
        assert_eq!(comp_resolution_target(10, None), 10);
    }

    #[test]
    fn normalize_discord_role_ids_deduplicates_and_rejects_invalid_ids() {
        assert_eq!(
            normalize_discord_role_ids(vec![
                " 111111111111111111 ".to_string(),
                "111111111111111111".to_string(),
                "222222222222222222".to_string(),
            ])
            .unwrap(),
            vec![
                "111111111111111111".to_string(),
                "222222222222222222".to_string(),
            ]
        );
        assert!(normalize_discord_role_ids(vec!["not-a-role".to_string()]).is_err());
        assert!(normalize_discord_role_ids(vec!["123".to_string()]).is_err());
    }

    #[tokio::test]
    async fn prepare_reminder_only_accepts_scheduled_events() {
        let db = seed_db().await;
        let admin = insert_user(&db, "reminder-admin", "reminder-admin@example.com").await;
        let cat = create_comp_category(&db, "Reminder ZvZ").await;
        let comp_id = create_comp(&db, "Reminder Comp", cat, None, vec![]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Reminder Event".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-09-01T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec!["111111111111111111".to_string()],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        let reminder = service.prepare_event_reminder(&db, event.id).await.unwrap();
        assert_eq!(reminder.id, event.id);
        assert_eq!(reminder.discord_role_ids, event.discord_role_ids);

        service.start_event(&db, event.id).await.unwrap();
        let error = service
            .prepare_event_reminder(&db, event.id)
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::Conflict(_)));
    }

    #[tokio::test]
    async fn bind_event_voice_channel_allows_mass_while_scheduled_and_never_overwrites() {
        let db = seed_db().await;
        let admin = insert_user(&db, "voice-admin", "voice-admin@example.com").await;
        let cat = create_comp_category(&db, "Voice ZvZ").await;
        let comp_id = create_comp(&db, "Voice Comp", cat, None, vec![]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Voice Event".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-09-01T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        let bound = service
            .bind_event_voice_channel(&db, event.id, "111111111111111111")
            .await
            .unwrap();
        assert_eq!(bound.status, "scheduled");
        assert_eq!(
            bound.discord_voice_channel_id.as_deref(),
            Some("111111111111111111")
        );
        assert_eq!(
            service
                .bind_event_voice_channel(&db, event.id, "111111111111111111")
                .await
                .unwrap()
                .discord_voice_channel_id
                .as_deref(),
            Some("111111111111111111")
        );
        assert!(matches!(
            service
                .bind_event_voice_channel(&db, event.id, "222222222222222222")
                .await,
            Err(AppError::Conflict(_))
        ));

        let started = service.start_event(&db, event.id).await.unwrap();
        assert_eq!(
            started.discord_voice_channel_id.as_deref(),
            Some("111111111111111111")
        );

        service.stop_event(&db, event.id, false).await.unwrap();
        assert!(matches!(
            service
                .bind_event_voice_channel(&db, event.id, "333333333333333333")
                .await,
            Err(AppError::Conflict(_))
        ));
        assert_eq!(
            service
                .clear_event_voice_channel(&db, event.id)
                .await
                .unwrap()
                .discord_voice_channel_id,
            None
        );
        assert_eq!(
            service
                .clear_event_voice_channel(&db, event.id)
                .await
                .unwrap()
                .discord_voice_channel_id,
            None
        );
    }

    #[tokio::test]
    async fn clear_event_voice_channel_allows_cancelled_mass_cleanup() {
        let db = seed_db().await;
        let admin = insert_user(&db, "voice-cancel", "voice-cancel@example.com").await;
        let cat = create_comp_category(&db, "Cancel ZvZ").await;
        let comp_id = create_comp(&db, "Cancel Comp", cat, None, vec![]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Cancel Voice Event".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-09-01T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        service
            .bind_event_voice_channel(&db, event.id, "111111111111111111")
            .await
            .unwrap();
        service.cancel_event(&db, event.id).await.unwrap();
        assert_eq!(
            service
                .clear_event_voice_channel(&db, event.id)
                .await
                .unwrap()
                .discord_voice_channel_id,
            None
        );
    }

    #[tokio::test]
    async fn create_event_with_split_requires_island_tab() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;
        let err = EventService::new()
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "ZvZ Castle Fight".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: true,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn create_event_rejects_an_unresolved_origin_guild_locator() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;
        let island = backend_splits::service::SplitService::new()
            .create_island(
                &db,
                backend_splits::models::CreateIslandRequest {
                    name: "HQ".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let err = EventService::new()
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "ZvZ Castle Fight".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: true,
                    island_tab_id: Some(island.tabs[0].id),
                    origin_guild_id: Some("member-guild".to_string()),
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)), "got {err:?}");
    }

    #[tokio::test]
    async fn linked_split_stores_island_tab_id() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;
        let island = backend_splits::service::SplitService::new()
            .create_island(
                &db,
                backend_splits::models::CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let tab_id = island.tabs[0].id;
        let event = EventService::new()
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "ZvZ Castle Fight".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: true,
                    island_tab_id: Some(tab_id),
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        let splits = backend_splits::service::SplitService::new()
            .list_splits(
                &db,
                &backend_core::pagination::PaginationParams {
                    page: None,
                    limit: Some(10),
                },
                &backend_splits::models::SplitFilters {
                    status: None,
                    event_id: Some(event.id),
                    island_id: None,
                    search: None,
                    date_from: None,
                    date_to: None,
                    archived: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(splits.items.len(), 1);
        assert_eq!(splits.items[0].island_tab_id, Some(tab_id));
    }

    #[tokio::test]
    async fn linked_split_reserves_its_tab_and_an_occupied_tab_is_refused() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;
        let island = backend_splits::service::SplitService::new()
            .create_island(
                &db,
                backend_splits::models::CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let tab_id = island.tabs[0].id;
        let request = |title: &str| CreateEventRequest {
            title: title.to_string(),
            description: None,
            call_to_arms: false,
            regear: false,
            event_kind: None,
            audience: None,
            min_sets: None,
            comp_id: Some(comp_id),
            player_cap: None,
            event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
            mass_time_utc: None,
            start_time_utc: None,
            discord_role_ids: vec![],
            create_split: true,
            island_tab_id: Some(tab_id),
            origin_guild_id: None,
            ping_alliance: false,
            vod_forum_post_enabled: false,
            discord_delivery: "message".to_string(),
        };

        EventService::new()
            .create_event(&db, admin, request("First"))
            .await
            .unwrap();
        let islands = backend_splits::service::SplitService::new()
            .list_islands(&db)
            .await
            .unwrap();
        assert!(islands[0].tabs[0].occupied, "the event's split occupies its tab");

        let err = EventService::new()
            .create_event(&db, admin, request("Second"))
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "got {err:?}");
    }

    #[tokio::test]
    async fn linked_split_uses_guild_fee_and_market_tax_defaults() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;
        db.execute_unprepared(
            "UPDATE guild_settings SET default_split_fee = 12.5, market_tax_percent = 4 WHERE id = 1",
        )
        .await
        .unwrap();
        let island = backend_splits::service::SplitService::new()
            .create_island(
                &db,
                backend_splits::models::CreateIslandRequest {
                    name: "x".to_string(),
                    kind: Default::default(),
                    city: Some("lymhurst".to_string()),
                    zone: None,
                    tabs: vec!["Loot".to_string()],
                },
            )
            .await
            .unwrap();
        let event = EventService::new()
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "ZvZ Castle Fight".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: true,
                    island_tab_id: Some(island.tabs[0].id),
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        let splits = backend_splits::service::SplitService::new()
            .list_splits(
                &db,
                &backend_core::pagination::PaginationParams {
                    page: None,
                    limit: Some(10),
                },
                &backend_splits::models::SplitFilters {
                    status: None,
                    event_id: Some(event.id),
                    island_id: None,
                    search: None,
                    date_from: None,
                    date_to: None,
                    archived: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(splits.items.len(), 1);
        assert_eq!(splits.items[0].fee, "12.5".parse().unwrap());
        assert_eq!(splits.items[0].market_tax, "4".parse().unwrap());
    }

    #[tokio::test]
    async fn test_event_participation_and_autoscaling() {
        let db = seed_db().await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let player1 = insert_user(&db, "player1", "p1@example.com").await;
        let player2 = insert_user(&db, "player2", "p2@example.com").await;

        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let b2 = create_build(&db, "Healer", build_cat).await;

        let cat = create_comp_category(&db, "ZvZ").await;

        // Base comp capacity = 1 (1 slot for Tank)
        let base_comp = create_comp(&db, "Base Comp 1", cat, None, vec![(b1, 1)]).await;
        // Variant comp capacity = 2 (1 slot for Tank, 1 slot for Healer)
        let variant_comp = create_comp(
            &db,
            "Variant Comp 2",
            cat,
            Some(base_comp),
            vec![(b1, 1), (b2, 1)],
        )
        .await;

        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "Scaling Event".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(base_comp),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        // 1st participant signs up as Tank. The one-slot base reaches its minimum threshold.
        let detail = service
            .participate(
                &db,
                event.id,
                player1,
                ParticipateEventRequest {
                    primary_build_id: Some(b1),
                    secondary_build_id: None,
                },
            )
            .await
            .unwrap();

        assert_eq!(detail.active_comp_id, Some(variant_comp));
        assert_eq!(detail.active_comp_capacity, Some(2));
        assert_eq!(detail.participants.len(), 1);

        // 2nd participant signs up as Healer; the expanded comp remains active.
        let detail = service
            .participate(
                &db,
                event.id,
                player2,
                ParticipateEventRequest {
                    primary_build_id: Some(b2),
                    secondary_build_id: Some(b1),
                },
            )
            .await
            .unwrap();

        assert_eq!(detail.active_comp_id, Some(variant_comp));
        assert_eq!(detail.active_comp_capacity, Some(2));
        assert_eq!(detail.participants.len(), 2);

        // 3rd sign up should fail because the maximum capacity of all variants (2) is exceeded.
        let player3 = insert_user(&db, "player3", "p3@example.com").await;
        let fail_result = service
            .participate(
                &db,
                event.id,
                player3,
                ParticipateEventRequest {
                    primary_build_id: Some(b1),
                    secondary_build_id: None,
                },
            )
            .await;

        assert!(fail_result.is_err());
    }

    #[tokio::test]
    async fn test_exclusive_roles_and_secondary_roles() {
        let db = seed_db().await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let player1 = insert_user(&db, "player1", "p1@example.com").await;
        let player2 = insert_user(&db, "player2", "p2@example.com").await;

        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let b2 = create_build(&db, "Healer", build_cat).await;

        let cat = create_comp_category(&db, "ZvZ").await;
        // Comp with 1 Tank slot and 1 Healer slot (capacity = 2)
        let comp_id = create_comp(&db, "Comp", cat, None, vec![(b1, 1), (b2, 1)]).await;

        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "Roles Event".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        // Player 1 signs up as Tank
        service
            .participate(
                &db,
                event.id,
                player1,
                ParticipateEventRequest {
                    primary_build_id: Some(b1),
                    secondary_build_id: None,
                },
            )
            .await
            .unwrap();

        // Player 2 tries to sign up as Tank too. Since the comp only allows 1 Tank slot,
        // it must fail (role capacity exceeded).
        let fail_result = service
            .participate(
                &db,
                event.id,
                player2,
                ParticipateEventRequest {
                    primary_build_id: Some(b1),
                    secondary_build_id: None,
                },
            )
            .await;

        assert!(fail_result.is_err());

        // Player 2 signs up as Healer (primary) and Tank (secondary).
        // Since secondary slots are NOT limited / checked, this should succeed.
        let success_detail = service
            .participate(
                &db,
                event.id,
                player2,
                ParticipateEventRequest {
                    primary_build_id: Some(b2),
                    secondary_build_id: Some(b1),
                },
            )
            .await
            .unwrap();

        assert_eq!(success_detail.participants.len(), 2);
    }

    #[tokio::test]
    async fn signup_stores_up_to_three_ordered_choices() {
        let db = seed_db().await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let player = insert_user(&db, "player1", "p1@example.com").await;

        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let b2 = create_build(&db, "Healer", build_cat).await;
        let b3 = create_build(&db, "Support", build_cat).await;
        let b4 = create_build(&db, "Dps", build_cat).await;

        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(
            &db,
            "Comp",
            cat,
            None,
            vec![(b1, 1), (b2, 1), (b3, 1), (b4, 1)],
        )
        .await;

        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "Choices Event".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: false,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        let choices = |ids: &[i64]| BuildChoices::ordered(ids).unwrap();
        let (detail, _) = service
            .participate_choices_with_roster_version(&db, event.id, player, choices(&[b2, b3, b1]))
            .await
            .unwrap();
        let me = &detail.participants[0];
        assert_eq!(
            (me.primary_build_id, me.secondary_build_id, me.tertiary_build_id),
            (Some(b2), Some(b3), Some(b1))
        );
        assert_eq!(me.tertiary_build_name.as_deref(), Some("Tank"));

        // More than three, or a repeated build, is refused before anything is written.
        assert!(BuildChoices::ordered(&[b1, b2, b3, b4]).is_err());
        assert!(BuildChoices::ordered(&[b1, b1]).is_err());

        // A legacy two-field update keeps the third choice...
        let (detail, _) = service
            .participate_with_roster_version(&db, event.id, player, join(Some(b4), Some(b3)))
            .await
            .unwrap();
        assert_eq!(detail.participants[0].tertiary_build_id, Some(b1));

        // ...unless it now repeats one of the two.
        let (detail, _) = service
            .participate_with_roster_version(&db, event.id, player, join(Some(b1), None))
            .await
            .unwrap();
        assert_eq!(detail.participants[0].tertiary_build_id, None);

        // An empty list signs up as Fill and clears every choice.
        let (detail, _) = service
            .participate_choices_with_roster_version(&db, event.id, player, choices(&[]))
            .await
            .unwrap();
        let me = &detail.participants[0];
        assert_eq!(
            (me.primary_build_id, me.secondary_build_id, me.tertiary_build_id),
            (None, None, None)
        );
    }

    async fn insert_covering_season(db: &DatabaseConnection) {
        use backend_entities::progression::ProgressionSeasonActiveModel;
        let now = Utc::now();
        ProgressionSeasonActiveModel {
            name: Set("s25".into()),
            starts_at: Set((now - ChronoDuration::days(1)).into()),
            ends_at: Set((now + ChronoDuration::days(30)).into()),
            is_active: Set(true),
            updated_at: Set(now.into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("season");
    }

    async fn ledger_keys(db: &DatabaseConnection, source: &str) -> Vec<String> {
        use backend_entities::progression::{ProgressionXpLedgerColumn, ProgressionXpLedgerEntity};
        ProgressionXpLedgerEntity::find()
            .filter(ProgressionXpLedgerColumn::Source.eq(source))
            .all(db)
            .await
            .unwrap()
            .into_iter()
            .map(|row| row.idempotency_key)
            .collect()
    }

    #[tokio::test]
    async fn creation_and_join_do_not_award_xp_before_completion() {
        let db = seed_db().await;
        insert_covering_season(&db).await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let player = insert_user(&db, "player1", "p1@example.com").await;
        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Comp", cat, None, vec![(b1, 2)]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "XP Event".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        let req = ParticipateEventRequest {
            primary_build_id: Some(b1),
            secondary_build_id: None,
        };
        service
            .participate(&db, event.id, player, req.clone())
            .await
            .unwrap();
        service
            .participate(&db, event.id, player, req)
            .await
            .unwrap();

        assert!(ledger_keys(&db, "fight_attendance").await.is_empty());
        assert!(ledger_keys(&db, "event_create").await.is_empty());
    }

    /// Marks the event's battle linking as finished and runs the worker's XP cycle.
    async fn finish_linking_and_award(db: &DatabaseConnection, event_id: i64) {
        event::Entity::update_many()
            .col_expr(event::Column::LinkStatus, Expr::value("completed"))
            .filter(event::Column::Id.eq(event_id))
            .exec(db)
            .await
            .unwrap();
        EventService::new()
            .retry_pending_event_completion_xp(db)
            .await
            .unwrap();
    }

    async fn insert_xp_member(
        db: &DatabaseConnection,
        username: &str,
        discord_id: &str,
        albion_name: &str,
    ) -> i64 {
        use backend_entities::albion::albion_link;
        let user = UserActiveModel {
            username: Set(username.to_string()),
            email: Set(format!("{username}@example.com")),
            role: Set("User".to_string()),
            discord_id: Set(Some(discord_id.to_string())),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        albion_link::ActiveModel {
            discord_id: Set(discord_id.to_string()),
            albion_player_id: Set(format!("albion-{username}")),
            albion_player_name: Set(albion_name.to_string()),
            linked_at: Set(Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        user.id
    }

    async fn insert_attendance_battle(
        db: &DatabaseConnection,
        event_id: i64,
        battle_id: i64,
        players: &[(&str, bool)],
    ) {
        use backend_entities::battles_evidence::battle_player_stat;
        event_battle::ActiveModel {
            event_id: Set(event_id),
            albionbb_battle_id: Set(battle_id.to_string()),
            battle_started_at: Set(Utc::now().into()),
            guild_players_count: Set(i32::try_from(players.len()).unwrap()),
            fetched_at: Set(Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
        for (name, friendly) in players {
            battle_player_stat::ActiveModel {
                battle_id: Set(battle_id),
                player_key: Set(format!("name:{}", name.to_lowercase())),
                player_id: Set(None),
                player_name: Set((*name).to_string()),
                identity_source: Set("name_only".to_string()),
                guild_id: Set("g".to_string()),
                guild_name: Set("Ours".to_string()),
                is_friendly: Set(*friendly),
                kills: Set(0),
                deaths: Set(0),
                kill_fame: Set(0),
                death_fame: Set(0),
                item_power: Set(1_300.0),
                created_at: Set(Utc::now().into()),
                ..Default::default()
            }
            .insert(db)
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn verified_attendance_pays_attendees_and_skips_no_shows() {
        let db = seed_db().await;
        insert_covering_season(&db).await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let attending = insert_xp_member(&db, "attending", "100000000000000001", "Attender").await;
        let no_show = insert_xp_member(&db, "noshow", "100000000000000002", "Ghost").await;
        let walk_in = insert_xp_member(&db, "walkin", "100000000000000003", "WalkIn").await;
        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Comp", cat, None, vec![(b1, 3)]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "Attendance".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        let signup = ParticipateEventRequest {
            primary_build_id: Some(b1),
            secondary_build_id: None,
        };
        for user in [attending, no_show] {
            service
                .participate(&db, event.id, user, signup.clone())
                .await
                .unwrap();
        }
        service.start_event(&db, event.id).await.unwrap();
        service.stop_event(&db, event.id, false).await.unwrap();

        // Linking still running: roster XP waits, the organizer is paid at once.
        service
            .retry_pending_event_completion_xp(&db)
            .await
            .unwrap();
        assert!(ledger_keys(&db, "event_complete").await.is_empty());
        assert_eq!(ledger_keys(&db, "event_create").await.len(), 1);

        // "attender" matches case-insensitively; the enemy "Ghost" is not our no-show.
        insert_attendance_battle(
            &db,
            event.id,
            9_001,
            &[("attender", true), ("WalkIn", true), ("Ghost", false)],
        )
        .await;
        finish_linking_and_award(&db, event.id).await;
        finish_linking_and_award(&db, event.id).await;

        assert_eq!(
            ledger_keys(&db, "event_complete").await,
            vec![format!(
                "event_completion:{}:event_complete:{attending}",
                event.id
            )]
        );
        let mut attendance = ledger_keys(&db, "fight_attendance").await;
        attendance.sort();
        let mut expected = vec![
            format!("event_completion:{}:fight_attendance:{attending}", event.id),
            format!("event_completion:{}:fight_attendance:{walk_in}", event.id),
        ];
        expected.sort();
        assert_eq!(attendance, expected);
        let no_show_row = event_completion_xp::Entity::find()
            .filter(event_completion_xp::Column::UserId.eq(no_show))
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(no_show_row.status, "no_show");
    }

    #[tokio::test]
    async fn completion_xp_falls_back_to_roster_after_the_wait_limit() {
        let db = seed_db().await;
        insert_covering_season(&db).await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let player = insert_user(&db, "player1", "p1@example.com").await;
        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Comp", cat, None, vec![(b1, 2)]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "No guild".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        service
            .participate(
                &db,
                event.id,
                player,
                ParticipateEventRequest {
                    primary_build_id: Some(b1),
                    secondary_build_id: None,
                },
            )
            .await
            .unwrap();
        service.start_event(&db, event.id).await.unwrap();
        service.stop_event(&db, event.id, false).await.unwrap();
        // The linker never runs (no Albion guild); once the wait limit passes, the roster is paid.
        event::Entity::update_many()
            .col_expr(
                event::Column::StoppedAt,
                Expr::value(DateTimeWithTimeZone::from(
                    Utc::now() - ChronoDuration::hours(7),
                )),
            )
            .filter(event::Column::Id.eq(event.id))
            .exec(&db)
            .await
            .unwrap();
        service
            .retry_pending_event_completion_xp(&db)
            .await
            .unwrap();
        assert_eq!(
            ledger_keys(&db, "event_complete").await,
            vec![format!(
                "event_completion:{}:event_complete:{player}",
                event.id
            )]
        );
        assert!(ledger_keys(&db, "fight_attendance").await.is_empty());
    }

    #[tokio::test]
    async fn event_complete_xp_awarded_on_stop() {
        let db = seed_db().await;
        insert_covering_season(&db).await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let player = insert_user(&db, "player1", "p1@example.com").await;
        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Comp", cat, None, vec![(b1, 2)]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "Stop XP".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        service
            .participate(
                &db,
                event.id,
                player,
                ParticipateEventRequest {
                    primary_build_id: Some(b1),
                    secondary_build_id: None,
                },
            )
            .await
            .unwrap();
        service.start_event(&db, event.id).await.unwrap();
        service.stop_event(&db, event.id, false).await.unwrap();
        service.stop_event(&db, event.id, false).await.unwrap();
        // No battles were linked: once linking ends, the roster is paid as before.
        finish_linking_and_award(&db, event.id).await;

        let completes = ledger_keys(&db, "event_complete").await;
        assert_eq!(
            completes,
            vec![format!(
                "event_completion:{}:event_complete:{player}",
                event.id
            )]
        );
        assert_eq!(
            ledger_keys(&db, "event_create").await,
            vec![format!(
                "event_completion:{}:event_create:{creator}",
                event.id
            )]
        );
    }

    #[tokio::test]
    async fn completion_xp_excludes_leavers_and_cancelled_events() {
        let db = seed_db().await;
        insert_covering_season(&db).await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let staying = insert_user(&db, "staying", "stay@example.com").await;
        let leaving = insert_user(&db, "leaving", "leave@example.com").await;
        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Comp", cat, None, vec![(b1, 3)]).await;
        let service = EventService::new();
        let req = CreateEventRequest {
            title: "Leave XP".to_string(),
            description: None,
            call_to_arms: false,
            regear: false,
            event_kind: None,
            audience: None,
            min_sets: None,
            comp_id: Some(comp_id),
            player_cap: None,
            event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
            mass_time_utc: None,
            start_time_utc: None,
            discord_role_ids: vec![],
            create_split: false,
            island_tab_id: None,
            origin_guild_id: None,
            ping_alliance: false,
            vod_forum_post_enabled: true,
            discord_delivery: "message".to_string(),
        };
        let cancelled = service
            .create_event(&db, creator, req.clone())
            .await
            .unwrap();
        service.start_event(&db, cancelled.id).await.unwrap();
        service.cancel_event(&db, cancelled.id).await.unwrap();
        assert!(ledger_keys(&db, "event_create").await.is_empty());

        let event = service.create_event(&db, creator, req).await.unwrap();
        let signup = ParticipateEventRequest {
            primary_build_id: Some(b1),
            secondary_build_id: None,
        };
        service
            .participate(&db, event.id, staying, signup.clone())
            .await
            .unwrap();
        service
            .participate(&db, event.id, leaving, signup)
            .await
            .unwrap();
        service
            .cancel_participation(&db, event.id, leaving)
            .await
            .unwrap();
        service.start_event(&db, event.id).await.unwrap();
        service.stop_event(&db, event.id, true).await.unwrap();
        finish_linking_and_award(&db, event.id).await;

        let completes = ledger_keys(&db, "event_complete").await;
        assert_eq!(
            completes,
            vec![format!(
                "event_completion:{}:event_complete:{staying}",
                event.id
            )]
        );
    }

    #[tokio::test]
    async fn completion_retry_uses_pinned_season_and_preserves_history() {
        use backend_entities::progression::{
            ProgressionSeasonActiveModel, ProgressionXpLedgerActiveModel,
        };

        let db = seed_db().await;
        insert_covering_season(&db).await;
        let creator = insert_user(&db, "admin", "admin@example.com").await;
        let player = insert_user(&db, "player1", "p1@example.com").await;
        let build_cat = create_build_category(&db, "Weapons").await;
        let b1 = create_build(&db, "Tank", build_cat).await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Comp", cat, None, vec![(b1, 2)]).await;
        let service = EventService::new();
        let event = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "Retry XP".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-20T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        let historic = format!("event_create:{}", event.id);
        ProgressionXpLedgerActiveModel {
            user_id: Set(creator),
            season_id: Set(1),
            source: Set("event_create".to_string()),
            base_amount: Set(25),
            applied_amount: Set(25),
            multiplier_at_time: Set(sea_orm::prelude::Decimal::ONE),
            idempotency_key: Set(historic.clone()),
            created_at: Set(Utc::now().into()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        service
            .participate(
                &db,
                event.id,
                player,
                ParticipateEventRequest {
                    primary_build_id: Some(b1),
                    secondary_build_id: None,
                },
            )
            .await
            .unwrap();
        service.start_event(&db, event.id).await.unwrap();
        service
            .stop_event_with_xp_policy(&db, event.id, false, false)
            .await
            .unwrap();
        assert_eq!(
            ledger_keys(&db, "event_create").await,
            vec![historic.clone()]
        );

        service.start_event(&db, event.id).await.unwrap_err();
        let second = service
            .create_event(
                &db,
                creator,
                CreateEventRequest {
                    title: "Award XP".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-21T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        service.start_event(&db, second.id).await.unwrap();
        event_completion_xp::Entity::delete_many()
            .exec(&db)
            .await
            .unwrap();
        service.stop_event(&db, second.id, false).await.unwrap();
        event_completion_xp::Entity::update_many()
            .col_expr(event_completion_xp::Column::Status, Expr::value("pending"))
            .exec(&db)
            .await
            .unwrap();
        ProgressionSeasonActiveModel {
            id: Set(1),
            is_active: Set(false),
            ends_at: Set((Utc::now() - ChronoDuration::hours(1)).into()),
            ..Default::default()
        }
        .update(&db)
        .await
        .unwrap();
        service
            .retry_event_completion_xp(&db, second.id)
            .await
            .unwrap();
        service
            .retry_event_completion_xp(&db, second.id)
            .await
            .unwrap();
        let creates = ledger_keys(&db, "event_create").await;
        assert!(creates.contains(&historic));
        assert!(creates.contains(&format!(
            "event_completion:{}:event_create:{creator}",
            second.id
        )));
        assert_eq!(creates.len(), 2);
    }

    #[tokio::test]
    async fn list_events_filters_by_status_and_sorts_by_title() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;
        let service = EventService::new();

        let zebra = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Zebra".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-21T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        let alpha = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Alpha".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-22T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();
        service.start_event(&db, zebra.id).await.unwrap();

        let live = service
            .list_events(
                &db,
                PaginationParams {
                    page: None,
                    limit: None,
                },
                super::super::models::EventFilters {
                    status: Some("live".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(live.items.len(), 1);
        assert_eq!(live.items[0].id, zebra.id);

        let sorted = service
            .list_events(
                &db,
                PaginationParams {
                    page: None,
                    limit: None,
                },
                super::super::models::EventFilters {
                    sort: Some("title".to_string()),
                    order: Some("asc".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let titles: Vec<_> = sorted
            .items
            .iter()
            .map(|event| event.title.as_str())
            .collect();
        assert_eq!(titles, vec!["Alpha", "Zebra"]);
        assert_eq!(sorted.items[0].id, alpha.id);
    }

    #[tokio::test]
    async fn calendar_feed_includes_all_live_and_future_events_only() {
        let db = seed_db().await;
        let author = insert_user(&db, "calendar-author", "calendar@example.com").await;
        let category = create_comp_category(&db, "calendar-comps").await;
        let comp_id = create_comp(&db, "calendar-comp", category, None, vec![]).await;
        let now = Utc::now();
        let past = now - ChronoDuration::hours(1);
        let future = now + ChronoDuration::hours(1);

        for index in 0..60 {
            event::ActiveModel {
                title: Set(format!("Stopped history {index}")),
                comp_id: Set(Some(comp_id)),
                created_by: Set(author),
                event_date_utc: Set(past.into()),
                start_time_utc: Set(Some(past.into())),
                status: Set("stopped".to_string()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("stopped history event should insert");
        }

        let mut expected_ids = HashSet::new();
        for index in 0..30 {
            let created = event::ActiveModel {
                title: Set(format!("Upcoming {index}")),
                comp_id: Set(Some(comp_id)),
                created_by: Set(author),
                event_date_utc: Set(future.into()),
                start_time_utc: Set(Some(future.into())),
                status: Set("scheduled".to_string()),
                call_to_arms: Set(index % 2 == 0),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("upcoming event should insert");
            expected_ids.insert(created.id);
        }

        let live = event::ActiveModel {
            title: Set("Live now".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(author),
            event_date_utc: Set(past.into()),
            start_time_utc: Set(Some(past.into())),
            status: Set("live".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("live event should insert");
        expected_ids.insert(live.id);

        let legacy_upcoming = event::ActiveModel {
            title: Set("Legacy upcoming".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(author),
            event_date_utc: Set(future.into()),
            start_time_utc: Set(None),
            status: Set("scheduled".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("legacy upcoming event should insert");
        expected_ids.insert(legacy_upcoming.id);

        event::ActiveModel {
            title: Set("Already passed".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(author),
            event_date_utc: Set(past.into()),
            start_time_utc: Set(Some(past.into())),
            status: Set("scheduled".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("past scheduled event should insert");

        let mut archived: event::ActiveModel = event::ActiveModel {
            title: Set("Archived future".to_string()),
            comp_id: Set(Some(comp_id)),
            created_by: Set(author),
            event_date_utc: Set(future.into()),
            start_time_utc: Set(Some(future.into())),
            status: Set("scheduled".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("archived future event should insert")
        .into();
        archived.archived_at = Set(Some(now.into()));
        archived.update(&db).await.expect("event should archive");

        let actual_ids: HashSet<_> = EventService::new()
            .list_calendar_events(&db)
            .await
            .expect("calendar feed should load")
            .into_iter()
            .map(|event| event.id)
            .collect();
        assert_eq!(actual_ids, expected_ids);
    }

    #[tokio::test]
    async fn list_events_rejects_unknown_sort_column() {
        let db = seed_db().await;
        let error = EventService::new()
            .list_events(
                &db,
                PaginationParams {
                    page: None,
                    limit: None,
                },
                super::super::models::EventFilters {
                    sort: Some("fame".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("fame")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn list_event_revisions_omits_missing_ids() {
        let db = seed_db().await;
        let admin = insert_user(&db, "admin", "admin@example.com").await;
        let cat = create_comp_category(&db, "ZvZ").await;
        let comp_id = create_comp(&db, "Main Comp", cat, None, vec![]).await;
        let service = EventService::new();
        let created = service
            .create_event(
                &db,
                admin,
                CreateEventRequest {
                    title: "Fingerprint".to_string(),
                    description: None,
                    call_to_arms: false,
                    regear: false,
                    event_kind: None,
                    audience: None,
                    min_sets: None,
                    comp_id: Some(comp_id),
                    player_cap: None,
                    event_date_utc: Some("2026-07-21T20:00:00Z".to_string()),
                    mass_time_utc: None,
                    start_time_utc: None,
                    discord_role_ids: vec![],
                    create_split: false,
                    island_tab_id: None,
                    origin_guild_id: None,
                    ping_alliance: false,
                    vod_forum_post_enabled: true,
                    discord_delivery: "message".to_string(),
                },
            )
            .await
            .unwrap();

        let revisions = service
            .list_event_revisions(&db, &[created.id, created.id + 999])
            .await
            .unwrap();
        assert_eq!(revisions.len(), 1);
        assert_eq!(revisions[0].id, created.id);
        assert_eq!(revisions[0].status, created.status);
        assert_eq!(revisions[0].roster_version, created.roster_version);
        assert_eq!(revisions[0].updated_at, created.updated_at);
        assert_eq!(revisions[0].archived_at, None);
    }

    #[test]
    fn select_battle_opponent_picks_highest_kill_fame_breaking_ties_by_guild_id() {
        let rows = vec![
            battle_guild_stat_row(1, "guild-b", "Guild B", false, 1_000_000),
            battle_guild_stat_row(1, "guild-a", "Guild A", false, 1_000_000),
            battle_guild_stat_row(1, "guild-c", "Guild C", false, 500_000),
            battle_guild_stat_row(1, "friendly-id", "Weaklings", true, 5_000_000),
        ];

        let opponent = select_battle_opponent(&rows).expect("an opponent should be found");

        assert_eq!(
            opponent.guild_id, "guild-a",
            "the highest kill_fame wins; a tie is broken by ascending guild_id, not iteration order"
        );
    }

    #[test]
    fn select_battle_opponent_returns_none_when_every_guild_is_friendly() {
        let rows = vec![
            battle_guild_stat_row(1, "weaklings-id", "Weaklings", true, 1_000_000),
            battle_guild_stat_row(1, "ally-id", "Ally Guild", true, 500_000),
        ];

        assert!(
            select_battle_opponent(&rows).is_none(),
            "an all-friendly/allied battle must not fabricate an opponent"
        );
    }

    #[tokio::test]
    async fn build_top_opponents_skips_battles_where_every_guild_is_friendly() {
        let db = seed_db().await;
        insert_battle_guild_stat(
            &db,
            7001,
            "weaklings-id",
            "Weaklings",
            true,
            10,
            5,
            1,
            1_000_000,
        )
        .await;
        insert_battle_guild_stat(&db, 7001, "ally-id", "Ally Guild", true, 8, 3, 0, 500_000).await;

        let opponents = build_top_opponents(&db, &[7001])
            .await
            .expect("build_top_opponents should succeed");

        assert!(
            opponents.is_empty(),
            "a battle where every guild present is friendly/allied must not fabricate an opponent"
        );
    }

    #[tokio::test]
    async fn build_top_opponents_picks_the_highest_kill_fame_enemy_guild() {
        let db = seed_db().await;
        insert_battle_guild_stat(
            &db,
            7002,
            "weaklings-id",
            "Weaklings",
            true,
            10,
            9,
            3,
            2_000_000,
        )
        .await;
        insert_battle_guild_stat(
            &db,
            7002,
            "minor-id",
            "Minor Threat",
            false,
            4,
            1,
            5,
            100_000,
        )
        .await;
        insert_battle_guild_stat(
            &db,
            7002,
            "main-id",
            "Black Order",
            false,
            12,
            3,
            9,
            1_500_000,
        )
        .await;

        let opponents = build_top_opponents(&db, &[7002])
            .await
            .expect("build_top_opponents should succeed");

        assert_eq!(opponents.len(), 1);
        assert_eq!(opponents[0].guild_id, Some("main-id".to_string()));
        assert_eq!(opponents[0].guild_name, "Black Order");
        assert_eq!(opponents[0].battles, 1);
        assert_eq!(opponents[0].guild_kill_fame, 2_000_000);
        assert_eq!(opponents[0].opponent_kill_fame, 1_500_000);
    }

    #[tokio::test]
    async fn to_event_battle_views_reports_the_same_fight_level_outcome_for_every_segment() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Long engagement", author).await;

        // Two raw AlbionBB battle segments, deliberately linked to ONE canonical Fight (the
        // shape a real multi-segment engagement takes after grouping) rather than one Fight
        // each.
        let first_battle = event_battle::ActiveModel {
            event_id: Set(event_id),
            albionbb_battle_id: Set("9001".to_string()),
            battle_started_at: Set(ts()),
            guild_players_count: Set(10),
            fetched_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the first segment");
        let second_battle = event_battle::ActiveModel {
            event_id: Set(event_id),
            albionbb_battle_id: Set("9002".to_string()),
            battle_started_at: Set(ts()),
            guild_players_count: Set(10),
            fetched_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the second segment");

        let fight = fight::ActiveModel {
            event_id: Set(Some(event_id)),
            started_at: Set(ts()),
            ended_at: Set(None),
            grouping_method: Set("automatic".to_string()),
            outcome: Set("victory".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the fight");
        for (index, battle_id) in [9001_i64, 9002_i64].into_iter().enumerate() {
            fight_battle::ActiveModel {
                fight_id: Set(fight.id),
                battle_id: Set(battle_id),
                sequence_number: Set(i32::try_from(index).unwrap_or(i32::MAX) + 1),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("failed to insert the fight segment");
        }

        let views = EventService::to_event_battle_views(&db, vec![first_battle, second_battle])
            .await
            .expect("views should build");

        assert_eq!(views.len(), 2);
        assert!(
            views.iter().all(|view| view.outcome == "victory"),
            "every segment of the same multi-segment Fight must report that Fight's outcome, \
                not a per-segment one — they are the same engagement"
        );
    }

    #[tokio::test]
    async fn build_performance_stats_counts_a_multi_segment_fight_once() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Long engagement", author).await;

        let fight = fight::ActiveModel {
            event_id: Set(Some(event_id)),
            started_at: Set(ts()),
            ended_at: Set(None),
            grouping_method: Set("automatic".to_string()),
            outcome: Set("victory".to_string()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the fight");
        for (index, battle_id) in [8001_i64, 8002_i64].into_iter().enumerate() {
            fight_battle::ActiveModel {
                fight_id: Set(fight.id),
                battle_id: Set(battle_id),
                sequence_number: Set(i32::try_from(index).unwrap_or(i32::MAX) + 1),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("failed to insert the fight segment");
        }

        fight_stat::ActiveModel {
            fight_id: Set(fight.id),
            segment_count: Set(2),
            unique_friendly_players: Set(12),
            unique_enemy_players: Set(15),
            friendly_kills: Set(9),
            friendly_deaths: Set(2),
            friendly_kill_fame: Set(3_000_000),
            enemy_kills: Set(2),
            enemy_deaths: Set(9),
            enemy_kill_fame: Set(800_000),
            avg_friendly_item_power: Set(1_400.0),
            avg_enemy_item_power: Set(1_350.0),
            friendly_estimated_loss: Set(0),
            enemy_estimated_loss: Set(0),
            computed_at: Set(ts()),
            created_at: Set(ts()),
            updated_at: Set(ts()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("failed to insert the fight stat");

        // Both segments fought the same opponent. The allied row is listed before our own guild's
        // on purpose: our side is the sum of the friendly rows, whatever order they come in.
        for battle_id in [8001_i64, 8002_i64] {
            insert_battle_guild_stat(&db, battle_id, "ally-id", "Ally", true, 4, 2, 0, 500_000)
                .await;
            insert_battle_guild_stat(
                &db,
                battle_id,
                "weaklings-id",
                "Weaklings",
                true,
                10,
                3,
                1,
                1_000_000,
            )
            .await;
            insert_battle_guild_stat(
                &db,
                battle_id,
                "black-order-id",
                "Black Order",
                false,
                15,
                1,
                5,
                400_000,
            )
            .await;
        }

        let stats = EventService::build_performance_stats(&db, &[event_id])
            .await
            .expect("build_performance_stats should succeed");

        // One Fight split into two AlbionBB battle segments by upstream: it must be counted
        // once, not once per segment — the same bug shape `intel::report::compute_comps`'s
        // sibling migration fixes.
        assert_eq!(stats.total_battles, 1);
        assert_eq!(stats.wins, 1);
        assert_eq!(stats.losses, 0);
        assert_eq!(stats.total_kills, 9);
        assert_eq!(stats.total_deaths, 2);
        assert_eq!(stats.total_kill_fame, 3_000_000);
        assert!((stats.average_guild_players - 12.0).abs() < f64::EPSILON);

        // The opponent rollup counts that Fight once as well, so it can never exceed the
        // headline totals; only the kill fame is summed over both segments.
        assert_eq!(stats.top_opponents.len(), 1);
        let opponent = &stats.top_opponents[0];
        assert_eq!(opponent.guild_id.as_deref(), Some("black-order-id"));
        assert_eq!(opponent.battles, 1);
        assert_eq!(opponent.wins, 1);
        assert_eq!(opponent.losses, 0);
        assert_eq!(opponent.guild_kill_fame, 3_000_000);
        assert_eq!(opponent.opponent_kill_fame, 800_000);
        assert!(opponent.battles <= stats.total_battles);
        assert!(opponent.wins <= stats.wins);
    }

    #[test]
    fn friendly_totals_sum_every_friendly_row_in_any_order() {
        let own = battle_guild_stat_row(1, "weaklings-id", "Weaklings", true, 1_000_000);
        let ally = battle_guild_stat_row(1, "ally-id", "Ally", true, 500_000);
        let enemy = battle_guild_stat_row(1, "enemy-id", "Enemy", false, 700_000);

        let forward = friendly_totals(&[own.clone(), ally.clone(), enemy.clone()]);
        let backward = friendly_totals(&[enemy.clone(), ally, own]);

        assert_eq!(forward, backward);
        let totals = forward.expect("the battle has friendly rows");
        assert_eq!(totals.kill_fame, 1_500_000);
        assert_eq!(totals.kills, 10);
        assert_eq!(totals.deaths, 2);
        assert_eq!(totals.players, 20);
        assert_eq!(friendly_totals(&[enemy]), None);
    }

    #[test]
    fn linked_battle_snapshot_sums_own_and_allied_players_in_any_order() {
        let context = BattleLinkingContext::new("own-id", &["ally-id".to_string()], &[]);
        let guild = |id: &str, players: i64| AlbionBbGuild {
            id: id.to_string(),
            name: id.to_string(),
            players,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
            winner: false,
            alliance_name: None,
            alliance_id: None,
            average_item_power: 0.0,
        };
        let battle = |guilds: Vec<AlbionBbGuild>| AlbionBbBattleSummary {
            id: 1,
            start_time: "2026-09-01T20:02:00Z".to_string(),
            end_time: "2026-09-01T20:12:00Z".to_string(),
            total_players: 40,
            total_kills: 0,
            total_fame: 0,
            guilds,
        };

        let ally_first = linked_battle_snapshot(
            &battle(vec![
                guild("ally-id", 6),
                guild("own-id", 14),
                guild("enemy", 20),
            ]),
            &context,
        );
        let own_first = linked_battle_snapshot(
            &battle(vec![
                guild("own-id", 14),
                guild("ally-id", 6),
                guild("enemy", 20),
            ]),
            &context,
        );

        assert_eq!(ally_first.guild_players_count, 20);
        assert_eq!(own_first.guild_players_count, 20);
    }

    #[tokio::test]
    async fn top_opponents_count_each_fight_once_per_opponent_across_fights() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Two fights", author).await;
        // A two-segment win and a one-segment loss against the same guild.
        for (outcome, battle_ids) in [("victory", vec![8101_i64, 8102]), ("defeat", vec![8103])] {
            let fight = fight::ActiveModel {
                event_id: Set(Some(event_id)),
                started_at: Set(ts()),
                ended_at: Set(None),
                grouping_method: Set("automatic".to_string()),
                outcome: Set(outcome.to_string()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("failed to insert the fight");
            for (index, battle_id) in battle_ids.into_iter().enumerate() {
                fight_battle::ActiveModel {
                    fight_id: Set(fight.id),
                    battle_id: Set(battle_id),
                    sequence_number: Set(i32::try_from(index).unwrap_or(i32::MAX) + 1),
                    ..Default::default()
                }
                .insert(&db)
                .await
                .expect("failed to insert the fight segment");
                insert_battle_guild_stat(
                    &db,
                    battle_id,
                    "weaklings-id",
                    "Weaklings",
                    true,
                    10,
                    3,
                    1,
                    1_000_000,
                )
                .await;
                insert_battle_guild_stat(
                    &db,
                    battle_id,
                    "black-order-id",
                    "Black Order",
                    false,
                    15,
                    1,
                    5,
                    400_000,
                )
                .await;
            }
        }

        let opponents = build_top_opponents(&db, &[8101, 8102, 8103])
            .await
            .expect("build_top_opponents should succeed");

        assert_eq!(opponents.len(), 1);
        assert_eq!(opponents[0].battles, 2, "two fights, three segments");
        assert_eq!(opponents[0].wins, 1);
        assert_eq!(opponents[0].losses, 1);
        assert_eq!(opponents[0].guild_kill_fame, 3_000_000);
    }

    /// Opens an event's Start..Stop window.
    async fn set_event_window(
        db: &DatabaseConnection,
        event_id: i64,
        started_at: DateTime<Utc>,
        stopped_at: Option<DateTime<Utc>>,
    ) {
        let model = event::Entity::find_by_id(event_id)
            .one(db)
            .await
            .expect("event query should succeed")
            .expect("event should exist");
        let mut active: event::ActiveModel = model.into();
        active.started_at = Set(Some(started_at.into()));
        active.stopped_at = Set(stopped_at.map(Into::into));
        active.update(db).await.expect("event window update");
    }

    /// Forces a fight's review flag and grouping provenance.
    async fn mark_fight(db: &DatabaseConnection, fight_id: i64, needs_review: bool, method: &str) {
        let model = fight::Entity::find_by_id(fight_id)
            .one(db)
            .await
            .expect("fight query should succeed")
            .expect("fight should exist");
        let mut active: fight::ActiveModel = model.into();
        active.needs_review = Set(needs_review);
        active.grouping_method = Set(method.to_string());
        active.update(db).await.expect("fight update");
    }

    async fn fights_of_event(db: &DatabaseConnection, event_id: i64) -> Vec<fight::Model> {
        fight::Entity::find()
            .filter(fight::Column::EventId.eq(event_id))
            .all(db)
            .await
            .expect("fight query should succeed")
    }

    #[tokio::test]
    async fn same_event_fights_against_disjoint_opponents_are_flagged_not_merged() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Two engagements", author).await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        for (battle_id, start, opponent) in [
            (900_100_001, 0, "opponent-a"),
            (900_100_002, 12, "opponent-b"),
        ] {
            insert_fight_with_snapshot(
                &db,
                Some(event_id),
                battle_id,
                now + ChronoDuration::minutes(start),
                now + ChronoDuration::minutes(start + 10),
                "weaklings-id",
                Some(opponent),
                &["player-a", "player-b"],
                20,
            )
            .await;
        }

        automatically_group_event_fights(&db, event_id, Some(&context))
            .await
            .expect("grouping should succeed");

        let fights = fights_of_event(&db, event_id).await;
        assert_eq!(
            fights.len(),
            2,
            "different opponents are different engagements"
        );
        assert!(fights.iter().all(|fight| fight.needs_review));
        assert!(fights.iter().all(|fight| fight.grouping_method == "seeded"));
    }

    #[tokio::test]
    async fn same_event_and_short_gap_with_only_our_guild_is_flagged_not_merged() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Own guild only", author).await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        for (battle_id, start, player) in
            [(900_110_001, 0, "player-a"), (900_110_002, 12, "player-b")]
        {
            insert_fight_with_snapshot(
                &db,
                Some(event_id),
                battle_id,
                now + ChronoDuration::minutes(start),
                now + ChronoDuration::minutes(start + 10),
                "weaklings-id",
                None,
                &[player],
                0,
            )
            .await;
        }

        automatically_group_event_fights(&db, event_id, Some(&context))
            .await
            .expect("grouping should succeed");

        let fights = fights_of_event(&db, event_id).await;
        assert_eq!(fights.len(), 2);
        assert!(fights.iter().all(|fight| fight.needs_review));
    }

    #[tokio::test]
    async fn same_event_fights_sharing_an_opponent_still_merge() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "One engagement", author).await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        for (battle_id, start) in [(900_120_001, 0), (900_120_002, 12)] {
            insert_fight_with_snapshot(
                &db,
                Some(event_id),
                battle_id,
                now + ChronoDuration::minutes(start),
                now + ChronoDuration::minutes(start + 10),
                "weaklings-id",
                Some("opponent-a"),
                &["player-a"],
                20,
            )
            .await;
        }

        automatically_group_event_fights(&db, event_id, Some(&context))
            .await
            .expect("grouping should succeed");

        let fights = fights_of_event(&db, event_id).await;
        assert_eq!(fights.len(), 1);
        assert_eq!(fights[0].grouping_method, "automatic");
    }

    #[tokio::test]
    async fn blank_player_ids_never_count_as_overlapping_players() {
        let db = seed_db().await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        let mut battle_ids = Vec::new();
        for (battle_id, start, name) in [(900_130_001, 0, "Alice"), (900_130_002, 12, "Bob")] {
            insert_fight_with_snapshot(
                &db,
                None,
                battle_id,
                now + ChronoDuration::minutes(start),
                now + ChronoDuration::minutes(start + 10),
                "weaklings-id",
                Some("opponent-id"),
                &["unused"],
                20,
            )
            .await;
            // The real payload ships players without ids or guild ids, only their guild's name.
            let snapshot = GuildBattleSnapshotEntity::find()
                .filter(GuildBattleSnapshotColumn::BattleId.eq(battle_id))
                .one(&db)
                .await
                .expect("snapshot query should succeed")
                .expect("snapshot should exist");
            let mut snapshot: backend_entities::battles::ActiveModel = snapshot.into();
            snapshot.players_json = Set(serde_json::json!([{
                "id": "",
                "name": name,
                "guild_id": "",
                "guild_name": "Weaklings",
                "kills": 1,
                "deaths": 0,
                "kill_fame": 1000,
                "death_fame": 0,
                "item_power": 1300.0
            }])
            .to_string());
            snapshot.update(&db).await.expect("snapshot update");
            battle_ids.push(battle_id);
        }

        let merged = group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");

        assert_eq!(
            merged, 0,
            "two different players without ids must not look like the same player"
        );
        let fights = fight::Entity::find()
            .filter(fight::Column::EventId.is_null())
            .all(&db)
            .await
            .expect("fight query should succeed");
        assert_eq!(fights.len(), 2);
        assert!(fights.iter().all(|fight| fight.needs_review));
    }

    #[test]
    fn evidence_keys_are_never_blank() {
        let guild = |id: &str, name: &str| BattleGuildSummary {
            id: id.to_string(),
            name: name.to_string(),
            alliance_name: None,
            alliance_id: None,
            players: 1,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
            winner: false,
            average_item_power: 0.0,
            is_friendly: false,
            is_own: false,
        };
        assert_eq!(
            guild_evidence_key(&guild("g1", "Name")).as_deref(),
            Some("id:g1")
        );
        assert_eq!(
            guild_evidence_key(&guild("", " Name ")).as_deref(),
            Some("name:name")
        );
        assert_eq!(guild_evidence_key(&guild(" ", "")), None);

        let player = |id: &str, name: &str, guild_name: &str| BattlePlayer {
            id: id.to_string(),
            name: name.to_string(),
            guild_id: String::new(),
            guild_name: guild_name.to_string(),
            alliance_name: None,
            alliance_id: None,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
            death_fame: 0,
            item_power: 0.0,
            is_friendly: false,
            ..Default::default()
        };
        assert_eq!(player_evidence_key(&player("p1", "A", "G")), "id:p1");
        assert_ne!(
            player_evidence_key(&player("", "Alice", "G")),
            player_evidence_key(&player("", "Bob", "G"))
        );
        assert_ne!(
            player_evidence_key(&player("", "Alice", "G1")),
            player_evidence_key(&player("", "Alice", "G2"))
        );
        assert_eq!(
            player_evidence_key(&player("", " ALICE ", "g")),
            player_evidence_key(&player("", "alice", "G"))
        );
    }

    #[tokio::test]
    async fn a_separate_verdict_clears_a_stale_review_flag_unless_the_fight_is_manual() {
        let db = seed_db().await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        let mut ids = Vec::new();
        // A gap beyond MAX_FIGHT_GAP always scores Separate.
        for (battle_id, start) in [(900_140_001, 0), (900_140_002, 31)] {
            ids.push(
                insert_fight_with_snapshot(
                    &db,
                    None,
                    battle_id,
                    now + ChronoDuration::minutes(start),
                    now + ChronoDuration::minutes(start + 10),
                    "weaklings-id",
                    Some("opponent-id"),
                    &["player-a"],
                    20,
                )
                .await,
            );
        }
        for id in &ids {
            mark_fight(&db, *id, true, "seeded").await;
        }

        group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");
        for id in &ids {
            let fight = fight::Entity::find_by_id(*id)
                .one(&db)
                .await
                .expect("fight query should succeed")
                .expect("fight should exist");
            assert!(!fight.needs_review, "the stale flag must be cleared");
        }

        // An officer's manual grouping keeps whatever flag they left.
        mark_fight(&db, ids[0], true, "manual").await;
        mark_fight(&db, ids[1], true, "seeded").await;
        group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");
        let manual = fight::Entity::find_by_id(ids[0])
            .one(&db)
            .await
            .expect("fight query should succeed")
            .expect("fight should exist");
        assert_eq!(manual.grouping_method, "manual");
        assert!(manual.needs_review);
    }

    #[tokio::test]
    async fn automatic_grouping_leaves_manually_grouped_fights_alone() {
        let db = seed_db().await;
        let now = Utc::now();
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        let mut ids = Vec::new();
        for (battle_id, start) in [(900_150_001, 0), (900_150_002, 8)] {
            ids.push(
                insert_fight_with_snapshot(
                    &db,
                    None,
                    battle_id,
                    now + ChronoDuration::minutes(start),
                    now + ChronoDuration::minutes(start + 10),
                    "weaklings-id",
                    Some("opponent-id"),
                    &["player-a", "player-b"],
                    20,
                )
                .await,
            );
        }
        mark_fight(&db, ids[0], false, "manual").await;

        let merged = group_orphan_fights(&db, &context, now + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");

        assert_eq!(
            merged, 0,
            "an officer's split must not be undone automatically"
        );
    }

    #[tokio::test]
    async fn orphan_grouping_does_not_merge_across_an_event_window() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Window", author).await;
        let t0 = Utc::now();
        set_event_window(&db, event_id, t0, Some(t0 + ChronoDuration::minutes(10))).await;
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        // Identical evidence and a 4 minute gap: only the event window tells them apart.
        for (battle_id, start) in [(900_160_001, 1), (900_160_002, 12)] {
            insert_fight_with_snapshot(
                &db,
                None,
                battle_id,
                t0 + ChronoDuration::minutes(start),
                t0 + ChronoDuration::minutes(start + if start == 1 { 7 } else { 10 }),
                "weaklings-id",
                Some("opponent-id"),
                &["player-a", "player-b"],
                20,
            )
            .await;
        }

        let merged = group_orphan_fights(&db, &context, t0 + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");

        assert_eq!(
            merged, 0,
            "the event must not absorb a battle outside its window"
        );
    }

    #[tokio::test]
    async fn orphan_grouping_still_merges_inside_one_event_window() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Window", author).await;
        let t0 = Utc::now();
        set_event_window(&db, event_id, t0, Some(t0 + ChronoDuration::minutes(40))).await;
        let context = BattleLinkingContext::new("weaklings-id", &[], &[]);
        for (battle_id, start) in [(900_170_001, 1), (900_170_002, 12)] {
            insert_fight_with_snapshot(
                &db,
                None,
                battle_id,
                t0 + ChronoDuration::minutes(start),
                t0 + ChronoDuration::minutes(start + 10),
                "weaklings-id",
                Some("opponent-id"),
                &["player-a", "player-b"],
                20,
            )
            .await;
        }

        let merged = group_orphan_fights(&db, &context, t0 + ChronoDuration::hours(1))
            .await
            .expect("grouping pass should succeed");

        assert_eq!(merged, 1);
    }

    /// Links `battle_id` to `event_id` and returns the `event_battles` row.
    async fn link_event_battle(
        db: &DatabaseConnection,
        event_id: i64,
        battle_id: i64,
    ) -> event_battle::Model {
        event_battle::ActiveModel {
            event_id: Set(event_id),
            albionbb_battle_id: Set(battle_id.to_string()),
            battle_started_at: Set(ts()),
            guild_players_count: Set(1),
            fetched_at: Set(ts()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("failed to link the battle")
    }

    /// Two adjacent orphan battles merged into one fight (what the sync worker's orphan pass
    /// does before any event is linked). Returns the surviving fight id.
    async fn merged_orphan_pair(
        db: &DatabaseConnection,
        first_battle: i64,
        second_battle: i64,
        now: DateTime<Utc>,
    ) -> i64 {
        let first = insert_fight_with_snapshot(
            db,
            None,
            first_battle,
            now,
            now + ChronoDuration::minutes(10),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a"],
            20,
        )
        .await;
        let second = insert_fight_with_snapshot(
            db,
            None,
            second_battle,
            now + ChronoDuration::minutes(12),
            now + ChronoDuration::minutes(22),
            "weaklings-id",
            Some("opponent-id"),
            &["player-a"],
            20,
        )
        .await;
        let segment = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(second_battle))
            .one(db)
            .await
            .expect("segment query should succeed")
            .expect("segment should exist");
        let mut segment: fight_battle::ActiveModel = segment.into();
        segment.fight_id = Set(first);
        segment.sequence_number = Set(2);
        segment.update(db).await.expect("segment move");
        fight::Entity::delete_by_id(second)
            .exec(db)
            .await
            .expect("fight delete");
        mark_fight(db, first, false, "automatic").await;
        first
    }

    async fn fight_of_battle(db: &DatabaseConnection, battle_id: i64) -> fight::Model {
        let segment = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(battle_id))
            .one(db)
            .await
            .expect("segment query should succeed")
            .expect("segment should exist");
        fight::Entity::find_by_id(segment.fight_id)
            .one(db)
            .await
            .expect("fight query should succeed")
            .expect("fight should exist")
    }

    #[tokio::test]
    async fn attaching_an_orphan_fight_splits_off_battles_the_event_did_not_link() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Partial", author).await;
        let now = Utc::now();
        let merged_id = merged_orphan_pair(&db, 900_180_001, 900_180_002, now).await;
        // The event only linked the first battle.
        let row = link_event_battle(&db, event_id, 900_180_001).await;

        ensure_seed_fights_for_event(&db, event_id, &[row])
            .await
            .expect("seeding should succeed");

        let owned = fight_of_battle(&db, 900_180_001).await;
        assert_eq!(owned.event_id, Some(event_id));
        assert_eq!(owned.id, merged_id, "the event keeps the original fight");
        assert_eq!(
            owned.grouping_method, "seeded",
            "the old grouping no longer applies"
        );
        let foreign = fight_of_battle(&db, 900_180_002).await;
        assert_eq!(
            foreign.event_id, None,
            "the event must not own a battle it never linked"
        );
        assert_ne!(foreign.id, owned.id);
        assert_eq!(
            foreign.started_at.timestamp(),
            (now + ChronoDuration::minutes(12)).timestamp()
        );
        assert_eq!(owned.started_at.timestamp(), now.timestamp());
        assert_eq!(fights_of_event(&db, event_id).await.len(), 1);
        let owned_segments = fight_battle::Entity::find()
            .filter(fight_battle::Column::FightId.eq(owned.id))
            .all(&db)
            .await
            .expect("segment query should succeed");
        assert_eq!(owned_segments.len(), 1);
        assert_eq!(owned_segments[0].sequence_number, 1);
    }

    #[tokio::test]
    async fn attaching_an_orphan_fight_keeps_it_whole_when_every_battle_is_linked() {
        let db = seed_db().await;
        let author = insert_user(&db, "admin", "admin@example.com").await;
        let event_id = insert_event(&db, "Whole", author).await;
        let merged_id = merged_orphan_pair(&db, 900_190_001, 900_190_002, Utc::now()).await;
        let first = link_event_battle(&db, event_id, 900_190_001).await;
        link_event_battle(&db, event_id, 900_190_002).await;

        // The linker may hand over only the battle it just linked; the other is found in the DB.
        ensure_seed_fights_for_event(&db, event_id, &[first])
            .await
            .expect("seeding should succeed");

        let fights = fights_of_event(&db, event_id).await;
        assert_eq!(fights.len(), 1);
        assert_eq!(fights[0].id, merged_id);
        assert_eq!(fights[0].grouping_method, "automatic");
        assert_eq!(
            fight_battle::Entity::find()
                .filter(fight_battle::Column::FightId.eq(merged_id))
                .count(&db)
                .await
                .expect("segment count should succeed"),
            2
        );
        assert_eq!(
            fight::Entity::find()
                .filter(fight::Column::EventId.is_null())
                .count(&db)
                .await
                .expect("fight count should succeed"),
            0
        );
    }
}
