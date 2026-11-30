import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

export type AuditEntry = components['schemas']['AuditLogResponse'];

/** Entries `/audit recent` shows; the full log is on the website. */
export const RECENT_LIMIT = 15;

/** The newest entries, optionally only those whose action contains `action`. */
export async function recentAudit(api: ActorApi, action: string | undefined): Promise<AuditEntry[]> {
  const data = await api.get<components['schemas']['PaginatedAuditLogResponse']>('api/audit', {
    page: 1,
    limit: RECENT_LIMIT,
    search: action,
    sort: 'created_at',
    order: 'desc',
  });
  return data.items ?? [];
}
