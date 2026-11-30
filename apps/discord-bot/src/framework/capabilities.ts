import { createHash } from 'node:crypto';
import type { ActorApi } from '../api/actor-api.js';
import type { ApiClient } from '../api/client.js';
import type { components } from '../api/gen.js';

export type CapabilitiesDoc = components['schemas']['Capabilities'];
export type CommandCapability = components['schemas']['CommandEntry'];
export type SubcommandCapability = components['schemas']['SubcommandEntry'];
export type ModuleCapability = components['schemas']['ModuleEntry'];

/** Discord command kinds as the catalogue names them. */
export type CommandKind = 'slash' | 'user' | 'message';

/** Thrown when a capabilities document has no user: it would describe the bot, not a member. */
export class NoActorCapabilitiesError extends Error {
  constructor() {
    super('capabilities document has no user block; refusing to treat it as a member');
    this.name = 'NoActorCapabilitiesError';
  }
}

/** One member's capabilities in one guild, read from `GET /api/me/capabilities`. */
export interface MemberCapabilities {
  readonly doc: CapabilitiesDoc;
  /** Local `users.id` of the member. */
  readonly userId: number;
  readonly permissions: ReadonlySet<string>;
  /** The member holds `permission` (manage-implies-own already applied by the backend). */
  has(permission: string): boolean;
  /** The member holds at least one of `permissions`. */
  hasAny(permissions: readonly string[]): boolean;
  module(key: string): ModuleCapability | undefined;
  command(name: string, kind?: CommandKind): CommandCapability | undefined;
  /** The view permission of a module, read from any command that module provides. */
  modulePermission(key: string): string | undefined;
}

/** Wraps a document, refusing one without a real user (the bot's own `bot_system` context). */
export function memberCapabilities(doc: CapabilitiesDoc): MemberCapabilities {
  const user = doc.user;
  if (!user || !(user.user_id > 0)) throw new NoActorCapabilitiesError();
  const permissions = new Set(user.permissions);
  return {
    doc,
    userId: user.user_id,
    permissions,
    has: (permission) => permissions.has(permission),
    hasAny: (list) => list.some((permission) => permissions.has(permission)),
    module: (key) => doc.modules.find((m) => m.key === key),
    command: (name, kind = 'slash') => doc.commands.find((c) => c.name === name && c.kind === kind),
    modulePermission: (key) =>
      doc.commands.find((c) => c.module === key && c.required_permission)?.required_permission ?? undefined,
  };
}

/** Stable digest of a member's role ids, order-independent. */
export function rolesHash(roleIds: readonly string[]): string {
  return createHash('sha1').update([...roleIds].sort().join(',')).digest('hex').slice(0, 16);
}

interface Entry<T> {
  value: T;
  etag?: string;
  fetchedAt: number;
}

export interface CacheOptions {
  /** How long an answer is reused without asking the backend. Default 60 s. */
  ttlMs?: number;
  now?: () => number;
}

/**
 * Per-member capabilities, cached per (guild, user, hash of role ids) for 60 seconds and then
 * revalidated with the document's `ETag` (a 304 keeps the cached copy).
 *
 * It only accepts an {@link ActorApi}, so it never asks as the bot itself; a document without a
 * user is refused rather than cached. A role change produces a new key, and
 * `guildMemberUpdate` calls {@link forgetMember} to drop the old one.
 */
export class CapabilityCache {
  private readonly entries = new Map<string, Entry<MemberCapabilities>>();
  private readonly inflight = new Map<string, Promise<MemberCapabilities>>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: CacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  static key(api: Pick<ActorApi, 'guildId' | 'actor'>): string {
    return `${api.guildId}:${api.actor.discordId}:${rolesHash(api.actor.roleIds)}`;
  }

  async get(api: ActorApi): Promise<MemberCapabilities> {
    const key = CapabilityCache.key(api);
    const cached = this.entries.get(key);
    if (cached && this.now() - cached.fetchedAt < this.ttlMs) return cached.value;
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const request = (async () => {
      const result = await api.getConditional<CapabilitiesDoc>('api/me/capabilities', cached?.etag);
      if (result.notModified) {
        if (!cached) throw new Error('capabilities answered 304 without a cached copy');
        cached.fetchedAt = this.now();
        if (result.etag) cached.etag = result.etag;
        return cached.value;
      }
      const value = memberCapabilities(result.data);
      this.entries.set(key, { value, etag: result.etag, fetchedAt: this.now() });
      return value;
    })();
    this.inflight.set(key, request);
    try {
      return await request;
    } finally {
      this.inflight.delete(key);
    }
  }

  /** Drops every cached document of one member in one guild (their roles changed). */
  forgetMember(guildId: string, discordId: string): void {
    const prefix = `${guildId}:${discordId}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  /** Drops every cached document of a guild. */
  forgetGuild(guildId: string): void {
    for (const key of this.entries.keys()) {
      if (key.startsWith(`${guildId}:`)) this.entries.delete(key);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

/**
 * The tenant-wide document (`GET /api/tenants/{id}/capabilities`, no user), used to register
 * only the commands of enabled modules. It is a bot-level read and never decides what a member
 * may do.
 */
export class TenantCapabilityCache {
  private readonly entries = new Map<string, Entry<CapabilitiesDoc>>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: CacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  async get(api: ApiClient, guildId: string): Promise<CapabilitiesDoc> {
    const cached = this.entries.get(guildId);
    if (cached && this.now() - cached.fetchedAt < this.ttlMs) return cached.value;
    const result = await api.getConditional<CapabilitiesDoc>(
      `api/tenants/${guildId}/capabilities`,
      undefined,
      cached?.etag,
    );
    if (result.notModified && cached) {
      cached.fetchedAt = this.now();
      return cached.value;
    }
    if (result.notModified) throw new Error('tenant capabilities answered 304 without a cached copy');
    this.entries.set(guildId, { value: result.data, etag: result.etag, fetchedAt: this.now() });
    return result.data;
  }

  forget(guildId: string): void {
    this.entries.delete(guildId);
  }
}
