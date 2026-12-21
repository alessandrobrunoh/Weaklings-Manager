/**
 * Type definitions for every backend API response payload.
 *
 * Mirrors the Rust serde structs in the backend modules. One canonical place
 * so feature pages import types from here instead of re-declaring per-page.
 */

/* ----------------------------- Envelope ----------------------------- */

/** JSend-style success wrapper returned by every JSON endpoint. */
export interface ApiResponse<T> {
  status: 'success';
  data: T;
}

/** Standard pagination metadata returned alongside list endpoints (flat in the JSON payload). */
export interface PaginatedData<T> {
  items: T[];
  total_items: number;
  total_pages: number;
  current_page: number;
  limit: number;
}

/** Problem-details payload returned on error (RFC 7807-ish). */
export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
  invalid_params?: unknown;
  /** Stable machine-readable code, e.g. `account_blocked` or `validation_error`. */
  code?: string;
}

/** One row blocking a delete/update, e.g. an event still using a comp being deleted. */
export interface BlockingReference {
  /** The kind of thing blocking the action, e.g. `'event'`. */
  resource: string;
  id: number;
  /** Human-readable label for that row (its title/name), for display. */
  label: string;
}

/* ------------------------------ Auth -------------------------------- */

export type Role = string;

export type PermissionKey =
  | 'bank.withdraw.accept'
  | 'bank.view_others'
  | 'bank.transactions.create'
  | 'banklog.view'
  | 'banklog.manage'
  | 'bank.transactions.edit'
  | 'bank.transactions.delete'
  | 'splits.manage'
  | 'splits.view'
  | 'splits.create'
  | 'splits.edit'
  | 'splits.delete'
  | 'splits.islands.manage'
  | 'splits.tabs.manage'
  | 'splits.fees.edit'
  | 'users.create'
  | 'users.weapons.manage'
  | 'users.weapons.certify'
  | 'permissions.reload'
  | 'roles.manage'
  | 'autorole.manage'
  | 'comps.build_categories.manage'
  | 'comps.build_categories.view'
  | 'comps.build_categories.create'
  | 'comps.build_categories.edit'
  | 'comps.build_categories.delete'
  | 'comps.comp_categories.manage'
  | 'comps.comp_categories.view'
  | 'comps.comp_categories.create'
  | 'comps.comp_categories.edit'
  | 'comps.comp_categories.delete'
  | 'comps.builds.manage'
  | 'comps.builds.view'
  | 'comps.builds.create'
  | 'comps.builds.edit'
  | 'comps.builds.delete'
  | 'comps.comps.manage'
  | 'comps.comps.view'
  | 'comps.comps.create'
  | 'comps.comps.edit'
  | 'comps.comps.delete'
  | 'events.manage'
  | 'events.view'
  | 'events.create'
  | 'events.edit'
  | 'events.delete'
  | 'fights.manage'
  | 'fights.view'
  | 'fights.edit'
  | 'siphoned.ingest'
  | 'siphoned.view'
  | 'audit.view'
  | 'intel.view'
  | 'intel.manage'
  | 'intel.create'
  | 'intel.edit'
  | 'intel.delete'
  | 'intel.report.view'
  | 'intel.opponents.view'
  | 'regear.view'
  | 'regear.request'
  | 'regear.adjudicate'
  | 'regear.settings.manage'
  | 'admin.settings.manage'
  | 'progression.view'
  | 'progression.settings.manage'
  | 'progression.settings.create'
  | 'progression.settings.edit'
  | 'progression.adjust'
  | 'progression.rewards.deliver'
  | 'buffs.view'
  | 'buffs.assign'
  | 'buffs.manage'
  | 'achievements.grant'
  | 'achievements.manage'
  | 'warns.view'
  | 'warns.issue'
  | 'vod.submit'
  | 'notifications.broadcast';

export interface DiscordUserProfile {
  id: string;
  username: string;
  avatar: string | null;
  email: string | null;
  user_id: number;
  roles: Role[];
  highest_role: Role;
  is_superadmin: boolean;
  is_platform_admin: boolean;
  /** Owner of the selected guild tenant; distinct from platform administration. */
  is_tenant_owner?: boolean;
  permissions: string[];
  tenant_id?: string | null;
  tenant_name?: string | null;
  /** `guild` or `alliance` for the scoped tenant. */
  tenant_kind?: string | null;
  features?: string[];
  /** This tenant's brand colours; absent means the product defaults. */
  brand?: BrandColors | null;
  /** True until the member finishes or skips the first-login tutorial in this tenant. */
  onboarding_pending?: boolean;
}

/** `POST api/users/me/onboarding`: when the first-login tutorial was closed. */
export interface OnboardingStatus {
  completed_at: string;
}

export interface PlatformTenant {
  id: string;
  name: string;
  slug: string;
  schema_name: string;
  status: string;
  kind?: string;
  owner_discord_id: string | null;
  created_at: string | null;
  suspended_at: string | null;
  albion_guild_id?: string | null;
  albion_api_region?: string | null;
  icon_hash?: string | null;
  albion_allied_guild_ids?: string | null;
  albion_allied_guild_names?: string | null;
  rank_id?: string | null;
  rank_name?: string | null;
  /** Whether this tenant is selected automatically when a user has multiple tenants. */
  is_default?: boolean;
}

export interface TenantRankView {
  id: string;
  name: string;
  description: string | null;
  feature_keys: string[];
  /** Rank handed to every tenant that registers from now on. At most one. */
  is_default: boolean;
  created_at: string | null;
}

export interface FeatureCatalogItem {
  key: string;
  display_name: string;
  description: string | null;
}

export interface TenantFeatureFlag {
  key: string;
  enabled: boolean;
}

export interface TenantFeaturesView {
  catalog: FeatureCatalogItem[];
  flags: TenantFeatureFlag[];
  rank_id?: string | null;
  rank_name?: string | null;
  allowed_keys?: string[];
}

export interface PlatformAdminView {
  discord_id: string;
  role_id: string;
  role_name: string;
}

export interface TenantChoice {
  id: string;
  name: string;
  slug: string;
  icon_hash?: string | null;
  is_default?: boolean;
}

export interface RegisterableGuild {
  id: string;
  name: string;
  icon_hash?: string | null;
}

/** OAuth link that adds the manager bot to a Discord server. */
export interface BotInvite {
  url: string;
  client_id: string;
}

/**
 * A tenant's three brand colours, as `#rrggbb`.
 *
 * `null` on a colour means the guild never picked one and keeps the product
 * default, so absent and "reset to default" are the same state.
 */
export interface BrandColors {
  primary?: string | null;
  secondary?: string | null;
  tertiary?: string | null;
}

export interface TenantStatus {
  id: string;
  registered: boolean;
  status?: string | null;
  name?: string | null;
  kind?: string | null;
  register_url?: string | null;
}

export interface RegisterTenantRequest {
  id: string;
  name: string;
  kind?: 'guild' | 'alliance';
  albion_guild_id?: string;
  albion_api_region?: string;
  albion_allied_guild_ids?: string;
  albion_allied_guild_names?: string;
  member_guild_ids?: string[];
  albion_alliance_id?: string;
}

export interface AttachableGuild {
  id: string;
  name: string;
}

export interface AllianceMember {
  guild_tenant_id: string;
  name: string;
  status: 'pending' | 'active' | 'left';
  invited_by?: string | null;
  accepted_at?: string | null;
  /** Discord role on the alliance hub for this guild's members. */
  discord_role_id?: string | null;
}

/** Alliance settings context for the current tenant. */
export interface AllianceContext {
  kind: 'guild' | 'alliance' | string;
  alliance_id: string | null;
  alliance_name: string | null;
  membership_status: 'pending' | 'active' | string | null;
  members: AllianceMember[];
  albion_alliance_id?: string | null;
}

