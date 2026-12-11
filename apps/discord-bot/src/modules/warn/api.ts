import type { ActorApi } from '../../framework/index.js';
import { asListItems } from '../../api/resolve-user.js';
import type {
  IssueWarnRequest,
  PaginatedData,
  WarnEscalationView,
  WarnSeverity,
  WarnView,
} from '../../api/types.js';

export type { WarnEscalationView, WarnSeverity, WarnView };

export const SEVERITIES: readonly WarnSeverity[] = ['note', 'warn', 'strike'];

export function isSeverity(value: unknown): value is WarnSeverity {
  return typeof value === 'string' && (SEVERITIES as readonly string[]).includes(value);
}

/** How many warns a member's panel shows per page. */
export const PAGE_SIZE = 10;

export function issueWarn(api: ActorApi, body: IssueWarnRequest): Promise<WarnView> {
  return api.post<WarnView>('api/warns', body);
}

export async function memberWarns(
  api: ActorApi,
  userId: number,
  page: number,
): Promise<{ items: WarnView[]; total: number; pages: number }> {
  const data = await api.get<PaginatedData<WarnView> | WarnView[]>('api/warns', {
    user_id: userId,
    page,
    limit: PAGE_SIZE,
  });
  const items = asListItems(data);
  if (Array.isArray(data)) return { items, total: items.length, pages: 1 };
  return { items, total: data.total_items ?? items.length, pages: Math.max(1, data.total_pages ?? 1) };
}

/** Active (not revoked) warns of a member: one page of one row, reading only the total. */
export async function activeWarnCount(api: ActorApi, userId: number): Promise<number> {
  const data = await api.get<PaginatedData<WarnView> | WarnView[]>('api/warns', {
    user_id: userId,
    revoked: false,
    page: 1,
    limit: 1,
  });
  return Array.isArray(data) ? data.length : (data.total_items ?? data.items.length);
}

export async function recentWarns(api: ActorApi): Promise<WarnView[]> {
  return asListItems(await api.get<PaginatedData<WarnView> | WarnView[]>('api/warns', { page: 1, limit: 5 }));
}

/** Escalations per page of the `/warn` panel (each one is a line with its own button). */
export const ESCALATIONS_PAGE_SIZE = 5;

export async function openEscalations(
  api: ActorApi,
  page: number,
): Promise<{ items: WarnEscalationView[]; total: number; pages: number }> {
  const data = await api.get<PaginatedData<WarnEscalationView> | WarnEscalationView[]>('api/warns/escalations', {
    open_only: true,
    page,
    limit: ESCALATIONS_PAGE_SIZE,
  });
  const items = asListItems(data);
  if (Array.isArray(data)) return { items, total: items.length, pages: 1 };
  return { items, total: data.total_items ?? items.length, pages: Math.max(1, data.total_pages ?? 1) };
}

/**
 * The server's warn threshold, or `null` when it is unset or the member cannot read the
 * progression settings (`progression.view`). Never throws: the threshold only adds context.
 */
export async function warnThreshold(api: ActorApi): Promise<number | null> {
  try {
    const settings = await api.get<{ warn_threshold?: number | null }>('api/progression/settings');
    const value = settings.warn_threshold;
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : null;
  } catch {
    return null;
  }
}

export function revokeWarn(api: ActorApi, id: number): Promise<WarnView> {
  return api.post<WarnView>(`api/warns/${id}/revoke`, {});
}

export function ackEscalation(api: ActorApi, id: number): Promise<WarnEscalationView> {
  return api.post<WarnEscalationView>(`api/warns/escalations/${id}/ack`, {});
}
