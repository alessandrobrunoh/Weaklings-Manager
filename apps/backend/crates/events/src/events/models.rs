//! Request/response DTOs and view models for the events module.

use sea_orm::prelude::Decimal;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::lifecycle::EffectRef;

use backend_battles::fight_analytics::service::{FightAggregateStats, FightOutcomeView};
use backend_entities::battles::BattleLossEstimate;
use backend_entities::status::comps::BuildRole;

/// Filters for listing events.
#[derive(Debug, Clone, Deserialize, ToSchema, Default)]
pub struct EventFilters {
    /// Filter by event title (case-insensitive partial match).
    pub search: Option<String>,
    /// Filter by start date (inclusive).
    pub date_from: Option<String>,
    /// Filter by end date (inclusive).
    pub date_to: Option<String>,
    /// Filter by session status (`scheduled`, `live`, `stopped`, `auto_stopped`, `cancelled`).
    pub status: Option<String>,
    /// Sort column. Allowed: `start_time_utc`/`event_date_utc` (default), `mass_time_utc`, `title`, `created_at`, `status`.
    pub sort: Option<String>,
    /// Sort direction: `asc` or `desc`. Defaults to `asc` for the date column.
    pub order: Option<String>,
    /// When `true`, only archived events. When omitted or `false`, only active events.
    #[serde(
        default,
        deserialize_with = "backend_core::serde_helpers::optional_bool_from_string_or_bool"
    )]
    pub archived: Option<bool>,
}

/// Counts over every non-archived event, independent of list pagination.
#[derive(Debug, Serialize, Clone, Default, PartialEq, Eq, ToSchema)]
pub struct EventSummary {
    /// All non-archived events.
    #[schema(example = 42)]
    pub total: u64,
    /// Non-archived events whose session is `live`.
    #[schema(example = 1)]
    pub live: u64,
    /// Non-archived events whose session is `scheduled`.
    #[schema(example = 5)]
    pub scheduled: u64,
    /// Non-archived events flagged as a call to arms.
    #[schema(example = 2)]
    pub call_to_arms: u64,
}

/// Aggregated performance metrics for an event or composition.
#[derive(Debug, Serialize, Clone, Default, ToSchema)]
pub struct BattlePerformanceStats {
    /// Total battles (distinct Fights) linked to the analytical scope.
    pub total_battles: i64,
    /// Battles won by the configured guild (Fight outcome `"victory"`).
    pub wins: i64,
    /// Battles lost by the configured guild (Fight outcome `"defeat"`). A `"draw"` or
    /// `"unknown"`-outcome fight counts toward `total_battles` but neither `wins` nor `losses`.
    pub losses: i64,
    /// Win percentage in the `0..=100` range.
    pub win_rate: f64,
    /// Kills scored by the configured guild.
    pub total_kills: i64,
    /// Deaths suffered by the configured guild.
    pub total_deaths: i64,
    /// Kill/death ratio. Uses kills as-is when deaths are zero.
    pub kill_death_ratio: f64,
    /// Kill fame scored by the configured guild.
    pub total_kill_fame: i64,
    /// Average guild player count across linked battles.
    pub average_guild_players: f64,
    /// Most frequent or highest-impact opponents faced in this scope.
    pub top_opponents: Vec<OpponentPerformanceView>,
}

/// Opponent rollup for event and comp analytics.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct OpponentPerformanceView {
    /// `AlbionBB` guild id when available.
    pub guild_id: Option<String>,
    /// Human-readable guild name when available.
    pub guild_name: String,
    /// Number of distinct Fights against this opponent (a multi-segment Fight counts once, the
    /// same unit as `total_battles`). Includes Fights whose outcome is `"draw"` or `"unknown"`:
    /// we did fight this guild, even when neither `wins` nor `losses` can honestly claim the
    /// result.
    pub battles: i64,
    /// Fights won against this opponent (Fight outcome `"victory"`), counted once per Fight.
    pub wins: i64,
    /// Fights lost against this opponent (Fight outcome `"defeat"`), counted once per Fight.
    pub losses: i64,
    /// Kill fame scored by our side (own guild plus allies) in these matchups, summed over every
    /// segment.
    pub guild_kill_fame: i64,
    /// Kill fame scored by the opponent in these matchups.
    pub opponent_kill_fame: i64,
}
/// Battle numbers attributed to the players who actually ran one build version.
///
/// These are per-player figures pulled out of the stored battle snapshots, not event totals, so two
/// builds in the same fight get different numbers.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[schema(example = json!({
    "events": 12,
    "battles": 31,
    "matched_players": 96,
    "wins": 19,
    "losses": 12,
    "kills": 214,
    "deaths": 88,
    "kill_fame": 41_200_000,
    "death_fame": 9_100_000
}))]
pub struct BuildBattleStats {
    /// Events this build version was signed up for that produced at least one battle.
    pub events: i64,
    /// Battles across those events.
    pub battles: i64,
    /// Signed-up players found by name in a battle snapshot. The sample size behind every other
    /// number here.
    pub matched_players: i64,
    /// Battles the guild won, of those the build appeared in.
    pub wins: i64,
    /// Battles the guild lost, of those the build appeared in.
    pub losses: i64,
    /// Kills by the players running this build.
    pub kills: i64,
    /// Deaths of the players running this build.
    pub deaths: i64,
    /// Kill fame earned by the players running this build.
    pub kill_fame: i64,
    /// Death fame given away by the players running this build.
    pub death_fame: i64,
}

