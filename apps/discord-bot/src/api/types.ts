/**
 * Shared type definitions mirroring the backend Rust API responses.
 * Kept in sync with apps/frontend/src/app/core/models/api.models.ts.
 */

/* ----------------------------- Envelope ----------------------------- */

export interface ApiResponse<T> {
  status: 'success';
  data: T;
}

export interface PaginatedData<T> {
  items: T[];
  total_items: number;
  total_pages: number;
  current_page: number;
  limit: number;
}

/* ------------------------------ Auth -------------------------------- */

export type Role = 'User' | 'Officer' | 'Admin' | 'SuperAdmin';

export type BuildRole =
  | 'healer'
  | 'tank'
  | 'dps'
  | 'support'
  | 'battle_mount'
  | 'brawler';

export interface BuildItemView {
  loadout: 'main' | 'swap';
  slot: string;
  openalbion_item_type: string;
  openalbion_item_id: number;
  openalbion_item_name: string;
  openalbion_item_icon?: string | null;
  openalbion_item_tier?: string | null;
  openalbion_item_quality: number;
  openalbion_item_enchantment: number;
}

export interface BuildSummary {
  id: number;
  name: string;
  role: BuildRole;
  category_id: number;
  category_name?: string;
  created_by_username: string;
  updated_at: string;
  item_count: number;
}

export interface BuildDetail extends BuildSummary {
  description?: string | null;
  version?: number;
  items: BuildItemView[];
}

export interface CompBuildView {
  build_id: number;
  build: BuildSummary;
  quantity: number;
}

export interface CompSummary {
  id: number;
  name: string;
  category_id: number;
  category_name?: string;
  created_by_username: string;
  created_at: string;
  build_count: number;
  total_quantity: number;
  parent_id?: number;
}

export interface CompDetail extends CompSummary {
  builds: CompBuildView[];
}

export type PermissionKey =
  | 'bank.withdraw.accept'
  | 'bank.view_others'
  | 'splits.manage'
  | 'splits.islands.manage'
  | 'splits.tabs.manage'
  | 'users.create'
  | 'permissions.reload'
  | 'comps.build_categories.manage'
  | 'comps.comp_categories.manage'
  | 'comps.builds.manage'
  | 'comps.comps.manage'
  | 'events.manage'
  | 'siphoned.ingest'
  | 'siphoned.view'
  | 'progression.view'
  | 'progression.settings.manage'
  | 'progression.adjust'
  | 'warns.view'
  | 'warns.issue'
  | 'vod.submit';

export interface DiscordUserProfile {
  id: string;
  username: string;
  avatar: string | null;
  email: string | null;
  user_id: number;
  roles: Role[];
  highest_role: Role;
  is_superadmin: boolean;
  is_platform_admin?: boolean;
  permissions: PermissionKey[];
}

/* ----------------------------- Users -------------------------------- */

export interface UserProfile {
  id: number;
  username: string;
  email?: string;
  role: Role;
}

/* ------------------------------ Bank -------------------------------- */

export type TransactionStatus = 'pending' | 'requested' | 'rejected' | 'withdrawn' | 'donated' | 'expired';

export interface TransactionView {
  id: number;
  to_user_id: number;
  to_username: string;
  to_label: string;
  to_guild_bank: boolean;
  amount: number;
  status: TransactionStatus;
  type: string;
  split_id: number | null;
  from_user_id: number | null;
  from_label: string;
  created_at: string;
  requested_at: string | null;
  withdrawn_at: string | null;
}

export interface BalanceSummary {
  user_id: number;
  pending_total: number;
  pending_count: number;
  requested_total: number;
  requested_count: number;
}

export interface WithdrawRequest {
  transaction_ids?: number[];
  all?: boolean;
}

/* ----------------------------- Splits ------------------------------- */

export type SplitStatus = 'pending' | 'awaiting_event' | 'completed' | 'not_completed' | 'lost';
export type SplitParticipantCreditStatus = TransactionStatus;

/** Detail returned by the bot split-sync endpoint. Financial values are authoritative backend data. */
/** The backend serialises `Decimal` money as strings ("1000.00"); older fixtures and tests use numbers. */
export type DecimalValue = number | string;

