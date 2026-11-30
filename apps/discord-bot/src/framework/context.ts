import type {
  APIModalInteractionResponseCallbackData,
  ChatInputCommandInteraction,
  Guild,
  GuildMember,
  Message,
  ModalSubmitFields,
  User,
} from 'discord.js';
import type { ActorApi } from '../api/actor-api.js';
import type { GuildSettingsView } from '../api/types.js';
import type { Locale, Translator } from '../copy/index.js';
import type { Kit } from '../ui/kit.js';
import type { UiMessage } from '../ui/message.js';
import type { AccessRule } from './access.js';
import type { MemberCapabilities } from './capabilities.js';

/** The options of a slash command (`ctx.options.getUser('user', true)`). */
export type CommandOptions = Omit<ChatInputCommandInteraction['options'], 'getFocused'>;

/** The parts of a member the framework reads; a cached `GuildMember` or the raw API member. */
export type MemberLike = GuildMember | { roles: string[] | { cache: { keys(): IterableIterator<string> } }; nick?: string | null };

/** The channel an interaction was used in, as far as a handler needs it. */
export interface ChannelInfo {
  readonly id: string;
  /** Whether it is a thread (including a forum post). */
  readonly isThread: boolean;
  /** The parent channel of a thread; `null` otherwise or when Discord did not send it. */
  readonly parentId: string | null;
  /** Who started the thread; `null` otherwise or when Discord did not send it. */
  readonly ownerId: string | null;
}

/** What every handler receives. Built by the router once tenant, module and access passed. */
export interface BaseCtx {
  /** The member's own backend client. The system client is not reachable from here. */
  readonly api: ActorApi;
  /** The member's capabilities in this guild. */
  readonly caps: MemberCapabilities;
  /** Copy in the member's language: use it for ephemeral replies. */
  readonly t: Translator;
  /** Copy in the server's language: use it for channel, thread, forum and DM messages. */
  readonly tPublic: Translator;
  readonly locale: Locale;
  readonly publicLocale: Locale;
  /** Message kit in the member's language. */
  readonly ui: Kit;
  /** Message kit in the server's language. */
  readonly uiPublic: Kit;
  readonly guildId: string;
  /** Tenant display name, as in the header line. */
  readonly brand: string;
  readonly user: Pick<User, 'id' | 'username'> & { displayName: string };
  readonly member: MemberLike | null;
  /**
   * The Discord server, for modules that create threads, post in configured channels or edit
   * their own cards. `null` when Discord did not send a cached guild.
   */
  readonly guild: Guild | null;
  /**
   * The server's Discord configuration as the bot reads it (channel and role ids, message
   * templates), cached for a minute. It never decides access: what the member may do comes from
   * `caps` and the backend. `forget()` drops the cache after the member changed a setting.
   */
  readonly settings: { read(): Promise<GuildSettingsView>; forget(): void };
  /** Where the interaction was used (e.g. to find the event an event thread belongs to). */
  readonly channel: ChannelInfo | null;
  /** The member's highest role name, when Discord sent the full member. */
  readonly roleName: string | null;
  /** Short id shown in error notices and written with the log line. */
  readonly correlationId: string;
  /** Whether a rule holds for this member (e.g. to show a "Revoke" select only to officers). */
  can(rule: AccessRule<undefined>): Promise<boolean>;
  /** Throws `AccessDeniedError` (answered with the denied notice) unless the rule holds. */
  require(rule: AccessRule<undefined>): Promise<void>;
  /** An extra message after the answer. Private by default. */
  followUp(message: UiMessage, options?: { ephemeral?: boolean }): Promise<void>;
  /**
   * Sends a direct message; `false` when it could not be delivered (closed DMs, unknown user).
   * Build it with `ctx.uiPublic`: a DM is in the server's language.
   */
  dm(discordUserId: string, message: UiMessage): Promise<boolean>;
  /** Opens a modal. Only before the interaction is acknowledged (`ack: 'modal'`). */
  showModal(modal: APIModalInteractionResponseCallbackData): Promise<void>;
}

/** Context of a slash command or context-menu entry. */
export interface CommandCtx extends BaseCtx {
  /** Slash command options; `null` for a context-menu entry. */
  readonly options: CommandOptions | null;
  /** The user a user-menu entry was used on. */
  readonly targetUser: User | null;
  /** That user as a member of this guild, when they are one. */
  readonly targetMember: MemberLike | null;
  /** The message a message-menu entry was used on. */
  readonly targetMessage: Message | null;
}

/** Context of a button, select or modal submission. */
export interface ComponentCtx extends BaseCtx {
  /** Selected values of a select; empty otherwise. */
  readonly values: readonly string[];
  /** Fields of a modal submission; `null` otherwise. */
  readonly fields: ModalSubmitFields | null;
  /** The message the component sits on, when there is one. */
  readonly message: Message | null;
}
