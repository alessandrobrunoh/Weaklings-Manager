import type { components } from '../../api/gen.js';
import { ApiError, type ActorApi } from '../../framework/index.js';

type Schemas = components['schemas'];

export type SplitSummary = Schemas['SplitSummary'];
export type SplitDetail = Schemas['SplitDetail'];
export type SplitStatus = Schemas['SplitStatus'];
export type SplitIsland = Schemas['SplitIslandView'];
export type CreateSplitRequest = Schemas['CreateSplitRequest'];

export const SPLIT_STATUSES: readonly SplitStatus[] = ['pending', 'awaiting_event', 'completed', 'not_completed', 'lost'];

/** How a split can be closed from Discord. */
export const CLOSING_STATUSES = ['completed', 'lost', 'not_completed'] as const;
export type ClosingStatus = (typeof CLOSING_STATUSES)[number];

export function isSplitStatus(value: unknown): value is SplitStatus {
  return typeof value === 'string' && (SPLIT_STATUSES as readonly string[]).includes(value);
}

export interface Page<T> {
  items: T[];
  total_items: number;
  total_pages: number;
  current_page: number;
  limit: number;
}

/** Splits per page of `/split list`. */
export const LIST_PAGE_SIZE = 10;

export async function listSplits(
  api: ActorApi,
  query: { page: number; status?: SplitStatus },
): Promise<Page<SplitSummary>> {
  const data = await api.get<Page<SplitSummary>>('api/splits', {
    page: query.page,
    limit: LIST_PAGE_SIZE,
    status: query.status,
    archived: false,
    sort: 'created_at',
    order: 'desc',
  });
  return { ...data, items: data.items ?? [], total_pages: Math.max(1, data.total_pages ?? 1) };
}

export function getSplit(api: ActorApi, id: number): Promise<SplitDetail> {
  return api.get<SplitDetail>(`api/splits/${id}`);
}

/**
 * The author of a split, for the "author or `splits.edit`" rule (the site's `split-access.ts`).
 * A split the member cannot read has no author they could be.
 */
export async function splitOwner(api: ActorApi, id: number | null): Promise<{ ownerUserId: number | null; ownerLabel?: string }> {
  if (!id) return { ownerUserId: null };
  try {
    const split = await getSplit(api, id);
    return { ownerUserId: split.created_by_id ?? null, ownerLabel: split.created_by_username };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return { ownerUserId: null };
    throw error;
  }
}

export function closeSplit(api: ActorApi, id: number, status: ClosingStatus): Promise<SplitDetail> {
  switch (status) {
    case 'completed':
      return api.post<SplitDetail>(`api/splits/${id}/complete`, {});
    case 'lost':
      return api.post<SplitDetail>(`api/splits/${id}/lost`, {});
    case 'not_completed':
      return api.post<SplitDetail>(`api/splits/${id}/not-completed`, {});
  }
}

export function addParticipant(api: ActorApi, id: number, userId: number, weight: string): Promise<SplitDetail> {
  return api.post<SplitDetail>(`api/splits/${id}/participants`, { user_id: userId, weight });
}

export async function removeParticipant(api: ActorApi, id: number, userId: number): Promise<SplitDetail | null> {
  return api.delete<SplitDetail>(`api/splits/${id}/participants/${userId}`);
}

export async function islands(api: ActorApi): Promise<SplitIsland[]> {
  return (await api.get<SplitIsland[] | null>('api/splits/islands')) ?? [];
}

export function createSplit(api: ActorApi, body: CreateSplitRequest): Promise<SplitDetail> {
  return api.post<SplitDetail>('api/splits', body);
}
