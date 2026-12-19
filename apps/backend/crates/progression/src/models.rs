//! Request/response DTOs for the progression module.

use sea_orm::prelude::Decimal;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use backend_entities::status::progression::XpSource;

/// Public view of a season.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SeasonView {
    /// Season id.
    pub id: i64,
    /// Display name.
    pub name: String,
    /// Inclusive start, RFC 3339.
    pub starts_at: String,
    /// Inclusive end, RFC 3339.
    pub ends_at: String,
    /// Whether this is the guild's current season flag.
    pub is_active: bool,
}

/// The caller's (or a target user's) season XP snapshot.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ProgressionMeView {
    /// Active season covering `now`, if any.
    pub season: Option<SeasonView>,
    /// Current level in that season (1 when there is no account row).
    pub level: i32,
    /// Season XP.
    pub xp: i64,
    /// XP still needed for the next level (`0` at cap or with no season).
    pub xp_to_next: i64,
    /// Cumulative threshold of the next level (`0` at cap).
    pub next_level_at: i64,
    /// 1-based rank in the season by XP, `None` if no season.
    pub rank: Option<i64>,
    /// Live XP multiplier.
    #[schema(value_type = String, example = "1.0")]
    pub multiplier: Decimal,
    /// Sum of XP across every season this user has an account in.
    pub lifetime_xp: i64,
    /// Configured progression tier for the current season XP (never a permission).
    pub guild_rank: Option<GuildRankView>,
    /// The next guild rank still ahead, if any.
    pub next_guild_rank: Option<GuildRankView>,
    /// The next Guild Pass reward still ahead in the current season, if any.
    pub next_reward: Option<NextRewardView>,
}

/// The next Guild Pass reward, as the bot's `/rank` shows it.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct NextRewardView {
    pub level: i32,
    pub title: String,
    pub kind: String,
}

/// A configured progression tier; the optional Discord ID is display-only metadata.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, PartialEq, Eq)]
pub struct GuildRankView {
    pub name: String,
    /// Season level that grants the rank; the first rank is always level 1. `0` on input means
    /// "derive it from `min_xp`" (ranks saved before ranks were anchored to levels).
    #[serde(default)]
    pub min_level: i32,
    /// Season XP of `min_level` under the current curve. Derived on output, so changing the curve
    /// moves ranks and levels together; read on input only when `min_level` is missing.
    #[serde(default)]
    pub min_xp: i64,
    pub discord_role_id: Option<String>,
}

/// Input to [`super::service::ProgressionService::award`].
#[derive(Debug, Clone)]
pub struct AwardSpec {
    /// Who receives the XP.
    pub user_id: i64,
    /// Why.
    pub source: XpSource,
    /// Override the configured rate. `None` looks up the source's admin rate.
    pub base_amount: Option<i64>,
    /// Unique per season; repeats are no-ops.
    pub idempotency_key: String,
    /// Officer who forced the award, if any.
    pub actor_user_id: Option<i64>,
}

/// Result of an award attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AwardOutcome {
    /// A new ledger row was written (applied XP may still be 0 because of remainder).
    Applied {
        /// Integer XP added to the account.
        applied: i64,
        /// Level after this award.
        level: i32,
        /// Season XP after this award.
        xp: i64,
    },
    /// Same `idempotency_key` was already recorded this season.
    Duplicate,
    /// No season is both flagged active and covering `now`.
    NoActiveSeason,
    /// The source's configured rate is 0 (or a non-positive override).
    SkippedRate,
    /// The recipient left the guild or is blocked; inactive members earn no XP.
    Ineligible,
    /// A message award arrived inside the recipient's message cooldown.
    Cooldown,
}

/// One row of the admin curve preview table.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct LevelThresholdView {
    /// Level number (2+; level 1 is always 0 XP).
    pub level: i32,
    /// Cumulative XP required to reach this level.
    pub xp: i64,
}

/// Guild-wide progression knobs plus a short curve preview.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ProgressionSettingsView {
    /// `threshold(n) = round(xp_base * (n-1)^xp_exponent)`.
    pub xp_base: i32,
    /// Curve exponent.
    #[schema(value_type = String, example = "1.5")]
    pub xp_exponent: Decimal,
    /// Highest reachable level; `0` when the track has no last level.
    pub max_level: i32,
    /// XP per eligible Discord message.
    pub xp_message: i32,
    /// XP for creating an event.
    pub xp_event_create: i32,
    /// XP for verified attendance in the event's linked battles.
    pub xp_fight_attendance: i32,
    /// XP for being on the roster at stop (attendance required when battle data exists).
    pub xp_event_complete: i32,
    /// XP for a claimed VOD.
    pub xp_vod: i32,
    /// Minimum seconds between message awards for one user.
    pub message_cooldown_secs: i32,
    /// Minimum message length for message XP.
    pub message_min_chars: i32,
    /// Active-warn count that opens an admin escalation.
    pub warn_threshold: i32,
    /// Discord forum channel id for VOD threads.
    pub vod_forum_channel_id: Option<String>,
    /// Channel ids that never grant message XP.
    pub message_channel_deny_list: Vec<String>,
    /// First 20 (or `max_level`) thresholds for the admin preview table.
    pub level_preview: Vec<LevelThresholdView>,
    /// Ordered progression tiers. Discord mappings never trigger role mutations.
    pub guild_ranks: Vec<GuildRankView>,
    /// Discord channel where rare achievement unlocks are announced.
    pub discord_achievements_channel_id: Option<String>,
    /// Gestionale role ids whose holders are exempt from the Guild Pass.
    pub pass_exempt_role_ids: Vec<String>,
    /// Members exempt from the Guild Pass one by one.
    pub pass_exempt_users: Vec<PassExemptUserView>,
    /// Every gestionale role, highest priority first, for the exemption picker.
    pub pass_role_options: Vec<PassRoleOptionView>,
}