/// How one build version has performed, with the coverage caveats stated rather than hidden.
///
/// `stats` is `None` — not a row of zeros — when the version has no battle data, so "never used"
/// stays distinguishable from "used and lost every time".
#[derive(Debug, Clone, Serialize, ToSchema)]
#[schema(example = json!({
    "build_id": 12,
    "build_name": "Pole Hammer",
    "version": 2,
    "signups_as_primary": 84,
    "signups_as_secondary": 12,
    "players_without_an_albion_link": 7,
    "stats": null
}))]
pub struct BuildPerformanceView {
    /// The build version these numbers describe.
    pub build_id: i64,
    /// The build's name, shared by every version in its group.
    pub build_name: String,
    /// Version number within the `(name, category)` group.
    pub version: i32,
    /// Sign-ups that named this build as the primary.
    pub signups_as_primary: i64,
    /// Sign-ups that named this build as the secondary.
    pub signups_as_secondary: i64,
    /// Signed-up players with no linked Albion account. They cannot be found in a battle snapshot,
    /// so they are excluded from `stats` — surfaced here so a thin sample is visibly thin.
    pub players_without_an_albion_link: i64,
    /// `None` when no battle data exists for this version.
    pub stats: Option<BuildBattleStats>,
}

/// Historical performance of a comp across linked event sessions.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct CompPerformanceView {
    /// Composition identifier used by the events.
    pub comp_id: i64,
    /// Composition display name.
    pub comp_name: String,
    /// Number of events that currently have at least one linked battle.
    pub events_with_battles: i64,
    /// Aggregated battle performance for all events using this comp.
    pub stats: BattlePerformanceStats,
}

/// Aggregated loot split metrics linked to an event.
#[derive(Debug, Serialize, Clone, Default, ToSchema)]
pub struct EventSplitStats {
    /// Number of splits linked to the event.
    pub total_splits: i64,
    /// Splits still awaiting officer closure.
    pub pending_splits: i64,
    /// Splits completed and credited to participants.
    pub completed_splits: i64,
    /// Splits marked as not completed.
    pub not_completed_splits: i64,
    /// Splits marked as lost.
    pub lost_splits: i64,
    /// Sum of estimated market values across linked splits.
    #[schema(value_type = String, example = "1000000.00")]
    pub estimated_market_value: Decimal,
    /// Sum of repair deductions across linked splits.
    #[schema(value_type = String, example = "25000.00")]
    pub repair_value: Decimal,
    /// Sum of bags/consumables values across linked splits.
    #[schema(value_type = String, example = "50000.00")]
    pub bags_value: Decimal,
    /// Sum of completed net payouts.
    #[schema(value_type = String, example = "1025000.00")]
    pub completed_net_value: Decimal,
    /// Number of participant rows across linked splits.
    pub participant_entries: i64,
}

/// Whether the caller may manage a specific event (start/stop/cancel/ping).
///
/// Mirrors [`super::router::require_event_management_authority`] so clients can
/// render controls and replies by capability instead of guessing from roles.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventManagementAuthorityView {
    /// True when the caller created the event.
    pub is_organizer: bool,
    /// True when the caller may start, stop, cancel, reopen, or ping the event.
    pub can_manage: bool,
    /// The permission that grants management authority to non-organizers.
    #[schema(example = "events.edit")]
    pub required_permission: String,
}

/// Response of the lifecycle routes (start, stop, cancel, uncancel, remind): the event as the
/// API renders it after the request, plus the Discord effects this request wrote. The effects
/// are what the bot executes; an empty list means the request changed nothing.
#[derive(Debug, Serialize, ToSchema)]
pub struct EventEffectsResponse {
    /// Indicates the outcome of the request, always "success".
    pub status: String,
    /// The event as the API renders it after the request.
    pub data: EventView,
    /// Discord effects written by this request, in the order they were written.
    pub effects: Vec<EffectRef>,
}

impl EventEffectsResponse {
    /// Wraps the event and its effects in the success envelope.
    #[must_use]
    pub fn new(data: EventView, effects: Vec<EffectRef>) -> Self {
        Self {
            status: "success".to_owned(),
            data,
            effects,
        }
    }
}

/// A Discord role an event announcement can ping.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventDiscordRoleView {
    /// Discord role snowflake.
    pub id: String,
    /// Role name shown in the picker.
    pub name: String,
    /// Discord hierarchy position; higher roles have a greater position.
    pub position: i32,
    /// Whether Discord manages this role and prevents manual assignment.
    pub managed: bool,
    /// True for the configured Community role: pinging it makes the event a Community event.
    pub community: bool,
    /// True for the guild's event role: a Guild event pings it by default, a Community event
    /// always does.
    pub guild: bool,
    /// True for the alliance members role: a Community event always pings it.
    pub alliance: bool,
}

