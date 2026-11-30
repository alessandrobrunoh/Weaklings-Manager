import type { ApiClient, ConditionalResult } from './client.js';

/** The Discord member a request acts for. */
export interface Actor {
  /** Discord user id. */
  readonly discordId: string;
  /** The member's role ids in this guild (proves membership to the backend). */
  readonly roleIds: readonly string[];
  /** Discord username, refreshed on the backend row. */
  readonly username?: string;
}

/** Query parameters of a `GET`. */
export type QueryParams = Record<string, string | number | boolean | undefined>;

/**
 * The only backend client member-triggered code gets.
 *
 * Every request carries `X-Guild-Id`, `X-Discord-Id` and the member's role ids, so the backend
 * applies that member's permissions. There is no way to send a request without the actor: the
 * system client (`ApiClient` without an actor, which the backend treats as the superadmin
 * `bot_system`) stays private to this object. The poller and other background work keep using
 * `ApiClient` directly; command and component code only ever sees `ctx.api: ActorApi`.
 */
export interface ActorApi {
  /** Who every request acts for. */
  readonly actor: Actor;
  /** Tenant (Discord guild) every request is scoped to. */
  readonly guildId: string;
  get<T>(path: string, params?: QueryParams): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  delete<T>(path: string): Promise<T | null>;
  /** `GET` revalidated with an `ETag`; `notModified` on 304. */
  getConditional<T>(path: string, etag?: string): Promise<ConditionalResult<T>>;
}

function cleanParams(params: QueryParams | undefined): Record<string, string | number> | undefined {
  if (!params) return undefined;
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    out[key] = typeof value === 'boolean' ? String(value) : value;
  }
  return out;
}

class GuildActorApi implements ActorApi {
  readonly #client: ApiClient;

  constructor(
    client: ApiClient,
    readonly actor: Actor,
    readonly guildId: string,
  ) {
    this.#client = client;
  }

  get<T>(path: string, params?: QueryParams): Promise<T> {
    return this.#client.get<T>(path, this.actor.discordId, cleanParams(params));
  }

  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.#client.post<T>(path, body, this.actor.discordId);
  }

  put<T>(path: string, body: unknown = {}): Promise<T> {
    return this.#client.put<T>(path, body, this.actor.discordId);
  }

  patch<T>(path: string, body: unknown = {}): Promise<T> {
    return this.#client.patch<T>(path, body, this.actor.discordId);
  }

  delete<T>(path: string): Promise<T | null> {
    return this.#client.delete<T>(path, this.actor.discordId);
  }

  getConditional<T>(path: string, etag?: string): Promise<ConditionalResult<T>> {
    return this.#client.getConditional<T>(path, this.actor.discordId, etag);
  }
}

/**
 * Builds the actor client for one member of one guild from the guild-scoped system client.
 *
 * @throws when `guildApi` is not scoped to a guild or the actor has no Discord id: a request
 * without either would reach the backend as the superadmin `bot_system`.
 */
export function createActorApi(guildApi: ApiClient, actor: Actor): ActorApi {
  const guildId = guildApi.guildId;
  if (!guildId) {
    throw new Error('createActorApi needs a guild-scoped client (ApiClient.withGuild)');
  }
  if (!/^\d+$/.test(actor.discordId)) {
    throw new Error('createActorApi needs the Discord id of the member acting');
  }
  const client = guildApi.withDiscordActor(actor.discordId, [...actor.roleIds], actor.username);
  return new GuildActorApi(client, actor, guildId);
}