export interface SplitParticipant {
  user_id: number;
  username: string;
  discord_id?: string | null;
  weight: number;
  /** `weight × (1 + Σbuffs)`; absent on payloads older than buffs. */
  effective_weight?: DecimalValue;
  share_amount: DecimalValue | null;
  credit_status?: SplitParticipantCreditStatus | null;
  /** Split-weight buffs on this participant (live while open, frozen once paid). */
  buffs?: Array<{ name: string; icon?: string | null; percent: DecimalValue; source: string }>;
  /** Share minus the share with no buffs on anyone; `null` without buffs or before the net is known. */
  buff_delta?: DecimalValue | null;
}

export interface SplitDetail {
  id: number;
  created_by_username: string;
  status: SplitStatus;
  estimated_market_value: DecimalValue;
  fee: DecimalValue;
  repair_value: DecimalValue;
  bags_value: DecimalValue;
  net_value: DecimalValue | null;
  note: string | null;
  event_id: number | null;
  event_title: string | null;
  island_id: number | null;
  island_name: string | null;
  island_city: string | null;
  /** `city` or `hideout`; a hideout has no city. */
  island_kind?: 'city' | 'hideout' | null;
  island_tab_id: number | null;
  island_tab_name: string | null;
  participant_count: number;
  created_at: string;
  finalized_at: string | null;
  /** Monotonic backend version or updated timestamp; required for incremental polling. */
  updated_at?: string | null;
  /** When the split was archived. Archived pending splits should not keep a live Forum post. */
  archived_at?: string | null;
  participants: SplitParticipant[];
}

export interface SplitDiscoveryItem {
  id: number;
  created_at: string;
  updated_at: string;
}

export interface SplitDiscoveryBatch {
  items: SplitDiscoveryItem[];
  next_updated_at: string | null;
  next_id: number | null;
  has_more: boolean;
}

export interface EventRevision {
  id: number;
  roster_version: number;
  updated_at: string;
  status: string;
  archived_at: string | null;
}

export interface SplitAuditLog {
  id: number;
  action: string;
  entity_type: string | null;
  entity_id: number | null;
  split_id: number | null;
  user_id: number | null;
  details: unknown;
  created_at: string;
}

export interface SplitDiscordSync {
  split_id: number;
  detail: SplitDetail;
  transactions: TransactionView[];
  audit: SplitAuditLog[];
  next_audit_cursor: number;
  next_transaction_cursor: number;
  thread_id: string | null;
  summary_message_id: string | null;
}

export interface UpdateSplitDiscordSyncState {
  thread_id?: string;
  summary_message_id?: string;
  last_audit_id?: number;
  last_transaction_id?: number;
}

/* ----------------------------- Events ------------------------------- */

export type EventStatus = 'scheduled' | 'live' | 'stopped' | 'auto_stopped' | 'cancelled';

/** Caller-scoped decision for managing an event (the thread Ping button uses it). */
export interface EventManagementAuthorityView {
  is_organizer: boolean;
  can_manage: boolean;
  required_permission: string;
}