/// General details of an event.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventView {
    /// The unique identifier of the event.
    #[schema(example = 1)]
    pub id: i64,
    /// The title of the event.
    pub title: String,
    /// An optional description of the event.
    pub description: Option<String>,
    /// Whether this event is a priority call-to-arms announcement.
    pub call_to_arms: bool,
    /// Discord publication: `calendar`, `message`, or `forum`.
    pub discord_delivery: String,
    /// Event kind: `organized` or `flash` (binary participation, no comp).
    pub event_kind: String,
    /// Who the event is for: `guild` or `community`. Read only: decided at creation, it picks the
    /// announcement channel and the voice category. A Community event pings the Guild, Alliance
    /// and Community roles.
    pub audience: String,
    /// Minimum sets each member brings, such as `1` or `1+2` (on you, then spares). Organized
    /// events only; `None` says nothing about sets.
    pub min_sets: Option<String>,
    /// Discord role IDs mentioned by this event's announcement, in stable order.
    pub discord_role_ids: Vec<String>,
    /// Whether this event enables automatic and manual regear processing.
    pub regear: bool,
    /// The base composition ID, or `None` for flash masses.
    #[schema(example = 10)]
    pub comp_id: Option<i64>,
    /// The name of the base composition, or `None` for flash masses.
    pub comp_name: Option<String>,
    /// Optional signup threshold that advances through comp expansions without blocking signups.
    pub player_cap: Option<i64>,
    /// The ID of the user who created this event.
    #[schema(example = 1)]
    pub created_by: i64,
    /// The username of the user who created this event.
    pub created_by_username: String,
    /// Member who calls the event; Caller's Cut on the linked split follows it. Defaults to the
    /// creator.
    #[schema(example = 1)]
    pub caller_user_id: i64,
    /// Compatibility alias for `start_time_utc`.
    pub event_date_utc: String,
    /// The mass announcement time in UTC.
    pub mass_time_utc: String,
    /// The automatic event start time in UTC.
    pub start_time_utc: String,
    /// The timestamp when the event was created.
    pub created_at: String,
    /// The timestamp when the event was last updated.
    pub updated_at: String,
    /// Monotonic roster revision. Discord uses it to refresh the announcement card.
    pub roster_version: i64,
    /// Session status: `scheduled` | `live` | `stopped` | `auto_stopped` | `cancelled`.
    pub status: String,
    /// When the session went live (RFC3339), if ever.
    pub started_at: Option<String>,
    /// When the session was stopped (RFC3339), if ever.
    pub stopped_at: Option<String>,
    /// Hard deadline (RFC3339) after which the session auto-stops.
    pub auto_stop_deadline: Option<String>,
    /// Discord voice channel created for this live event, if any.
    pub discord_voice_channel_id: Option<String>,
    /// Linker status: `pending` | `in_progress` | `completed` | `failed`.
    pub link_status: String,
    /// Number of `AlbionBB` fetch attempts performed by the linker.
    pub link_attempts: i64,
    /// Last error message recorded by the linker, if any.
    pub link_last_error: Option<String>,
    /// When battle linking was definitively concluded (RFC3339), if ever.
    pub link_battles_completed_at: Option<String>,
    /// When this event was archived. `None` means it is listed as active.
    pub archived_at: Option<String>,
    /// When true, Discord announcements also post on the alliance events channel.
    pub ping_alliance: bool,
    /// Alliance Discord announcement message id, if posted.
    pub alliance_discord_message_id: Option<String>,
    /// Whether this event requests a post in the configured VOD forum.
    pub vod_forum_post_enabled: bool,
    /// Durable delivery state for the VOD forum post.
    pub vod_forum_post_status: String,
    /// Discord thread ID when the VOD forum post was recorded as created.
    pub vod_forum_thread_id: Option<String>,
    /// Alliance Discord events channel, filled when `ping_alliance` is true.
    pub alliance_discord_channel_id: Option<String>,
    /// Alliance Discord roles to ping, filled from the alliance tenant settings.
    #[serde(default)]
    pub alliance_discord_role_ids: Vec<String>,
    /// Origin guild tenant id for API calls triggered from alliance Discord.
    pub origin_guild_id: Option<String>,
    /// Tenant that owns the event when this view is a link to another tenant's event; absent on
    /// events this tenant owns.
    pub source_tenant_id: Option<String>,
    /// The event's id in [`Self::source_tenant_id`]; absent on events this tenant owns.
    pub source_event_id: Option<i64>,
    /// Display name of [`Self::source_tenant_id`], filled on the detail and list views of a link.
    #[serde(default)]
    pub source_tenant_name: Option<String>,
    /// True when this view is a link to an event owned by another tenant (the alliance hub of a
    /// guild event, or a member guild of an alliance event). Roster, signups, comp, split and VOD
    /// live on the owning event; requests addressed to the link are served by it.
    #[serde(default)]
    pub is_link: bool,
}

/// Cheap fingerprint the Discord poller uses to skip full event-detail hydration.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventRevision {
    /// Event id.
    pub id: i64,
    /// Monotonic roster revision.
    pub roster_version: i64,
    /// Timestamp changed when event content or lifecycle fields are updated.
    pub updated_at: String,
    /// Session status.
    pub status: String,
    /// When this event was archived. `None` means it is listed as active.
    pub archived_at: Option<String>,
}

/// Details of a participant in an event.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventParticipantView {
    /// The unique database user ID of the participant.
    #[schema(example = 2)]
    pub user_id: i64,
    /// The username of the participant.
    pub username: String,
    /// The participant's Discord user ID, if their account is linked. Lets a caller (the bot, in
    /// particular) tell "this is me" apart from every other participant without a numeric
    /// `user_id` neither side already has in hand.
    pub discord_id: Option<String>,
    /// The primary build ID chosen by the participant, or `None` for the unlimited `Fill` role.
    #[schema(example = 5)]
    pub primary_build_id: Option<i64>,
    /// The name of the primary build, or `Fill` for the virtual assignment.
    pub primary_build_name: String,
    /// The optional secondary build ID.
    #[schema(example = 7)]
    pub secondary_build_id: Option<i64>,
    /// The name of the secondary build (if any).
    pub secondary_build_name: Option<String>,
    /// The optional third build choice.
    #[schema(example = 9)]
    pub tertiary_build_id: Option<i64>,
    /// The name of the third build choice (if any).
    pub tertiary_build_name: Option<String>,
    /// Seat assignment build, when an officer has placed this member on the roster.
    pub assigned_build_id: Option<i64>,
    /// Display name of [`Self::assigned_build_id`].
    pub assigned_build_name: Option<String>,
    /// The member guild this participant signed up for. Only set on linked (alliance) events,
    /// identically on the origin and every copy; `None` for legacy or unattributed signups and on
    /// events that are not linked.
    pub guild: Option<super::attribution::ParticipationGuild>,
    /// The weapons this participant declared and the ones an officer locked for them, so the
    /// board can warn when a seat's weapon is not one of theirs.
    pub weapons: Vec<ParticipantWeaponView>,
}

