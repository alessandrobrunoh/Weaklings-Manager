import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

type Schemas = components['schemas'];

export type BuildSummary = Schemas['BuildSummary'];
export type BuildDetail = Schemas['BuildDetail'];
export type CompSummary = Schemas['CompSummary'];
export type CompDetail = Schemas['CompDetail'];

interface Page<T> {
  items: T[];
}

/** Candidates for a typed name: up to `limit` builds whose name contains `q`, by name. */
export async function searchBuilds(api: ActorApi, q: string | undefined, limit: number): Promise<BuildSummary[]> {
  const data = await api.get<Page<BuildSummary>>('api/comps/builds', { q, page: 1, limit, sort: 'name', order: 'asc' });
  return data.items ?? [];
}

export function buildDetail(api: ActorApi, id: number): Promise<BuildDetail> {
  return api.get<BuildDetail>(`api/comps/builds/${id}`);
}

/** Candidates for a typed name: up to `limit` comps whose name contains `q`, by name. */
export async function searchComps(api: ActorApi, q: string | undefined, limit: number): Promise<CompSummary[]> {
  const data = await api.get<Page<CompSummary>>('api/comps', { q, page: 1, limit, sort: 'name', order: 'asc' });
  return data.items ?? [];
}

export function compDetail(api: ActorApi, id: number): Promise<CompDetail> {
  return api.get<CompDetail>(`api/comps/${id}`);
}
