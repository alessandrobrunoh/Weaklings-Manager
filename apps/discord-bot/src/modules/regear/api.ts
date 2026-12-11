import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';
import type { Page } from '../bank/api.js';

type Schemas = components['schemas'];

export type DeathView = Schemas['DeathView'];
export type BreakdownRow = Schemas['BreakdownRow'];
export type RegearStatus = Schemas['RegearStatus'];
export type RegearBudget = Schemas['RegearBudgetSummary'];

/** How far back the `/regear` panel looks; older deaths are requested on the website. */
export const RECENT_DAYS = 7;

async function page(api: ActorApi, path: string, params: Record<string, string | number | boolean>): Promise<Page<DeathView>> {
  const data = await api.get<Page<DeathView>>(path, params);
  return { ...data, items: data.items ?? [], total_pages: Math.max(1, data.total_pages ?? 1) };
}

/** The member's own deaths, newest first. */
export function myDeaths(api: ActorApi, limit = 25): Promise<Page<DeathView>> {
  return page(api, 'api/regear/deaths', { page: 1, limit, sort: 'killed_at', order: 'desc' });
}

/** The member's request credits: weekly pool and bonus pool. */
export function myBudget(api: ActorApi): Promise<RegearBudget> {
  return api.get<RegearBudget>('api/regear/me/summary');
}

/** Moves one of the member's deaths from `available` to `pending`, spending a credit. */
export function requestRegear(api: ActorApi, deathId: number): Promise<DeathView> {
  return api.post<DeathView>(`api/regear/deaths/${deathId}/request`, {});
}

export function getDeath(api: ActorApi, deathId: number): Promise<DeathView> {
  return api.get<DeathView>(`api/regear/deaths/${deathId}`);
}

/** The officer queue: every pending request in the guild. */
export function pendingRequests(api: ActorApi, limit: number, pageNumber = 1): Promise<Page<DeathView>> {
  return page(api, 'api/regear/requests', { page: pageNumber, limit });
}

/**
 * What the included slots add up to, as the backend checks it (`Σ unit_price × quantity`). The
 * website sends the same sum when an officer accepts without editing.
 */
export function includedTotal(rows: readonly BreakdownRow[]): number {
  return rows.reduce((total, row) => (row.included ? total + (Number(row.unit_price) || 0) * row.quantity : total), 0);
}

/** Accepts a pending request at its estimate: the breakdown as extracted, nothing edited. */
export function acceptAtEstimate(api: ActorApi, death: DeathView): Promise<DeathView> {
  const breakdown = death.auto_estimate_breakdown ?? [];
  return api.post<DeathView>(`api/regear/requests/${death.id}/accept`, {
    final_amount: String(includedTotal(breakdown)),
    breakdown,
  });
}

/** Rejects a pending request; terminal. The reason is mandatory and the member reads it. */
export function rejectRequest(api: ActorApi, deathId: number, note: string): Promise<DeathView> {
  return api.post<DeathView>(`api/regear/requests/${deathId}/reject`, { note });
}