/// One weapon row of an event participant: a declared level and/or an officer lock.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct ParticipantWeaponView {
    /// Canonical weapon key, for example `weapon:2H_POLEHAMMER`.
    pub weapon_key: String,
    /// The level the participant declared, or `None` when the row only carries an officer lock.
    pub proficiency: Option<backend_identity::users::weapons::WeaponProficiency>,
    /// Whether an officer locked this weapon for the participant.
    pub locked: bool,
    /// Whether an officer certified that the participant can play this weapon.
    pub certified: bool,
}

/// A battle linked to an event session.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventBattleView {
    /// Row id in `event_battles`.
    pub id: i64,
    /// `AlbionBB` opaque battle id.
    pub albionbb_battle_id: String,
    /// When the battle started (RFC3339).
    pub battle_started_at: String,
    /// Number of players on our side seen in this battle: the configured guild plus its allies,
    /// summed.
    pub guild_players_count: i32,
    /// Total players in the battle (across all guilds), if known.
    pub battle_total_players: Option<i32>,
    /// When this row was last refreshed from `AlbionBB` (RFC3339).
    pub fetched_at: String,
    /// Kills scored by our side (the configured guild plus its allies, summed).
    pub guild_kills: i64,
    /// Deaths suffered by our side (the configured guild plus its allies, summed).
    pub guild_deaths: i64,
    /// Kill fame scored by our side (the configured guild plus its allies, summed).
    pub guild_kill_fame: i64,
    /// This battle segment's canonical Fight outcome: `"victory"`, `"defeat"`, `"draw"`, or
    /// `"unknown"` when the segment has no linked Fight yet.
    ///
    /// This is a **Fight-level** verdict, not a per-segment one: `AlbionBB` can split one real
    /// engagement into several battle segments, and every segment belonging to the same
    /// multi-segment Fight reports the same value here on purpose — they are the same
    /// engagement. Previously this field was `is_win: bool`; that type could not honestly
    /// represent `"draw"`/`"unknown"` (every non-win silently read as a loss), which is why it
    /// changed shape instead of just swapping its source column.
    pub outcome: String,
    /// Main opponent guild ID by kill fame, if known.
    pub opponent_guild_id: Option<String>,
    /// Main opponent guild name by kill fame, if known.
    pub opponent_guild_name: Option<String>,
    /// Main opponent player count, if known.
    pub opponent_players_count: Option<i32>,
    /// Main opponent kills, if known.
    pub opponent_kills: Option<i64>,
    /// Main opponent deaths, if known.
    pub opponent_deaths: Option<i64>,
    /// Main opponent kill fame, if known.
    pub opponent_kill_fame: Option<i64>,
}

/// One canonical real-world fight, composed of one or more `AlbionBB` battle segments.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventFightView {
    /// Canonical Fight database ID.
    pub id: i64,
    /// When the first segment began (RFC3339).
    pub started_at: String,
    /// When the latest known segment ended, if supplied by `AlbionBB`.
    pub ended_at: Option<String>,
    /// `seeded`, `automatic`, or later `manual` grouping provenance.
    pub grouping_method: String,
    /// Evidence score used by automatic grouping.
    pub grouping_confidence: f64,
    /// Whether this grouping needs officer review.
    pub needs_review: bool,
    /// Technical `AlbionBB` battle IDs that make up this Fight, in sequence.
    pub battle_ids: Vec<String>,
    /// The Fight's stored outcome (`fights.outcome`), the same value `stats.wins`/`losses` and
    /// every battle's `outcome` are built from, and the same shape `GET /api/fights` returns.
    pub outcome: FightOutcomeView,
    /// Friendly-side combat totals from the Fight's `fight_stats` rollup. Absent until the
    /// Fight's analytics have been computed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<FightAggregateStats>,
    /// Number of persisted battle segments in this Fight.
    pub segment_count: i64,
    /// Distinct friendly players across the Fight's segments (our guild plus allies). Absent
    /// until the Fight's analytics have been computed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_players: Option<i64>,
    /// Friendly kills summed across segments. Absent until analytics have been computed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_kills: Option<i64>,
    /// Friendly kill fame summed across segments. Absent until analytics have been computed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_fame: Option<i64>,
}

/// A role available on an event roster.
///
/// The first entry is always the virtual `Fill` role. It has no database ID or
/// build and represents unlimited-capacity flexible assignments.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventRosterRoleView {
    /// Persisted role ID. `None` for the virtual `Fill` role.
    #[schema(example = 42)]
    pub id: Option<i64>,
    /// Build ID assigned to this extra role. `None` for `Fill`.
    #[schema(example = 5)]
    pub build_id: Option<i64>,
    /// Display name of the role or build.
    #[schema(example = "Fill")]
    pub name: String,
    /// Whether this is the automatic unlimited-capacity Fill role.
    pub is_fill: bool,
    /// `weapon:{BASE}` of the build's main-hand weapon, when it has one. Always `None` for `Fill`.
    pub weapon_key: Option<String>,
    /// Party whose seats this role extends. `None` for the virtual `Fill` role, which belongs to
    /// no party.
    pub party_id: Option<i64>,
}

