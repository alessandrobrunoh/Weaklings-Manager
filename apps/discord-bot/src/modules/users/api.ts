import type { ActorApi } from '../../framework/index.js';
import type { AlbionLinkStatus, BalanceSummary, PaginatedData } from '../../api/types.js';

export type { AlbionLinkStatus, BalanceSummary };

/** `GET api/users/{id}` and `GET api/users/me`. The block fields reach `roles.manage` only. */
export interface MemberProfile {
  id: number;
  username: string;
  role: string;
  blocked?: boolean;
  blocked_at?: string | null;
  blocked_by?: string | null;
  blocked_reason?: string | null;
}

/** One site role as the member detail page sees it (`GET api/users/{id}/roles`). */
export interface RoleAssignment {
  role_id: string;
  role_name: string;
  priority: number;
  discord_role_id?: string | null;
  is_staff: boolean;
  held: boolean;
  assignable: boolean;
}

export interface MemberRoles {
  discord_id?: string | null;
  highest_role: string;
  roles: RoleAssignment[];
}

export type WeaponProficiency = 'main' | 'basic';

/** One weapon of a member (`GET api/users/{id}/weapons`). */
export interface MemberWeapon {
  weapon_key: string;
  weapon_name: string;
  proficiency?: WeaponProficiency | null;
  locked: boolean;
  certified: boolean;
  certified_by_name?: string | null;
}

/** `GET api/users/me/metrics`: only the fields `/me` reads. */
export interface MyMetrics {
  next_event_title?: string | null;
  next_event_at?: string | null;
  attendance_rate?: number;
  attendance_streak?: number;
}

export interface EventSummary {
  id: number;
  title: string;
  start_time_utc?: string | null;
  event_date_utc?: string | null;
}

export interface VodSummary {
  id: number;
  url: string;
  created_at?: string | null;
}

export function myProfile(api: ActorApi): Promise<MemberProfile> {
  return api.get<MemberProfile>('api/users/me');
}

export function memberProfile(api: ActorApi, userId: number): Promise<MemberProfile> {
  return api.get<MemberProfile>(`api/users/${userId}`);
}

export function myLink(api: ActorApi): Promise<AlbionLinkStatus> {
  return api.get<AlbionLinkStatus>('api/albion/link/me');
}

/** Another member's link; reading it needs `roles.manage`. */
export function memberLink(api: ActorApi, userId: number): Promise<AlbionLinkStatus> {
  return api.get<AlbionLinkStatus>(`api/albion/link/users/${userId}`);
}

export function myBalance(api: ActorApi): Promise<BalanceSummary> {
  return api.get<BalanceSummary>('api/bank/balance');
}

/** Another member's balance; the backend lets only administrators read it. */
export function memberBalance(api: ActorApi, userId: number): Promise<BalanceSummary> {
  return api.get<BalanceSummary>('api/bank/balance', { user_id: userId });
}

export function myMetrics(api: ActorApi): Promise<MyMetrics> {
  return api.get<MyMetrics>('api/users/me/metrics');
}

/** The next scheduled events, soonest first. Needs `events.view`. */
export async function upcomingEvents(api: ActorApi, limit = 5): Promise<EventSummary[]> {
  const data = await api.get<PaginatedData<EventSummary> | EventSummary[]>('api/events', {
    status: 'scheduled',
    sort: 'start_time_utc',
    order: 'asc',
    page: 1,
    limit,
  });
  return Array.isArray(data) ? data : (data.items ?? []);
}

/** The member's own VOD reviews. Needs `vod.submit`. */
export function myVods(api: ActorApi): Promise<VodSummary[] | PaginatedData<VodSummary>> {
  return api.get<VodSummary[] | PaginatedData<VodSummary>>('api/vods/me');
}

/**
 * Submits a VOD from the member's own post in the VOD forum. Needs `vod.submit`; the backend
 * checks with Discord that the thread is in that forum and that the member owns it.
 */
export async function submitVod(
  api: ActorApi,
  body: { url: string; discord_thread_id: string; discord_message_id: string; forum_channel_id: string; thread_owner_discord_id: string },
): Promise<void> {
  await api.post('api/vods', body);
}

/** The VOD forum channel, to point the member at it; `null` when unset or unreadable. Never throws. */
export async function vodForumChannel(api: ActorApi): Promise<string | null> {
  try {
    const settings = await api.get<{ vod_forum_channel_id?: string | null }>('api/progression/settings');
    const id = settings.vod_forum_channel_id;
    return typeof id === 'string' && /^\d{17,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Active warns of a member: one page of one row, reading only the total. Needs `warns.view`. */
export async function activeWarnCount(api: ActorApi, userId: number): Promise<number> {
  const data = await api.get<PaginatedData<unknown> | unknown[]>('api/warns', { user_id: userId, revoked: false, page: 1, limit: 1 });
  return Array.isArray(data) ? data.length : (data.total_items ?? data.items.length);
}

/** The server's warn threshold, or `null` when unset or unreadable. Never throws. */
export async function warnThreshold(api: ActorApi): Promise<number | null> {
  try {
    const settings = await api.get<{ warn_threshold?: number | null }>('api/progression/settings');
    const value = settings.warn_threshold;
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : null;
  } catch {
    return null;
  }
}

export function memberRoles(api: ActorApi, userId: number): Promise<MemberRoles> {
  return api.get<MemberRoles>(`api/users/${userId}/roles`);
}

export function addRole(api: ActorApi, userId: number, roleId: string): Promise<MemberRoles> {
  return api.post<MemberRoles>(`api/users/${userId}/roles`, { role_id: roleId });
}

export async function removeRole(api: ActorApi, userId: number, roleId: string): Promise<MemberRoles | null> {
  return api.delete<MemberRoles>(`api/users/${userId}/roles/${encodeURIComponent(roleId)}`);
}

export async function blockMember(api: ActorApi, userId: number, reason: string | null): Promise<void> {
  await api.post(`api/users/${userId}/block`, reason ? { reason } : {});
}

export async function unblockMember(api: ActorApi, userId: number): Promise<void> {
  await api.delete(`api/users/${userId}/block`);
}

export function memberWeapons(api: ActorApi, userId: number): Promise<MemberWeapon[]> {
  return api.get<MemberWeapon[]>(`api/users/${userId}/weapons`);
}

/** Certifies a weapon or withdraws it; answers with the member's full list. */
export function certifyWeapon(api: ActorApi, userId: number, weaponKey: string, certified: boolean): Promise<MemberWeapon[]> {
  return api.put<MemberWeapon[]>(`api/users/${userId}/weapons/certification`, { weapon_key: weaponKey, certified });
}
