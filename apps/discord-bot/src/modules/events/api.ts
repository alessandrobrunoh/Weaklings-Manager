import { ApiError, type ActorApi } from '../../framework/index.js';
import { asListItems } from '../../api/resolve-user.js';
import type {
  BuildRole,
  CompSummary,
  EventDetailView,
  EventParticipant,
  EventSignupBuildOption,
  EventSignupOptionsView,
  EventStatus,
  EventView,
  PaginatedData,
} from '../../api/types.js';

export type { BuildRole, EventDetailView, EventParticipant, EventSignupBuildOption, EventStatus, EventView };

/** A battle linked to an event (part of the detail view). */
export interface EventBattle {
  albionbb_battle_id: string;
}

/** The detail view with the fields the bot reads beyond the shared type. */
export type EventDetail = EventDetailView & { battles?: EventBattle[] };

/** One guild an alliance member may sign up for (`participation-guilds`). */
export interface ParticipationGuild {
  tenant_id: string;
  name: string;
}

/** How many events `/event list` shows per page. */
export const LIST_PAGE_SIZE = 5;

export function getEvent(api: ActorApi, id: number): Promise<EventDetail> {
  return api.get<EventDetail>(`api/events/${id}`);
}

/** The organizer-or-`events.manage` decision the backend applies to every management route. */
export async function canManage(api: ActorApi, id: number): Promise<boolean> {
  try {
    const authority = await api.get<{ can_manage?: boolean } | null>(`api/events/${id}/management-authority`);
    return authority?.can_manage === true;
  } catch (error) {
    // An event the member cannot see, or that does not exist, is not theirs to manage.
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return false;
    throw error;
  }
}

export async function upcomingEvents(
  api: ActorApi,
  page: number,
): Promise<{ items: EventView[]; pages: number; page: number }> {
  const data = await api.get<PaginatedData<EventView> | EventView[]>('api/events', {
    page,
    limit: LIST_PAGE_SIZE,
    status: 'scheduled',
    sort: 'start_time_utc',
    order: 'asc',
    archived: false,
  });
  const items = asListItems(data);
  if (Array.isArray(data)) return { items, pages: 1, page: 1 };
  return { items, pages: Math.max(1, data.total_pages ?? 1), page: Math.max(1, data.current_page ?? page) };
}

/** Events whose title matches, for the `id` autocomplete. */
export async function searchEvents(api: ActorApi, search: string): Promise<EventView[]> {
  const data = await api.get<PaginatedData<EventView> | EventView[]>('api/events', {
    page: 1,
    limit: 25,
    sort: 'start_time_utc',
    order: 'asc',
    archived: false,
    ...(search ? { search } : { status: 'scheduled' }),
  });
  return asListItems(data);
}

export function signupOptions(api: ActorApi, id: number): Promise<EventSignupOptionsView> {
  return api.get<EventSignupOptionsView>(`api/events/${id}/signup-options`);
}

/** Guilds an alliance member can sign up for; empty when they belong to none (409). */
export async function participationGuilds(api: ActorApi, id: number): Promise<ParticipationGuild[]> {
  try {
    return (await api.get<ParticipationGuild[] | null>(`api/events/${id}/participation-guilds`)) ?? [];
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return [];
    throw error;
  }
}

/** Signs the member up. `guild` attributes an alliance signup; flash masses send no build. */
export function participate(
  api: ActorApi,
  id: number,
  buildId: number | null,
  guild: string,
  flash: boolean,
): Promise<EventDetail> {
  const path = guild
    ? `api/events/${id}/participate?guild_tenant_id=${encodeURIComponent(guild)}`
    : `api/events/${id}/participate`;
  return api.post<EventDetail>(path, flash ? { primary_build_id: null, secondary_build_id: null } : { primary_build_id: buildId });
}

export async function leave(api: ActorApi, id: number): Promise<void> {
  await api.delete(`api/events/${id}/participate`);
}

export function createEvent(api: ActorApi, body: Record<string, unknown>): Promise<EventView> {
  return api.post<EventView>('api/events', body);
}

export function updateEvent(api: ActorApi, id: number, body: Record<string, unknown>): Promise<EventView> {
  return api.patch<EventView>(`api/events/${id}`, body);
}

export type Transition = 'start' | 'stop' | 'cancel' | 'uncancel' | 'archive' | 'remind';