export interface EventView {
  id: number;
  title: string;
  description: string | null;
  call_to_arms: boolean;
  /** `calendar` stays on the single message. `message` posts in the channel. `forum` opens a forum post. */
  discord_delivery?: 'calendar' | 'message' | 'forum';
  /** `'flash'` (binary participation, no comp) or `'organized'`. */
  /** Missing only when talking to a pre-migration backend; treat it as organized. */
  event_kind?: 'flash' | 'organized';
  /**
   * Who the event is for: picks the announcement channel and the voice category. Missing = guild.
   * A Community event pings the Guild, Alliance and Community roles.
   */
  audience?: 'guild' | 'community';
  /** Minimum sets each member brings, such as `1` or `1+2`. Organized events only. */
  min_sets?: string | null;
  discord_role_ids: string[];
  regear: boolean;
  /** Optional planning threshold that advances comp expansions without blocking signups. */
  player_cap?: number | null;
  /** `null` for flash masses — never use a null comp to detect flash, use `event_kind`. */
  comp_id: number | null;
  comp_name: string | null;
  created_by: number;
  created_by_username: string;
  event_date_utc: string;
  /** Separate operational mass time; omitted by older API responses during migration. */
  mass_time_utc?: string | null;
  /** Separate automatic/live start time; falls back to event_date_utc for older events. */
  start_time_utc?: string | null;
  created_at: string;
  updated_at: string;
  roster_version?: number;
  archived_at?: string | null;
  status: EventStatus;
  started_at: string | null;
  stopped_at: string | null;
  auto_stop_deadline: string | null;
  discord_voice_channel_id: string | null;
  link_status: string;
  ping_alliance?: boolean;
  alliance_discord_message_id?: string | null;
  alliance_discord_channel_id?: string | null;
  alliance_discord_role_ids?: string[];
  origin_guild_id?: string | null;
  source_tenant_id?: string | null;
  source_event_id?: number | null;
  /** True when this row is a link to an event another server owns (one event, many servers). */
  is_link?: boolean;
  /** Name of the server that owns the linked event; set on links only. */
  source_tenant_name?: string | null;
  vod_forum_post_enabled?: boolean;
  vod_forum_post_status?: 'not_requested' | 'pending' | 'attempted' | 'created' | 'deleted';
  vod_forum_thread_id?: string | null;
}

export interface EventParticipant {
  user_id: number;
  username: string;
  discord_id: string | null;
  primary_build_id: number | null;
  primary_build_name: string;
  secondary_build_id: number | null;
  secondary_build_name: string | null;
  assigned_build_id?: number | null;
  assigned_build_name?: string | null;
}

export interface EventCompBuild {
  build_id: number;
  name: string;
  quantity: number;
}

export interface EventDetailView extends EventView {
  active_comp_id: number | null;
  active_comp_name: string | null;
  active_comp_capacity: number | null;
  /** Full active comp snapshot so the Discord message can render empty slots. */
  comp_builds?: EventCompBuild[];
  participants: EventParticipant[];
  /** Linked loot splits; used to refresh correlated Forum posts after roster changes. */
  splits?: Array<{ id: number }>;
}

/** Whether the requesting member may pick a build themselves, given their declared weapons. */
export type SignupAvailability = "allowed" | "not_declared" | "locked";

export interface EventSignupBuildOption {
  build_id: number;
  name: string;
  role: BuildRole;
  quantity: number;
  /** `weapon:{BASE}` of the build's main weapon, or `null` when the build has none. */
  weapon_key: string | null;
  weapon_name: string | null;
  availability: SignupAvailability;
}

/** Server-authoritative comp tier and builds for the requesting member's next concrete signup. */
export interface EventSignupOptionsView {
  active_comp_id: number;
  active_comp_name: string;
  active_comp_capacity: number;
  is_already_registered: boolean;
  /** False while the member has not declared any weapon: every unlocked build is then allowed. */
  has_declared_weapons: boolean;
  builds: EventSignupBuildOption[];
}

export interface CreateEventRequest {
  title: string;
  description?: string;
  call_to_arms?: boolean;
  regear?: boolean;
  /** `'flash'` skips the comp entirely and rejects comp-shaped options. */
  event_kind?: 'flash' | 'organized';
  /**
   * Who the event is for; omitted = derived from the pinged roles. The backend adds the Guild,
   * Alliance and Community roles to a Community event; a Call to Arms is always Guild.
   */
  audience?: 'guild' | 'community';
  /** Minimum sets each member brings, such as `1` or `1+2`. Organized events only. */
  min_sets?: string;
  comp_id?: number;
  player_cap?: number;
  event_date_utc: string;
  mass_time_utc?: string;
  start_time_utc?: string;
  discord_role_ids?: string[];
}

export interface UpdateEventRequest {
  title?: string;
  description?: string;
  call_to_arms?: boolean;
  regear?: boolean;
  comp_id?: number;
  event_date_utc?: string;
  mass_time_utc?: string;
  start_time_utc?: string;
}

