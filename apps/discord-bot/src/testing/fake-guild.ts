import type { Guild } from 'discord.js';

/**
 * A Discord server for handler tests that post, edit and archive: text channels, private threads,
 * messages, roles and members. Only what the modules call is there; everything is recorded.
 *
 * ```ts
 * const server = fakeGuild({ channels: [{ id: PANEL, type: 'text' }], roles: { [STAFF]: [OFFICER_ID] } });
 * Object.assign(interaction, { guild: server.guild });
 * ```
 */

const TEXT = 0;
const PRIVATE_THREAD = 12;

export interface FakeMessage {
  id: string;
  channelId: string;
  /** The last payload: the one sent, then each edit merged on top. */
  payload: Record<string, unknown>;
  edits: unknown[];
  deleted: boolean;
  createdTimestamp: number;
  components: Array<{ toJSON(): unknown }>;
  edit(payload: unknown): Promise<FakeMessage>;
  delete(): Promise<void>;
}

export interface FakeChannel {
  id: string;
  type: number;
  name: string;
  parentId: string | null;
  sent: FakeMessage[];
  /** Thread members added, in order. */
  added: string[];
  locked: boolean;
  archived: boolean;
  deleted: boolean;
  createdTimestamp: number;
  /** Permission overwrites and category moves of a legacy text channel. */
  overwrites: Array<{ id: string; value: unknown }>;
  movedTo: string | null;
  isThread(): boolean;
  isTextBased(): boolean;
  send(payload: unknown): Promise<FakeMessage>;
}

export interface FakeGuildOptions {
  id?: string;
  channels?: Array<{ id: string; type: 'text' | 'thread'; parentId?: string }>;
  /** Role id → ids of the members who hold it. A role not listed here does not exist. */
  roles?: Record<string, string[]>;
  /** Members whose roles Discord refuses to change (bot role too low). */
  lockedMembers?: string[];
  /** Pre-existing messages, by channel. */
  messages?: Array<{ channelId: string; id: string; payload: Record<string, unknown> }>;
}

export interface FakeGuild {
  guild: Guild;
  channel(id: string): FakeChannel | undefined;
  /** Threads the handlers created, in order. */
  threads: FakeChannel[];
  /** Role changes: `+role` or `-role` per member. */
  roleChanges: Array<{ memberId: string; change: string }>;
  /** Every message posted anywhere, in order. */
  posted(): FakeMessage[];
  /** A message by id, posted or seeded. */
  message(id: string): FakeMessage | undefined;
}

const NOW = Date.UTC(2026, 11, 1, 20, 0, 0);