/// A concrete build available for the next event signup.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventCompBuildView {
    /// Build identifier in the active comp snapshot.
    pub build_id: i64,
    /// Human-readable build name.
    pub name: String,
    /// Number of slots this build contributes to the active comp.
    pub quantity: i32,
}

/// A concrete build selectable while joining an event.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventSignupBuildView {
    /// Build identifier submitted to `POST /api/events/{id}/participate`.
    pub build_id: i64,
    /// Human-readable build name.
    pub name: String,
    /// Role category used by the Discord role-selection menu.
    pub role: BuildRole,
    /// Available slots from the prospective comp snapshot plus extra event roster slots.
    pub quantity: i32,
    /// `weapon:{BASE}` of the build's main-hand weapon, when it has one. A build without a
    /// weapon (a battle mount) is never gated.
    pub weapon_key: Option<String>,
    /// Tier-less display name of [`Self::weapon_key`].
    pub weapon_name: Option<String>,
    /// Whether the requesting member may pick this build for themselves.
    pub availability: SignupAvailability,
}

/// Whether a member's weapons allow them to pick a build for themselves.
///
/// Only self-service signup is gated; an officer can still put anyone on any build.
#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SignupAvailability {
    /// The build can be picked: its weapon is declared, or the member has no declarations yet,
    /// or the build carries no weapon.
    Allowed,
    /// The member declared weapons and this build's weapon is not one of them.
    NotDeclared,
    /// An officer locked this build's weapon for the member.
    Locked,
}

/// The builds one party offers to a member signing up.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventSignupPartyView {
    /// Party identifier.
    pub party_id: i64,
    /// 1-based order of the party inside the event.
    pub position: i32,
    /// Optional party label.
    pub name: Option<String>,
    /// Name of the party's effective comp.
    pub comp_name: String,
    /// Builds the party offers, with the party's own quantities.
    pub builds: Vec<EventSignupBuildView>,
}

/// The server-authoritative choices presented to a member before they select a concrete build.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventSignupOptionsView {
    /// The comp tier that would be active for a new concrete signup by this member.
    pub active_comp_id: i64,
    /// Human-readable name of the prospective comp tier.
    pub active_comp_name: String,
    /// Concrete build capacity of the prospective comp tier.
    pub active_comp_capacity: i64,
    /// Whether the requesting member is already on the roster and therefore does not increment
    /// the prospective threshold merely by opening the menu.
    pub is_already_registered: bool,
    /// Concrete builds available to select, including event-specific extra roster slots. The
    /// union over every party, quantities summed.
    pub builds: Vec<EventSignupBuildView>,
    /// The same builds grouped by party, in party order. Each build's `quantity` counts only that
    /// party's seats.
    pub parties: Vec<EventSignupPartyView>,
    /// Whether the member declared at least one weapon. When `false`, self-service signup is not
    /// limited to declared weapons (only to weapons an officer did not lock for them).
    pub has_declared_weapons: bool,
}

/// Full details of an event including active comp details and participants list.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventDetailView {
    /// The basic event view details.
    #[serde(flatten)]
    pub event: EventView,
    /// The active composition ID (might be base or variant depending on count).
    /// `None` for flash masses.
    #[schema(example = 11)]
    pub active_comp_id: Option<i64>,
    /// The name of the active composition, or `None` for flash masses.
    pub active_comp_name: Option<String>,
    /// The total capacity of the active composition, or `None` for flash masses.
    #[schema(example = 25)]
    pub active_comp_capacity: Option<i64>,
    /// Available roster roles. `Fill` is always first and has unlimited capacity.
    pub roster_roles: Vec<EventRosterRoleView>,
    /// The event's parties in order. Empty for flash masses.
    pub parties: Vec<EventPartyView>,
    /// Every build and quantity across the parties' effective comps, including empty slots.
    pub comp_builds: Vec<EventCompBuildView>,
    /// The list of registered participants.
    pub participants: Vec<EventParticipantView>,
    /// Canonical fights linked to this event. Each contains one or more raw Battle segments.
    pub fights: Vec<EventFightView>,
    /// Raw Battle segments retained for compatibility and traceability.
    pub battles: Vec<EventBattleView>,
    /// Aggregated event outcome and fight performance.
    pub stats: BattlePerformanceStats,
    /// Market-based equipment loss estimates aggregated from persisted battle snapshots.
    pub estimated_losses: BattleLossEstimate,
    /// Loot splits connected to this event.
    pub splits: Vec<backend_splits::models::SplitSummary>,
    /// Aggregated split economy statistics.
    pub split_stats: EventSplitStats,
}

/// Request body used by officers to define the exact battles linked to an event.
///
/// Replacing the full list supports the valid `0+ battles` model: an empty array explicitly means
/// the event currently has no battle evidence attached, while one or more IDs become the battle set
/// used by analytics.
///
/// # Example
/// ```rust,ignore
/// # use backend_events::events::models::UpdateEventBattlesRequest;
/// let request = UpdateEventBattlesRequest {
///     battle_ids: vec!["123456789".to_string()],
/// };
/// assert_eq!(request.battle_ids.len(), 1);
/// ```
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({ "battle_ids": ["123456789", "123456790"] }))]
pub struct UpdateEventBattlesRequest {
    /// `AlbionBB` battle IDs to attach. Empty list removes every linked battle from the event.
    pub battle_ids: Vec<String>,
}

/// A persisted event roster snapshot.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventRosterView {
    pub event_id: i64,
    pub roster_version: i64,
    /// Effective comp of the first party.
    pub active_comp_id: i64,
    /// The event's parties in order, with fill counts and role summaries.
    pub parties: Vec<EventPartyView>,
    pub seats: Vec<EventRosterSeatView>,
    pub bench: Vec<EventParticipantView>,
}