export function discordGuildIconUrl(
  guildId: string,
  iconHash?: string | null,
): string | null {
  if (!iconHash) {
    return null;
  }
  const hash = iconHash.trim();
  if (hash.startsWith('https://') || hash.startsWith('http://')) {
    return hash;
  }
  const ext = hash.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/icons/${guildId}/${hash}.${ext}?size=128`;
}

/* ----------------------------- Users -------------------------------- */

export interface UserProfile {
  id: number;
  username: string;
  /** Present only for the caller's own row and for `users.create`/`roles.manage` holders. */
  email?: string;
  role: Role;
  /** True while an officer has blocked this member from the manager. Always false for viewers without `roles.manage`. */
  blocked: boolean;
  /** RFC 3339. Only for `roles.manage` viewers, only while blocked. */
  blocked_at?: string;
  /** Display name of the officer who blocked the member. */
  blocked_by?: string;
  /** The officer's optional note; never shown to the blocked member. */
  blocked_reason?: string;
  /** False once the member left the Discord server. */
  active?: boolean;
  /** When the member left, RFC 3339; only while `active` is false. */
  left_at?: string | null;
  /** `left`, `absent_on_check`, `reconcile` or `not_joined`; only while `active` is false. */
  left_reason?: string | null;
  /** Active trial window, RFC 3339; only for `applications.manage`/`roles.manage` viewers. */
  trial_started_at?: string | null;
  trial_ends_at?: string | null;
  /** Attendance and fight stats over the requested period; only with `stats=true`. */
  activity?: MemberActivity | null;
}

/** `GET /api/users?stats=true`: one member's attendance and fight record over the period. */
export interface MemberActivity {
  /** Events scheduled in the period, cancelled ones excluded. */
  events_total: number;
  /** Of those, the events the member signed up for. */
  events_attended: number;
  /** Percentage 0..100; null without events. */
  event_attendance_rate?: number | null;
  /** Fights in the period with a computed rollup (the attendance base). */
  fights_total: number;
  /** Fights the member took part in. */
  fights: number;
  /** Percentage 0..100; null without fights. */
  fight_attendance_rate?: number | null;
  kills: number;
  deaths: number;
  kd_ratio?: number | null;
  kill_fame: number;
  avg_item_power?: number | null;
  /** Start of the member's latest fight in the period, RFC 3339. */
  last_fight_at?: string | null;
}

/** How well a member plays a weapon. UI labels are Main / Base (`basic` is shown as "Base"). */
export type WeaponProficiency = 'main' | 'basic';

/**
 * One weapon in a member's "My weapons" list.
 *
 * `weapon_key` is `weapon:{BASE}` (tier-less base identifier, no enchantment). `proficiency: null`
 * means the member never declared it and the row only exists because an officer locked or
 * certified it. A weapon is never locked and certified at once.
 */
export interface UserWeapon {
  weapon_key: string;
  weapon_name: string;
  proficiency: WeaponProficiency | null;
  locked: boolean;
  /** An officer vouches the member can play this weapon. Only officers set or clear it. */
  certified: boolean;
  certified_by_user_id: number | null;
  certified_by_name: string | null;
  certified_at: string | null;
  updated_at: string;
}

/** Body of `PUT /api/users/{id}/weapons/certification`. */
export interface CertifyWeaponRequest {
  weapon_key: string;
  certified: boolean;
}

export interface DeclareWeaponInput {
  weapon_key: string;
  proficiency: WeaponProficiency;
}

/** Replaces the caller's declarations; locked rows are never changed by this call. */
export interface UpdateMyWeaponsRequest {
  weapons: DeclareWeaponInput[];
}

export interface ManageWeaponInput {
  weapon_key: string;
  proficiency: WeaponProficiency | null;
  locked: boolean;
}

/** Officer replace of a member's whole weapon list, locks included. */
export interface ManageUserWeaponsRequest {
  weapons: ManageWeaponInput[];
}

/** A weapon of a participant as carried by event rosters. */
export interface ParticipantWeapon {
  weapon_key: string;
  proficiency: WeaponProficiency | null;
  locked: boolean;
  /** Optional so older payloads and fixtures read as "not certified". */
  certified?: boolean;
}

/** Whether a member may sign up with a build, given their declared weapons. */
export type SignupAvailability = 'allowed' | 'not_declared' | 'locked';

/** A concrete build selectable while joining an event (`GET /api/events/{id}/signup-options`). */
export interface EventSignupBuild {
  build_id: number;
  name: string;
  role: BuildRole;
  quantity: number;
  weapon_key: string | null;
  weapon_name: string | null;
  availability: SignupAvailability;
}

/** The server-authoritative choices presented to a member before they select a build. */
export interface EventSignupOptions {
  active_comp_id: number;
  active_comp_name: string;
  active_comp_capacity: number;
  is_already_registered: boolean;
  /** False while the member has declared no weapon: any build is then allowed (except locked ones). */
  has_declared_weapons: boolean;
  /** Every party's builds in one list (quantities summed), as the bot reads it. */
  builds: EventSignupBuild[];
  /** The same builds grouped by party, in party order. */
  parties: EventSignupPartyGroup[];
}

export interface UserMetrics {
  most_played_build: string | null;
  events_attended: number;
  total_estimated_loss: number;
  top_estimated_loss: number;
  /** Events the guild ran, so attendance reads as a rate, not a bare count. */
  events_total: number;
  attendance_rate: number;
  attendance_streak: number;
  next_event_title: string | null;
  next_event_at: string | null;
  battles_fought: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  regears_claimed: number;
  regears_pending: number;
  regears_approved: number;
  regear_silver: number;
  splits_joined: number;
  split_earnings: number;
}

export interface UserFilters {
  username?: string;
  role?: string;
}

/* ------------------------------ Bank -------------------------------- */

export type TransactionStatus = 'pending' | 'requested' | 'rejected' | 'withdrawn' | 'donated' | 'expired';

export interface TransactionView {
  id: number;
  from_user_id: number | null;
  from_label: string;
  to_user_id: number;
  to_username: string;
  to_label: string;
  to_guild_bank: boolean;
  amount: number;
  status: TransactionStatus;
  type: string;
  split_id: number | null;
  /** Alliance-owned split that generated this guild-local transaction, if any. */
  source_alliance_split_id?: number | null;
  created_at: string;
  requested_at: string | null;
  withdrawn_at: string | null;
  guild_tenant_id?: string | null;
  guild_name?: string | null;
}

export interface CreateTransactionRequest {
  to_user_id: number;
  /** Positive credits the recipient; negative is normalized as a Guild Bank donation. */
  amount: number;
  status?: TransactionStatus;
  type?: string;
  split_id?: number;
  to_guild_bank?: boolean;
  from_user_id?: number;
  guild_tenant_id?: string;
}

export interface UpdateTransactionRequest {
  to_user_id?: number;
  /** `null` explicitly clears the payer back to the virtual Guild Bank. */
  from_user_id?: number | null;
  /** Positive credits the recipient; negative is normalized as a Guild Bank donation. */
  amount?: number;
  status?: TransactionStatus;
  type?: string;
  /** `null` explicitly unlinks the transaction from any split. */
  split_id?: number | null;
  to_guild_bank?: boolean;
  guild_tenant_id?: string;
}

export interface GuildBalanceBreakdown {
  guild_tenant_id: string;
  guild_name: string;
  pending_total: number | string;
  pending_count: number;
  requested_total: number | string;
  requested_count: number;
}

export interface BalanceSummary {
  user_id: number;
  pending_total: number;
  pending_count: number;
  requested_total: number;
  requested_count: number;
  guilds?: GuildBalanceBreakdown[];
}

export interface GuildBankSummary {
  paid_total: number;
  paid_count: number;
}

/** One source, destination, or transaction-type line in the guild bank report. */
export interface BankBreakdown {
  label: string;
  transaction_count: number;
  total_amount: number | string;
}

/** Server-side, whole-ledger finance totals for officers and administrators. */
export interface BankAnalyticsSummary {
  transaction_count: number;
  ledger_volume: number | string;
  outstanding_total: number | string;
  outstanding_count: number;
  requested_total: number | string;
  requested_count: number;
  paid_out_total: number | string;
  paid_out_count: number;
  donated_total: number | string;
  donated_count: number;
  /** Unclaimed credits officers expired to the Guild Bank. */
  expired_total: number | string;
  expired_count: number;
  sources: BankBreakdown[];
  destinations: BankBreakdown[];
  transaction_types: BankBreakdown[];
}

export interface WithdrawRequest {
  transaction_ids?: number[];
  all?: boolean;
  guild_tenant_id?: string;
}

export type AcceptWithdrawalRequest = WithdrawRequest;

export type RejectWithdrawalRequest = WithdrawRequest;

/** Age bracket of a member's oldest unclaimed credit. */
export type UnclaimedAge = 'two_weeks' | 'four_weeks';

/** A member whose balance has been unclaimed for two weeks or more (`GET api/bank/unclaimed`). */
export interface UnclaimedBalance {
  user_id: number;
  username: string;
  /** The member's whole requestable balance. */
  balance: number | string;
  /** The part older than `stale_after_days`: what expiring takes. */
  unclaimed_total: number | string;
  unclaimed_count: number;
  oldest_unclaimed_at: string;
  days_unclaimed: number;
  age: UnclaimedAge;
  guild_tenant_id?: string | null;
  guild_name?: string | null;
}

export interface UnclaimedBalancesReport {
  stale_after_days: number;
  overdue_after_days: number;
  members: UnclaimedBalance[];
}

export interface ExpireBalanceRequest {
  user_id: number;
  guild_tenant_id?: string;
}

/* ----------------------------- Splits ------------------------------- */

export type SplitStatus = 'pending' | 'awaiting_event' | 'completed' | 'not_completed' | 'lost';

export interface SplitKpiSummary {
  pending_count: number;
  completed_count: number;
  total_net_distributed: number;
  total_estimated_volume: number;
  total_participants: number;
  default_split_fee: number | string;
  /** Guild market tax copied onto new splits; older API responses may omit it. */
  default_market_tax?: number | string;
  /** Guild fee of a split stored in a city tab; older API responses may omit it. */
  city_split_fee?: number | string;
  /** Guild fee of a split stored in a hideout tab; older API responses may omit it. */
  hideout_split_fee?: number | string;
}

export interface SplitParticipant {
  user_id: number;
  username: string;
  weight: number | string;
  share_amount: number | string | null;
  /** `weight × (1 + Σ split buffs)`: what the net is really divided by. Missing on older APIs. */
  effective_weight?: number | string;
  /** Split-weight buffs on this participant: live while the split is open, frozen once paid. */
  buffs?: SplitBuffView[];
  /** Share minus the share with no buffs on anyone; negative when funding others' buffs. */
  buff_delta?: number | string | null;
}

export interface SplitSummary {
  id: number;
  /** Stable owner identifier; older API responses may omit it. */
  created_by_id?: number;
  created_by_username: string;
  status: SplitStatus;
  estimated_market_value: number;
  fee: number | string;
  /** Market tax (percent) on the loot value; 0 on splits created before the tax existed. */
  market_tax?: number | string;
  repair_value: number;
  bags_value: number;
  net_value: number | null;
  note: string | null;
  event_id: number | null;
  event_title: string | null;
  island_id: number | null;
  island_name: string | null;
  island_city: string | null;
  /** `city` or `hideout` when a location is set; older API responses may omit it. */
  island_kind?: SplitLocationKind | null;
  island_tab_id: number | null;
  island_tab_name: string | null;
  participant_count: number;
  created_at: string;
  finalized_at: string | null;
  archived_at?: string | null;
  origin_read_only?: boolean;
}

export interface SplitDetail extends SplitSummary {
  participants: SplitParticipant[];
  bags?: Array<number | string>;
}

/** An image posted in the split's Discord Forum post. */
export interface SplitPhoto {
  id: number;
  /** Signed Discord CDN URL; the backend refreshes it before it expires. */
  url: string;
  filename: string;
  width: number | null;
  height: number | null;
  author_discord_id: string | null;
  author_username: string | null;
  posted_at: string;
  message_id: string;
  thread_id: string;
}

export interface SplitFilters {
  status?: SplitStatus;
  event_id?: number;
  island_id?: number;
  search?: string;
  date_from?: string;
  date_to?: string;
  archived?: boolean;
}

export interface CreateSplitRequest {
  note?: string;
  estimated_market_value: number;
  /** Guild fee override; ignored by the server without `splits.fees.edit`. Omit for the guild fee. */
  fee?: number;
  /** Market tax override; ignored by the server without `splits.fees.edit`. */
  market_tax?: number;
  repair_value: number;
  bags_value: number;
  bags?: number[];
  event_id?: number;
  /** Optional when requesting; required before the split can be completed. */
  island_tab_id?: number;
  participants: Array<{ user_id: number; weight: number }>;
}

/** One participant of `POST /api/splits/preview`: what completing the split now would credit. */
export interface SplitPreviewParticipant {
  user_id: number;
  weight: number | string;
  /** `weight × (1 + Σ split buffs)`. */
  effective_weight: number | string;
  /** Live split buffs (Caller's Cut for the caller of the linked event included). */
  buffs: SplitBuffView[];
  /** Exact share, rounded like the payout; the shares add up to `net_value`. */
  share_amount: number | string;
  /** Share minus the share with no buffs on anyone; null when nobody has a buff. */
  buff_delta: number | string | null;
}

/** `POST /api/splits/preview`: the same body as `POST /api/splits`, nothing written. */
export interface SplitPreview {
  fee: number | string;
  market_tax: number | string;
  net_value: number | string;
  /** Whether the caller may override the fees (`splits.fees.edit`). */
  fees_editable: boolean;
  participants: SplitPreviewParticipant[];
}

export interface UpdateSplitRequest {
  note?: string;
  estimated_market_value?: number;
  fee?: number;
  market_tax?: number;
  repair_value?: number;
  bags_value?: number;
  bags?: number[];
  event_id?: number | null;
  island_tab_id?: number;
  participants?: Array<{ user_id: number; weight: number }>;
}

export interface UpsertParticipantRequest {
  user_id: number;
  weight: number;
}

export interface MatchParticipantsRequest {
  names: string[];
}

export interface MatchedParticipant {
  user_id: number;
  username: string;
  matched_name: string;
}

export type SplitIslandCity =
  'lymhurst' | 'bridgewatch' | 'martlock' | 'fort_sterling' | 'thetford' | 'caerleon' | 'brecilien';

/** Where a loot location sits; picks the guild fee of the splits stored there. */
export type SplitLocationKind = 'city' | 'hideout';

/** An open split stored in a tab, as listed on the Tabs page. */
export interface SplitTabOpenSplit {
  id: number;
  note: string | null;
  event_title: string | null;
  estimated_market_value: number | string;
}

export interface SplitIslandTab {
  id: number;
  name: string;
  sort_order: number;
  /** True while loot sits in the tab; older API responses may omit it. */
  occupied?: boolean;
  status_changed_at?: string | null;
  /** Who last flipped `occupied` by hand; null when a split changed it. */
  status_changed_by_username?: string | null;
  open_splits?: SplitTabOpenSplit[];
}

export interface SplitIsland {
  id: number;
  name: string;
  /** Missing on older API responses, where every location is a city island. */
  kind?: SplitLocationKind;
  /** Null for a hideout. */
  city: SplitIslandCity | null;
  /** Zone of a hideout. */
  zone?: string | null;
  tabs: SplitIslandTab[];
  /** Tenant id of the member guild this catalog row was synced from. */
  source_guild_tenant_id?: string | null;
  /** Display name of the member guild this catalog row was synced from. */
  source_guild_name?: string | null;
}

export interface CreateIslandRequest {
  name: string;
  kind?: SplitLocationKind;
  /** Required for a city island, ignored for a hideout. */
  city?: SplitIslandCity;
  zone?: string;
  tabs: string[];
}

export interface UpdateIslandRequest {
  name?: string;
  kind?: SplitLocationKind;
  city?: SplitIslandCity;
  /** Empty clears it. */
  zone?: string;
}

export interface SetTabOccupancyRequest {
  occupied: boolean;
}

export interface CreateIslandTabRequest {
  name: string;
  sort_order?: number;
}

export interface UpdateIslandTabRequest {
  name?: string;
  sort_order?: number;
}

/* ----------------------------- Events ------------------------------- */

export type EventStatus = 'scheduled' | 'live' | 'stopped' | 'auto_stopped' | 'cancelled';

/** Response of `GET /api/events/summary`: counts over every non-archived event. */
export interface EventSummary {
  total: number;
  live: number;
  scheduled: number;
  call_to_arms: number;
}

export interface EventView {
  id: number;
  /** Tenant that owns the event when this view is a link to another tenant's event. */
  source_tenant_id?: string | null;
  source_event_id?: number | null;
  /** Display name of the owning tenant, set on links. */
  source_tenant_name?: string | null;
  /**
   * True when this view is a link to an event another tenant owns (a guild event shared with the
   * alliance, or an alliance event in a member guild). It is the same event: every request on the
   * link is served by the owner, so signups and management work from either side.
   */
  is_link?: boolean;
  title: string;
  description: string | null;
  call_to_arms: boolean;
  /** Missing only when talking to a backend before the flash-mass migration. */
  event_kind?: 'flash' | 'organized';
  /**
   * Who the event is for, decided at creation. Missing = guild. A Community event pings the
   * Guild, Alliance and Community roles.
   */
  audience?: 'guild' | 'community';
  /** Minimum sets each member brings, such as `1` or `1+2`. Organized events only. */
  min_sets?: string | null;
  discord_role_ids: string[];
  regear: boolean;
  /** Optional threshold that advances the comp expansion without blocking signups. */
  player_cap?: number | null;
  /** Null only for `event_kind === 'flash'`; never infer the kind from this. */
  comp_id: number | null;
  comp_name: string | null;
  created_by: number;
  created_by_username: string;
  event_date_utc: string;
  mass_time_utc?: string | null;
  start_time_utc?: string | null;
  created_at: string;
  updated_at: string;
  roster_version?: number;
  status: EventStatus;
  started_at: string | null;
  stopped_at: string | null;
  auto_stop_deadline: string | null;
  link_status: string;
  link_attempts: number;
  link_last_error: string | null;
  link_battles_completed_at: string | null;
  archived_at?: string | null;
  ping_alliance?: boolean;
  alliance_discord_message_id?: string | null;
  vod_forum_post_enabled?: boolean;
  discord_delivery?: 'calendar' | 'message' | 'forum';
  vod_forum_post_status?: 'not_requested' | 'pending' | 'attempted' | 'created' | 'deleted';
  vod_forum_thread_id?: string | null;
  alliance_discord_channel_id?: string | null;
  alliance_discord_role_ids?: string[];
  origin_guild_id?: string | null;
  /** Member who calls the event and gets Caller's Cut on its split; the creator by default. */
  caller_user_id?: number;
}

export interface BattlePerformanceStats {
  total_battles: number;
  wins: number;
  losses: number;
  /** Percentage in 0..100: wins / (wins + losses). */
  win_rate: number;
  total_kills: number;
  total_deaths: number;
  kill_death_ratio: number;
  total_kill_fame: number;
  average_guild_players: number;
  top_opponents: OpponentPerformanceView[];
}

export interface OpponentPerformanceView {
  guild_id: string | null;
  guild_name: string;
  battles: number;
  wins: number;
  losses: number;
  guild_kill_fame: number;
  opponent_kill_fame: number;
}

export interface CompPerformanceView {
  comp_id: number;
  comp_name: string;
  events_with_battles: number;
  stats: BattlePerformanceStats;
}

export interface EventSplitStats {
  total_splits: number;
  pending_splits: number;
  completed_splits: number;
  not_completed_splits: number;
  lost_splits: number;
  estimated_market_value: string;
  repair_value: string;
  bags_value: string;
  completed_net_value: string;
  participant_entries: number;
}

export interface EventRosterRole {
  /** `null` identifies the automatic, unlimited Fill role. */
  id: number | null;
  build_id: number | null;
  name: string;
  is_fill: boolean;
  /** Weapon of the role's build; `null` for Fill and for builds without a main-loadout weapon. */
  weapon_key: string | null;
  /** Party whose seats the role extends; `null` for the virtual Fill role. */
  party_id: number | null;
}

export interface EventFight {
  id: number;
  started_at: string;
  ended_at: string | null;
  grouping_method: 'seeded' | 'automatic' | 'manual' | string;
  grouping_confidence: number;
  needs_review: boolean;
  /** Raw AlbionBB Battle IDs, in their persisted Fight sequence. */
  battle_ids: string[];
  /** Optional canonical aggregates when included by the event-detail endpoint. */
  outcome?: FightOutcomeView;
  stats?: FightAggregateStats;
  segment_count?: number;
  total_players?: number;
  total_kills?: number;
  total_fame?: number;
}

/** Optional aggregate metrics exposed by the canonical fight detail endpoint. */
export interface FightAggregateStats {
  total_players?: number;
  players?: number;
  total_kills?: number;
  kills?: number;
  total_deaths?: number;
  deaths?: number;
  total_fame?: number;
  total_kill_fame?: number;
  kill_fame?: number;
  kill_death_ratio?: number;
  win_rate?: number;
}

export interface FightOutcomeView {
  outcome: 'victory' | 'defeat' | 'draw' | 'unknown';
  evidence_count: number;
  method: string;
}

/** Aggregate row returned by the canonical, guild-wide fight list. */
export interface FightListItem {
  id: number;
  event_id: number | null;
  event_title: string | null;
  started_at: string;
  ended_at: string | null;
  grouping_method: string;
  grouping_confidence: number;
  needs_review: boolean;
  segment_count: number;
  total_players: number;
  total_kills: number;
  /** Not sent by the API yet; the Battles page sums it when present. */
  total_deaths?: number;
  total_fame: number;
  outcome: FightOutcomeView;
}

/* ------------------- Guild roster of a battle or a fight ------------------- */

/**
 * How a member's observed build compares with the build of their event roster seat
 * (`GET /api/battles/:id/roster`, `GET /api/fights/:id/roster`).
 */
export type BuildVerdict =
  | 'exact'
  | 'similar'
  | 'other_build'
  | 'wrong'
  | 'unobserved'
  | 'no_seat'
  | 'no_event';

/** One equipped item, as observed in the kill feed or as planned by a build. */
export interface RosterItem {
  slot: BuildSlot;
  /** Observed items keep tier and enchantment (`T8_2H_HOLYSTAFF@2`); planned ones are tier-less. */
  item_type: string;
  name: string | null;
  icon: string | null;
}

export interface RosterAssignedBuild {
  build_id: number;
  name: string;
  role: string;
  party_name: string | null;
  items: RosterItem[];
}

export interface RosterBuildRef {
  id: number;
  name: string;
}

export interface GuildRosterMember {
  albion_player_id: string | null;
  name: string;
  user_id: number | null;
  username: string | null;
  /** Battles of the fight the member appears in (1 for a battle). */
  battles_present: number;
  kills: number;
  deaths: number;
  assists: number;
  kill_fame: number;
  death_fame: number;
  item_power: number;
  damage_done: number;
  healing_done: number;
  role: string | null;
  /** The build the member was seen wearing most; empty when never seen. */
  loadout: RosterItem[];
  loadout_source: 'death' | 'kill' | 'assist' | 'group' | null;
  observations: number;
  /** Every distinct weapon seen, when more than one. */
  weapons_seen: string[];
  assigned: RosterAssignedBuild | null;
  verdict: BuildVerdict;
  mismatched_slots: BuildSlot[];
  matched_build: RosterBuildRef | null;
}

export interface RosterAbsentMember {
  user_id: number;
  username: string;
  build_name: string | null;
  party_name: string | null;
}

export interface GuildRosterView {
  battle_ids: number[];
  stored_battle_ids: number[];
  event: { id: number; title: string } | null;
  members: GuildRosterMember[];
  absent: RosterAbsentMember[];
  /** Members per verdict. */
  verdicts: Record<BuildVerdict, number>;
}

export interface FightSegmentSummary {
  battle_id: number;
  sequence_number: number;
  started_at: string;
  ended_at: string | null;
  total_players: number;
  total_kills: number;
  total_fame: number;
}

export interface ObservedFriendlyPlayer {
  albion_player_id: string;
  name: string;
  guild_id: string;
  guild_name: string;
  segments_observed: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  death_fame: number;
  average_item_power: number;
  user_id: number | null;
}

export interface FightPlannedComp {
  id: number;
  name: string | null;
}

export interface PlannedFightParticipant {
  user_id: number;
  username: string;
  albion_player_id: string | null;
  primary_build_id: number | null;
  primary_build_name: string | null;
  secondary_build_id: number | null;
  secondary_build_name: string | null;
  observed: boolean;
}

export interface FightParticipantCoverage {
  event_linked: boolean;
  planned_participants: number;
  matchable_planned_participants: number;
  observed_planned_participants: number;
  unmatched_planned_participants: number;
  unplanned_observed_players: number;
  persisted_segments: number;
  total_segments: number;
}

/* ------------------------- Fight management ------------------------- */

/** Payload for consolidating compatible canonical fights. */
export interface MergeFightsRequest {
  target_fight_id: number;
  fight_ids: number[];
}

/** Payload for moving one battle segment between compatible fights. */
export interface MoveBattleRequest {
  battle_id: number;
  target_fight_id: number;
}

/** Payload for extracting a proper subset of segments into a new fight. */
export interface SplitFightRequest {
  battle_ids: number[];
}

/** Result of a manual fight grouping operation. */
export interface FightMutationResult {
  fight_id: number;
  deleted_fight_ids: number[];
  battle_ids: number[];
}

/**
 * Canonical fight detail. Rich analytics are optional so the page also supports
 * responses produced before the backend aggregation rollout.
 */
export interface FightDetail extends EventFight {
  event_id?: number | null;
  created_at?: string;
  updated_at?: string;
  stats?: FightAggregateStats;
  segment_count?: number;
  total_players?: number;
  total_kills?: number;
  total_deaths?: number;
  total_fame?: number;
  total_kill_fame?: number;
  unique_players?: number;
  kill_death_ratio?: number;
  win_rate?: number;
  guilds?: BattleGuildSummary[];
  players?: BattlePlayer[];
  /** Friendly, enemy and third-party sides with totals and composition (backend verdict). */
  sides?: FightSideView[];
  /** Every kill in time order, killer credited by damage rather than last hit. */
  kills?: FightKillView[];
  estimated_losses?: BattleLossEstimate;
  segments?: FightSegmentSummary[];
  observed_friendly_players?: ObservedFriendlyPlayer[];
  planned_comp?: FightPlannedComp | null;
  planned_participants?: PlannedFightParticipant[];
  participant_coverage?: FightParticipantCoverage;
}

/**
 * Which side of a fight a guild fought on: ours, the largest hostile alliance, or anyone else.
 * Decided by the backend; never re-derive it from names.
 */
export type FightSide = 'friendly' | 'enemy' | 'third';

export interface FightRoleCount {
  /** Build role key or `unknown`. */
  role: string;
  players: number;
}

export interface FightSideView {
  side: FightSide;
  /** Alliances (or guilds without one) on this side, largest first. */
  groups: string[];
  /** Guild names on this side, for mapping guild and player rows to a side. */
  guild_names: string[];
  players: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  /** Composition by role, largest first. */
  roles: FightRoleCount[];
}

export interface FightKillParticipant {
  name: string;
  guild_name?: string | null;
  alliance_name?: string | null;
  /** Main-hand item id at the time of the kill. */
  weapon?: string | null;
  /** Role of that weapon, or `unknown`. */
  role: string;
  side: FightSide;
}

export interface FightKillView {
  event_id: number;
  battle_id: number;
  time: string;
  /** Credited killer: top damage dealer of the killing side, else the last hit. */
  killer: FightKillParticipant;
  /** Who landed the last hit, when that is not the credited killer. */
  last_hit?: string | null;
  victim: FightKillParticipant;
  victim_item_power: number;
  total_kill_fame: number;
}

export interface EventDetailView extends EventView {
  active_comp_id: number | null;
  active_comp_name: string | null;
  active_comp_capacity: number | null;
  /** Fill is always present; all remaining entries are event-specific extra build roles. */
  roster_roles: EventRosterRole[];
  /** The event's parties in order; empty for flash masses. */
  parties: EventParty[];
  participants: EventParticipant[];
  /** Canonical real-world fights; raw segments remain available in `battles`. */
  fights: EventFight[];
  battles: EventBattleSummary[];
  stats: BattlePerformanceStats;
  estimated_losses: BattleLossEstimate;
  splits: SplitSummary[];
  split_stats: EventSplitStats;
}

export interface EventParticipant {
  user_id: number;
  username: string;
  discord_id: string | null;
  /** `null` identifies the virtual, unlimited Fill role. */
  primary_build_id: number | null;
  primary_build_name: string;
  secondary_build_id: number | null;
  secondary_build_name: string | null;
  /** Third build choice; older API responses omit it. */
  tertiary_build_id?: number | null;
  tertiary_build_name?: string | null;
  assigned_build_id?: number | null;
  assigned_build_name?: string | null;
  /** Weapons the member declared (or an officer locked). Empty when none. */
  weapons: ParticipantWeapon[];
  /** Member guild the participant signed up for; `null` when unattributed or the event is not linked. */
  guild?: ParticipantGuild | null;
}

/** Member guild a participant of a linked (alliance) event is attributed to. */
export interface ParticipantGuild {
  tenant_id: string;
  name: string;
}

/** Participant fields included by the live roster snapshot. */
export interface EventRosterParticipant {
  user_id: number;
  username: string;
  discord_id: string | null;
  primary_build_id: number | null;
  primary_build_name: string;
  secondary_build_id: number | null;
  secondary_build_name: string | null;
  /** Third build choice; older API responses omit it. */
  tertiary_build_id?: number | null;
  tertiary_build_name?: string | null;
  assigned_build_id?: number | null;
  assigned_build_name?: string | null;
  weapons: ParticipantWeapon[];
  guild?: ParticipantGuild | null;
}

/** How many seats of one role a party has. */
export interface EventPartyRoleCount {
  role: string;
  count: number;
}

/** One party of an event: a comp, an optional label and its seat summary. */
export interface EventParty {
  id: number;
  /** 1-based order inside the event. */
  position: number;
  /** Optional label ("Clap", "Brawl"). */
  name: string | null;
  /** The comp stored on the party. */
  comp_id: number;
  /** The comp whose seats the party has now; differs from `comp_id` only for a single-party event. */
  active_comp_id: number;
  /** Name of the effective comp. */
  comp_name: string;
  /** Comp seats plus the party's extra roles. */
  seat_count: number;
  filled_count: number;
  /** Board party numbers the party spans (more than one when its comp has over 20 seats). */
  board_party_numbers: number[];
  role_counts: EventPartyRoleCount[];
}

/** A concrete composition seat in the authoritative event roster. */
export interface EventRosterSeat {
  /** Stable key `party:{party_id}:build:{build_id}:{n}`. */
  key: string;
  party_id: number;
  party_name: string | null;
  /** 1-based order of the seat's party inside the event. */
  party_position: number;
  party_number: number;
  position: number;
  build_id: number;
  build_name: string;
  build_version: number;
  role: string;
  /** Weapon of the seat's build; `null` when the build has no main-loadout weapon. */
  weapon_key: string | null;
  participant: EventRosterParticipant | null;
}

/** A registered participant not occupying a concrete roster seat. */
export interface EventRosterBenchParticipant extends EventRosterParticipant {}

/** Authoritative roster snapshot returned by the roster endpoints. */
export interface EventRosterView {
  event_id: number;
  roster_version: number;
  active_comp_id: number;
  parties: EventParty[];
  seats: EventRosterSeat[];
  bench: EventRosterBenchParticipant[];
}

/** Add a party, last in order, built from a comp. */
export interface CreateEventPartyRequest {
  comp_id: number;
  name?: string;
  expected_roster_version: number;
}

/** Change a party's comp and/or label; an empty `name` clears the label. */
export interface UpdateEventPartyRequest {
  comp_id?: number;
  name?: string;
  expected_roster_version: number;
}

/** Remove a party. */
export interface DeleteEventPartyRequest {
  expected_roster_version: number;
}

/** Reorder the parties; `party_ids` lists every party of the event. */
export interface ReorderEventPartiesRequest {
  party_ids: number[];
  expected_roster_version: number;
}

/** The roster after changing or removing a party, with the members it put back on the waiting list. */
export interface EventPartyChange {
  roster: EventRosterView;
  unseated_count: number;
}

/** The builds one party offers a member signing up. */
export interface EventSignupPartyGroup {
  party_id: number;
  position: number;
  name: string | null;
  comp_name: string;
  /** That party's builds with its own quantities; availability as in the flat list. */
  builds: EventSignupBuild[];
}

/** Assign a registered participant to a concrete roster seat. */
export interface AssignRosterSeatRequest {
  user_id: number;
  expected_roster_version: number;
}

/** Remove the participant from a concrete roster seat. */
export interface ClearRosterSeatRequest {
  expected_roster_version: number;
}

/** Exchange the participants assigned to two concrete roster seats. */
export interface SwapRosterSeatsRequest {
  source_seat_key: string;
  target_seat_key: string;
  expected_roster_version: number;
}

/** Fill currently empty concrete roster seats from registered participants. */
export interface AutoFillRosterRequest {
  expected_roster_version: number;
  /**
   * `'greedy'` (the default when omitted) keeps today's first-fit-in-signup-order behaviour.
   * `'best_fit'` solves the whole unassigned roster at once, maximising the weapon fit of every
   * pairing plus signup preference.
   */
  strategy?: 'greedy' | 'best_fit';
}

/** Whether a member asked for this seat's build, or the pairing is unrelated to their signup. */
export type RosterFitPreference = 'none' | 'secondary' | 'primary';

/** How well one member fits one seat, from their declared weapons ("My weapons"). */
export interface RosterFitScore {
  /**
   * The member's level on the seat's weapon. `null` when they declared no weapons at all, or
   * declared only other weapons.
   */
  proficiency: WeaponProficiency | null;
  /** Whether an officer certified the member on the seat's weapon. */
  certified?: boolean;
  preference: RosterFitPreference;
  /** Reasons this pairing cannot be made; empty when it can. */
  blocking: string[];
  /**
   * Higher is better: main 2, basic 1, plus 0.5 when certified (a certified weapon the member did
   * not declare counts as basic); no declared weapons 0.5, only other weapons 0.1; plus 0.5 for a
   * primary and 0.25 for a secondary signup preference.
   */
  score: number;
}

/** One seat the optimiser proposes filling. */
export interface RosterPlacement {
  seat_key: string;
  user_id: number;
  score: RosterFitScore;
}

/**
 * A preview of `POST .../roster/auto-fill` with `strategy: 'best_fit'` — every placement here
 * targets a currently-empty seat, so applying it never displaces someone already assigned.
 */
export interface RosterSuggestions {
  placements: RosterPlacement[];
  /** Bench members the solver could not seat — more members than open seats, or every remaining
   * pairing was blocked. */
  unplaced_members: number[];
  /** Seats nothing could be placed into. */
  unfilled_seats: string[];
}

export interface RosterRealtimeReadyMessage {
  type: 'ready';
  event_id: number;
  roster_version: number;
}

export interface RosterRealtimeChangedMessage {
  type: 'roster_changed';
  event_id: number;
  roster_version: number;
  change_kind?: string;
  changed_seat_keys?: string[];
}

export interface RosterRealtimeResyncRequiredMessage {
  type: 'resync_required';
  event_id: number;
  roster_version: number;
}

/** Notifications sent by `GET /api/events/{id}/roster/live`. */
export type RosterRealtimeMessage =
  RosterRealtimeReadyMessage | RosterRealtimeChangedMessage | RosterRealtimeResyncRequiredMessage;

export interface EventFilters {
  search?: string;
  date_from?: string;
  date_to?: string;
  archived?: boolean;
}

export interface EventBattleSummary {
  id: number;
  albionbb_battle_id: string;
  battle_started_at: string;
  guild_players_count: number;
  battle_total_players: number | null;
  fetched_at: string;
  guild_kills: number;
  guild_deaths: number;
  guild_kill_fame: number;
  /**
   * This segment's canonical Fight outcome ('victory' | 'defeat' | 'draw' | 'unknown').
   * Every segment of the same multi-segment Fight reports the same value — Fase 0-5 resolves
   * outcome at the Fight level, not per raw battle segment. 'unknown' means the segment has no
   * linked Fight yet, not that we lost.
   */
  outcome: 'victory' | 'defeat' | 'draw' | 'unknown';
  opponent_guild_id: string | null;
  opponent_guild_name: string | null;
  opponent_players_count: number | null;
  opponent_kills: number | null;
  opponent_deaths: number | null;
  opponent_kill_fame: number | null;
}

export interface CreateEventRequest {
  title: string;
  description?: string;
  call_to_arms?: boolean;
  regear?: boolean;
  /** `flash` (no comp, one timer) or `organized` (the default). */
  event_kind?: 'flash' | 'organized';
  /**
   * Who the event is for. Omitted = derived from the pinged roles. A Community event pings the
   * Guild, Alliance and Community roles; a Call to Arms is always Guild.
   */
  audience?: 'guild' | 'community';
  /** Minimum sets each member brings, such as `1` or `1+2`. Organized events only. */
  min_sets?: string;
  /** Required for organized events, absent for flash. */
  comp_id?: number;
  /** Optional planning threshold; reaching it advances to the next comp expansion. */
  player_cap?: number;
  event_date_utc: string;
  mass_time_utc?: string;
  start_time_utc?: string;
  /** Discord role IDs to mention in the event announcement. */
  discord_role_ids?: string[];
  /** Also create an empty loot split already linked to this event. */
  create_split?: boolean;
  island_tab_id?: number;
  /** Member guild that owns `island_tab_id`. Required on alliance tenants, rejected on guilds. */
  origin_guild_id?: string;
  ping_alliance?: boolean;
  /** Create a VOD forum post for members to reply to with video links. Defaults off. */
  vod_forum_post_enabled?: boolean;
  discord_delivery?: 'calendar' | 'message' | 'forum';
}

export interface UpdateEventRequest {
  title?: string;
  description?: string;
  call_to_arms?: boolean;
  regear?: boolean;
  /** Minimum sets each member brings, such as `1` or `1+2`; `''` clears it. */
  min_sets?: string;
  event_date_utc?: string;
  mass_time_utc?: string;
  start_time_utc?: string;
  comp_id?: number;
  ping_alliance?: boolean;
  alliance_discord_message_id?: string | null;
  /** New caller (Caller's Cut on the linked split); `0` resets it to the creator. */
  caller_user_id?: number;
}

export interface UpdateEventBattlesRequest {
  battle_ids: string[];
}

/**
 * Body of `POST /api/events/{id}/participate`. Send `build_ids` (up to three distinct builds,
 * first choice first; `[]` is the virtual Fill role) or the legacy primary/secondary pair, never
 * both.
 */
export interface ParticipateEventRequest {
  build_ids?: number[];
  /** Legacy: `null` selects the virtual, unlimited Fill role. */
  primary_build_id?: number | null;
  secondary_build_id?: number;
}

/** One guild the current caller may be attributed to when signing up (alliance context). */
export interface ParticipationGuildOption {
  tenant_id: string;
  name: string;
}

/* ----------------------------- Battles ------------------------------ */

export interface BattleGuildSummary {
  id: string;
  name: string;
  alliance_name?: string | null;
  alliance_id?: string | null;
  players: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  winner: boolean;
  average_item_power?: number;
  /** Backend verdict: this guild fights on the requesting tenant's side. */
  is_friendly?: boolean;
  /** Backend verdict: this is the requesting tenant's own guild. */
  is_own?: boolean;
}

export interface BattleSummary {
  battle_id: number;
  start_time: string;
  end_time: string;
  total_players: number;
  total_kills: number;
  total_fame: number;
  guilds: BattleGuildSummary[];
  /**
   * Our side's outcome, decided by the backend's single rule. Absent only on
   * payloads that never passed through a guild-scoped service call — render it,
   * never recompute it.
   */
  outcome?: 'victory' | 'defeat' | 'draw' | 'unknown';
  /** The caller's own line in the battle. Set only by `GET /api/battles/me`. */
  personal?: PersonalBattleStats | null;
}

/** One player's stat line in a stored battle. */
export interface PersonalBattleStats {
  kills: number;
  deaths: number;
  kill_fame: number;
}

/** Mode of a battle sync refresh run. */
export type BattleRefreshMode = 'normal' | 'force';

/** Answer of `POST /api/battles/refresh`. */
export type BattleRefreshOutcome = 'started' | 'already_running' | 'cooldown' | 'unavailable';

/** One battle sync run, running or finished. */
export interface BattleRefreshRun {
  mode: BattleRefreshMode;
  trigger: 'schedule' | 'manual';
  started_at: string;
  finished_at?: string | null;
  phase: string;
  stored: number;
  refreshed: number;
  failed: number;
  pages_scanned: number;
  fights_seeded: number;
  repaired: number;
  error?: string | null;
}

/** Refresh state of the tenant's battle sync (`GET`/`POST /api/battles/refresh`). */
export interface BattleRefreshStatus {
  outcome?: BattleRefreshOutcome | null;
  available: boolean;
  running: boolean;
  current?: BattleRefreshRun | null;
  last?: BattleRefreshRun | null;
  retry_after_seconds?: number | null;
  force_retry_after_seconds?: number | null;
}

export interface BattlePlayer {
  id: string;
  name: string;
  guild_id: string;
  guild_name: string;
  alliance_name?: string | null;
  alliance_id?: string | null;
  kills: number;
  deaths: number;
  kill_fame: number;
  death_fame: number;
  item_power: number;
  /** Backend verdict: the player's guild fights on the requesting tenant's side. */
  is_friendly?: boolean;
  /** Damage dealt toward kills, from the kill feed's participants. */
  damage_done?: number;
  /** Healing done toward kills, from the kill feed's participants. */
  healing_done?: number;
  /** Kills taken part in without the final blow. */
  assists?: number;
  /** Main-hand item type last seen on the player. */
  main_weapon?: string | null;
  /**
   * Backend verdict: ZvZ role of `main_weapon` from the role table (`tank`, `healer`, `support`,
   * `dps`, `battle_mount`, `brawler`, or `unknown`). Render it; never guess from the weapon name.
   */
  role?: string | null;
}

export interface BattleKillParticipant {
  id: string;
  name: string;
  guild_id: string | null;
  guild_name: string | null;
  alliance_name?: string | null;
  alliance_id?: string | null;
  /** Backend verdict: the participant's guild fights on the requesting tenant's side. */
  is_friendly?: boolean;
}

export interface BattleKillEvent {
  event_id: number;
  time: string;
  killer: BattleKillParticipant;
  victim: BattleKillParticipant;
  killer_item_power: number;
  victim_item_power: number;
  total_kill_fame: number;
  raw: unknown;
}

export interface BattleLossEstimate {
  total_estimated_loss: number;
  priced_items: number;
  total_items: number;
  players: PlayerLossEstimate[];
  guilds: GuildLossEstimate[];
}

export interface PlayerLossEstimate {
  player_name: string;
  guild_name: string | null;
  estimated_loss: number;
  deaths: number;
  priced_items: number;
  total_items: number;
}

export interface GuildLossEstimate {
  guild_name: string;
  estimated_loss: number;
  deaths: number;
  priced_items: number;
  total_items: number;
}

export interface BattleDetail extends BattleSummary {
  /**
   * The guild event this battle was fought under.
   *
   * Null means the background sync found it and it was never linked, so it
   * cannot be attributed to one of our compositions.
   */
  linked_event: LinkedEvent | null;
  players: BattlePlayer[];
  kills: BattleKillEvent[];
  estimated_losses: BattleLossEstimate;
}

/* ------------------------------ Albion ------------------------------ */

export interface AlbionGuildMember {
  id: string;
  name: string;
  guild_name?: string | null;
}

export interface AlbionPlayer {
  id: string;
  name: string;
  guild_id: string | null;
  guild_name: string | null;
  kill_fame: number;
  death_fame: number;
  /** True for members of the configured guild; the search lists them first. */
  in_guild?: boolean;
}

export interface AlbionGuild {
  id: string;
  name: string;
  member_count: number;
  kill_fame: number;
}

export interface AlbionSearchResult {
  guilds: AlbionGuild[];
  players: AlbionPlayer[];
  /** True when Albion's global search was unreachable and only the guild roster answered. */
  partial?: boolean;
}

export interface AlbionAllianceChoice {
  id: string;
  name: string;
}

export interface AlbionLinkStatus {
  linked: boolean;
  albion_player_id?: string;
  albion_player_name?: string;
  linked_at?: string;
}

export interface AlbionLinkRequest {
  albion_player_id: string;
  albion_player_name: string;
}

/* ----------------------------- OpenAlbion --------------------------- */

export interface OpenAlbionWeapon {
  id: number;
  name: string;
  tier: string;
  category_id: number | null;
  subcategory_id: number | null;
}

export interface OpenAlbionWeaponStats {
  enchantment: number;
  tiers: Array<{ quality: string; stats: Record<string, number> }>;
}

export interface OpenAlbionItem {
  id: number;
  name: string;
  tier: string;
  type: string;
  category_id: number | null;
  subcategory_id: number | null;
  identifier?: string | null;
  icon?: string | null;
}

export interface OpenAlbionCategory {
  id: number;
  name: string;
  type: string | null;
  subcategories: OpenAlbionCategory[];
}

/* ------------------------------ Comps ------------------------------- */

export interface BuildCategoryView {
  id: number;
  name: string;
  slug?: string;
  description?: string | null;
  created_at?: string;
}

export interface CreateBuildCategoryRequest {
  name: string;
  description?: string;
}

export interface UpdateBuildCategoryRequest {
  name?: string;
  description?: string;
}

export interface CompCategoryView {
  id: number;
  name: string;
  slug?: string;
  description?: string | null;
  created_at?: string;
}

export interface CreateCompCategoryRequest {
  name: string;
  description?: string;
}

export interface UpdateCompCategoryRequest {
  name?: string;
  description?: string;
}

export type BuildSlot =
  'weapon' | 'off_hand' | 'head' | 'armor' | 'shoes' | 'cape' | 'bag' | 'potion' | 'food' | 'mount';

/** The guild event a battle was fought under. */
export interface LinkedEvent {
  id: number;
  title: string;
  call_to_arms: boolean;
  regear: boolean;
}

/** Which loadout of a build an item belongs to: the main set, or the single swap. */
export type BuildLoadout = 'main' | 'swap';

/** One selectable ability on an equipped item. */
export interface OpenAlbionAbility {
  /** Albion's internal spell id; also the icon key. */
  id: string;
  name: string;
  cooldown?: string | null;
  energy?: string | null;
}

/**
 * Every ability an item family offers, keyed in the catalog by tier-stripped base identifier.
 *
 * `active` and `passive` map a 1-based slot index to the choices that slot accepts. Active slots
 * 1/2/3 are the player's Q/W/E on a weapon; armor pieces have one active slot, bound to D (head),
 * R (chest) or F (shoes). An item with zero slots of a kind carries an empty map.
 */
export interface OpenAlbionItemAbilities {
  label: string;
  slot_type: string | null;
  two_handed: boolean;
  active_slots: number;
  passive_slots: number;
  active: Record<string, OpenAlbionAbility[]>;
  passive: Record<string, OpenAlbionAbility[]>;
}

/** The abilities chosen on one equipped item, keyed by 1-based slot index. */
export interface BuildItemSpells {
  active: Record<string, string>;
  passive: Record<string, string>;
}

export interface BuildItemSlot {
  /** Defaults to `'main'` for items saved before swaps existed. */
  loadout: BuildLoadout;
  /** Chosen abilities. Absent on items saved before ability selection existed. */
  spells?: BuildItemSpells;
  slot: BuildSlot;
  openalbion_item_type: string;
  openalbion_item_id: number;
  openalbion_item_name: string;
  openalbion_item_icon?: string | null;
  openalbion_item_tier?: string | null;
  /** Albion quality 1..=5. Omitted on older rows; treat as Excellent (4). */
  openalbion_item_quality?: number | null;
  /**
   * Albion enchantment 0..=4. Omitted on rows saved before enchantment was recorded; treat as
   * plain (0). With the tier, this is what fixes the item's Item Power.
   */
  openalbion_item_enchantment?: number | null;
}

export interface BuildSummary {
  id: number;
  name: string;
  description: string | null;
  role: BuildRole;
  category_id: number;
  /** Version within the `(creator, name, category, role)` group. Starts at 1. */
  version: number;
  category_name: string | null;
  /** Internal id of the author; compare with `DiscordUserProfile.user_id`. */
  created_by_id: number;
  created_by_username: string;
  updated_at: string;
  item_count: number;
  /** Items in the main loadout; a build fills 10 slots. */
  main_item_count: number;
  /** When this build was archived, if it has been. `null` means it's active. */
  archived_at: string | null;
  /** `weapon:{BASE}` of the main-loadout weapon; `null` when the build has none. */
  weapon_key: string | null;
  /** Tier-less display name of {@link weapon_key}. */
  weapon_name: string | null;
}

/** One sibling version of a build or comp, for the version switcher. */
export interface VersionRef {
  id: number;
  version: number;
}

export interface BuildDetail extends BuildSummary {
  items: BuildItemSlot[];
  /** Every version sharing this build's `(creator, name, category, role)` identity, in version order. */
  versions?: VersionRef[];
}

/** Battle numbers attributed to the players who actually ran one build version. */
export interface BuildBattleStats {
  events: number;
  battles: number;
  /** Signed-up players found by name in a battle snapshot — the real sample size. */
  matched_players: number;
  wins: number;
  losses: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  death_fame: number;
}

/**
 * How one build version has performed.
 *
 * `stats` is `null` — not zeroed — when the version has no battle data, so "never used" stays
 * distinguishable from "lost every time".
 */
export interface BuildPerformanceView {
  build_id: number;
  build_name: string;
  version: number;
  signups_as_primary: number;
  signups_as_secondary: number;
  /** Signed-up members with no linked Albion account; excluded from `stats`. */
  players_without_an_albion_link: number;
  stats: BuildBattleStats | null;
}

/** Provenance of the bundled Albion combat dataset — echoed on every combat response. */
export interface DatasetVersion {
  source: string;
  dumps_commit: string;
  dumps_committed_at: string;
  generated_at: string;
  generator_version: number;
}

/** One specialization node's contribution to a single item's Item Power. */
export interface SpecContribution {
  node: string;
  /** `'spec'` for a leaf specialization, `'mastery'` for the family node. */
  kind: string;
  level: number;
  item_power: number;
}

/** Item Power for one equipped item, itemised so every point traces to its source. */
export interface ItemIpBreakdown {
  slot: BuildSlot;
  base: string;
  tier: number;
  enchantment: number;
  quality: number;
  base_item_power: number;
  quality_bonus: number;
  spec_bonus: number;
  total: number;
  /** `null` for capes and bags, which have no combat specialization at all. */
  spec_node: string | null;
  contributions: SpecContribution[];
  /** True when the item's base identifier is unknown to the dataset — a data gap, not a zero. */
  unknown_item: boolean;
}

/** Item Power across a whole loadout, as the character sheet reports it. */
export interface CharacterIpBreakdown {
  /** One entry per equipped item, in character-sheet slot order. */
  items: ItemIpBreakdown[];
  /** The mean over the six counted slots — the figure the character sheet shows. */
  average: number;
  /** The sum the mean is taken from, with a two-handed weapon counted twice. */
  total: number;
  empty_slots: BuildSlot[];
  two_handed: boolean;
  /** False until a family mastery level is recorded, which makes every figure a lower bound. */
  mastery_levels_known: boolean;
}

/** An Item Power figure, with the ceiling it is measured against. */
export interface ItemPowerView {
  breakdown: CharacterIpBreakdown;
  /** The same loadout with every specialization node at 100. */
  at_max_spec: number;
  dataset_version: DatasetVersion;
}

/** Which auto-attack category a target's incoming damage is measured against for focus fire. */
export type AttackerStyle = 'melee' | 'ranged' | 'mounted';

/** The two sides a resolved effect can land on — the engine has no geometry, so nothing finer. */
export type EffectSide = 'ally' | 'enemy' | 'other';

/** One cast to resolve in isolation, with the context the engine cannot infer on its own. */
export interface DeclaredCast {
  /** A label for the caster, echoed back on the outcome. Not interpreted. */
  caster_label: string;
  spell_id: string;
  cast_at: number;
  /** How many targets this cast hits. Clamped to the dataset's escalation ceiling. Defaults to 1. */
  target_count?: number;
  /** Attackers, including this one, already hitting the implied target. Defaults to 0. */
  concurrent_attackers?: number;
  attacker_style?: AttackerStyle;
  /** Same-kind crowd-control applications already landed on the implied target. Defaults to 0. */
  prior_cc_stacks?: number;
}

/** Force sizes a burst is evaluated against, for the zerg debuff. `>= 21` starts applying it. */
export interface SideCounts {
  ally_count?: number;
  enemy_count?: number;
}

/** One resolved damage or healing line, after every multiplier. */
export interface ResolvedAttributeChange {
  side: EffectSide;
  attribute: string;
  base_change: number;
  resolved_change: number;
}

/** One resolved crowd-control application, after diminishing returns and the zerg debuff. */
export interface ResolvedCrowdControl {
  kind: string;
  side: EffectSide;
  base_time: number;
  resolved_time: number;
}

/** One cast, fully resolved. */
export interface CastOutcome {
  caster_label: string;
  spell_id: string;
  /** `cast_at + hit_delay` — when the effect actually lands. */
  land_at: number;
  attribute_changes: ResolvedAttributeChange[];
  crowd_control: ResolvedCrowdControl[];
  escalation_multiplier: number;
  focus_fire_reduction: number;
  /** Effect keys the engine could not turn into numbers for this spell. */
  unsupported: string[];
}

/** A burst window to resolve: the casts, and the side counts the zerg debuff needs. */
export interface SimulateRequest {
  casts: DeclaredCast[];
  sides?: SideCounts;
}

/** The whole burst, resolved and summed. */
export interface BurstResult {
  casts: CastOutcome[];
  total_damage_to_enemies: number;
  total_healing_to_allies: number;
  /** Spell ids the engine does not know at all. */
  unknown_spells: string[];
}

/** A resolved burst, with the dataset it was computed against. */
export interface SimulateView extends BurstResult {
  dataset_version: DatasetVersion;
}

/** Which side of the fight a unit group belongs to. */
export type ScenarioSide = 'ally' | 'enemy';

/** One group of identical units in a saved test — e.g. "5 Polehammers". */
export interface ScenarioUnitGroup {
  /** Stable id this group's units and casts are addressed by: `"{id}#0"`..`"{id}#{count-1}"`. */
  id: string;
  side: ScenarioSide;
  /** Display label, e.g. `"Polehammer"`. Not interpreted. */
  label: string;
  /**
   * The Albion catalog base identifier this group's label/spells were picked from (e.g.
   * `"2H_POLEHAMMER"`). A UI hint only — the engine never reads it — so the Timeline tab can offer
   * that item's actual abilities instead of a free-text spell id.
   */
  item_id?: string | null;
  /**
   * The build this group's weapon was taken from, if any. A UI hint like [[ScenarioUnitGroup.item_id]] —
   * the engine never reads it — so the editor can say a group is "Polehammer ZvZ" rather than only
   * that it holds a polehammer.
   */
  build_id?: number | null;
  count?: number;
  /** Hit points per unit, declared by the caller — the engine does not derive this from Item Power. */
  hit_points?: number;
}

/** One cast in a saved test's timeline, naming its own targets explicitly. */
export interface ScenarioDeclaredCast {
  /** The [[ScenarioUnitGroup.id]] doing the casting. */
  caster_group_id: string;
  spell_id: string;
  /** Seconds into the burst window the cast starts. */
  cast_at: number;
  /** The exact unit instance ids this cast hits, e.g. `"enemy-plate#0"`. */
  target_ids: string[];
  attacker_style?: AttackerStyle;
}

/** A saved test's unit groups and timeline. */
export interface ScenarioDefinition {
  groups: ScenarioUnitGroup[];
  casts: ScenarioDeclaredCast[];
}

/** One unit instance's fate over the whole burst. */
export interface ScenarioUnitOutcome {
  /** `"{group_id}#{n}"`. */
  id: string;
  group_id: string;
  group_label: string;
  side: ScenarioSide;
  starting_hp: number;
  /** Total damage received, uncapped — can exceed `starting_hp`; see [[ScenarioResult.overkill_ratio]]. */
  damage_taken: number;
  healing_received: number;
  /** `(starting_hp - damage_taken + healing_received)`, clamped at `0`. */
  remaining_hp: number;
  /** When this unit's `remaining_hp` first reached `0`, if it did. */
  died_at: number | null;
}

/** One cast, resolved in context, with the automatically-derived numbers that made it so. */
export interface ScenarioResolvedCastLog {
  caster_group_id: string;
  spell_id: string;
  /** `cast_at + hit_delay` — when the effect actually lands, and the order casts are processed in. */
  land_at: number;
  target_ids: string[];
  /** Attackers found hitting one of this cast's targets, including this cast itself. */
  concurrent_attackers: number;
  /** Earlier same-kind crowd-control applications found on this cast's targets. */
  prior_cc_stacks: number;
  escalation_multiplier: number;
  focus_fire_reduction: number;
  /** The resolved change applied to *each* named target — not a pooled total. */
  per_target_health_change: number;
  crowd_control: ResolvedCrowdControl[];
  unsupported: string[];
}

/** The whole burst, resolved — the shape stored verbatim in a pinned run. */
export interface ScenarioResult {
  /** One entry per unit instance, in group declaration order. */
  units: ScenarioUnitOutcome[];
  /** One entry per cast that resolved, ordered by `land_at`. */
  casts: ScenarioResolvedCastLog[];
  total_damage_dealt: number;
  total_healing_done: number;
  deaths: number;
  /** Mean `died_at` across units that died, `null` when nobody did. */
  average_time_to_kill: number | null;
  /** Fraction of `total_damage_dealt` that landed on an already-dead target. */
  overkill_ratio: number;
  /** Casts whose `spell_id` is not in the bundled dataset at all. */
  unknown_spells: string[];
  /** Casts dropped for naming no targets at all. */
  casts_with_no_targets: string[];
}

/** Request body to create a combat test scenario. */
export interface CreateScenarioRequest {
  name: string;
  definition?: ScenarioDefinition;
}

/** Request body to edit a scenario version in place. */
export interface UpdateScenarioRequest {
  name?: string;
  definition?: ScenarioDefinition;
}

/** A scenario version, without its definition — for list views. */
export interface ScenarioSummary {
  id: number;
  name: string;
  version: number;
  created_by: number;
  created_by_username: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  /** How many times this version has been run. */
  run_count: number;
}

/** The full scenario version, with its definition. */
export interface ScenarioDetail extends ScenarioSummary {
  definition: ScenarioDefinition;
  /** Every version sharing this scenario's name, oldest first. Shares [[VersionRef]] with builds/comps. */
  versions: VersionRef[];
}

/** One pinned run of a scenario version, for list views. */
export interface RunSummary {
  id: number;
  scenario_id: number;
  engine_version: number;
  dataset_commit: string;
  ran_by: number;
  ran_by_username: string;
  ran_at: string;
}

/** A pinned run, with its full resolved result. */
export interface RunDetail extends RunSummary {
  result: ScenarioResult;
}

export interface CompBuildEntry {
  build_id: number;
  build: BuildSummary;
  quantity: number;
}

export interface CompSummary {
  id: number;
  name: string;
  description: string | null;
  category_id: number;
  /** Version within the `(creator, name, category)` group. Starts at 1. */
  version: number;
  category_name: string | null;
  /** Internal id of the author; compare with `DiscordUserProfile.user_id`. */
  created_by_id: number;
  created_by_username: string;
  created_at: string;
  build_count: number;
  total_quantity: number;
  parent_id: number | null;
  /** When this comp was archived, if it has been. `null` means it's active. */
  archived_at: string | null;
}

export interface CompDetail extends CompSummary {
  builds: CompBuildEntry[];
  /** Every version sharing this comp's `(creator, name, category)` identity, in version order. */
  versions?: VersionRef[];
}

export interface ItemPriceRow {
  slot: BuildSlot;
  openalbion_item_id: number;
  openalbion_item_name: string;
  unit_price: number | string;
  city: string;
}

export interface BuildPriceView {
  build_id: number;
  items: ItemPriceRow[];
  total: number | string;
  priced_at: string;
}

export interface CompBuildPriceRow {
  build_id: number;
  build_name: string;
  quantity: number;
  unit_total: number | string;
  subtotal: number | string;
}

export interface CompPriceView {
  comp_id: number;
  builds: CompBuildPriceRow[];
  total: number | string;
  priced_at: string;
}

export interface CompFilters {
  category_id?: number;
  q?: string;
  search?: string;
  date_from?: string;
  date_to?: string;
  /** When `true`, lists archived comps instead of active ones. */
  archived?: boolean;
}

export type BuildRole = 'healer' | 'support' | 'dps' | 'tank' | 'battle_mount' | 'brawler';

export interface CreateBuildRequest {
  name: string;
  description?: string;
  role: BuildRole;
  category_id: number;
  items?: BuildItemSlot[];
}

export interface UpdateBuildRequest {
  name?: string;
  description?: string;
  role?: BuildRole;
  category_id?: number;
}

export interface CreateCompRequest {
  name: string;
  description?: string;
  category_id: number;
  parent_id?: number;
  builds: Array<{ build_id: number; quantity: number }>;
}

export interface UpdateCompRequest {
  name?: string;
  description?: string;
  category_id?: number;
  /** `null` explicitly removes the parent. */
  parent_id?: number | null;
}

/* ------------------------------ Utils ------------------------------- */

export interface OcrResult {
  text: string;
  lines: string[];
}

/* ---------------------------- Siphoned ----------------------------- */

export interface SiphonedEntryView {
  id: number;
  occurred_at: string;
  player_name: string;
  reason: string;
  amount: number;
  source: 'albion_export';
  ingest_batch: string | null;
  ingested_at: string;
}

export interface SiphonedPlayerBalance {
  player_name: string;
  total_deposited: number;
  total_withdrawn: number;
  net: number;
  entry_count: number;
  first_seen: string;
  last_seen: string;
}

export interface SiphonedEntryMutationRequest {
  occurred_at: string;
  player_name: string;
  reason: string;
  amount: number;
}

export type SiphonedIngestRow = SiphonedEntryMutationRequest;

export interface SiphonedIngestRequest {
  rows: SiphonedIngestRow[];
}

export interface SiphonedIngestResponse {
  batch_id: string;
  ingested_count: number;
  ingested_at: string;
}

export interface SiphonedBatchSummary {
  batch_id: string;
  ingested_at: string;
  row_count: number;
}

export interface SiphonedSettlementQuote {
  quote_id: string;
  player_name: string;
  debt: number;
  unit_price: number;
  total: number;
  expires_at: string;
}

export interface DeletedCount {
  deleted_count: number;
}

/* ----------------------------- Regear ------------------------------ */

export type RegearStatus = 'available' | 'pending' | 'approved' | 'rejected';

export type RegearBuildSlot =
  'weapon' | 'off_hand' | 'head' | 'armor' | 'shoes' | 'cape' | 'bag' | 'potion' | 'food' | 'mount';

export interface RegearBreakdownRow {
  slot: RegearBuildSlot;
  item_id: string;
  quality: number;
  unit_price: number | string;
  quantity: number;
  included: boolean;
}

export type RegearSource = 'extracted' | 'self_reported';

export interface RegearDeathView {
  id: number;
  event_id: number;
  event_title: string;
  event_battle_id: number | null;
  albionbb_battle_id: string | null;
  albion_kill_event_id: string | null;
  source: RegearSource;
  killed_at: string;
  user_id: number | null;
  player_name: string;
  primary_build_id: number | null;
  primary_build_name: string | null;
  loadout_json: Record<string, unknown>;
  auto_estimate_total: number | string;
  auto_estimate_breakdown: RegearBreakdownRow[];
  status: RegearStatus;
  requested_at: string | null;
  decided_at: string | null;
  decided_by_user_id: number | null;
  final_amount: number | string | null;
  final_breakdown: RegearBreakdownRow[] | null;
  officer_note: string | null;
  bank_transaction_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface RegearDeathFilters {
  event_id?: number;
  status?: RegearStatus;
  user_id?: number;
  global?: boolean;
  bank_transaction_id?: number;
}

export interface RegearSettingsView {
  weekly_request_topup_amount: number;
  weekly_request_cap: number;
  bonus_request_cap: number;
  enabled_slots_mask: number;
  pricing_location: string;
  pricing_fallback_strategy: 'cheapest_any' | 'strict';
}

export interface UpdateRegearSettingsRequest {
  weekly_request_topup_amount?: number;
  weekly_request_cap?: number;
  bonus_request_cap?: number;
  enabled_slots_mask?: number;
  pricing_location?: string;
  pricing_fallback_strategy?: 'cheapest_any' | 'strict';
}

export interface AcceptRegearRequest {
  final_amount: number | string;
  breakdown: RegearBreakdownRow[];
  note?: string;
}

export interface RejectRegearRequest {
  note: string;
}

export interface RegearBudgetSummary {
  weekly_balance: number;
  weekly_cap: number;
  bonus_balance: number;
  bonus_cap: number;
}

export interface RegearExtractionReport {
  event_id: number;
  battles_scanned: number;
  deaths_inserted: number;
  deaths_skipped: number;
}

export interface SelfServiceCompBuildOption {
  build_id: number;
  build_name: string;
  quantity: number;
}

export interface SelfServiceEventOption {
  event_id: number;
  event_title: string;
  primary_build_id: number | null;
  primary_build_name: string | null;
  secondary_build_id: number | null;
  secondary_build_name: string | null;
  comp_id: number;
  comp_builds: SelfServiceCompBuildOption[];
}

export interface RegearItemOverride {
  slot: RegearBuildSlot;
  openalbion_item_id: number;
  openalbion_item_quality: number;
  openalbion_item_enchantment: number;
}

export interface CreateSelfServiceRegearRequest {
  event_id: number;
  build_id: number;
  item_overrides: RegearItemOverride[];
}

/* ------------------------------ Admin ------------------------------- */

export interface AdminMessage {
  message: string;
}

/* ------------------------------- Intel ------------------------------ */

/** Engagement bracket a scouted composition falls into. */
export type IntelScoutCategory = 'gank' | 'small_scale' | 'zvz';

/** One enemy player observed in a scouted composition. */
export interface ScoutedPlayer {
  name: string;
  role: string;
  /**
   * Main-hand weapon. Absent when the player never appeared in the kill feed,
   * which is the normal case for most of a large enemy force.
   */
  weapon: string | null;
  /** True when the role came from the keyword fallback, not a curated build. */
  role_inferred: boolean;
  item_power: number;
}

/** Summary of a scouted enemy composition. */
export interface ScoutedCompSummary {
  id: number;
  name: string;
  opponent_guild_id: string | null;
  opponent_guild_name: string;
  opponent_alliance_name: string | null;
  category: IntelScoutCategory;
  player_count: number;
  /**
   * How many observed players contributed a weapon. Lower than `player_count`
   * whenever the kill feed covered only part of the fight, which weakens the
   * weapon half of every similarity score involving this scout.
   */
  weapon_sample_size: number;
  full_weapon_coverage: boolean;
  avg_ip: number;
  roles: Record<string, number>;
  weapons: Record<string, number>;
  source_battle_count: number;
  threat_score: number;
  is_archived: boolean;
  notes: string | null;
  first_seen_at: string;
  saved_at: string;
}

/** One cell of the matchup matrix. */
export interface MatchupRow {
  our_comp_id: number;
  our_comp_name: string;
  scouted_comp_id: number;
  battles: number;
  wins: number;
  losses: number;
  win_rate: number;
}

/** How much of the underlying battle data could be attributed to a comp. */
export interface MatchupCoverage {
  total_battles: number;
  battles_with_comp: number;
}

/** The matchup matrix plus the caveat that explains its gaps. */
export interface MatchupReport {
  rows: MatchupRow[];
  coverage: MatchupCoverage;
}

/** Our comp ranked as an answer to a scouted composition. */
export interface CounterSuggestion {
  comp_id: number;
  comp_name: string;
  similarity: number;
  battles: number;
  wins: number;
  losses: number;
  win_rate: number;
  /** True when we have actually fought this pairing, rather than inferred it. */
  tested: boolean;
}

/** One scored comparison against another composition. */
export interface SimilarityHit {
  id: number;
  name: string;
  score: number;
  full_weapon_coverage: boolean;
}

/** Full dossier for one scouted composition. */
export interface ScoutedCompDetail extends ScoutedCompSummary {
  players: ScoutedPlayer[];
  source_battle_ids: number[];
  fingerprint: string;
  matchups: MatchupRow[];
  matchup_coverage: MatchupCoverage;
  recommended_counter: CounterSuggestion | null;
}

/** The result of scouting a battle. */
export interface ScoutOutcome {
  scouted_comp_id: number | null;
  name: string;
  opponent_guild_name: string;
  category: IntelScoutCategory;
  player_count: number;
  weapon_sample_size: number;
  merged: boolean;
  already_linked: boolean;
}

/** Body of a scout update. */
export interface UpdateScoutRequest {
  name?: string;
  notes?: string;
  category?: IntelScoutCategory;
  is_archived?: boolean;
}

/* ------------------------- Enemies (opponent dossiers) ------------------------- */

/** Battle-derived tallies shared by both the guild and player list/detail views. */
export interface EnemyRollup {
  /** Distinct `enemy_player_battles.battle_id` values. */
  battles_fought: number;
  /** Sum of `our_kills_on_them` across those battles. */
  our_kills: number;
  /** Sum of `their_kills_on_us` across those battles. */
  their_kills: number;
}

/** One row of `GET /api/enemies/guilds`. */
export interface EnemyGuildSummary extends EnemyRollup {
  id: number;
  /** Opaque identity key (`"id:<albion guild id>"` or `"name:<lowercased name>"`). */
  guild_key: string;
  /** Latest known display name. */
  name: string;
  /** Alliance display name the guild currently belongs to, when known. */
  current_alliance_name: string | null;
  /** RFC 3339. When this guild was first observed. */
  first_seen_at: string;
  /** RFC 3339. When this guild was most recently observed. */
  last_seen_at: string;
  /** Officer-set flag marking this guild for closer attention. */
  is_watchlisted: boolean;
}

/** One historical value ever observed for an {@link EnemyAliasGroup}. */
export interface EnemyAliasValue {
  /** The observed value itself (a name or an alliance name). */
  value: string;
  /** RFC 3339. When this value was first observed. */
  first_seen_at: string;
  /** RFC 3339. When this value was most recently observed. */
  last_seen_at: string;
}

/** Every distinct value ever observed for one alias `kind` (`"name"` or `"alliance"`). */
export interface EnemyAliasGroup {
  /** `"name"` or `"alliance"`. */
  kind: string;
  /** Every distinct value observed for this kind, oldest first. */
  values: EnemyAliasValue[];
}

/**
 * One roster entry in an {@link EnemyGuildDossier}: an enemy player currently
 * believed to belong to this guild, plus their most recently observed build.
 */
export interface EnemyGuildRosterPlayer {
  id: number;
  /** Opaque identity key. */
  player_key: string;
  /** Latest known display name. */
  name: string;
  /** Combat role from this player's most recent battle row, when known. */
  role: string | null;
  /** Main-hand item type id from this player's most recent battle row. */
  main_hand_item_id: string | null;
  /** Item power from this player's most recent battle row. */
  item_power: number | null;
  /** RFC 3339. When this player was first observed. */
  first_seen_at: string;
  /** RFC 3339. When this player was most recently observed. */
  last_seen_at: string;
}

/** One bucket of a weapon histogram: how many battle-participations used a given weapon. */
export interface WeaponHistogramEntry {
  /** Raw upstream item type id of the main-hand weapon. */
  main_hand_item_id: string;
  /** Number of battle rows observed with this weapon. */
  count: number;
}

/** Full dossier for `GET /api/enemies/guilds/{id}`. */
export interface EnemyGuildDossier extends EnemyRollup {
  id: number;
  /** Opaque identity key. */
  guild_key: string;
  /** Raw Albion guild id, when present. */
  albion_guild_id: string | null;
  /** Latest known display name. */
  name: string;
  /** Alliance id the guild currently belongs to, when known. */
  current_alliance_id: string | null;
  /** Alliance display name the guild currently belongs to, when known. */
  current_alliance_name: string | null;
  /** RFC 3339. When this guild was first observed. */
  first_seen_at: string;
  /** RFC 3339. When this guild was most recently observed. */
  last_seen_at: string;
  /** Officer-set flag marking this guild for closer attention. */
  is_watchlisted: boolean;
  /** Free-form officer notes. */
  notes: string | null;
  /** Name/alliance history, grouped by kind. */
  aliases: EnemyAliasGroup[];
  /** Enemy players currently believed to belong to this guild. */
  roster: EnemyGuildRosterPlayer[];
  /** Main-hand weapon usage across every battle row of every roster player, most-used first. */
  weapon_histogram: WeaponHistogramEntry[];
}

/** One row of `GET /api/enemies/players`. */
export interface EnemyPlayerSummary extends EnemyRollup {
  id: number;
  /** Opaque identity key. */
  player_key: string;
  /** Latest known display name. */
  name: string;
  /** The enemy guild this player is currently believed to belong to, when known. */
  current_enemy_guild_id: number | null;
  /** That guild's latest known display name, when known. */
  current_enemy_guild_name: string | null;
  /** Combat role from this player's most recent battle row. */
  role: string | null;
  /** Main-hand item type id from this player's most recent battle row. */
  main_hand_item_id: string | null;
  /** Item power from this player's most recent battle row. */
  item_power: number | null;
  /** RFC 3339. When this player was first observed. */
  first_seen_at: string;
  /** RFC 3339. When this player was most recently observed. */
  last_seen_at: string;
}

/** One battle-by-battle history row in an {@link EnemyPlayerDossier}. */
export interface EnemyPlayerBattleEntry {
  /** Canonical AlbionBB battle id. */
  battle_id: number;
  /** RFC 3339. The battle's own time. */
  occurred_at: string;
  /** Assigned combat role, when classified. */
  role: string | null;
  /** Raw upstream item type id of the player's main-hand weapon, when observed. */
  main_hand_item_id: string | null;
  /** This player's item power, as observed in this battle. */
  item_power: number;
  /** Kills we landed on this player within this one battle. */
  our_kills_on_them: number;
  /** Kills this player landed on us within this one battle. */
  their_kills_on_us: number;
}

/** Full dossier for `GET /api/enemies/players/{id}`. */
export interface EnemyPlayerDossier extends EnemyRollup {
  id: number;
  /** Opaque identity key. */
  player_key: string;
  /** Raw Albion player id, when present. */
  albion_player_id: string | null;
  /** Latest known display name. */
  name: string;
  /** How `player_key` was derived: `"player_id"` or `"name_only"`. */
  identity_source: string;
  /** The enemy guild this player is currently believed to belong to, when known. */
  current_enemy_guild_id: number | null;
  /** That guild's latest known display name, when known. */
  current_enemy_guild_name: string | null;
  /** RFC 3339. When this player was first observed. */
  first_seen_at: string;
  /** RFC 3339. When this player was most recently observed. */
  last_seen_at: string;
  /** Officer-set flag marking this player for closer attention. */
  is_watchlisted: boolean;
  /** Free-form officer notes. */
  notes: string | null;
  /** Full battle-by-battle history, newest first. */
  battles: EnemyPlayerBattleEntry[];
}

/* --------------------------- Intel report --------------------------- */

/** One battle, scored so the best and worst can be surfaced. */
export interface FightSummary {
  battle_id: number;
  started_at: string;
  is_win: boolean;
  kills: number;
  deaths: number;
  kill_fame: number;
  opponent: string | null;
  score: number;
}

/** Headline combat performance. */
export interface ReportOverview {
  fights: number;
  wins: number;
  losses: number;
  win_rate: number;
  kills: number;
  deaths: number;
  kill_death_ratio: number;
  kill_fame: number;
  silver_lost: number;
  avg_item_power: number;
  enemy_avg_item_power: number;
  item_power_delta: number;
  win_streak: number;
  best_fight: FightSummary | null;
  worst_fight: FightSummary | null;
  attributed_fights: number;
}

/** Roster, attendance and role coverage. */
export interface ReportOperations {
  roster: number;
  officers: number;
  unlinked: number;
  events_total: number;
  events_live: number;
  events_scheduled: number;
  events_finished: number;
  call_to_arms: number;
  cta_rate: number;
  attendance: number;
  slots: number;
  fill_rate: number;
  role_need: Record<string, number>;
  role_fill: Record<string, number>;
  inactive_members: string[];
}

/**
 * Silver flow.
 *
 * `outflow_splits`, `outflow_regear` and `outflow_other` are slices of
 * `outflow_total`, not additions to it — they sum to it exactly.
 */
export interface ReportEconomy {
  loot_in: number;
  outflow_total: number;
  outflow_splits: number;
  outflow_regear: number;
  outflow_other: number;
  net: number;
  bank_pending: number;
  bank_requested: number;
  bank_withdrawn: number;
  bank_donated?: number;
  /** Unclaimed credits officers expired to the Guild Bank in the window. */
  bank_expired?: number;
  regear_open: number;
  regear_paid: number;
  regear_approved_total?: number;
  regear_approved_count?: number;
  regear_pending_count?: number;
  split_pending: number;
  split_completed: number;
  split_completed_count?: number;
  split_pending_count?: number;
  split_gross_loot?: number;
  split_bags_total?: number;
  split_repair_total?: number;
  split_tax_total?: number;
  split_net_distributed?: number;
  split_avg_fee_pct?: number;
  split_pending_repair_total?: number;
  split_pending_tax_total?: number;
  guild_treasury_net?: number;
  siphoned_net: number;
  fame_per_player: number;
  fame_per_million_lost: number;
}

/** One member's contribution over the window. */
export interface ReportMemberRow {
  user_id: number;
  username: string;
  albion_name: string | null;
  role: string;
  is_officer: boolean;
  linked: boolean;
  events_signed: number;
  fill_rate: number;
  fights: number;
  kills: number;
  deaths: number;
  kill_death_ratio: number;
  kill_fame: number;
  death_fame: number;
  silver_lost: number;
  regears_claimed: number;
  regear_silver: number;
  split_earnings: number;
  bank_pending: number;
  siphoned: number;
}

/** One of our comps and how it has performed. */
export interface ReportCompRow {
  comp_id: number;
  name: string;
  seats: number;
  events: number;
  fights: number;
  wins: number;
  losses: number;
  win_rate: number;
  kills: number;
  deaths: number;
  fill_rate: number;
}

/** One scouted opponent and our record against them. */
export interface ReportEnemyRow {
  scouted_comp_id: number;
  name: string;
  opponent_guild_name: string;
  category: IntelScoutCategory;
  player_count: number;
  wins: number;
  losses: number;
  threat_score: number;
  last_seen: string;
  counter_comp_name: string | null;
}

export interface WeaponShare {
  weapon: string;
  count: number;
}

/**
 * One calendar week's activity, Monday-anchored in UTC.
 *
 * Every metric on the report is a total over the window; a trend needs
 * direction, which only a series of these gives you.
 */
export interface TrendBucket {
  week_start: string;
  fights: number;
  wins: number;
  losses: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  silver_lost: number;
  events: number;
  attendance: number;
  loot_in: number;
  gross_loot?: number;
  bags_in?: number;
  repair_cost?: number;
  tax_in?: number;
  net_distributed?: number;
  outflow: number;
  regear_paid: number;
}

export interface HourBucket {
  hour: number;
  fights: number;
  wins: number;
  losses: number;
}

export interface TimelineEntry {
  at: string;
  kind: 'battle' | 'event' | 'scout';
  title: string;
  detail: string;
}

export interface LeaderboardEntry {
  user_id: number;
  username: string;
  value: number;
}

export interface ReportLeaderboards {
  attendance: LeaderboardEntry[];
  kills: LeaderboardEntry[];
  deaths: LeaderboardEntry[];
  kill_fame: LeaderboardEntry[];
  death_fame: LeaderboardEntry[];
  silver_lost: LeaderboardEntry[];
  split_earnings: LeaderboardEntry[];
  regear_silver: LeaderboardEntry[];
  siphoned: LeaderboardEntry[];
}

/** Caveats that explain gaps in the report's numbers. */
export interface ReportDataQuality {
  total_battles: number;
  attributed_battles: number;
  /** Albion characters seen in battle that map to no linked member. */
  unlinked_players: string[];
}

/** The whole guild report. */
export interface GuildReport {
  from: string;
  to: string;
  overview: ReportOverview;
  operations: ReportOperations;
  economy: ReportEconomy;
  members: ReportMemberRow[];
  comps: ReportCompRow[];
  enemies: ReportEnemyRow[];
  our_meta: WeaponShare[];
  enemy_meta: WeaponShare[];
  hours: HourBucket[];
  /** One entry per calendar week, oldest first, including quiet weeks. */
  trends: TrendBucket[];
  timeline: TimelineEntry[];
  leaderboards: ReportLeaderboards;
  data_quality: ReportDataQuality;
}

/** One member's activity in a single week — the per-player counterpart to {@link TrendBucket}. */
export interface PlayerTrendBucket {
  week_start: string;
  fights: number;
  wins: number;
  losses: number;
  win_rate: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  silver_lost: number;
}

/** One member's combat record for a window: their roster row, a weekly breakdown, and recent fights. */
export interface PlayerReport {
  user_id: number;
  username: string;
  albion_name: string | null;
  role: string;
  is_officer: boolean;
  linked: boolean;
  from: string;
  to: string;
  member: ReportMemberRow;
  /** One entry per week in the window, oldest first, including quiet weeks. */
  weekly: PlayerTrendBucket[];
  /** This member's fights, newest first. */
  recent_fights: FightSummary[];
  win_streak: number;
}

/* ------------------------- Intel: our own side ------------------------- */

/** Period keys the Intel endpoints accept; anything else is sent as `from`/`to`. */
export type IntelPeriodKey = '7d' | '30d' | '90d' | 'all' | 'custom';

/** A fight's stored outcome, from the tenant's side. `unknown` is never a loss. */
export type IntelOutcome = 'victory' | 'defeat' | 'draw' | 'unknown';

/** The window a response was computed over. */
export interface IntelPeriodView {
  key: IntelPeriodKey;
  /** For `all`, the first fight on record; null when there is none. */
  from: string | null;
  to: string;
}

/**
 * Combat totals over a set of fights. Rates are `null` when their denominator is empty,
 * so "no fights" and "0%" stay different things.
 */
export interface IntelTotals {
  fights: number;
  wins: number;
  losses: number;
  draws: number;
  unknown: number;
  decided: number;
  /** Percentage 0..100. */
  win_rate: number | null;
  fights_with_stats: number;
  kills: number;
  deaths: number;
  kd_ratio: number | null;
  kill_fame: number;
  death_fame: number;
  avg_players: number | null;
  avg_item_power: number | null;
  enemy_avg_item_power: number | null;
  /** Null unless the caller holds `intel.report.view`. */
  estimated_silver_lost: number | null;
}

export interface IntelWeek {
  week_start: string;
  fights: number;
  wins: number;
  losses: number;
  draws: number;
  win_rate: number | null;
  kills: number;
  deaths: number;
  kill_fame: number;
  avg_players: number | null;
}

export interface IntelOpponentRecord {
  opponent: string;
  fights: number;
  wins: number;
  losses: number;
  draws: number;
  win_rate: number | null;
}

/** One fight from our side; `fight_id` links to `/fights/:id`. */
export interface IntelFightRow {
  fight_id: number;
  started_at: string;
  event_id: number | null;
  event_title: string | null;
  comp_id: number | null;
  comp_name: string | null;
  outcome: IntelOutcome;
  opponent: string | null;
  segments: number;
  /** Null when the fight has no computed rollup. */
  our_players: number | null;
  enemy_players: number | null;
  kills: number | null;
  deaths: number | null;
  kd_ratio: number | null;
  kill_fame: number | null;
  death_fame: number | null;
  avg_item_power: number | null;
  enemy_avg_item_power: number | null;
  estimated_silver_lost: number | null;
}

export interface IntelDataQuality {
  fights_without_stats: number;
  fights_unknown_outcome: number;
  fights_without_comp: number;
}

/** `GET /api/intel/overview`. */
export interface IntelOverview {
  period: IntelPeriodView;
  current: IntelTotals;
  /** Null for `period=all`. */
  previous: IntelTotals | null;
  weekly: IntelWeek[];
  recent_fights: IntelFightRow[];
  top_opponents: IntelOpponentRecord[];
  /** When we fight: one cell per weekday × UTC hour that saw a fight. */
  rhythm: IntelRhythmCell[];
  /** Sessions (fights < 40 min apart), newest first, capped. */
  sessions: IntelSession[];
  /** All sessions in the period, not just the listed ones. */
  session_count: number;
  /** Means over our victories versus our defeats. */
  win_factors: IntelWinFactor[];
  data_quality: IntelDataQuality;
}

export interface IntelRhythmCell {
  /** 0 = Monday … 6 = Sunday, UTC (server time). */
  weekday: number;
  /** 0–23, UTC. */
  hour: number;
  fights: number;
  wins: number;
  decided: number;
  /** 0–100; null when nothing was decided. */
  win_rate: number | null;
}

export interface IntelSession {
  started_at: string;
  last_fight_at: string;
  fights: number;
  wins: number;
  losses: number;
  draws: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  peak_players: number | null;
}

export interface IntelWinFactor {
  key: 'our_players' | 'enemy_players' | 'item_power_gap';
  wins_avg: number | null;
  losses_avg: number | null;
  wins_sample: number;
  losses_sample: number;
}

export interface IntelCompUsage {
  comp_id: number;
  name: string;
  events: number;
  totals: IntelTotals;
  last_used_at: string;
  best_matchup: IntelOpponentRecord | null;
  worst_matchup: IntelOpponentRecord | null;
  matchups: IntelOpponentRecord[];
}

/** `GET /api/intel/comps`. */
export interface IntelComps {
  period: IntelPeriodView;
  comps: IntelCompUsage[];
  total_fights: number;
  unattributed_fights: number;
  /** How comps were built across every fight of the period, event or not. */
  analysis?: IntelCompAnalysis;
}

export interface IntelRoleCount {
  role: string;
  count: number;
}

/** Fights of a group and our record in them (`decided` = wins + losses + draws). */
export interface IntelGroupRecord {
  fights: number;
  wins: number;
  decided: number;
  win_rate: number | null;
}

export interface IntelSizeMix extends IntelGroupRecord {
  /** `1-10`, `11-20`, `21-30` or `31+` of our players. */
  bucket: string;
  roles: IntelRoleCount[];
}

export interface IntelHealerShareBucket extends IntelGroupRecord {
  /** `<10`, `10-15`, `15-20` or `20+` percent healers among our players with a known role. */
  bucket: string;
}

export interface IntelWeaponRecord extends IntelGroupRecord {
  weapon: string;
  role: string;
  appearances: number;
  deaths: number;
}

export interface IntelRoleDeaths {
  role: string;
  appearances: number;
  deaths: number;
  deaths_per_appearance: number | null;
}

export interface IntelCompAnalysis {
  fights: number;
  by_size: IntelSizeMix[];
  healer_share: IntelHealerShareBucket[];
  role_mix: { ours: IntelRoleCount[]; theirs: IntelRoleCount[] };
  our_weapons: IntelWeaponRecord[];
  /** Opponents' weapons; the record is ours in the fights they appeared in. */
  enemy_weapons: IntelWeaponRecord[];
  role_deaths: IntelRoleDeaths[];
  /** Our record by how many tanks we fielded (`0`, `1`, `2`, `3`, `4+`). */
  tank_count?: IntelCountBucket[];
  /** Our record when our healer share was above, equal to or below the opponents' (`more`, `even`, `fewer`). */
  healer_edge?: IntelCountBucket[];
  /** Our mean players per role in victories and in defeats. */
  role_mix_by_outcome?: { wins: IntelRoleAverage[]; losses: IntelRoleAverage[] };
}

/** A labelled group of fights and our record in them. */
export interface IntelCountBucket extends IntelGroupRecord {
  bucket: string;
}

/** Mean players of one role per fight. */
export interface IntelRoleAverage {
  role: string;
  avg: number;
}

/** One direction of the kill ledger; `guilds` are the killers' guilds or the victims'. */
export interface IntelKillLedger {
  kills: number;
  killers: IntelKillerShare[];
  weapons: WeaponShare[];
  guilds: { name: string; kills: number }[];
}

/** `GET /api/intel/killers`: who kills us and whom we kill (credited killer, allies count as us). */
export interface IntelKillers {
  period: IntelPeriodView;
  against_us: IntelKillLedger;
  by_us: IntelKillLedger;
}

/** One guild of our side over the period, with our record in the fights it joined. */
export interface IntelAllianceGuild extends IntelGroupRecord {
  name: string;
  /** The tenant's own guild (never true for an alliance tenant). */
  own: boolean;
  avg_players: number;
  kills: number;
  deaths: number;
  kill_fame: number;
  /** Percent of our side's players over the period. */
  player_share: number | null;
  /** Percent of our side's kills over the period. */
  kill_share: number | null;
}

/** `GET /api/intel/alliance`: each guild's weight, and our record alone or together. */
export interface IntelAlliance {
  period: IntelPeriodView;
  fights: number;
  /** Heaviest first (share of our players). */
  guilds: IntelAllianceGuild[];
  /** Fights where a single guild of ours fought. */
  alone: IntelGroupRecord;
  /** Fights where two or more guilds of ours fought side by side. */
  together: IntelGroupRecord;
}

/** One row of the weapon → role table (`GET /api/intel/weapon-roles`). */
export interface IntelWeaponRoleRow {
  weapon: string;
  role: string;
  kind: string;
  sure: boolean;
}

export interface IntelRosterMember {
  user_id: number;
  username: string;
  albion_name: string | null;
  role: string;
  is_officer: boolean;
  active: boolean;
  linked: boolean;
  fights: number;
  /** Percentage 0..100 of fights with a computed rollup; null when there were none. */
  attendance_rate: number | null;
  wins: number;
  losses: number;
  draws: number;
  win_rate: number | null;
  kills: number;
  deaths: number;
  kd_ratio: number | null;
  kill_fame: number;
  death_fame: number;
  avg_item_power: number | null;
  weapons: WeaponShare[];
  main_role: string | null;
  last_fight_at: string | null;
  last_fight_id: number | null;
  /** Damage dealt toward kills over the period (gameinfo records only kill participation). */
  damage_done: number;
  /** Healing done toward kills over the period. */
  healing_done: number;
  /** Kills taken part in without the final blow. */
  assists: number;
  /** Percentage 0..100 of attended fights survived without a death. */
  survival_rate: number | null;
  build_compliance: IntelBuildCompliance;
  /** Lifetime statistics from Albion, independent of the period; null until fetched or unlinked. */
  lifetime?: IntelMemberLifetime | null;
}

/** A member's lifetime fame outside our fights, as Albion reports it (refreshed daily). */
export interface IntelMemberLifetime {
  pve: {
    total: number;
    royal: number;
    outlands: number;
    avalon: number;
    hellgate: number;
    corrupted_dungeon: number;
    mists: number;
  };
  gathering: { total: number; fiber: number; hide: number; ore: number; rock: number; wood: number };
  crafting: number;
  fishing: number;
  farming: number;
  crystal_league: number;
  stats_at: string | null;
  fetched_at: string;
}

/** The guild's median member for each lifetime figure. */
export interface IntelLifetimeMedians {
  members: number;
  pve: number;
  gathering: number;
  crafting: number;
  fishing: number;
  farming: number;
}

/** A player who killed the member; `weapon` is the tier-less id they used most. */
export interface IntelKillerShare {
  name: string;
  guild_name: string | null;
  weapon: string | null;
  kills: number;
}

/** Who killed the member in the fights they attended (credited killer, not the last hit). */
export interface IntelMemberDeaths {
  total: number;
  killers: IntelKillerShare[];
  weapons: WeaponShare[];
}

/** Whether the member fought with the weapon of the build they signed up with. */
export interface IntelBuildCompliance {
  checked: number;
  matched: number;
  secondary: number;
  mismatched: number;
  unobserved: number;
  /** Percentage 0..100 of judged fights on build; unobserved fights are left out. */
  rate: number | null;
}

export type IntelBuildVerdict = 'match' | 'secondary' | 'mismatch' | 'unobserved';

/** One member's record with one weapon (`weapon` is the tier-less item id). */
export interface IntelWeaponPerformance {
  weapon: string;
  fights: number;
  wins: number;
  losses: number;
  draws: number;
  win_rate: number | null;
  kills: number;
  deaths: number;
  kd_ratio: number | null;
  kill_fame: number;
  death_fame: number;
  survival_rate: number | null;
  avg_item_power: number | null;
  damage_done: number;
  healing_done: number;
  assists: number;
}

export interface IntelUnlinkedPlayer {
  name: string;
  fights: number;
}

/** `GET /api/intel/roster`. `scope` is `self` when the caller may only see their own row. */
export interface IntelRoster {
  period: IntelPeriodView;
  total_fights: number;
  scope: 'all' | 'self';
  members: IntelRosterMember[];
  unlinked_players: IntelUnlinkedPlayer[];
}

export interface IntelRoleShare {
  role: string;
  count: number;
}

export interface IntelPlayerWeek {
  week_start: string;
  fights: number;
  wins: number;
  losses: number;
  draws: number;
  kills: number;
  deaths: number;
  kill_fame: number;
}

export interface IntelPlayerFight {
  fight_id: number;
  started_at: string;
  event_title: string | null;
  comp_id: number | null;
  comp_name: string | null;
  outcome: IntelOutcome;
  opponent: string | null;
  kills: number;
  deaths: number;
  kill_fame: number;
  death_fame: number;
  avg_item_power: number | null;
  weapon: string | null;
  role: string | null;
  damage_done: number;
  healing_done: number;
  assists: number;
  /** The primary build signed up with for this fight's event. */
  planned_build: string | null;
  /** That build's tier-less weapon id. */
  planned_weapon: string | null;
  build_verdict: IntelBuildVerdict | null;
}

export interface IntelBuildUse {
  build_id: number;
  name: string;
  role: string;
  events: number;
}

export interface IntelPlayerComp {
  comp_id: number;
  name: string;
  fights: number;
  wins: number;
  losses: number;
  draws: number;
}

/** `GET /api/intel/roster/{user_id}`. */
export interface IntelPlayer {
  period: IntelPeriodView;
  total_fights: number;
  member: IntelRosterMember;
  weekly: IntelPlayerWeek[];
  fights: IntelPlayerFight[];
  weapons: WeaponShare[];
  /** Record per weapon, most-played first. */
  weapon_stats: IntelWeaponPerformance[];
  roles: IntelRoleShare[];
  builds: IntelBuildUse[];
  comps: IntelPlayerComp[];
  guild_lifetime?: IntelLifetimeMedians | null;
  deaths?: IntelMemberDeaths;
  /** Members who fought beside this one most often, and our record together. */
  teammates?: IntelTeammate[];
  /** Whom the member killed (credited kills): victim, their guild, how often. `weapon` is null. */
  victims?: IntelMemberDeaths;
}

/** A member who shared fights with another. */
export interface IntelTeammate extends IntelGroupRecord {
  user_id: number;
  username: string;
  albion_name: string | null;
}

/* --------------------- Intel: fights, mass, rivals, killboard --------------------- */

/** Which side drew first blood in a fight. */
export type IntelSide = 'us' | 'them';

/** One fight with the details the Fights tab analyses. */
export interface IntelFightInsight {
  fight: IntelFightRow;
  /** The side of the first stored kill; null when no kill was stored. */
  first_blood: IntelSide | null;
  /** Our players with the healer role who died. */
  healers_lost: number;
  /** Our players with the tank role who died. */
  tanks_lost: number;
  /** Enemy players with the healer role we killed. */
  healers_killed: number;
  /** Distinct enemy guilds in the fight. */
  enemy_guilds: number;
  /** Names of those guilds, sorted. */
  enemy_guild_names?: string[];
  /** Distinct enemy alliances, sorted. */
  enemy_alliances?: string[];
  /** From the start to the stored end (or the last kill); null when unknown. */
  duration_minutes: number | null;
}

/** Kills in one minute after the fights' start, all fights pooled. `minute` 30 means 30 or later. */
export interface IntelKillMinute {
  minute: number;
  our_kills: number;
  our_deaths: number;
}

/** `GET /api/intel/fights`. */
export interface IntelFights {
  period: IntelPeriodView;
  /** Fights in the period (the list may be capped). */
  total: number;
  /** Newest first, capped at 500. */
  fights: IntelFightInsight[];
  win_factors: IntelWinFactor[];
  kill_minutes: IntelKillMinute[];
  data_quality: IntelDataQuality;
}

/** One mass session (fights less than 40 minutes apart). */
export interface IntelMassSession extends IntelSession {
  /** Start of the first fight to the end of the last one. */
  duration_minutes: number;
  /** Distinct members seen in the session. */
  members: number;
}

/** Turnout of one fight, oldest first. */
export interface IntelTurnoutPoint {
  fight_id: number;
  started_at: string;
  outcome: IntelOutcome;
  our_players: number | null;
  enemy_players: number | null;
}

/** One member's presence in the period's fights. */
export interface IntelMassMember {
  user_id: number;
  username: string;
  albion_name: string | null;
  fights: number;
  sessions: number;
  /** Percentage 0..100 of the period's sessions the member showed up to. */
  session_rate: number | null;
  wins: number;
  decided: number;
  win_rate: number | null;
  first_seen: string | null;
  last_seen: string | null;
  /** Fights per UTC hour, 24 entries. */
  hours: number[];
  /** Fights per weekday, Monday first, 7 entries. */
  weekdays: number[];
}

/** Two members and the fights they shared. */
export interface IntelMassPair extends IntelGroupRecord {
  a_id: number;
  a_name: string;
  b_id: number;
  b_name: string;
}

/** An active member with no fight in the period. */
export interface IntelAbsentMember {
  user_id: number;
  username: string;
  albion_name: string | null;
  linked: boolean;
}

/** `GET /api/intel/mass`. Member lists cover everyone with `intel.report.view`, otherwise only the caller. */
export interface IntelMass {
  period: IntelPeriodView;
  scope: 'all' | 'self';
  rhythm: IntelRhythmCell[];
  /** Newest first, capped at 200. */
  sessions: IntelMassSession[];
  session_count: number;
  turnout: IntelTurnoutPoint[];
  members: IntelMassMember[];
  /** Most shared fights first; empty for `self`. */
  pairs: IntelMassPair[];
  /** Empty for `self`. */
  absent: IntelAbsentMember[];
}

/** Our record against one enemy guild over the period. */
export interface IntelRivalGuild extends IntelGroupRecord {
  name: string;
  alliance: string | null;
  /** Fights where it was the main opponent. */
  main_fights: number;
  losses: number;
  draws: number;
  /** Their players we killed. */
  our_kills: number;
  /** Our players they killed. */
  their_kills: number;
  kill_fame: number;
  death_fame: number;
  /** Their mean players per fight met. */
  avg_players: number | null;
  avg_item_power: number | null;
  last_met: string;
}

/** Our record against one enemy alliance. */
export interface IntelRivalAlliance extends IntelGroupRecord {
  name: string;
  guilds: number;
  our_kills: number;
  their_kills: number;
  avg_players: number | null;
}

/** `GET /api/intel/rivals`. */
export interface IntelRivals {
  period: IntelPeriodView;
  /** Most fights met first, capped at 100. */
  guilds: IntelRivalGuild[];
  alliances: IntelRivalAlliance[];
  /** Fights per week against the five most met guilds (`counts` follows `top`). */
  calendar: { top: string[]; weeks: { week_start: string; counts: number[] }[] };
}

/** Kills, deaths and fame of one day (`YYYY-MM-DD`, UTC). */
export interface IntelKillDay {
  day: string;
  kills: number;
  deaths: number;
  kill_fame: number;
  death_fame: number;
}

/** Kills and deaths in one UTC hour. */
export interface IntelKillHour {
  hour: number;
  kills: number;
  deaths: number;
}

/** A player of ours and a count (kills, last hits or deaths) with the fame involved. */
export interface IntelKillCount {
  name: string;
  user_id: number | null;
  count: number;
  fame: number;
}

/** Kills in one item-power gap bucket (killer minus victim). */
export interface IntelIpBucket {
  bucket: string;
  count: number;
}

/** An item lost on our deaths (`item` is tier-less). */
export interface IntelItemLoss {
  item: string;
  slot: string;
  count: number;
}

/** One kill worth showing. Enemy names are null without `intel.opponents.view`. */
export interface IntelRichKill {
  fight_id: number | null;
  occurred_at: string;
  killer: string | null;
  killer_guild: string | null;
  victim: string | null;
  victim_guild: string | null;
  fame: number;
  killer_item_power: number;
  victim_item_power: number;
  weapon: string | null;
}

/** `GET /api/intel/killboard`. */
export interface IntelKillboard {
  period: IntelPeriodView;
  kills: number;
  deaths: number;
  kill_fame: number;
  death_fame: number;
  avg_victim_ip: number | null;
  avg_ip_at_death: number | null;
  daily: IntelKillDay[];
  /** 24 entries. */
  hourly: IntelKillHour[];
  top_killers: IntelKillCount[];
  last_hits: IntelKillCount[];
  deaths_by_member: IntelKillCount[];
  /** Our credited killers' weapons. */
  kills_with: WeaponShare[];
  /** What our players held when they died. */
  held_at_death: WeaponShare[];
  ip_gap_at_kill: IntelIpBucket[];
  ip_gap_at_death: IntelIpBucket[];
  victim_roles: IntelRoleCount[];
  death_roles: IntelRoleCount[];
  healer_kills: number;
  healer_kill_weapons: WeaponShare[];
  items_lost: IntelItemLoss[];
  richest_kills: IntelRichKill[];
  costliest_deaths: IntelRichKill[];
}

/** One minute of a fight's momentum, from our side. */
export interface FightTimelineMinute {
  minute: number;
  at: string;
  our_kills: number;
  our_deaths: number;
  our_fame: number;
  enemy_fame: number;
  /** Running fame taken minus fame given. */
  fame_diff: number;
  /** Running kills minus deaths. */
  kill_diff: number;
}

export type FightLead = 'ours' | 'theirs' | 'even';

export interface FightMomentumPhase {
  start_minute: number;
  end_minute: number;
  lead: FightLead;
  fame_swing: number;
}

export type FightMomentumVerdict =
  | 'no_data'
  | 'dominant'
  | 'comeback'
  | 'back_and_forth'
  | 'ahead'
  | 'even'
  | 'behind'
  | 'collapse'
  | 'outclassed';

export interface FightMomentumSummary {
  verdict: FightMomentumVerdict;
  minutes: number;
  minutes_leading: number;
  minutes_trailing: number;
  /** Percentage 0..100 of minutes we led. */
  leading_share: number | null;
  peak_lead: number;
  peak_lead_minute: number | null;
  /** Negative, or 0 when we never trailed. */
  peak_deficit: number;
  peak_deficit_minute: number | null;
  lead_changes: number;
  final_fame_diff: number;
  final_kill_diff: number;
  best_minute: number | null;
  worst_minute: number | null;
}

/** `GET /api/fight-analytics/{fight_id}/timeline`. */
export interface FightTimeline {
  fight_id: number;
  minutes: FightTimelineMinute[];
  phases: FightMomentumPhase[];
  summary: FightMomentumSummary;
}

/** One split that could not be completed in a batch, and why. */
export interface BatchFailure {
  split_id: number;
  reason: string;
}

/** Outcome of completing several splits at once. */
export interface CompleteSplitsBatchResult {
  completed: number[];
  failed: BatchFailure[];
  total_distributed: string;
}

/* ------------------------------- Admin ------------------------------ */

/** One role and the permissions granted to it. */
export interface RolePermissionsView {
  role_id: string;
  role_name: string;
  priority: number;
  discord_role_id: string | null;
  is_default: boolean;
  is_staff: boolean;
  grants_staff: boolean;
  permissions: string[];
}

export interface CreateRoleRequest {
  name: string;
  priority?: number;
  discord_role_id?: string | null;
  is_default?: boolean;
  is_staff?: boolean;
  grants_staff?: boolean;
}

export interface UpdateRoleRequest {
  name?: string;
  priority?: number;
  discord_role_id?: string | null;
  is_default?: boolean;
  is_staff?: boolean;
  grants_staff?: boolean;
}

export interface UserRoleAssignmentView {
  role_id: string;
  role_name: string;
  priority: number;
  discord_role_id: string | null;
  is_default: boolean;
  is_staff: boolean;
  grants_staff: boolean;
  held: boolean;
  assignable: boolean;
}

export interface UserRolesView {
  discord_id: string | null;
  highest_role: string;
  roles: UserRoleAssignmentView[];
  /** `false` when the member left the Discord server: deactivated, no roles held. */
  in_guild: boolean;
}

export interface AssignUserRoleRequest {
  role_id: string;
}

/** The authorization matrix, plus every key that could be granted. */
export interface PermissionCatalogEntry {
  key: string;
  resource: string;
  action: string;
}

export interface PermissionMatrix {
  roles: RolePermissionsView[];
  available_permissions: string[];
  permission_catalog: PermissionCatalogEntry[];
}

/* ---------------------------- Organigram ---------------------------- */

/** A member as shown on the organigram. */
export interface OrganigramMemberView {
  user_id: number;
  username: string;
  /** Linked Albion character name, else the username. */
  display_name: string;
  /** Blocked from the panel. Only the officer view lists blocked members. */
  blocked: boolean;
}

/** A staff role and the active members whose highest role it is. */
export interface OrganigramRoleView {
  role_id: string;
  role_name: string;
  priority: number;
  members: OrganigramMemberView[];
}

/** One member staffing a logistics unit, with the role they hold there. */
export interface LogisticsMemberView extends OrganigramMemberView {
  /** `false` once the member left the guild; the assignment stays until it is removed. */
  active: boolean;
  /** Runs the unit: the person to ask first. Leads come first in the list. */
  is_lead: boolean;
  /** What the member handles ("Silver withdrawals"); also a topic members can ask about. */
  duty: string | null;
  /** The gestionale role the member holds in this unit; `null` until one is set. */
  role_id: string | null;
  role_name: string | null;
}

/** One logistics unit with the members staffing it. */
export interface LogisticsView {
  id: number;
  name: string;
  description: string | null;
  /** Icon name from `LOGISTICS_ICONS`; `null` shows a generic one. */
  icon: string | null;
  /** Display order, lowest first. */
  position: number;
  members: LogisticsMemberView[];
}

/** The whole organigram: staff roles with holders, logistics units with members. */
export interface OrganigramView {
  roles: OrganigramRoleView[];
  logistics: LogisticsView[];
}

/** Result of the Discord check of the organigram. */
export interface OrganigramVerifyView {
  organigram: OrganigramView;
  checked: number;
  /** Display names of the members who left the Discord server (deactivated, roles dropped). */
  departed: string[];
}

export interface CreateLogisticsRequest {
  name: string;
  description?: string | null;
  icon?: string | null;
}

export interface UpdateLogisticsRequest {
  name?: string;
  /** An empty string clears the description. */
  description?: string | null;
  /** An empty string clears the icon. */
  icon?: string | null;
}

/** Every unit id, in the wanted order. */
export interface ReorderLogisticsRequest {
  ids: number[];
}

/** One to 25 members, added with the same role; members already in the unit are skipped. */
export interface AddLogisticsMemberRequest {
  user_ids: number[];
  role_id?: string | null;
  is_lead?: boolean;
}

/**
 * `role_id` is always applied (`null` or empty clears it); `is_lead` and `duty` only when sent
 * (an empty `duty` clears it).
 */
export interface UpdateLogisticsMemberRequest {
  role_id: string | null;
  is_lead?: boolean;
  duty?: string;
}

export interface DiscordRoleView {
  id: string;
  name: string;
  position: number;
  managed: boolean;
}

/**
 * A role an event can ping. `community` marks the Community role, `guild` the event role and
 * `alliance` the alliance members role: a Community event pings all three.
 */
export interface EventDiscordRoleView extends DiscordRoleView {
  community: boolean;
  /** Missing on a backend before the role flags. */
  guild?: boolean;
  alliance?: boolean;
}

export interface DiscordMemberView {
  id: string;
  username: string;
  global_name: string | null;
  nick: string | null;
  display_name: string;
  avatar: string | null;
}

export interface CreateUserRequest {
  discord_id: string;
  albion_player_id?: string;
  albion_player_name?: string;
}

export type DiscordChannelKind = 'text' | 'voice' | 'category' | 'forum' | 'other';

export interface DiscordForumTagView {
  id: string;
  name: string;
}

export interface DiscordChannelView {
  id: string;
  name: string;
  kind: DiscordChannelKind | string;
  type_id: number;
  parent_id: string | null;
  position: number;
  available_tags: DiscordForumTagView[];
}

export type DiscordLocale = 'auto' | 'it' | 'en';

/**
 * A "join to create" voice channel: a member who joins `trigger_channel_id` gets their own voice
 * channel in `category_id`, named from `name_template` (`{user}` is their display name).
 */
export interface VoiceHub {
  trigger_channel_id: string;
  category_id: string;
  name_template: string;
}

/**
 * The guild's Discord integration settings — channel/role IDs that used to live only in
 * deployment env vars. Every field is nullable: an unset channel means the code that would post
 * there skips it.
 */
export interface GuildSettingsView {
  discord_events_channel_id: string | null;
  discord_battles_channel_id: string | null;
  discord_battles_cta_channel_id: string | null;
  discord_flash_mass_channel_id: string | null;
  discord_events_forum_channel_id?: string | null;
  discord_event_delivery?: 'calendar' | 'message' | 'forum';
  discord_event_scheduled_tag_id?: string | null;
  discord_event_live_tag_id?: string | null;
  discord_event_cta_tag_id?: string | null;
  discord_event_flash_tag_id?: string | null;
  discord_event_timezone: string;
  discord_audit_log_channel_id: string | null;
  discord_transaction_spam_channel_id: string | null;
  discord_event_role_id?: string | null;
  discord_auto_role_id: string | null;
  discord_alliance_role_id?: string | null;
  default_role_discord_id?: string | null;
  discord_splits_forum_channel_id: string | null;
  discord_split_pending_tag_id: string | null;
  discord_split_completed_tag_id: string | null;
  discord_split_not_completed_tag_id: string | null;
  discord_split_lost_tag_id: string | null;
  discord_event_voice_category_id: string | null;
  /** Pinging this role makes an event a Community event. */
  discord_community_role_id?: string | null;
  /** Where Community events and Community flash masses are announced. */
  discord_community_events_channel_id?: string | null;
  /** Category for Community event voice channels. */
  discord_community_voice_category_id?: string | null;
  /** Temporary voice channel hubs, in the order the admin listed them. */
  discord_voice_hubs?: VoiceHub[];
  discord_applications_channel_id: string | null;
  discord_applications_category_id: string | null;
  discord_applications_archive_category_id: string | null;
  discord_applications_manage_role_id: string | null;
  discord_applications_accepted_role_id?: string | null;
  discord_applications_status_channel_id: string | null;
  /** Role pinged by the application open/closed announcement; `null` pings `@everyone`. */
  discord_applications_status_role_id?: string | null;
  /** Language of public Discord messages; `auto` follows the server's preferred locale. */
  discord_locale?: DiscordLocale;
  discord_applications_open: boolean;
  discord_applications_panel_title: string;
  discord_applications_panel_message: string;
  discord_applications_welcome_title: string;
  discord_applications_welcome_message: string;
  discord_applications_status_open_message: string;
  discord_applications_status_closed_message: string;
  /** Optional Discord application lifecycle copy; older backends may omit these fields. */
  discord_applications_manage_title?: string;
  discord_applications_manage_message?: string;
  discord_applications_accept_title?: string;
  discord_applications_accept_message?: string;
  discord_applications_decline_title?: string;
  discord_applications_decline_message?: string;
  discord_applications_close_title?: string;
  discord_applications_close_message?: string;
  discord_applications_no_permission_title?: string;
  discord_applications_no_permission_message?: string;
  discord_applications_already_open_title?: string;
  discord_applications_already_open_message?: string;
  discord_applications_closed_title?: string;
  discord_applications_closed_message?: string;
  discord_applications_error_message?: string;
  discord_applications_final_title?: string;
  discord_applications_result_message?: string;
  discord_applications_panel_message_id: string | null;
  discord_tickets_archive_channel_id?: string | null;
  discord_tickets_welcome_title?: string;
  discord_tickets_welcome_message?: string;
  discord_tickets_closed_title?: string;
  discord_tickets_closed_message?: string;
  /** Role given to members accepted on trial; removed when the trial is decided. */
  trial_role_id?: string | null;
  /** Default trial length in days (1–365). */
  trial_duration_days?: number | null;
  /** Channel where the bot posts "this trial is over" with the member's stats. */
  discord_trials_channel_id?: string | null;
  discord_giveaways_channel_id?: string | null;
  discord_giveaways_role_id?: string | null;
  default_split_fee: number | string;
  /** Albion market tax (percent) taken from the loot value of new splits. */
  market_tax_percent?: number | string;
  /** Guild fee (percent) of splits stored in a city tab. */
  city_split_fee?: number | string;
  /** Guild fee (percent) of splits stored in a hideout tab. */
  hideout_split_fee?: number | string;
  /** Channel for the daily Albion bank log import reminder. */
  discord_bank_log_channel_id?: string | null;
  /** Comma-separated in-game seller accounts whose deposits are loot sales. */
  bank_log_seller_accounts?: string;
  /** UTC day of the last reminder sent (read only). */
  bank_log_reminded_on?: string | null;
  /** Why the last reminder was not sent (read only): `missing_channel`, `missing_staff_role`, `missing_bot_token`, `discord_refused`. */
  bank_log_reminder_error?: string | null;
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
  regear_request_bonus?: number | null;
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

export interface CreateGiveawayPrizeRequest {
  openalbion_item_id: number;
  openalbion_item_name: string;
  openalbion_item_icon?: string | null;
  openalbion_item_identifier?: string | null;
  openalbion_item_tier?: string | null;
  openalbion_item_quality?: number;
  quantity?: number;
}

export interface CreateGiveawayRequest {
  title: string;
  description?: string | null;
  ends_at: string;
  silver_amount?: string | null;
  regear_request_bonus?: number | null;
  prizes: CreateGiveawayPrizeRequest[];
}

/**
 * Request body for `PUT /admin/settings`. Partial update: a field absent here is left unchanged;
 * an empty string clears it.
 */
export type UpdateGuildSettingsRequest = Partial<GuildSettingsView>;

/** Current AutoRole configuration. */
export interface AutoRoleSettingsView {
  discord_auto_role_id: string | null;
  default_role_discord_id?: string | null;
}

/** Replacement request for AutoRole; an empty string disables it. */
export interface UpdateAutoRoleRequest {
  discord_auto_role_id: string;
}

/** One row of the admin curve preview. */
export interface LevelThresholdView {
  level: number;
  xp: number;
}

/** Guild-wide XP curve, rates, and warn threshold. */
export interface ProgressionSettingsView {
  xp_base: number;
  xp_exponent: string | number;
  max_level: number;
  xp_message: number;
  xp_event_create: number;
  xp_fight_attendance: number;
  xp_event_complete: number;
  xp_vod: number;
  message_cooldown_secs: number;
  message_min_chars: number;
  warn_threshold: number;
  vod_forum_channel_id: string | null;
  message_channel_deny_list: string[];
  level_preview: LevelThresholdView[];
  guild_ranks: GuildRankView[];
  /** Gestionale role ids whose holders are left out of the Guild Pass. */
  pass_exempt_role_ids: string[];
  /** Members left out of the Guild Pass by name. */
  pass_exempt_users: PassExemptUserView[];
  /** Every gestionale role, highest priority first, for the exemption picker. */
  pass_role_options: PassRoleOptionView[];
}

/** A gestionale role the Guild Pass can exempt. */
export interface PassRoleOptionView {
  role_id: string;
  name: string;
}

/** A member exempted from the Guild Pass by name. */
export interface PassExemptUserView {
  user_id: number;
  display_name: string;
}

export interface GuildRankView {
  name: string;
  /** Season level that grants the rank (the first rank is level 1); `0` on input derives it from `min_xp`. */
  min_level?: number;
  /** Season XP of `min_level` under the current curve; derived on output. */
  min_xp: number;
  discord_role_id: string | null;
}

/** Partial update of progression settings. */
export type UpdateProgressionSettingsRequest = Partial<{
  xp_base: number;
  xp_exponent: number;
  max_level: number;
  xp_message: number;
  xp_event_create: number;
  xp_fight_attendance: number;
  xp_event_complete: number;
  xp_vod: number;
  message_cooldown_secs: number;
  message_min_chars: number;
  warn_threshold: number;
  vod_forum_channel_id: string;
  message_channel_deny_list: string[];
  guild_ranks: GuildRankView[];
  pass_exempt_role_ids: string[];
  pass_exempt_user_ids: number[];
}>;

/** One Albion-aligned, admin-modellable XP season. */
export interface ProgressionSeasonView {
  id: number;
  name: string;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
}

/** The caller's (or a target user's) season XP snapshot. */
export interface ProgressionMeView {
  season: ProgressionSeasonView | null;
  level: number;
  xp: number;
  xp_to_next: number;
  next_level_at: number;
  rank: number | null;
  multiplier: string | number;
  lifetime_xp: number;
  guild_rank: GuildRankView | null;
}

/** XP each source pays, as members see it on `GET /api/progression/pass`. */
export interface PassRatesView {
  message: number;
  message_cooldown_secs: number;
  message_min_chars: number;
  event_create: number;
  fight_attendance: number;
  event_complete: number;
  vod: number;
}

/** How a reward reaches the member: an officer in game, or the system on its own. */
export type RewardDelivery = 'manual' | 'automatic';

/** What `POST /api/progression/seasons/{id}/reset` removed. */
export interface SeasonResetView {
  season_id: number;
  accounts: number;
  xp_entries: number;
  deliveries: number;
  inventory_items: number;
  achievements: number;
  buffs_revoked: number;
  /** The season was running and now restarts from the reset. */
  restarted: boolean;
}

/** One reward on the Guild Pass track. */
export interface PassRewardView {
  id: number;
  season_id: number;
  level: number;
  title: string;
  description?: string | null;
  /** `title`, `discord_role`, `silver`, `item`, `buff`, `achievement` or `other`. */
  kind: string;
  discord_role_id?: string | null;
  buff_definition_id?: number | null;
  buff_name?: string | null;
  buff_duration_days?: number | null;
  achievement_definition_id?: number | null;
  achievement_name?: string | null;
  /** Albion item id (`T8_CAPEITEM_MORGANA@1`) for item and regear rewards. */
  item_identifier?: string | null;
  quantity: number;
  /** Silver credited to the wallet when a `silver` reward is claimed. */
  silver_amount?: number | null;
  /** Granted by the system when the level is reached, without a claim (buffs, achievements). */
  automatic: boolean;
  /**
   * `automatic` when the system applies it (on claim: title recorded, Discord role assigned,
   * regear requests credited; at the level for buffs and achievements); `manual` when an
   * officer hands it over in game.
   */
  delivery: RewardDelivery;
  /**
   * For the caller: `locked`, `unlocked` (ready to claim), `claimed` (in the inventory),
   * `delivered` or `skipped`; null in admin lists.
   */
  state?: string | null;
}

/** One ranked member of the season, for the track and the standings. */
export interface PassMemberView {
  user_id: number;
  display_name: string;
  level: number;
  xp: number;
  /** 1-based rank among the members the Pass counts. */
  rank: number;
}

/** The caller's last seven days. */
export interface PassWeekView {
  events: number;
  xp: number;
  /** Places gained (positive) or lost (negative) over the week. */
  rank_change: number;
}

/** What the caller's inventory holds, for the header badge. */
export interface PassInventoryCountView {
  available: number;
  requested: number;
}

/** A member who would get a season-end reward if the season ended now. */
export interface SeasonRewardHolderView {
  user_id: number;
  display_name: string;
  level: number;
  rank: number;
}

/** A season-end reward: paid by final rank range or to everyone at a minimum level. */
export interface SeasonRewardView {
  id: number;
  season_id: number;
  rank_from?: number | null;
  rank_to?: number | null;
  min_level?: number | null;
  title: string;
  description?: string | null;
  kind: string;
  item_identifier?: string | null;
  quantity: number;
  silver_amount?: number | null;
  buff_definition_id?: number | null;
  buff_name?: string | null;
  buff_duration_days?: number | null;
  /** Role of a `discord_role` reward. */
  discord_role_id?: string | null;
  /** `automatic` when the system applies it at grant time (buffs always). */
  delivery: RewardDelivery;
  /** Current holders: everyone in a rank range, the first few of a level tier. */
  holders: SeasonRewardHolderView[];
  holder_count: number;
  /** Members it was already granted to. */
  granted_count: number;
}

/** One thing a member owns, from the Guild Pass, a season-end reward or an officer. */
export interface InventoryItemView {
  id: number;
  user_id: number;
  display_name: string;
  kind: string;
  title: string;
  description?: string | null;
  item_identifier?: string | null;
  quantity: number;
  silver_amount?: number | null;
  /** `available`, `requested` or `delivered`. */
  status: string;
  /** `pass_level`, `season_end` or `admin`. */
  source: string;
  season_id?: number | null;
  note?: string | null;
  created_at: string;
  requested_at?: string | null;
  delivered_at?: string | null;
  delivered_by_name?: string | null;
}

/** `GET /api/progression/inventory/me`. */
export interface MyInventoryView {
  items: InventoryItemView[];
}

/** The caller's place on the Guild Pass track. */
export interface PassMeView {
  level: number;
  xp: number;
  /** XP of the current level's threshold. */
  level_floor_xp: number;
  /** Cumulative threshold of the next level (`0` at cap). */
  next_level_at: number;
  /** XP still needed for the next level (`0` at cap). */
  xp_to_next: number;
  rank?: number | null;
  guild_rank?: GuildRankView | null;
  next_guild_rank?: GuildRankView | null;
  multiplier: string | number;
  /** Average XP per day over the last 14 days; null with fewer than 3 days of data. */
  pace_xp_per_day?: number | null;
  /** Days the pace was measured over. */
  pace_window_days: number;
  albion_linked: boolean;
  lifetime_xp: number;
  /** Officers exempted the caller from the Guild Pass: no XP, no rank, no rewards. */
  exempt: boolean;
}

/** `GET /api/progression/pass`: season, track, rates and the caller's place on it. */
export interface ProgressionPassView {
  season?: ProgressionSeasonView | null;
  days_left?: number | null;
  /** Share of the season already elapsed, `0..=1`. */
  season_progress?: number | null;
  /** Highest level; `0` when the track has no last level. */
  max_level: number;
  /** Levels from 1 to the cap, or to the furthest member plus a lookahead without one. */
  levels: LevelThresholdView[];
  ranks: GuildRankView[];
  rates: PassRatesView;
  rewards: PassRewardView[];
  me: PassMeView;
  /** Every member the Pass counts, best first. */
  members: PassMemberView[];
  week: PassWeekView;
  season_rewards: SeasonRewardView[];
  inventory: PassInventoryCountView;
}

/** One ranked row on the season XP leaderboard. */
export interface ProgressionLeaderboardEntry {
  user_id: number;
  username: string;
  xp: number;
  level: number;
  rank: number;
}

/** Why a progression ledger row was written. */
export type XpSource =
  'message' | 'event_create' | 'fight_attendance' | 'event_complete' | 'vod' | 'admin_adjust';

/** One append-only XP award (or admin adjust) row. */
export interface ProgressionLedgerRow {
  id: number;
  user_id: number;
  season_id: number;
  source: XpSource | string;
  base_amount: number;
  applied_amount: number;
  multiplier_at_time: string | number;
  idempotency_key: string;
  actor_user_id: number | null;
  created_at: string;
}

/** Officer body for `POST /progression/users/{id}/adjust`. Omit unused fields. */
export interface AdjustProgressionRequest {
  set_xp?: number;
  add_xp?: number;
  set_level?: number;
  set_multiplier?: number;
  multiplier_expires_at?: string;
  reason: string;
}

/* ----------------------------- Buffs -------------------------------- */

/** What a buff changes. Split-weight buffs are paid by the other participants, never the guild. */
export type BuffTarget = 'split_weight' | 'xp_multiplier' | 'regear_credits' | 'regear_coverage';

/** How several assignments of one definition combine. */
export type BuffStacking = 'stack' | 'max' | 'unique';

/** A catalog entry from `GET /progression/buffs/definitions`. */
export interface BuffDefinitionView {
  id: number;
  /** Stable key of a system definition (`callers_cut`, ...); system ones cannot be assigned by hand. */
  key?: string | null;
  name: string;
  description?: string | null;
  icon?: string | null;
  /** `buff` or `debuff`, from the sign of `value_percent`. */
  kind: string;
  target: BuffTarget;
  /** Default percent (decimal string); negative for debuffs. */
  value_percent: string;
  /** Largest magnitude an officer may assign (decimal string). */
  max_percent?: string | null;
  stacking: BuffStacking;
  default_duration_days?: number | null;
  officer_assignable: boolean;
  system: boolean;
  archived_at?: string | null;
  /** Members holding it right now. */
  active_count: number;
}

/** Body of `POST /progression/buffs/definitions`. A negative value makes a debuff. */
export interface CreateBuffDefinitionRequest {
  name: string;
  description?: string | null;
  icon?: string | null;
  target: BuffTarget;
  value_percent: number;
  max_percent?: number | null;
  stacking: BuffStacking;
  default_duration_days?: number | null;
  officer_assignable?: boolean;
}

/** Partial body of `PATCH /progression/buffs/definitions/{id}`; 0 clears max and duration. */
export interface UpdateBuffDefinitionRequest {
  name?: string;
  description?: string;
  icon?: string;
  value_percent?: number;
  max_percent?: number;
  stacking?: BuffStacking;
  default_duration_days?: number;
  officer_assignable?: boolean;
  /** `true` retires the definition, `false` restores it. */
  archived?: boolean;
}

/** One assignment with its definition's display data. */
export interface BuffAssignmentView {
  id: number;
  user_id: number;
  username: string;
  definition_id: number;
  name: string;
  icon?: string | null;
  kind: string;
  target: BuffTarget;
  value_percent: string;
  starts_at: string;
  expires_at?: string | null;
  source: string;
  source_ref?: string | null;
  reason: string;
  assigned_by_user_id?: number | null;
  assigned_by?: string | null;
  created_at: string;
  revoked_at?: string | null;
  revoked_by_user_id?: number | null;
  revoke_reason?: string | null;
  /** Not revoked, started and not expired. */
  active: boolean;
}

/** Body of `POST /progression/buffs/assignments`. */
export interface AssignBuffRequest {
  user_id: number;
  definition_id: number;
  value_percent?: number;
  /** RFC 3339; defaults to now + the definition's duration. */
  expires_at?: string;
  /** Keep it until revoked, ignoring the default duration. */
  permanent?: boolean;
  reason: string;
}

/** Partial body of `PATCH /progression/buffs/assignments/{id}`; `expires_at: ''` removes the expiry. */
export interface UpdateBuffAssignmentRequest {
  value_percent?: number;
  expires_at?: string;
  reason?: string;
}

/** Body of `POST /progression/buffs/assignments/{id}/revoke`. */
export interface RevokeBuffRequest {
  reason: string;
}

/** One live buff on a member. */
export interface ActiveBuff {
  /** `null` for rules computed on the fly (Caller's Cut). */
  assignment_id?: number | null;
  definition_id: number;
  name: string;
  icon?: string | null;
  target: BuffTarget;
  stacking: BuffStacking;
  /** Decimal string; negative for debuffs. */
  value_percent: string;
  source: string;
  expires_at?: string | null;
}

/** The resolved total for one target, after stacking and caps. */
export interface ResolvedBuffTarget {
  target: BuffTarget;
  total_percent: string;
  capped: boolean;
  counted: ActiveBuff[];
}

/** `GET /progression/buffs/users/{id}`. */
export interface UserBuffsView {
  user_id: number;
  buffs: ActiveBuff[];
  totals: ResolvedBuffTarget[];
}

/** One split-weight buff on a split participant. */
export interface SplitBuffView {
  name: string;
  icon?: string | null;
  /** Decimal string; negative for debuffs. */
  percent: string;
  /** `rule` (Caller's Cut), `manual`, `pass_reward`, `guild_rank`, ... */
  source: string;
}

/** Warn severity stored on `user_warns`. */
export type WarnSeverity = 'note' | 'warn' | 'strike';

/** One row of the guild warn register. */
export interface WarnView {
  id: number;
  user_id: number;
  username?: string | null;
  issued_by_user_id: number;
  issued_by_username?: string | null;
  reason: string;
  severity: WarnSeverity;
  multiplier?: string | number | null;
  multiplier_expires_at?: string | null;
  revoked_at: string | null;
  revoked_by?: number | null;
  created_at: string;
}

/** Body for `POST /warns`. */
export interface CreateWarnRequest {
  user_id: number;
  reason: string;
  severity: WarnSeverity;
  multiplier?: number;
  multiplier_expires_at?: string;
}

/* -------------------------- Notifications --------------------------- */

/** Kind of in-app notification. */
export type NotificationKind =
  | 'broadcast'
  | 'regear_accepted'
  | 'regear_rejected'
  | 'bank_withdraw_accepted'
  | 'bank_withdraw_rejected'
  | 'warn_issued'
  | 'split_credited'
  | 'event_created'
  | 'event_reminder_1h'
  | 'giveaway_won';

/** One inbox row as seen by the recipient. */
export interface NotificationView {
  id: number;
  kind: NotificationKind;
  title: string;
  body: string;
  link_path: string | null;
  source_type: string;
  source_id: number;
  read_at: string | null;
  created_at: string;
}

/** Unread badge payload. */
export interface UnreadCountView {
  count: number;
}

/** Result of mark-all-read. */
export interface ReadAllResult {
  updated: number;
}

/** Result of a guild-wide broadcast. */
export interface BroadcastResult {
  id: number;
  recipient_count: number;
}

/** Body for `POST /notifications/broadcast`. */
export interface BroadcastRequest {
  title: string;
  body: string;
}

/** One admin-facing kick/handle reminder when the warn threshold is hit. */
export interface WarnEscalationView {
  id: number;
  user_id: number;
  username?: string | null;
  threshold_at_time: number;
  warn_count_at_time: number;
  opened_at: string;
  acknowledged_at: string | null;
  acknowledged_by?: number | null;
  closed_reason?: string | null;
}

// ---------------------------------------------------------------- Albion bank log

export type BankLogCategory = 'payout' | 'bags' | 'loot_sale' | 'guild_expense' | 'donation' | 'other';
export type BankLogStatus = 'unmatched' | 'suggested' | 'matched' | 'explained';
export type BankLogLinkKind = 'payout' | 'bags' | 'loot_sale' | 'manual';

/** One line of the in-game export, as pasted (`Amount` is a signed integer string). */
export interface BankLogImportRow {
  Date: string;
  Player: string;
  Reason: string;
  Amount: string;
}

export interface BankLogImportResult {
  batch_id: string;
  total: number;
  inserted: number;
  already_stored: number;
  duplicates_kept: number;
  suggestions: number;
}

export interface BankLogLinkTarget {
  transaction_id: number | null;
  split_id: number | null;
  label: string;
  member_username: string | null;
  amount: string | null;
  at: string | null;
  /** Split a payout's credit came from. */
  source_split_id: number | null;
}

export interface BankLogLink {
  id: number;
  kind: BankLogLinkKind;
  confirmed: boolean;
  /** 0-100 likelihood of a suggestion; null for manual links. */
  score: number | null;
  entry_ids: number[];
  entries_total: string;
  targets: BankLogLinkTarget[];
}

export interface BankLogEntry {
  id: number;
  occurred_at: string;
  player_name: string;
  reason: string;
  amount: string;
  occurrence: number;
  category: BankLogCategory;
  status: BankLogStatus;
  note: string | null;
  explained_at: string | null;
  batch_id: string;
  imported_at: string;
  created_transaction_id: number | null;
  links: BankLogLink[];
}

export interface BankLogCategoryTotals {
  category: BankLogCategory;
  rows: number;
  game_total: string;
  linked_total: string;
  explained_total: string;
  open_total: string;
}

export interface BankLogImportStatus {
  last_import_at: string | null;
  days_since_import: number | null;
  days_until_loss: number | null;
  reminder_after_days: number;
  reminder_channel_set: boolean;
  staff_role_set: boolean;
  last_reminded_on: string | null;
  reminder_error: string | null;
}

export interface BankLogSummary {
  from: string;
  to: string;
  game_in: string;
  game_out: string;
  game_net: string;
  manager_payouts: string;
  game_payouts: string;
  /** First and last imported game row in the period (RFC 3339); null without rows. */
  covered_from: string | null;
  covered_to: string | null;
  unmatched: number;
  suggested: number;
  matched: number;
  explained: number;
  categories: BankLogCategoryTotals[];
  import: BankLogImportStatus;
  seller_accounts: string[];
}

export interface BankLogBatch {
  batch_id: string;
  imported_at: string;
  imported_by: number | null;
  rows: number;
  first_at: string;
  last_at: string;
}

export interface BankLogCandidate {
  /** Stable key: `p:1,2` for a payout, `s:12` for a split. */
  key: string;
  kind: 'payout' | 'split';
  transaction_ids: number[];
  split_id: number | null;
  label: string;
  detail: string | null;
  member_username: string | null;
  /** The figure compared with the row. */
  amount: string;
  split_bags_value: string | null;
  split_expected_sale: string | null;
  at: string | null;
  /** Minutes from the row to the record; negative when the record came first. */
  minutes_apart: number | null;
  /** 0-100 likelihood. */
  score: number;
  linked: boolean;
}

export interface BankLogEntryBrief {
  id: number;
  occurred_at: string;
  player_name: string;
  reason: string;
  amount: string;
  category: BankLogCategory;
}

export interface BankLogBestSuggestion {
  link: BankLogLink;
  entries: BankLogEntryBrief[];
}

export interface BankLogBestSuggestions {
  items: BankLogBestSuggestion[];
  rows_left_out: number;
}

export interface BankLogConfirmSuggestionsResult {
  confirmed: number;
  skipped: number;
}