/// A gestionale role the Guild Pass can exempt.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PassRoleOptionView {
    pub role_id: String,
    pub name: String,
}

/// A member exempt from the Guild Pass, with a name to show.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PassExemptUserView {
    pub user_id: i64,
    pub display_name: String,
}

/// Partial update of [`ProgressionSettingsView`]. Absent fields are left unchanged.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, Default)]
pub struct UpdateProgressionSettingsRequest {
    /// New curve base. Must be > 0.
    pub xp_base: Option<i32>,
    /// New curve exponent. Must be ≥ 1.
    pub xp_exponent: Option<f64>,
    /// New cap. Must be ≥ 1, or `0` for a track with no last level.
    pub max_level: Option<i32>,
    /// Message XP rate. Must be ≥ 0.
    pub xp_message: Option<i32>,
    /// Event-create XP rate. Must be ≥ 0.
    pub xp_event_create: Option<i32>,
    /// Verified-attendance XP rate. Must be ≥ 0.
    pub xp_fight_attendance: Option<i32>,
    /// Event-complete XP rate. Must be ≥ 0.
    pub xp_event_complete: Option<i32>,
    /// VOD XP rate. Must be ≥ 0.
    pub xp_vod: Option<i32>,
    /// Message cooldown in seconds. Must be ≥ 0.
    pub message_cooldown_secs: Option<i32>,
    /// Minimum message length. Must be ≥ 0.
    pub message_min_chars: Option<i32>,
    /// Warn escalation threshold. Must be ≥ 1.
    pub warn_threshold: Option<i32>,
    /// Forum channel id. Empty string clears.
    pub vod_forum_channel_id: Option<String>,
    /// Replacement deny-list of channel ids.
    pub message_channel_deny_list: Option<Vec<String>>,
    /// Replace the ordered guild rank configuration.
    pub guild_ranks: Option<Vec<GuildRankView>>,
    /// Achievement announcement channel id. Empty string clears.
    pub discord_achievements_channel_id: Option<String>,
    /// Replacement list of gestionale role ids exempt from the Guild Pass.
    pub pass_exempt_role_ids: Option<Vec<String>>,
    /// Replacement list of user ids exempt from the Guild Pass.
    pub pass_exempt_user_ids: Option<Vec<i64>>,
}

/// Body to open a new season.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateSeasonRequest {
    /// Display name.
    pub name: String,
    /// Inclusive start, RFC 3339.
    pub starts_at: String,
    /// Inclusive end, RFC 3339.
    pub ends_at: String,
    /// If true, this season becomes the only active one.
    pub activate: Option<bool>,
}

/// Partial update of a season's name or dates (lengthen / shorten).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, Default)]
pub struct UpdateSeasonRequest {
    /// New display name.
    pub name: Option<String>,
    /// New start, RFC 3339.
    pub starts_at: Option<String>,
    /// New end, RFC 3339. Moving this is how a season is lengthened or shortened.
    pub ends_at: Option<String>,
}

/// Body of `POST /api/progression/award/message` (bot-only).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AwardMessageRequest {
    /// Discord snowflake of the message author.
    pub discord_id: String,
    /// Discord message id (idempotency key `msg:{message_id}`).
    pub message_id: String,
    /// Channel the message was posted in (deny-list check).
    pub channel_id: String,
    /// Parent channel when the message was posted in a thread or forum post. Denying a channel
    /// also denies its threads.
    #[serde(default)]
    pub parent_channel_id: Option<String>,
    /// Character length of the message body.
    pub length: i32,
}

/// Result of a message XP attempt. Unlinked users are a silent no-op, not 401.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AwardMessageView {
    /// Whether a new ledger row was written.
    pub awarded: bool,
    /// Why the award was skipped, when `awarded` is false.
    pub reason: Option<String>,
}

/// One leaderboard row.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct LeaderboardEntryView {
    /// 1-based rank in the season (XP desc, `user_id` asc).
    pub rank: i64,
    /// Member id.
    pub user_id: i64,
    /// Display name (Albion character if linked, else Discord username).
    pub username: String,
    /// Season XP.
    pub xp: i64,
    /// Denormalized level.
    pub level: i32,
}

/// One XP ledger row.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct XpLedgerEntryView {
    /// Row id.
    pub id: i64,
    /// Recipient.
    pub user_id: i64,
    /// Season of the award.
    pub season_id: i64,
    /// Source tag.
    pub source: String,
    /// Rate before the multiplier.
    pub base_amount: i64,
    /// After multiplier (may be negative for admin adjusts).
    pub applied_amount: i64,
    /// Multiplier snapshotted at write time.
    #[schema(value_type = String, example = "1.0")]
    pub multiplier_at_time: Decimal,
    /// Unique-per-season key.
    pub idempotency_key: String,
    /// Officer who forced an admin adjust, if any.
    pub actor_user_id: Option<i64>,
    /// Write time, RFC 3339.
    pub created_at: String,
}

/// Body of `POST /api/progression/users/{id}/adjust`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AdjustProgressionRequest {
    /// Replace season XP with this value (clamped ≥ 0).
    pub set_xp: Option<i64>,
    /// Add (or subtract) this many XP; result is clamped ≥ 0.
    pub add_xp: Option<i64>,
    /// Set XP to `threshold(level)` then recompute level.
    pub set_level: Option<i32>,
    /// Replace the live multiplier (clamped `[0, 5]`).
    pub set_multiplier: Option<f64>,
    /// RFC 3339 expiry for the multiplier. Cleared when omitted with `set_multiplier`.
    pub multiplier_expires_at: Option<String>,
    /// Required non-empty reason (audit + ledger).
    pub reason: String,
}