/// How many seats of one role a party has.
#[derive(Debug, Serialize, Clone, PartialEq, Eq, ToSchema)]
pub struct EventPartyRoleCount {
    /// Build role (`tank`, `healer`, `support`, `dps`, `brawler`, `battle_mount`).
    pub role: String,
    /// Seats of that role in the party, extra roles included.
    pub count: i32,
}

/// One party of an event: a comp, an optional label and its seat summary.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventPartyView {
    /// Party identifier; seat keys embed it.
    pub id: i64,
    /// 1-based order of the party inside the event.
    pub position: i32,
    /// Optional label ("Clap", "Brawl").
    pub name: Option<String>,
    /// The comp stored on the party.
    pub comp_id: i64,
    /// The comp whose seats the party currently has. Equals `comp_id` unless the event has a
    /// single party, whose comp can switch to a larger variant as people sign up.
    pub active_comp_id: i64,
    /// Name of the effective comp.
    pub comp_name: String,
    /// Comp seats plus the party's extra roles.
    pub seat_count: i32,
    /// Seats of the party that currently have someone on them.
    pub filled_count: i32,
    /// Board party numbers the party spans (a comp over 20 seats spans several).
    pub board_party_numbers: Vec<i32>,
    /// Seat counts per role, in the order tank, healer, support, dps, brawler, battle_mount.
    pub role_counts: Vec<EventPartyRoleCount>,
}

/// A canonical seat in the active composition.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventRosterSeatView {
    /// Stable key `party:{party_id}:build:{build_id}:{n}`.
    pub key: String,
    /// Party the seat belongs to.
    pub party_id: i64,
    /// Label of that party, if it has one.
    pub party_name: Option<String>,
    /// 1-based order of that party inside the event.
    pub party_position: i32,
    /// Board party number: continues across the event's parties, 20 seats each.
    pub party_number: i32,
    pub position: i32,
    pub build_id: i64,
    pub build_name: String,
    pub build_version: i32,
    pub role: String,
    /// `weapon:{BASE}` of the seat build's main-hand weapon, when it has one.
    pub weapon_key: Option<String>,
    pub participant: Option<EventParticipantView>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct AssignRosterSeatRequest {
    pub user_id: i64,
    pub expected_roster_version: i64,
}
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct RosterVersionRequest {
    pub expected_roster_version: i64,
    /// How to pick a seat for each unassigned participant. Omitted means `greedy` — today's
    /// first-fit-in-signup-order behaviour — so existing clients see no change in outcome.
    #[serde(default)]
    pub strategy: Option<backend_combat::fit::FitStrategy>,
}
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct SwapRosterSeatsRequest {
    pub source_seat_key: String,
    pub target_seat_key: String,
    pub expected_roster_version: i64,
}

/// Request body to add an existing build as an extra roster role for an event.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({ "build_id": 5 }))]
pub struct CreateEventRosterRoleRequest {
    /// Existing build to make available as an event-specific roster role.
    #[schema(example = 5)]
    pub build_id: i64,
    /// Party that gets the extra seat. Defaults to the event's last party.
    #[serde(default)]
    pub party_id: Option<i64>,
}

/// Request body to add a party to an event.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({ "comp_id": 3, "name": "Brawl", "expected_roster_version": 4 }))]
pub struct CreateEventPartyRequest {
    /// Comp the new party is built from.
    pub comp_id: i64,
    /// Optional label for the party.
    #[serde(default)]
    pub name: Option<String>,
    /// Roster version the client last saw.
    pub expected_roster_version: i64,
}

/// Request body to change a party's comp and/or label.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({ "comp_id": 3, "name": "Clap", "expected_roster_version": 4 }))]
pub struct UpdateEventPartyRequest {
    /// New comp. Members whose seat still exists in it keep that seat; the rest return to the
    /// waiting list.
    #[serde(default)]
    pub comp_id: Option<i64>,
    /// New label. An empty string clears it.
    #[serde(default)]
    pub name: Option<String>,
    /// Roster version the client last saw.
    pub expected_roster_version: i64,
}

/// Request body to remove a party.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct DeleteEventPartyRequest {
    /// Roster version the client last saw.
    pub expected_roster_version: i64,
}

/// Request body to reorder an event's parties.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct ReorderEventPartiesRequest {
    /// Every party id of the event, in the wanted order.
    pub party_ids: Vec<i64>,
    /// Roster version the client last saw.
    pub expected_roster_version: i64,
}

/// A roster after a party change, with how many members lost their seat.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct EventPartyChangeView {
    /// The roster after the change.
    pub roster: EventRosterView,
    /// Members whose seat no longer exists and who went back to the waiting list.
    pub unseated_count: i32,
}

