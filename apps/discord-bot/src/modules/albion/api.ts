import type { ActorApi } from '../../framework/index.js';
import type { AlbionLinkStatus, AlbionPlayer, AlbionPlayerSummary, AlbionSearchResult, PaginatedData } from '../../api/types.js';

export type { AlbionLinkStatus, AlbionPlayer, AlbionPlayerSummary, AlbionSearchResult };

/** One member of the in-game guild (`GET api/albion/guild/roster`). */
export interface RosterMember {
  id: string;
  name: string;
  guild_name?: string | null;
  kill_fame?: number | null;
  death_fame?: number | null;
}

/** How many names `/albion roster` shows per page. */
export const ROSTER_PAGE_SIZE = 20;

/**
 * Albion's player ids are 22 characters of `[A-Za-z0-9_-]`; character names are at most 16, so
 * the two never overlap. An autocomplete pick sends the id, a typed name sends the name.
 */
export const ALBION_ID = /^[A-Za-z0-9_-]{20,24}$/;

export function myLink(api: ActorApi): Promise<AlbionLinkStatus> {
  return api.get<AlbionLinkStatus>('api/albion/link/me');
}

/** Another member's link. Needs `roles.manage`. */
export function memberLink(api: ActorApi, userId: number): Promise<AlbionLinkStatus> {
  return api.get<AlbionLinkStatus>(`api/albion/link/users/${userId}`);
}

export function linkSelf(api: ActorApi, playerId: string, playerName: string): Promise<AlbionLinkStatus> {
  return api.post<AlbionLinkStatus>('api/albion/link', { albion_player_id: playerId, albion_player_name: playerName });
}

/** Links (or moves) a character to another member. Needs `roles.manage`. */
export function linkMember(api: ActorApi, userId: number, playerId: string, playerName: string): Promise<AlbionLinkStatus> {
  return api.post<AlbionLinkStatus>(`api/albion/link/users/${userId}`, {
    albion_player_id: playerId,
    albion_player_name: playerName,
  });
}

/** Unlinks the member's own character; a 404 means there was none. */
export async function unlinkSelf(api: ActorApi): Promise<void> {
  await api.delete('api/albion/link');
}

/** Unlinks another member's character. Needs `roles.manage`; succeeds when there is none. */
export async function unlinkMember(api: ActorApi, userId: number): Promise<void> {
  await api.delete(`api/albion/link/users/${userId}`);
}

export function searchAlbion(api: ActorApi, q: string): Promise<AlbionSearchResult> {
  return api.get<AlbionSearchResult>('api/albion/search', { q });
}

export function albionPlayer(api: ActorApi, id: string): Promise<AlbionPlayer> {
  return api.get<AlbionPlayer>(`api/albion/players/${encodeURIComponent(id)}`);
}

export async function guildRoster(
  api: ActorApi,
  page: number,
  search: string,
): Promise<{ items: RosterMember[]; total: number; pages: number }> {
  const params: Record<string, string | number> = { page, limit: ROSTER_PAGE_SIZE };
  if (search) params.q = search;
  const data = await api.get<PaginatedData<RosterMember> | RosterMember[]>('api/albion/guild/roster', params);
  if (Array.isArray(data)) return { items: data, total: data.length, pages: 1 };
  return { items: data.items ?? [], total: data.total_items ?? 0, pages: Math.max(1, data.total_pages ?? 1) };
}
