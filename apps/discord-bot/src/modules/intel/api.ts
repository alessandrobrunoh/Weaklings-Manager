import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

type Schemas = components['schemas'];

export type GuildReport = Schemas['GuildReport'];
export type PlayerReport = Schemas['PlayerReport'];
export type FightSummary = Schemas['FightSummary'];
export type EnemyRow = Schemas['EnemyRow'];

/**
 * The guild report over the backend's default window (the last 30 days). No `from`/`to`: the
 * backend caches the report per window, and a window computed here would miss that cache.
 */
export function guildReport(api: ActorApi): Promise<GuildReport> {
  return api.get<GuildReport>('api/intel/report');
}

/** One member's record over the same default window. 404 when the user does not exist. */
export function playerReport(api: ActorApi, userId: number): Promise<PlayerReport> {
  return api.get<PlayerReport>(`api/intel/players/${userId}`);
}