export interface ParticipateEventRequest {
  primary_build_id: number | null;
  secondary_build_id?: number;
}

/* ------------------------------ Comps ------------------------------- */

/* ----------------------------- Battles ------------------------------ */

export interface BattleGuildSummary {
  id: string;
  name: string;
  players: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  winner: boolean;
  /** Backend verdict: this guild fights on the requesting tenant's side. */
  is_friendly?: boolean;
  /** Backend verdict: this is the requesting tenant's own guild. */
  is_own?: boolean;
}

/** Our side's outcome as decided by the backend (never derived from names). */
export type BattleOutcome = 'victory' | 'defeat' | 'draw' | 'unknown';

export interface BattleSummary {
  battle_id: number;
  start_time: string;
  end_time: string;
  total_players: number;
  total_kills: number;
  total_fame: number;
  guilds: BattleGuildSummary[];
  /** Absent on summaries that never passed through the tenant-scoped service. */
  outcome?: BattleOutcome;
}

/* ------------------------------ Albion ------------------------------ */

export interface AlbionLinkRequest {
  albion_player_id: string;
  albion_player_name: string;
}

export interface AlbionLinkStatus {
  linked: boolean;
  albion_player_id?: string;
  albion_player_name?: string;
  linked_at?: string;
}

export interface AlbionPlayerSummary {
  id: string;
  name: string;
  guild_id?: string | null;
  guild_name?: string | null;
  /** True for members of the tenant's configured guild; the backend lists them first. */
  in_guild?: boolean;
}

export interface AlbionGuildSummary {
  id: string;
  name: string;
}

export interface AlbionSearchResult {
  players: AlbionPlayerSummary[];
  guilds: AlbionGuildSummary[];
  /** True when Albion's own search was down and only the guild roster answered. */
  partial?: boolean;
}

export interface AlbionPlayer {
  id: string;
  name: string;
  guildName?: string | null;
  allianceName?: string | null;
  killFame: number;
  deathFame: number;
  pveFame: number;
  gatheringFame: number;
  craftingFame: number;
  fishingFame?: number;
  farmingFame?: number;
}

export interface AlbionGuildMember {
  id: string;
  name: string;
}

/**
 * The guild's Discord integration settings — channel/role IDs configured from the admin
 * Settings page instead of this process's own env vars. Every field is nullable: an unset
 * channel means "skip this notification", same as the env vars they replaced.
 */
export interface ApplicationView {
  id: number;
  user_discord_id: string;
  username: string;
  channel_id: string;
  status: 'open' | 'accepted' | 'declined' | 'closed';
  default_role_discord_id?: string | null;
  /** Discord role to add on top when the member was accepted as a Trial. */
  trial_role_discord_id?: string | null;
  /** When the trial is due; present only for a trial accept. */
  trial_ends_at?: string | null;
  /** Albion character the applicant gave in the opening form. */
  ingame_name?: string | null;
  /** How many times this same ticket came back from the archive. */
  reopen_count?: number;
}

export interface TicketView {
  id: number;
  user_discord_id: string;
  username: string;
  thread_id: string;
  status: 'open' | 'closed';
}

/**
 * A "join to create" voice channel: joining `trigger_channel_id` gives the member their own
 * voice channel in `category_id`, named from `name_template` (`{user}` is their display name).
 */
export interface VoiceHub {
  trigger_channel_id: string;
  category_id: string;
  name_template: string;
}

