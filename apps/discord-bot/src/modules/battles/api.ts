import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

type Schemas = components['schemas'];

export type BattleSummary = Schemas['BattleSummary'];
export type BattleGuild = Schemas['BattleGuildSummary'];
export type BattleOutcome = Schemas['BattleOutcome'];
export type BattlePlayer = Schemas['BattlePlayer'];
export type ScoutOutcome = Schemas['ScoutOutcome'];

/**
 * What the report reads from `GET api/battles/{id}`. The kill timeline and the loss estimate
 * the backend also returns are not shown in Discord.
 */
export type BattleDetail = BattleSummary & {
  players?: BattlePlayer[];
  linked_event?: Schemas['LinkedEvent'] | null;
};

/** Battles per page of `/battle list`; each row is a section with its own button. */
export const PAGE_SIZE = 8;

export interface BattlePage {
  items: BattleSummary[];
  page: number;
  pages: number;
}

export async function listBattles(api: ActorApi, page: number): Promise<BattlePage> {
  const data = await api.get<Schemas['PaginatedBattleSummary']>('api/battles', { page, limit: PAGE_SIZE });
  return {
    items: data.items ?? [],
    page: Math.max(1, data.current_page ?? page),
    pages: Math.max(1, data.total_pages ?? 1),
  };
}

export function battleDetail(api: ActorApi, id: number): Promise<BattleDetail> {
  return api.get<BattleDetail>(`api/battles/${id}`);
}

/** Scouts the opposing guilds of a stored battle; idempotent on the backend. */
export function scoutBattle(api: ActorApi, id: number): Promise<ScoutOutcome[]> {
  return api.post<ScoutOutcome[]>(`api/intel/scouts/from-battle/${id}`, {});
}
