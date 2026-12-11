import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

export type AuditEntry = components['schemas']['AuditLogResponse'];

/** Entries on one page of `/audit`. */
export const PAGE_SIZE = 10;

/** Longest text search kept: it travels in the page buttons' custom ids. */
export const SEARCH_MAX = 40;

/**
 * Areas of the `/audit` select. Each one is an exact `entity_type` filter of `GET api/audit`;
 * `all` sends none.
 */
export const AREAS = ['all', 'bank', 'events', 'splits', 'regears', 'warns', 'giveaways', 'users', 'roles', 'settings'] as const;
export type AuditArea = (typeof AREAS)[number];

const ENTITY_TYPES: Readonly<Record<AuditArea, string | undefined>> = {
  all: undefined,
  bank: 'TRANSACTION',
  events: 'EVENT',
  splits: 'SPLIT',
  regears: 'REGEAR_DEATH',
  warns: 'USER_WARN',
  giveaways: 'GIVEAWAY',
  users: 'USER',
  roles: 'ROLE',
  settings: 'GUILD_SETTINGS',
};

export interface AuditQuery {
  area: AuditArea;
  /** Case-insensitive substring of the action, or empty. */
  search: string;
  page: number;
}

export interface AuditPage {
  entries: AuditEntry[];
  page: number;
  pages: number;
}

/** One page of the log, newest first, in the area and matching the search. */
export async function auditPage(api: ActorApi, query: AuditQuery): Promise<AuditPage> {
  const page = Math.max(1, query.page);
  const data = await api.get<components['schemas']['PaginatedAuditLogResponse']>('api/audit', {
    page,
    limit: PAGE_SIZE,
    entity_type: ENTITY_TYPES[query.area],
    search: query.search || undefined,
    sort: 'created_at',
    order: 'desc',
  });
  return { entries: data.items ?? [], page: data.current_page || page, pages: Math.max(1, data.total_pages || 1) };
}