export interface GuildSettingsView {
  discord_events_channel_id: string | null;
  discord_battles_channel_id: string | null;
  discord_battles_cta_channel_id: string | null;
  /** Legacy flash channel, no longer read: flash masses use their audience's channel. */
  discord_flash_mass_channel_id?: string | null;
  /** Pinging this role makes an event a Community event. */
  discord_community_role_id?: string | null;
  /** Community events and Community flash masses announce here; no fallback to the Guild channel. */
  discord_community_events_channel_id?: string | null;
  /** Category for Community event voice channels; no fallback to the Guild category. */
  discord_community_voice_category_id?: string | null;
  discord_events_forum_channel_id?: string | null;
  discord_event_delivery?: 'calendar' | 'message' | 'forum';
  discord_event_scheduled_tag_id?: string | null;
  discord_event_live_tag_id?: string | null;
  discord_event_cta_tag_id?: string | null;
  discord_event_flash_tag_id?: string | null;
  /** IANA timezone for wall-clock event inputs; older backends omit it. */
  discord_event_timezone?: string;
  discord_audit_log_channel_id: string | null;
  discord_transaction_spam_channel_id: string | null;
  discord_event_role_id?: string | null;
  discord_auto_role_id: string | null;
  /** Discord snowflake linked to the unique gestionale `is_default` role, if any. */
  default_role_discord_id?: string | null;
  discord_splits_forum_channel_id: string | null;
  discord_split_pending_tag_id: string | null;
  discord_split_completed_tag_id: string | null;
  discord_split_not_completed_tag_id: string | null;
  discord_split_lost_tag_id: string | null;
  discord_event_voice_category_id: string | null;
  /** Temporary voice channel hubs; older backends omit it. */
  discord_voice_hubs?: VoiceHub[];
  discord_applications_channel_id: string | null;
  discord_applications_category_id: string | null;
  discord_applications_archive_category_id: string | null;
  discord_applications_manage_role_id: string | null;
  discord_applications_accepted_role_id?: string | null;
  discord_applications_status_channel_id: string | null;
  /** Role pinged by the open/closed announcement; `null` pings `@everyone`. Older backends omit it. */
  discord_applications_status_role_id?: string | null;
  /** Language of public messages: `it`, `en`, or `auto` (the server's preferred locale). Older backends omit it. */
  discord_locale?: 'auto' | 'it' | 'en';
  discord_applications_open: boolean;
  discord_applications_panel_title: string;
  discord_applications_panel_message: string;
  discord_applications_welcome_title: string;
  discord_applications_welcome_message: string;
  discord_applications_status_open_message: string;
  discord_applications_status_closed_message: string;
  /** Optional workflow copy; absent on installations predating the application copy settings. */
  discord_applications_manage_title?: string;
  discord_applications_manage_message?: string;
  discord_applications_closed_message?: string;
  discord_applications_closed_title?: string;
  discord_applications_close_title?: string;
  discord_applications_close_message?: string;
  discord_applications_accept_title?: string;
  discord_applications_decline_title?: string;
  discord_applications_no_permission_title?: string;
  discord_applications_already_open_title?: string;
  discord_applications_final_title?: string;
  discord_applications_no_permission_message?: string;
  discord_applications_already_open_message?: string;
  discord_applications_accept_message?: string;
  discord_applications_decline_message?: string;
  discord_applications_error_message?: string;
  discord_applications_result_message?: string;
  discord_applications_panel_message_id: string | null;
  discord_tickets_archive_channel_id?: string | null;
  discord_tickets_welcome_title?: string;
  discord_tickets_welcome_message?: string;
  discord_tickets_closed_title?: string;
  discord_tickets_closed_message?: string;
  discord_giveaways_channel_id?: string | null;
  discord_giveaways_role_id?: string | null;
  /** Discord role added on top when accepting on trial. Older backends omit it. */
  trial_role_id?: string | null;
  /** Default trial length in days. Older backends omit it. */
  trial_duration_days?: number | null;
  /** Channel for "this trial is over" notices; no channel, no notices. Older backends omit it. */
  discord_trials_channel_id?: string | null;
  default_split_fee: number | string;
}

/** What a member did while on trial (`GET /api/trials`). */
export interface TrialStats {
  events_total: number;
  events_attended: number;
  /** Percentage, 0–100. */
  attendance_rate: number;
  fights: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  death_fame: number;
  avg_item_power?: number | null;
  last_fight_at?: string | null;
  /** The Albion character the fights were matched on. */
  character?: string | null;
}

export interface TrialView {
  id: number;
  discord_id: string;
  user_id?: number | null;
  application_id?: number | null;
  username: string;
  ingame_name?: string | null;
  started_at: string;
  ends_at: string;
  status: 'active' | 'converted' | 'removed';
  overdue: boolean;
  ended_at?: string | null;
  ended_by_discord_id?: string | null;
  created_by_discord_id?: string | null;
  notified_at?: string | null;
  stats: TrialStats;
}