/// Request body to create a new event.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "title": "ZvZ Castle Fight",
    "description": "Weekly Castle Fight. Be on time!",
    "call_to_arms": false,
    "comp_id": 1,
    "mass_time_utc": "2026-07-20T19:30:00Z",
    "start_time_utc": "2026-07-20T20:00:00Z"
}))]
pub struct CreateEventRequest {
    /// The title of the event.
    pub title: String,
    /// An optional description of the event.
    pub description: Option<String>,
    /// Whether this event is a priority call-to-arms announcement (default: false).
    #[serde(default)]
    pub call_to_arms: bool,
    /// Whether this event enables automatic and manual regear processing.
    #[serde(default)]
    pub regear: bool,
    /// Event kind: `organized` (default; full comp/roster) or `flash` (binary
    /// participation, no comp). Flash is never inferred from a missing comp.
    #[serde(default)]
    pub event_kind: Option<String>,
    /// Who the event is for: `guild` or `community`. Omit to derive it from the pinged roles
    /// (Community when they include the Community role). A Community event always pings the
    /// Guild, Alliance and Community roles that are configured; a Call to Arms is always Guild.
    #[serde(default)]
    pub audience: Option<String>,
    /// Minimum sets each member brings: one to four numbers joined by `+`, such as `1` or `1+2`.
    /// Organized events only; omit or send `""` for none.
    #[serde(default)]
    pub min_sets: Option<String>,
    /// The base composition ID. Required for `organized` events and rejected
    /// for `flash` events.
    pub comp_id: Option<i64>,
    /// Optional participant threshold that preemptively advances to the next comp expansion.
    /// It is a planning value, never a hard signup limit.
    #[serde(default)]
    pub player_cap: Option<i64>,
    /// Compatibility start date/time alias. Used when the new timestamps are omitted.
    #[serde(default)]
    pub event_date_utc: Option<String>,
    /// The mass announcement date/time (UTC, RFC3339).
    #[serde(default)]
    pub mass_time_utc: Option<String>,
    /// The automatic start date/time (UTC, RFC3339).
    #[serde(default)]
    pub start_time_utc: Option<String>,
    /// Discord role snowflakes to mention in the event announcement.
    #[serde(default)]
    pub discord_role_ids: Vec<String>,
    /// Also create an empty loot split already linked to this event.
    ///
    /// Saves the officer from creating the split by hand after the fight and
    /// remembering to attach it. The split starts at zero with no participants;
    /// its roster fills from the event's sign-ups when it is next updated, so
    /// creating it up front costs nothing if the fight never happens.
    #[serde(default)]
    pub create_split: bool,
    /// Island tab for the correlated split. Required when `create_split` is true.
    ///
    /// On a guild tenant this is a tab of the guild's own catalog. On an alliance tenant it is a
    /// tab of the member guild named by `origin_guild_id` (islands exist only in guilds).
    #[schema(example = 10)]
    pub island_tab_id: Option<i64>,
    /// Discord guild tenant id that owns `island_tab_id`. Alliance tenants only.
    ///
    /// Required with `create_split` on an alliance tenant, where the tab is resolved in that
    /// member guild's catalog (the guild must be an active member of the alliance). Rejected on
    /// a guild tenant, whose tab always comes from its own catalog.
    #[serde(default)]
    #[schema(example = "123456789012345678")]
    pub origin_guild_id: Option<String>,
    /// Also ping the alliance Discord events channel (guild events only; default off).
    #[serde(default)]
    pub ping_alliance: bool,
    /// Create a VOD forum post for members to reply to with video links (default: false).
    #[serde(default = "default_vod_forum_post_enabled")]
    pub vod_forum_post_enabled: bool,
    /// `calendar`, `message`, or `forum`. Missing values keep the channel-message path.
    #[serde(default = "default_discord_delivery")]
    pub discord_delivery: String,
}

fn default_vod_forum_post_enabled() -> bool {
    false
}

fn default_discord_delivery() -> String {
    "message".to_string()
}

/// Discord voice channel created by the bot for a live event.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct SetEventVoiceChannelRequest {
    /// Discord channel snowflake.
    pub channel_id: String,
}

/// Request body to update an existing event.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "title": "ZvZ Castle Fight (Updated Time)",
    "mass_time_utc": "2026-07-20T20:00:00Z",
    "start_time_utc": "2026-07-20T20:30:00Z"
}))]
pub struct UpdateEventRequest {
    /// The new title of the event.
    pub title: Option<String>,
    /// The new description of the event.
    pub description: Option<String>,
    /// Whether this event should be treated as a call-to-arms announcement.
    pub call_to_arms: Option<bool>,
    /// Whether this event enables automatic and manual regear processing.
    pub regear: Option<bool>,
    /// Minimum sets each member brings, such as `1` or `1+2`. Send `""` to clear.
    pub min_sets: Option<String>,
    /// Member who calls the event (Caller's Cut on the linked split). `0` resets to the creator.
    pub caller_user_id: Option<i64>,
    /// The new base composition ID.
    pub comp_id: Option<i64>,
    /// Compatibility start date/time alias.
    pub event_date_utc: Option<String>,
    /// The new mass announcement date/time (UTC, RFC3339).
    pub mass_time_utc: Option<String>,
    /// The new automatic start date/time (UTC, RFC3339).
    pub start_time_utc: Option<String>,
    /// Also ping the alliance Discord events channel.
    pub ping_alliance: Option<bool>,
    /// Alliance Discord announcement message id written by the bot after posting.
    pub alliance_discord_message_id: Option<String>,
}

/// Request body to participate in an event or update participation builds.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "primary_build_id": 5,
    "secondary_build_id": 7
}))]
pub struct ParticipateEventRequest {
    /// The primary build ID chosen (must have a slot in the active comp or an extra roster role),
    /// or `None` for the unlimited virtual `Fill` role.
    pub primary_build_id: Option<i64>,
    /// The optional backup/secondary build ID (must be in the active comp or extra roster roles).
    pub secondary_build_id: Option<i64>,
}

/// Most builds a member may pick when signing up: first, second and third choice.
pub const MAX_SIGNUP_BUILD_CHOICES: usize = 3;

