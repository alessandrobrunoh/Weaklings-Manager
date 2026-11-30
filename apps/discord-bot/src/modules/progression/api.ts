import type { ActorApi } from '../../framework/index.js';
import { parseMultiplier } from '../../api/resolve-user.js';
import type { AdjustXpRequest, PaginatedData, ProgressionLeaderboardEntry } from '../../api/types.js';

export type { AdjustXpRequest, ProgressionLeaderboardEntry };

/** A member's season snapshot (`GET api/progression/me`, `…/users/{id}`, the adjust answer). */
export interface ProgressionView {
  season?: { id?: number; name: string } | null;
  level: number;
  xp: number;
  xp_to_next: number;
  next_level_at: number;
  rank?: number | null;
  multiplier: string | number;
  lifetime_xp?: number;
}

/** How many rows `/leaderboard` shows per page. */
export const BOARD_PAGE_SIZE = 10;

export function myProgression(api: ActorApi): Promise<ProgressionView> {
  return api.get<ProgressionView>('api/progression/me');
}

export function memberProgression(api: ActorApi, userId: number): Promise<ProgressionView> {
  return api.get<ProgressionView>(`api/progression/users/${userId}`);
}

export async function leaderboardPage(
  api: ActorApi,
  page: number,
  limit = BOARD_PAGE_SIZE,
): Promise<{ items: ProgressionLeaderboardEntry[]; total: number; pages: number }> {
  const data = await api.get<PaginatedData<ProgressionLeaderboardEntry> | ProgressionLeaderboardEntry[]>(
    'api/progression/leaderboard',
    { page, limit },
  );
  if (Array.isArray(data)) return { items: data, total: data.length, pages: 1 };
  return {
    items: data.items ?? [],
    total: data.total_items ?? data.items?.length ?? 0,
    pages: Math.max(1, data.total_pages ?? 1),
  };
}

/**
 * How many members are ranked this season, or `null` when the member cannot read the
 * leaderboard. Never throws: the total only adds context to a rank card.
 */
export async function rankedCount(api: ActorApi): Promise<number | null> {
  try {
    const { total } = await leaderboardPage(api, 1, 1);
    return total > 0 ? total : null;
  } catch {
    return null;
  }
}

export function adjustXp(api: ActorApi, userId: number, body: AdjustXpRequest): Promise<ProgressionView> {
  return api.post<ProgressionView>(`api/progression/users/${userId}/adjust`, body);
}

export function multiplierOf(view: Pick<ProgressionView, 'multiplier'>): number {
  return parseMultiplier(view.multiplier);
}
