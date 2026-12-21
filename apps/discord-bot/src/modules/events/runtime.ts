import type { GuildSettingsView } from '../../api/types.js';
import type { BaseCtx } from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { DEFAULT_TIMEZONE, validTimeZone } from './time.js';

/** Server settings the event commands need, read by the bot (members cannot read admin settings). */
export interface EventSettings {
  /** IANA zone typed times are read in. */
  timezone: string;
  /** Where Guild events and Guild flash masses are announced; `null` when not configured. */
  guildChannelId: string | null;
  /** The role a Guild flash mass pings; `null` when not configured. */
  eventRoleId: string | null;
  /** Where Community events are announced; `null` when not configured. */
  communityChannelId: string | null;
  /** The role a Community flash mass pings (it is what makes it Community); `null` when unset. */
  communityRoleId: string | null;
}

/**
 * The event settings in a server's Discord configuration. A Community channel equal to the guild
 * events channel counts as unset, as the poller routes it (`SettingsService.eventChannelRoutes`).
 */
export function eventSettingsOf(view: GuildSettingsView): EventSettings {
  const zone = view.discord_event_timezone ?? DEFAULT_TIMEZONE;
  const guild = view.discord_events_channel_id ?? null;
  const community = view.discord_community_events_channel_id ?? null;
  return {
    timezone: validTimeZone(zone) ? zone : DEFAULT_TIMEZONE,
    guildChannelId: guild,
    eventRoleId: view.discord_event_role_id ?? null,
    communityChannelId: community && community !== guild ? community : null,
    communityRoleId: view.discord_community_role_id ?? null,
  };
}

/** Reads them through `ctx.settings`. */
export async function eventSettings(ctx: Pick<BaseCtx, 'settings'>): Promise<EventSettings> {
  return eventSettingsOf(await ctx.settings.read());
}

export interface CalendarRefresh {
  eventCount: number;
  configuredChannels: number;
  updatedChannels: readonly string[];
  failedChannels: readonly { channelId: string; reason: string }[];
}

/**
 * What the events module asks of the rest of the bot: the Discord side the poller owns (threads,
 * cards, voice channels, calendars). Every backend write a member makes goes through `ctx.api` in
 * the module and settings come from `ctx.settings`; this port only touches Discord.
 *
 * Wired in `src/index.ts` (`services/events-runtime.ts`); tests install a fake.
 */
export interface EventsRuntime {
  /** Re-renders cards, announcements and calendars now instead of at the next poll. */
  refresh(guildId: string): Promise<void>;
  /** Invites a new participant to a private event thread (no-op for public threads). */
  addToThread(guildId: string, eventId: number, discordUserId: string): Promise<void>;
  /** The event a thread or forum post belongs to. */
  eventForThread(guildId: string, threadId: string): number | null;
  /** The thread or forum post of an event, for links to it; `null` when the bot opened none. */
  threadFor(guildId: string, eventId: number): string | null;
  /**
   * Posts in the event's thread, or in `fallbackThreadId` when the bot has no record of one.
   * `false` when there is nowhere to post.
   */
  postInThread(guildId: string, eventId: number, message: UiMessage, fallbackThreadId?: string | null): Promise<boolean>;
  /** After a member started the event: voice channel and start notice. */
  started(guildId: string, eventId: number): Promise<void>;
  /** After a member stopped the event: voice cleanup, final card, closed thread. */
  stopped(guildId: string, eventId: number): Promise<void>;
  /** Rewrites the calendars with the member's own permissions; `null` when the publisher is not running. */
  refreshCalendars(guildId: string, discordUserId: string): Promise<CalendarRefresh | null>;
}

const offline: EventsRuntime = {
  refresh: async () => undefined,
  addToThread: async () => undefined,
  eventForThread: () => null,
  threadFor: () => null,
  postInThread: async () => false,
  started: async () => undefined,
  stopped: async () => undefined,
  refreshCalendars: async () => null,
};

let current: EventsRuntime = offline;

export function setEventsRuntime(runtime: EventsRuntime | null): void {
  current = runtime ?? offline;
}

export function eventsRuntime(): EventsRuntime {
  return current;
}
