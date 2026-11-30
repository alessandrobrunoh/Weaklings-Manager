import type { ApiClient } from '../api/client.js';

/** Link shown to officers when the guild has no tenant row yet. */
export function registrationLink(
  status: TenantStatus,
  frontendUrl: string,
  guildId: string,
): string {
  return (
    status.register_url ??
    `${frontendUrl.replace(/\/$/, '')}/register-tenant?guild=${guildId}`
  );
}

export interface TenantStatus {
  id: string;
  registered: boolean;
  status?: string | null;
  name?: string | null;
  /** `guild` or `alliance` when registered (`GET /api/tenants/{id}/status`). */
  kind?: string | null;
  register_url?: string | null;
}

/** Cached `api/tenants/:id/status` lookups, keyed by Discord guild id. */
const statusCache = new Map<string, { status: TenantStatus; fetchedAt: number }>();

/** How long a registration answer is reused before the backend is asked again. */
export const TENANT_STATUS_TTL_MS = 60_000;

/**
 * Reads a guild's tenant registration, reusing a recent answer.
 *
 * Every message the bot sees and every poll tick would otherwise re-ask the
 * backend whether a guild is a tenant. The answer only changes when someone
 * completes (or loses) onboarding, so a short TTL is plenty and keeps the
 * hot paths off the network.
 */
export async function fetchTenantStatus(
  api: ApiClient,
  guildId: string,
): Promise<TenantStatus> {
  const cached = statusCache.get(guildId);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < TENANT_STATUS_TTL_MS) {
    return cached.status;
  }
  const status = await api.get<TenantStatus>(`api/tenants/${guildId}/status`);
  statusCache.set(guildId, { status, fetchedAt: now });
  return status;
}

/**
 * The tenant's registered name, used to brand embeds. Never throws: when the backend cannot be
 * reached the caller keeps the configured fallback name.
 */
export async function tenantBrandName(
  api: ApiClient,
  guildId: string,
): Promise<string | undefined> {
  try {
    const status = await fetchTenantStatus(api, guildId);
    return status.registered ? (status.name ?? undefined) : undefined;
  } catch {
    return undefined;
  }
}

/** Drops the cached answer for one guild, so the next check hits the backend. */
export function forgetTenantStatus(guildId: string): void {
  statusCache.delete(guildId);
}

/**
 * Whether this Discord guild is a registered tenant.
 *
 * Never throws: a backend hiccup answers "not registered" so callers skip this
 * tick instead of crashing a poll cycle or a message handler.
 */
export async function isRegisteredTenant(api: ApiClient, guildId: string): Promise<boolean> {
  try {
    return (await fetchTenantStatus(api, guildId)).registered;
  } catch (error) {
    console.warn(`[Tenant] Could not read registration for guild ${guildId}:`, error);
    return false;
  }
}