export function transition(api: ActorApi, id: number, action: Transition): Promise<EventView> {
  switch (action) {
    case 'start':
      return api.post<EventView>(`api/events/${id}/start`);
    case 'stop':
      return api.post<EventView>(`api/events/${id}/stop`);
    case 'cancel':
      return api.post<EventView>(`api/events/${id}/cancel`);
    case 'uncancel':
      return api.post<EventView>(`api/events/${id}/uncancel`);
    case 'archive':
      return api.post<EventView>(`api/events/${id}/archive`);
    case 'remind':
      return api.post<EventView>(`api/events/${id}/remind`);
  }
}

export function addParticipant(api: ActorApi, id: number, userId: number, buildId: number | null): Promise<EventDetail> {
  return api.post<EventDetail>(`api/events/${id}/participants`, {
    user_id: userId,
    primary_build_id: buildId,
    secondary_build_id: null,
  });
}

export async function removeParticipant(api: ActorApi, id: number, userId: number): Promise<void> {
  await api.delete(`api/events/${id}/participants/${userId}`);
}

/** Replaces the battles linked to an event (the backend keeps exactly this set). */
export function replaceBattles(api: ActorApi, id: number, battleIds: readonly string[]): Promise<EventDetail> {
  return api.put<EventDetail>(`api/events/${id}/battles`, { battle_ids: [...battleIds] });
}

export async function listComps(api: ActorApi): Promise<{ items: CompSummary[]; total: number }> {
  const data = await api.get<PaginatedData<CompSummary> | CompSummary[]>('api/comps', {
    page: 1,
    limit: 25,
    sort: 'name',
    order: 'asc',
  });
  const items = asListItems(data);
  return { items, total: Array.isArray(data) ? items.length : (data.total_items ?? items.length) };
}

export function submitVod(
  api: ActorApi,
  body: {
    url: string;
    discord_thread_id: string;
    discord_message_id: string;
    forum_channel_id: string;
    thread_owner_discord_id: string;
  },
): Promise<unknown> {
  return api.post('api/vods', body);
}

// ── Pure helpers ────────────────────────────────────────────────────────────

export function isFlash(event: Pick<EventView, 'event_kind'>): boolean {
  return event.event_kind === 'flash';
}

export function massTime(event: Pick<EventView, 'mass_time_utc' | 'event_date_utc'>): Date {
  return new Date(event.mass_time_utc ?? event.event_date_utc);
}

export function startTime(event: Pick<EventView, 'start_time_utc' | 'event_date_utc'>): Date {
  return new Date(event.start_time_utc ?? event.event_date_utc);
}

export function isFinal(status: EventStatus): boolean {
  return status === 'stopped' || status === 'auto_stopped' || status === 'cancelled';
}

/** The build a participant plays: the officer's seat assignment wins over their signup. */
export function seatBuildId(participant: EventParticipant): number | null {
  return participant.assigned_build_id ?? participant.primary_build_id;
}

export function seatBuildName(participant: EventParticipant): string {
  return participant.assigned_build_name ?? participant.primary_build_name;
}

/** Builds the member may pick themselves (the backend refuses the others). */
export function selectableBuilds(builds: readonly EventSignupBuildOption[]): EventSignupBuildOption[] {
  return builds.filter((build) => build.availability === 'allowed');
}

export type BuildMatch =
  | { kind: 'unique'; build: { build_id: number; name: string } }
  | { kind: 'ambiguous'; matches: { name: string }[] }
  | { kind: 'none' };

/** Matches a typed build name: an exact name first, then a single partial match. */
export function matchBuild<B extends { build_id: number; name: string }>(builds: readonly B[], query: string): BuildMatch {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return { kind: 'none' };
  const exact = builds.filter((build) => build.name.toLowerCase() === wanted);
  if (exact.length === 1) return { kind: 'unique', build: exact[0] };
  if (exact.length > 1) return { kind: 'ambiguous', matches: exact };
  const partial = builds.filter((build) => build.name.toLowerCase().includes(wanted));
  if (partial.length === 1) return { kind: 'unique', build: partial[0] };
  if (partial.length > 1) return { kind: 'ambiguous', matches: partial };
  return { kind: 'none' };
}

/** AlbionBB battle ids in a pasted text: bare ids or the last number of each link. */
export function battleIdsIn(text: string): string[] {
  const ids: string[] = [];
  for (const token of text.split(/[\s,;]+/)) {
    if (!token) continue;
    const match = /(\d{3,20})(?!.*\d)/.exec(token);
    if (match) ids.push(match[1]);
  }
  return [...new Set(ids)];
}