/** A decision on a trial and the Discord roles it changes. */
export interface TrialDecisionView {
  trial: TrialView;
  trial_role_discord_id?: string | null;
  member_role_discord_id?: string | null;
  /** `false` when the backend could not change the roles: the bot changes them. */
  roles_updated: boolean;
}

export type GiveawayStatus = 'open' | 'drawn' | 'cancelled' | 'expired_empty';

export interface GiveawayPrizeView {
  id: number;
  openalbion_item_id: number;
  openalbion_item_name: string;
  openalbion_item_icon?: string | null;
  openalbion_item_identifier?: string | null;
  openalbion_item_tier?: string | null;
  openalbion_item_quality: number;
  quantity: number;
}

export interface GiveawayEntryView {
  id: number;
  user_id: number;
  username: string;
  discord_id?: string | null;
  entered_at: string;
}

export interface GiveawayView {
  id: number;
  title: string;
  description?: string | null;
  ends_at: string;
  status: GiveawayStatus;
  created_by: number;
  created_by_username: string;
  created_at: string;
  silver_amount?: string | number | null;
  winner_user_id?: number | null;
  winner_username?: string | null;
  winner_discord_id?: string | null;
  drawn_at?: string | null;
  silver_transaction_id?: number | null;
  discord_message_id?: string | null;
  discord_channel_id?: string | null;
  entry_count: number;
  prizes: GiveawayPrizeView[];
}

export interface GiveawayDetailView extends GiveawayView {
  entries: GiveawayEntryView[];
}

/* -------------------------- Progression ----------------------------- */

export interface ProgressionSeasonView {
  id: number;
  name: string;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
}

export interface ProgressionMeView {
  season?: ProgressionSeasonView | null;
  level: number;
  xp: number;
  xp_to_next: number;
  next_level_at: number;
  rank?: number | null;
  multiplier: string | number;
  lifetime_xp: number;
  next_guild_rank?: { name: string; min_level?: number; min_xp?: number; discord_role_id?: string | null } | null;
  next_reward?: { level: number; title: string; kind: string } | null;
}

export interface ProgressionLeaderboardEntry {
  user_id: number;
  username: string;
  xp: number;
  level: number;
  rank: number;
}

export interface AwardMessageRequest {
  discord_id: string;
  message_id: string;
  channel_id: string;
  /** Parent channel of a thread or forum post, so denying a channel also denies its threads. */
  parent_channel_id?: string | null;
  length: number;
}

export interface AwardMessageResponse {
  awarded: boolean;
  reason?: string;
}

export interface AdjustXpRequest {
  set_xp?: number;
  add_xp?: number;
  set_level?: number;
  set_multiplier?: number;
  multiplier_expires_at?: string;
  reason: string;
}

export interface SubmitVodRequest {
  url: string;
  discord_thread_id: string;
  discord_message_id: string;
  forum_channel_id: string;
  thread_owner_discord_id: string;
}

export interface VodReviewView {
  id?: number;
  user_id?: number;
  url: string;
  discord_thread_id?: string;
  discord_message_id?: string;
}

export type WarnSeverity = 'note' | 'warn' | 'strike';

export interface IssueWarnRequest {
  user_id: number;
  reason: string;
  severity?: WarnSeverity;
  multiplier?: number;
  multiplier_expires_at?: string;
}

export interface WarnView {
  id: number;
  user_id: number;
  username?: string;
  issued_by_user_id?: number;
  reason: string;
  severity: WarnSeverity | string;
  multiplier?: string | number | null;
  multiplier_expires_at?: string | null;
  revoked_at?: string | null;
  revoked_by?: number | null;
  created_at?: string;
}

export interface WarnEscalationView {
  id: number;
  user_id: number;
  username?: string;
  threshold_at_time: number;
  warn_count_at_time: number;
  opened_at: string;
  acknowledged_at?: string | null;
  acknowledged_by?: number | null;
}
