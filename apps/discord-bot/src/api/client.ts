import type { ApiResponse } from './types.js';

/**
 * Longest a single backend request may take. Without a bound, a hung connection
 * stalls a guild's poller (or a slash command) for undici's default timeout of
 * several minutes.
 */
export const API_REQUEST_TIMEOUT_MS = 15_000;

/** Problem code the backend sends (HTTP 403) when an officer blocked the member from the manager. */
export const ACCOUNT_BLOCKED_CODE = 'account_blocked';

/** What a blocked member is told in Discord. Nothing is changed on Discord itself. */
export const ACCOUNT_BLOCKED_MESSAGE =
  'An officer blocked your access to the manager, so the bot cannot act on your behalf. Ask an officer to unblock you if this is a mistake.';

/**
 * HTTP client for the Albion Guild Manager backend.
 *
 * Authentication strategy: the bot passes two custom headers on every request:
 *   X-Bot-Secret  — shared secret that the backend validates
 *   X-Discord-Id  — the Discord user ID of the person who ran the command
 *
 * The backend middleware resolves the Discord ID to a local user and treats the
 * request as if that user were logged in (full permission check applies).
 *
 * When discordId is omitted the request runs without user context (bot-level).
 */
export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly botSecret: string,
    /**
     * Tenant this client speaks for, or `undefined` for the unscoped client.
     *
     * Public because it doubles as the tenant handle everywhere downstream:
     * helpers that need per-guild settings or the per-guild poller read it off
     * the client they were already given rather than taking a separate
     * `guildId` argument that could drift out of sync with the header.
     */
    readonly guildId?: string,
    private readonly actor?: { discordId: string; roleIds: string[]; username?: string },
  ) {}

  /** Return a client that stamps `X-Guild-Id` on every request. */
  withGuild(guildId: string): ApiClient {
    return new ApiClient(this.baseUrl, this.botSecret, guildId);
  }

  /**
   * Return a guild-scoped client that carries the Discord actor's trusted member-role claim.
   *
   * Only call this for an interaction from a member of the guild (see `createActorApi`): the backend
   * reads the `X-Discord-Role-Ids` header as proof that the member is in that server.
   */
  withDiscordActor(discordId: string, roleIds: string[], username?: string): ApiClient {
    const uniqueRoleIds = [...new Set(roleIds.filter((roleId) => /^\d+$/.test(roleId)))];
    const trimmedName = username?.trim().slice(0, 100);
    return new ApiClient(this.baseUrl, this.botSecret, this.guildId, {
      discordId,
      roleIds: uniqueRoleIds,
      username: trimmedName ? trimmedName : undefined,
    });
  }

  async get<T>(
    path: string,
    discordId?: string,
    params?: Record<string, string | number>,
  ): Promise<T> {
    const url = this.buildUrl(path, params);
    return this.request<T>('GET', url, undefined, discordId);
  }

  async post<T>(path: string, body: unknown, discordId?: string): Promise<T> {
    const url = this.buildUrl(path);
    return this.request<T>('POST', url, body, discordId);
  }

  async patch<T>(path: string, body: unknown, discordId?: string): Promise<T> {
    const url = this.buildUrl(path);
    return this.request<T>('PATCH', url, body, discordId);
  }

  async put<T>(path: string, body: unknown, discordId?: string): Promise<T> {
    const url = this.buildUrl(path);
    return this.request<T>('PUT', url, body, discordId);
  }

  async delete<T>(path: string, discordId?: string): Promise<T | null> {
    const url = this.buildUrl(path);
    return this.request<T | null>('DELETE', url, undefined, discordId);
  }

  /** Fetches a user profile from the backend using their Discord ID. */
  async getDiscordProfile(discordId: string): Promise<ApiResponse<unknown> | null> {
    try {
      const url = this.buildUrl('api/auth/me');
      const res = await fetch(url, {
        headers: this.headers(discordId),
        signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      return (await res.json()) as ApiResponse<unknown>;
    } catch {
      return null;
    }
  }

  /**
   * A `GET` revalidated with `If-None-Match`: `notModified` when the backend answers 304, so the
   * caller keeps its cached copy. Used by the capability caches.
   */
  async getConditional<T>(
    path: string,
    discordId: string | undefined,
    etag?: string,
  ): Promise<ConditionalResult<T>> {
    const url = this.buildUrl(path);
    const extra: Record<string, string> = etag ? { 'If-None-Match': etag } : {};
    const res = await this.send('GET', url, undefined, discordId, extra);
    const nextEtag = res.headers.get('ETag') ?? undefined;
    if (res.status === 304) {
      return { notModified: true, etag: nextEtag ?? etag };
    }
    if (!res.ok) {
      throw await apiErrorFrom(res);
    }
    const json = (await res.json()) as ApiResponse<T>;
    return { notModified: false, data: json.data, etag: nextEtag };
  }

  private async send(
    method: string,
    url: string,
    body: unknown,
    discordId: string | undefined,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const headers = { ...(this.headers(discordId) as Record<string, string>), ...extraHeaders };

    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS) };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    try {
      return await fetch(url, init);
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new ApiError(504, `Backend did not answer ${method} ${new URL(url).pathname} in time`, TIMEOUT_CODE);
      }
      throw error;
    }
  }

  private async request<T>(
    method: string,
    url: string,
    body?: unknown,
    discordId?: string,
  ): Promise<T> {
    const res = await this.send(method, url, body, discordId);

    if (!res.ok) {
      throw await apiErrorFrom(res);
    }

    // 204 No Content
    if (res.status === 204) return null as T;

    const json = (await res.json()) as ApiResponse<T>;
    return json.data;
  }

  private headers(discordId?: string): HeadersInit {
    const h: Record<string, string> = {
      Accept: 'application/json',
      'X-Bot-Secret': this.botSecret,
    };
    if (discordId) {
      h['X-Discord-Id'] = discordId;
      if (this.actor?.discordId === discordId) {
        h['X-Discord-Role-Ids'] = this.actor.roleIds.join(',');
        if (this.actor.username) {
          h['X-Discord-Username'] = encodeURIComponent(this.actor.username);
        }
      }
    }
    if (this.guildId) {
      h['X-Guild-Id'] = this.guildId;
    }
    return h;
  }

  private buildUrl(path: string, params?: Record<string, string | number>): string {
    const base = this.baseUrl.replace(/\/$/, '');
    const tail = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${base}${tail}`);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }
}

/** Result of {@link ApiClient.getConditional}. */
export type ConditionalResult<T> =
  | { notModified: true; etag?: string }
  | { notModified: false; data: T; etag?: string };

/** `ApiError.code` the client sets itself when the backend does not answer in time. */
export const TIMEOUT_CODE = 'timeout';

/** Problem code the backend sends (HTTP 403) when a permission check refused the request. */
export const PERMISSION_DENIED_CODE = 'permission_denied';

/** Problem code the backend sends (HTTP 403) when the module is not offered to the tenant. */
export const MODULE_UNAVAILABLE_CODE = 'module_unavailable';

async function apiErrorFrom(res: Response): Promise<ApiError> {
  let detail: string = res.statusText;
  let code: string | undefined;
  let details: Record<string, unknown> | undefined;
  try {
    const err = (await res.json()) as {
      detail?: string;
      message?: string;
      code?: string;
      details?: Record<string, unknown>;
    };
    detail = err.detail ?? err.message ?? detail;
    code = err.code;
    details = err.details && typeof err.details === 'object' ? err.details : undefined;
  } catch {
    // ignore JSON parse errors
  }
  if (res.status === 403 && code === ACCOUNT_BLOCKED_CODE) {
    // Legacy commands surface `error.message`, so one clear sentence reaches the member
    // whichever command they ran.
    return new ApiError(res.status, ACCOUNT_BLOCKED_MESSAGE, code, details);
  }
  return new ApiError(res.status, detail, code, details);
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Stable machine-readable problem code from the backend, e.g. `account_blocked`. */
    public readonly code?: string,
    /** Code-specific extra data, e.g. `{ permission: 'warns.issue' }` for `permission_denied`. */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