export function fakeGuild(options: FakeGuildOptions = {}): FakeGuild {
  const guildId = options.id ?? '300000000000000001';
  const channels = new Map<string, FakeChannel & Record<string, unknown>>();
  const threads: FakeChannel[] = [];
  const roleChanges: FakeGuild['roleChanges'] = [];
  const posted: FakeMessage[] = [];
  const allMessages = new Map<string, FakeMessage>();
  const memberRoles = new Map<string, Set<string>>();
  const locked = new Set(options.lockedMembers ?? []);
  let nextId = 900_000_000_000_000_000n;
  const newId = () => String(nextId++);

  const message = (channelId: string, id: string, payload: Record<string, unknown>): FakeMessage => {
    const msg: FakeMessage = {
      id,
      channelId,
      payload,
      edits: [],
      deleted: false,
      createdTimestamp: NOW,
      get components() {
        const list = (msg.payload.components as unknown[] | undefined) ?? [];
        return list.map((component) => ({ toJSON: () => structuredClone(component) }));
      },
      async edit(next: unknown) {
        msg.edits.push(next);
        msg.payload = { ...msg.payload, ...(next as Record<string, unknown>) };
        return msg;
      },
      async delete() {
        msg.deleted = true;
      },
    };
    allMessages.set(id, msg);
    return msg;
  };

  const channel = (id: string, type: number, parentId: string | null): FakeChannel & Record<string, unknown> => {
    const own = new Map<string, FakeMessage>();
    const ch: FakeChannel & Record<string, unknown> = {
      id,
      type,
      name: id,
      parentId,
      guild: undefined,
      sent: [],
      added: [],
      locked: false,
      archived: false,
      deleted: false,
      // Three hours old, against the real clock, since handlers measure durations with Date.now().
      createdTimestamp: Date.now() - 3 * 3_600_000,
      overwrites: [],
      movedTo: null,
      isThread: () => type === PRIVATE_THREAD,
      isTextBased: () => true,
      async send(payload: unknown) {
        const msg = message(id, newId(), payload as Record<string, unknown>);
        own.set(msg.id, msg);
        ch.sent.push(msg);
        posted.push(msg);
        return msg;
      },
      messages: {
        fetch: async (query: string | { limit: number }) => {
          if (typeof query === 'string') {
            const found = own.get(query);
            if (!found || found.deleted) throw new Error('Unknown Message');
            return found;
          }
          return new Map([...own].filter(([, m]) => !m.deleted));
        },
        _seed: (messageId: string, payload: Record<string, unknown>) => own.set(messageId, message(id, messageId, payload)),
      },
      members: {
        add: async (memberId: string) => {
          ch.added.push(memberId);
        },
      },
      setLocked: async (value: boolean) => {
        ch.locked = value;
      },
      setArchived: async (value: boolean) => {
        ch.archived = value;
      },
      delete: async () => {
        ch.deleted = true;
        channels.delete(id);
      },
      permissionOverwrites: {
        edit: async (target: string, value: unknown) => {
          ch.overwrites.push({ id: target, value });
        },
      },
      setParent: async (category: string) => {
        ch.movedTo = category;
      },
      threads: {
        create: async (input: { name: string; type: number }) => {
          const thread = channel(newId(), input.type ?? PRIVATE_THREAD, id);
          thread.name = input.name;
          thread.createdTimestamp = NOW;
          thread.guild = ch.guild;
          channels.set(thread.id, thread);
          threads.push(thread);
          return thread;
        },
      },
    };
    return ch;
  };

  for (const spec of options.channels ?? []) {
    channels.set(spec.id, channel(spec.id, spec.type === 'thread' ? PRIVATE_THREAD : TEXT, spec.parentId ?? null));
  }
  for (const seed of options.messages ?? []) {
    const ch = channels.get(seed.channelId);
    if (!ch) throw new Error(`no channel ${seed.channelId}`);
    (ch.messages as { _seed(id: string, payload: Record<string, unknown>): void })._seed(seed.id, seed.payload);
  }

  const roles = options.roles ?? {};
  const guild = {
    id: guildId,
    name: 'Test Guild',
    preferredLocale: 'en-US',
    channels: {
      cache: channels,
      fetch: async (id: string) => {
        const found = channels.get(id);
        if (!found) throw new Error('Unknown Channel');
        return found;
      },
    },
    roles: {
      fetch: async (id: string) =>
        id in roles ? { id, members: new Map(roles[id].map((memberId) => [memberId, { id: memberId }])) } : null,
    },
    members: {
      fetch: async (memberId: string) => {
        const held = memberRoles.get(memberId) ?? new Set<string>();
        memberRoles.set(memberId, held);
        const change = async (sign: '+' | '-', roleId: string) => {
          if (locked.has(memberId)) throw new Error('Missing Permissions');
          if (sign === '+') held.add(roleId);
          else held.delete(roleId);
          roleChanges.push({ memberId, change: `${sign}${roleId}` });
        };
        return {
          id: memberId,
          roles: {
            cache: held,
            add: (roleId: string) => change('+', roleId),
            remove: (roleId: string) => change('-', roleId),
          },
        };
      },
    },
  };
  for (const ch of channels.values()) ch.guild = guild;

  return {
    guild: guild as unknown as Guild,
    channel: (id) => channels.get(id),
    threads,
    roleChanges,
    posted: () => posted,
    message: (id) => allMessages.get(id),
  };
}