/// Wire body of `POST /api/events/{id}/participate`.
///
/// `build_ids` is the member's builds in priority order (first, second, third); an empty list is
/// the virtual `Fill` role. Older clients send `primary_build_id` / `secondary_build_id` instead:
/// that form keeps the stored third choice unless it now repeats one of the two. The two forms
/// cannot be mixed.
#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[schema(example = json!({
    "build_ids": [5, 7, 9]
}))]
pub struct ParticipateEventChoicesRequest {
    /// Legacy first choice, or `None` for `Fill`. Must be absent when `build_ids` is sent.
    #[serde(default)]
    pub primary_build_id: Option<i64>,
    /// Legacy second choice.
    #[serde(default)]
    pub secondary_build_id: Option<i64>,
    /// Up to three distinct build ids, first choice first. Each must have a seat in the event's
    /// comps or extra roster roles. `[]` signs up as `Fill`.
    #[serde(default)]
    pub build_ids: Option<Vec<i64>>,
}

/// What a sign-up does with the stored third choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThirdBuildChoice {
    /// Keep the stored one (a legacy two-field request), unless it repeats the first or second.
    Keep,
    /// Replace it; `None` clears it.
    Set(Option<i64>),
}

/// A participant's build choices in priority order, as the service applies them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BuildChoices {
    /// First choice, or `None` for the virtual `Fill` role.
    pub primary: Option<i64>,
    /// Second choice.
    pub secondary: Option<i64>,
    /// Third choice.
    pub tertiary: ThirdBuildChoice,
}

impl BuildChoices {
    /// The legacy two-field form: the stored third choice is kept.
    #[must_use]
    pub fn legacy(primary: Option<i64>, secondary: Option<i64>) -> Self {
        Self {
            primary,
            secondary,
            tertiary: ThirdBuildChoice::Keep,
        }
    }

    /// An ordered list of up to [`MAX_SIGNUP_BUILD_CHOICES`] distinct builds; empty means `Fill`.
    ///
    /// # Errors
    ///
    /// `Validation` when the list is longer than three or repeats a build.
    pub fn ordered(build_ids: &[i64]) -> Result<Self, backend_core::errors::AppError> {
        if build_ids.len() > MAX_SIGNUP_BUILD_CHOICES {
            return Err(backend_core::errors::AppError::Validation(format!(
                "at most {MAX_SIGNUP_BUILD_CHOICES} builds can be chosen"
            )));
        }
        let choices = Self {
            primary: build_ids.first().copied(),
            secondary: build_ids.get(1).copied(),
            tertiary: ThirdBuildChoice::Set(build_ids.get(2).copied()),
        };
        choices.validate()?;
        Ok(choices)
    }

    /// Reads the wire body: `build_ids` when present, the legacy fields otherwise.
    ///
    /// # Errors
    ///
    /// `Validation` when both forms are sent, the list is too long, or a build repeats.
    pub fn from_request(
        req: &ParticipateEventChoicesRequest,
    ) -> Result<Self, backend_core::errors::AppError> {
        match &req.build_ids {
            Some(build_ids) => {
                if req.primary_build_id.is_some() || req.secondary_build_id.is_some() {
                    return Err(backend_core::errors::AppError::Validation(
                        "send either build_ids or primary_build_id/secondary_build_id, not both"
                            .to_owned(),
                    ));
                }
                Self::ordered(build_ids)
            }
            None => {
                let choices = Self::legacy(req.primary_build_id, req.secondary_build_id);
                choices.validate()?;
                Ok(choices)
            }
        }
    }

    /// The explicitly chosen build ids, first choice first. A kept third choice is not listed.
    #[must_use]
    pub fn explicit_ids(&self) -> Vec<i64> {
        let tertiary = match self.tertiary {
            ThirdBuildChoice::Set(id) => id,
            ThirdBuildChoice::Keep => None,
        };
        [self.primary, self.secondary, tertiary]
            .into_iter()
            .flatten()
            .collect()
    }

    /// Rejects a build chosen twice.
    ///
    /// # Errors
    ///
    /// `Validation` when two choices name the same build.
    pub fn validate(&self) -> Result<(), backend_core::errors::AppError> {
        let ids = self.explicit_ids();
        let mut seen = std::collections::HashSet::new();
        if ids.iter().all(|id| seen.insert(*id)) {
            Ok(())
        } else {
            Err(backend_core::errors::AppError::Validation(
                "each build can be chosen only once".to_owned(),
            ))
        }
    }
}

/// Request body used by event creators / officers with `events.edit` to add
/// an arbitrary guild member to an event.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "user_id": 42,
    "primary_build_id": 5,
    "secondary_build_id": 7
}))]
pub struct AddEventMemberRequest {
    /// Internal database ID of the member to add.
    pub user_id: i64,
    /// The primary build ID to assign (must have a slot in the active comp or an extra roster
    /// role), or `None` for the unlimited virtual `Fill` role.
    pub primary_build_id: Option<i64>,
    /// The optional backup/secondary build ID to assign (must be in the active comp or extra roster roles).
    pub secondary_build_id: Option<i64>,
}

/// Request body used by event creators / officers with `events.edit` to
/// forcibly set the build assignment of an arbitrary guild member.
///
/// Mirrors [`ParticipateEventRequest`] but is intended for the
/// `PUT /api/events/{id}/participants/{user_id}` compatibility route, so the
/// target user is picked from the URL instead of the session.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(example = json!({
    "primary_build_id": 5,
    "secondary_build_id": 7
}))]
pub struct SetParticipantRequest {
    /// The primary build ID to assign (must have a slot in the active comp or an extra roster
    /// role), or `None` for the unlimited virtual `Fill` role.
    pub primary_build_id: Option<i64>,
    /// The optional backup/secondary build ID to assign (must be in the active comp or extra roster roles).
    pub secondary_build_id: Option<i64>,
}
