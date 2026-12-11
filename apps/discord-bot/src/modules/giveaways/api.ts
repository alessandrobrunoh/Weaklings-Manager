import type { ActorApi } from '../../framework/index.js';
import type { GiveawayDetailView, GiveawayView, PaginatedData } from '../../api/types.js';

/** A giveaway as the backend sends it; `regear_request_bonus` is newer than the shared types. */
export type Giveaway = GiveawayView & { regear_request_bonus?: number | null };
export type GiveawayDetail = GiveawayDetailView & { regear_request_bonus?: number | null };

/** How many open giveaways a page of the `/giveaway` panel shows. */
export const LIST_SIZE = 5;

export async function openGiveaways(
  api: ActorApi,
  page = 1,
): Promise<{ items: Giveaway[]; total: number; page: number; pages: number }> {
  const result = await api.get<PaginatedData<Giveaway>>('api/giveaways', { status: 'open', page, limit: LIST_SIZE });
  const items = result.items ?? [];
  const total = Math.max(result.total_items ?? items.length, items.length);
  return {
    items,
    total,
    page: result.current_page ?? page,
    pages: Math.max(1, result.total_pages ?? Math.ceil(total / LIST_SIZE)),
  };
}

export function giveaway(api: ActorApi, id: number): Promise<GiveawayDetail> {
  return api.get<GiveawayDetail>(`api/giveaways/${id}`);
}

export interface CreateGiveaway {
  title: string;
  description: string | null;
  ends_at: string;
  silver_amount: string | null;
  regear_request_bonus: number | null;
  prizes: [];
}

/** Needs `giveaways.create`, and a creator linked to a guild member. */
export function createGiveaway(api: ActorApi, body: CreateGiveaway): Promise<GiveawayDetail> {
  return api.post<GiveawayDetail>('api/giveaways', body);
}

/** Enter or leave: any member, while the giveaway is open. */
export async function setEntered(api: ActorApi, id: number, entered: boolean): Promise<GiveawayDetail> {
  const result = entered
    ? await api.post<GiveawayDetail>(`api/giveaways/${id}/enter`, {})
    : await api.delete<GiveawayDetail>(`api/giveaways/${id}/enter`);
  if (!result) throw new Error('The giveaway came back empty.');
  return result;
}

/** Draw or cancel: `giveaways.manage`. */
export function closeGiveaway(api: ActorApi, id: number, action: 'draw' | 'cancel'): Promise<GiveawayDetail> {
  return action === 'draw'
    ? api.post<GiveawayDetail>(`api/giveaways/${id}/draw`, {})
    : api.post<GiveawayDetail>(`api/giveaways/${id}/cancel`, {});
}
