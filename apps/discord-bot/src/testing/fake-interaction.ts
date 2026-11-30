import type { Interaction } from 'discord.js';

/** One answer the bot gave to a fake interaction. */
export interface Response {
  kind: 'reply' | 'deferReply' | 'editReply' | 'followUp' | 'update' | 'deferUpdate' | 'showModal' | 'deleteReply' | 'respond';
  payload?: unknown;
}

export interface FakeUser {
  id: string;
  username: string;
  globalName?: string | null;
  bot?: boolean;
}

export interface FakeBase {
  user?: FakeUser;
  /** Role ids of the member; `null` for an interaction outside a server. */
  roles?: string[] | null;
  guildId?: string | null;
  locale?: string;
  guildLocale?: string;
  /** User ids whose direct messages are closed. */
  closedDms?: string[];
  /** The channel the interaction was used in; a text channel by default. */
  channel?: { id: string; thread?: boolean; parentId?: string | null; ownerId?: string | null };
}

export const DEFAULT_CHANNEL = '500000000000000001';

/** Records what the bot answered, plus the direct messages it sent. */
export interface FakeRecord {
  responses: Response[];
  dms: Array<{ userId: string; payload: unknown }>;
  /** The answers of one kind, in order. */
  of(kind: Response['kind']): unknown[];
  /** The last message shown to the member (reply, edit, update or follow-up). */
  last(): unknown;
}

export const DEFAULT_USER: FakeUser = { id: '100000000000000001', username: 'officer', globalName: 'Officer' };
export const DEFAULT_GUILD = '300000000000000001';

type Kind = 'slash' | 'user' | 'message' | 'button' | 'select' | 'modal' | 'autocomplete';

function base(kind: Kind, options: FakeBase, extra: Record<string, unknown>): Interaction & FakeRecord {
  const responses: Response[] = [];
  const dms: FakeRecord['dms'] = [];
  const closed = new Set(options.closedDms ?? []);
  const user = options.user ?? DEFAULT_USER;
  const guildId = options.guildId === undefined ? DEFAULT_GUILD : options.guildId;
  const roles = options.roles === undefined ? ['200000000000000001'] : options.roles;
  const state = { deferred: false, replied: false };
  const channel = options.channel ?? { id: DEFAULT_CHANNEL };

  const record = (entry: Response): void => {
    responses.push(entry);
  };

  const interaction: Record<string, unknown> = {
    get deferred() {
      return state.deferred;
    },
    get replied() {
      return state.replied;
    },
    user: { ...user, globalName: user.globalName ?? null, bot: user.bot ?? false },
    member: roles === null ? null : { roles, nick: null, displayName: user.globalName ?? user.username },
    guildId,
    guild: guildId ? { id: guildId, name: 'Test Guild', preferredLocale: options.guildLocale ?? 'en-US' } : null,
    guildLocale: options.guildLocale ?? 'en-US',
    locale: options.locale ?? 'en-US',
    channelId: channel.id,
    channel: {
      id: channel.id,
      isThread: () => channel.thread ?? false,
      parentId: channel.parentId ?? null,
      ownerId: channel.ownerId ?? null,
    },
    client: {
      users: {
        fetch: async (id: string) => ({
          id,
          send: async (payload: unknown) => {
            if (closed.has(id)) throw new Error('Cannot send messages to this user');
            dms.push({ userId: id, payload });
          },
        }),
      },
    },
    inGuild: () => guildId !== null,
    isAutocomplete: () => kind === 'autocomplete',
    isChatInputCommand: () => kind === 'slash',
    isUserContextMenuCommand: () => kind === 'user',
    isMessageContextMenuCommand: () => kind === 'message',
    isMessageComponent: () => kind === 'button' || kind === 'select',
    isButton: () => kind === 'button',
    isAnySelectMenu: () => kind === 'select',
    isStringSelectMenu: () => kind === 'select',
    isModalSubmit: () => kind === 'modal',
    isRepliable: () => kind !== 'autocomplete',
    async reply(payload: unknown) {
      if (state.deferred || state.replied) throw new Error('already acknowledged');
      state.replied = true;
      record({ kind: 'reply', payload });
    },
    async deferReply(payload?: unknown) {
      if (state.deferred || state.replied) throw new Error('already acknowledged');
      state.deferred = true;
      record({ kind: 'deferReply', payload });
    },
    async editReply(payload: unknown) {
      if (!state.deferred && !state.replied) throw new Error('not acknowledged');
      record({ kind: 'editReply', payload });
    },
    async followUp(payload: unknown) {
      if (!state.deferred && !state.replied) throw new Error('not acknowledged');
      record({ kind: 'followUp', payload });
    },
    async deleteReply() {
      record({ kind: 'deleteReply' });
    },
    async update(payload: unknown) {
      if (state.deferred || state.replied) throw new Error('already acknowledged');
      state.replied = true;
      record({ kind: 'update', payload });
    },
    async deferUpdate() {
      if (state.deferred || state.replied) throw new Error('already acknowledged');
      state.deferred = true;
      record({ kind: 'deferUpdate' });
    },
    async showModal(payload: unknown) {
      if (state.deferred || state.replied) throw new Error('already acknowledged');
      state.replied = true;
      record({ kind: 'showModal', payload });
    },
    async respond(payload: unknown) {
      record({ kind: 'respond', payload });
    },
    responses,
    dms,
    of: (k: Response['kind']) => responses.filter((r) => r.kind === k).map((r) => r.payload),
    last: () =>
      [...responses].reverse().find((r) => ['reply', 'editReply', 'followUp', 'update'].includes(r.kind))?.payload,
    ...extra,
  };
  return interaction as unknown as Interaction & FakeRecord;
}

