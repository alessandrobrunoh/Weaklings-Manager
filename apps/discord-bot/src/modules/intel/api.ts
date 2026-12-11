import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

type Schemas = components['schemas'];

export type GuildReport = Schemas['GuildReport'];
export type PlayerReport = Schemas['PlayerReport'];
export type FightSummary = Schemas['FightSummary'];
export type EnemyRow = Schemas['EnemyRow'];
export type ScoutDetail = Schemas['ScoutedCompDetail'];

/** The periods of the period select, in days. 30 is the backend's default window. */
export const PERIODS = [7, 30, 90] as const;
export const DEFAULT_PERIOD = 30;

/**
 * The query of a window of `days` ending now. The default window sends nothing: the backend
 * caches the report per window, and a window computed here would miss that cache. Other
 * windows start at midnight UTC, so every click of one day shares a cache entry.
 */
export function windowParams(days: number, now: number = Date.now()): { from: string } | undefined {
  if (days === DEFAULT_PERIOD) return undefined;
  const start = new Date(now - days * 86_400_000);
  start.setUTCHours(0, 0, 0, 0);
  return { from: start.toISOString() };
}

export function guildReport(api: ActorApi, days: number = DEFAULT_PERIOD): Promise<GuildReport> {
  return api.get<GuildReport>('api/intel/report', windowParams(days));
}

/** One member's record over the same window. 404 when the user does not exist. */
export function playerReport(api: ActorApi, userId: number, days: number = DEFAULT_PERIOD): Promise<PlayerReport> {
  return api.get<PlayerReport>(`api/intel/players/${userId}`, windowParams(days));
}

/** One scouted enemy comp (`intel.view` on the backend). */
export function scoutDetail(api: ActorApi, id: number): Promise<ScoutDetail> {
  return api.get<ScoutDetail>(`api/intel/scouts/${id}`);
}