/** Option values of a fake slash command, by option name. Users are `FakeUser`s. */
export type FakeOptions = Record<string, string | number | boolean | FakeUser | null | undefined>;

function optionsOf(values: FakeOptions, sub: string | null, group: string | null, members: ReadonlySet<string>) {
  const read = (name: string, required?: boolean) => {
    const value = values[name];
    if ((value === undefined || value === null) && required) throw new TypeError(`option "${name}" is required`);
    return value ?? null;
  };
  return {
    getSubcommand: (required = true) => {
      if (!sub && required) throw new TypeError('no subcommand');
      return sub;
    },
    getSubcommandGroup: () => group,
    getString: (name: string, required?: boolean) => read(name, required) as string | null,
    getInteger: (name: string, required?: boolean) => read(name, required) as number | null,
    getNumber: (name: string, required?: boolean) => read(name, required) as number | null,
    getBoolean: (name: string, required?: boolean) => read(name, required) as boolean | null,
    getUser: (name: string, required?: boolean) => {
      const user = read(name, required) as FakeUser | null;
      return user ? { ...user, globalName: user.globalName ?? null, bot: user.bot ?? false } : null;
    },
    getMember: (name: string) => {
      const user = values[name] as FakeUser | undefined;
      return user && members.has(user.id) ? { roles: [], nick: null } : null;
    },
    getFocused: (full?: boolean) => (full ? { name: '', value: '' } : ''),
  };
}

/** `/name [group] [sub] option:value…` */
export function fakeCommand(
  input: { name: string; sub?: string; group?: string; options?: FakeOptions; members?: string[] } & FakeBase,
): Interaction & FakeRecord {
  return base('slash', input, {
    commandName: input.name,
    options: optionsOf(input.options ?? {}, input.sub ?? null, input.group ?? null, new Set(input.members ?? [])),
  });
}

/** Apps → name on a user. `targetIsMember: false` for someone outside the server. */
export function fakeUserMenu(
  input: { name: string; target: FakeUser; targetIsMember?: boolean } & FakeBase,
): Interaction & FakeRecord {
  return base('user', input, {
    commandName: input.name,
    targetUser: { ...input.target, globalName: input.target.globalName ?? null, bot: input.target.bot ?? false },
    targetMember: input.targetIsMember === false ? null : { roles: [], nick: null },
  });
}

/** Apps → name on a message. */
export function fakeMessageMenu(input: { name: string; content?: string } & FakeBase): Interaction & FakeRecord {
  return base('message', input, {
    commandName: input.name,
    targetMessage: {
      id: '400000000000000001',
      channelId: input.channel?.id ?? DEFAULT_CHANNEL,
      content: input.content ?? '',
      author: DEFAULT_USER,
    },
  });
}

export function fakeButton(customId: string, options: FakeBase = {}): Interaction & FakeRecord {
  return base('button', options, { customId, message: null });
}

export function fakeSelect(customId: string, values: string[], options: FakeBase = {}): Interaction & FakeRecord {
  return base('select', options, { customId, values, message: null });
}

export function fakeModal(
  customId: string,
  fields: Record<string, string | string[]>,
  options: FakeBase = {},
): Interaction & FakeRecord {
  return base('modal', options, {
    customId,
    fields: {
      getTextInputValue: (id: string) => {
        const value = fields[id];
        if (typeof value !== 'string') throw new TypeError(`no text field ${id}`);
        return value;
      },
      getStringSelectValues: (id: string) => {
        const value = fields[id];
        return Array.isArray(value) ? value : [];
      },
    },
  });
}
