import { ChannelType, type Client, type ThreadChannel, type VoiceBasedChannel } from "discord.js";
import type { ApiClient } from "../api/client.js";
import type { EventDetailView } from "../api/types.js";
import type { UiMessage } from "../ui/index.js";
import { getSettingsService } from "./settings.js";
import { withUnarchivedThread } from "./discord-thread.js";

/**
 * Where the mass call or the start notice goes, and how it reads (`massCall` / `startedPost` of
 * the events module). Without one, Discord gets the voice channel and no message.
 */
export interface LifecycleNotice {
  thread: ThreadChannel;
  message(event: EventDetailView, voiceChannelId: string): UiMessage;
}

export interface MassedDiscordEvent {
  event: EventDetailView;
  voiceChannelId: string;
  createdVoiceChannel: boolean;
}
export interface StartedDiscordEvent extends MassedDiscordEvent {}
export interface StoppedDiscordEvent {
  event: EventDetailView;
  voiceChannelDeleted: boolean;
  voiceChannelOccupied: boolean;
}

/** Consecutive empty live ticks required before auto-stop. */
export const EMPTY_LIVE_VOICE_STOP_TICKS = 2;

/**
 * Counts occupants from guild voice states, not `channel.members`.
 * Without GuildVoiceStates, `members` is always empty even when people are in the channel.
 */
export function voiceChannelOccupantCount(channel: VoiceBasedChannel): number {
  return channel.guild.voiceStates.cache.filter((state) => state.channelId === channel.id).size;
}

/**
 * Auto-stop only after the live voice was occupied at least once, then empty for two ticks.
 * Mass creates the channel while the event is still scheduled; Start flips it to live. Counting
 * empty ticks at that transition would delete the Mass channel before people finish joining.
 */
export function nextEmptyLiveVoiceCheck(
  previousEmptyTicks: number,
  occupantCount: number,
  seenOccupied: boolean,
): { emptyTicks: number; seenOccupied: boolean; shouldStop: boolean } {
  if (occupantCount > 0) {
    return { emptyTicks: 0, seenOccupied: true, shouldStop: false };
  }
  if (!seenOccupied) {
    return { emptyTicks: 0, seenOccupied: false, shouldStop: false };
  }
  const emptyTicks = previousEmptyTicks + 1;
  return {
    emptyTicks,
    seenOccupied: true,
    shouldStop: emptyTicks >= EMPTY_LIVE_VOICE_STOP_TICKS,
  };
}

// Process-wide, so the key carries the server: the same event number exists in every tenant.
const massLocks = new Map<string, Promise<MassedDiscordEvent>>();
const startLocks = new Map<string, Promise<StartedDiscordEvent>>();

const lockKey = (api: ApiClient, eventId: number): string => `${api.guildId ?? ""}:${eventId}`;

/** Performs the pre-event Mass: notify participants and provision/bind voice, leaving scheduled. */
export function massDiscordEvent(client: Client, api: ApiClient, discordUserId: string, eventId: number, notice?: LifecycleNotice): Promise<MassedDiscordEvent> {
  const key = lockKey(api, eventId);
  const inFlight = massLocks.get(key);
  if (inFlight) return inFlight;
  const run = massDiscordEventLocked(client, api, discordUserId, eventId, notice).finally(() => massLocks.delete(key));
  massLocks.set(key, run);
  return run;
}

async function massDiscordEventLocked(client: Client, api: ApiClient, discordUserId: string, eventId: number, notice?: LifecycleNotice): Promise<MassedDiscordEvent> {
  let event = await api.get<EventDetailView>(`api/events/${eventId}`, discordUserId);
  if (event.status !== "scheduled") throw new Error(`Event #${eventId} cannot be massed because it is ${event.status}.`);
  const hadVoiceChannel = Boolean(event.discord_voice_channel_id);
  const voiceChannelId = event.discord_voice_channel_id ?? await createAndBindVoice(client, api, discordUserId, event);
  event = await api.get<EventDetailView>(`api/events/${eventId}`, discordUserId);
  if (notice) {
    await withUnarchivedThread(notice.thread, `Event #${eventId} mass`, (active) =>
      active.send(notice.message(event, voiceChannelId)),
    );
  }
  return { event, voiceChannelId, createdVoiceChannel: !hadVoiceChannel };
}

/**
 * Starts an event, reusing the Mass voice channel when one exists. An event a member already
 * started (`live`) only gets its voice channel and notice.
 */
export async function startDiscordEvent(client: Client, api: ApiClient, discordUserId: string, eventId: number, notice?: LifecycleNotice): Promise<StartedDiscordEvent> {
  const key = lockKey(api, eventId);
  const inFlight = startLocks.get(key);
  if (inFlight) return inFlight;
  const run = startDiscordEventLocked(client, api, discordUserId, eventId, notice).finally(() => startLocks.delete(key));
  startLocks.set(key, run);
  return run;
}

async function startDiscordEventLocked(client: Client, api: ApiClient, discordUserId: string, eventId: number, notice?: LifecycleNotice): Promise<StartedDiscordEvent> {
  let event = await api.get<EventDetailView>(`api/events/${eventId}`, discordUserId);
  if (event.status === "scheduled") {
    await api.post(`api/events/${eventId}/start`, {}, discordUserId);
    event = await api.get<EventDetailView>(`api/events/${eventId}`, discordUserId);
  } else if (event.status !== "live") {
    throw new Error(`Event #${eventId} cannot be started because it is ${event.status}.`);
  }
  const hadVoiceChannel = Boolean(event.discord_voice_channel_id);
  const voiceChannelId = event.discord_voice_channel_id ?? await createAndBindVoice(client, api, discordUserId, event);
  event = await api.get<EventDetailView>(`api/events/${eventId}`, discordUserId);
  if (notice) {
    await withUnarchivedThread(notice.thread, `Event #${eventId} start`, (active) =>
      active.send(notice.message(event, voiceChannelId)),
    );
  }
  return { event, voiceChannelId, createdVoiceChannel: !hadVoiceChannel };
}

async function createAndBindVoice(client: Client, api: ApiClient, discordUserId: string, event: EventDetailView): Promise<string> {
  // The tenant to provision voice for is whichever guild `api` speaks for.
  const guildId = api.guildId;
  if (!guildId) {
    throw new Error("Cannot provision an event voice channel without a guild-scoped API client.");
  }
  const categoryId = await getSettingsService(guildId).eventVoiceCategoryId();
  if (!categoryId) throw new Error("No event voice category is configured. Ask an admin to configure it first.");
  const category = await client.channels.fetch(categoryId);
  if (!category || category.type !== ChannelType.GuildCategory) throw new Error("The configured event voice category is missing or is not a Discord category.");
  const guild = await client.guilds.fetch(guildId);
  const voiceChannel = await guild.channels.create({ name: buildEventVoiceChannelName(event.id, event.title), type: ChannelType.GuildVoice, parent: category.id, reason: `Event #${event.id} mass voice` });
  try {
    await api.put(`api/events/${event.id}/discord-voice-channel`, { channel_id: voiceChannel.id }, discordUserId);
    return voiceChannel.id;
  } catch (error) {
    await voiceChannel.delete("Event voice channel binding failed").catch(() => undefined);
    throw error;
  }
}

/** Stops an event and deletes its voice channel only when it is empty. */
export async function stopDiscordEvent(client: Client, api: ApiClient, discordUserId: string, eventId: number): Promise<StoppedDiscordEvent> {
  const event = await api.post<EventDetailView>(`api/events/${eventId}/stop`, {}, discordUserId);
  return releaseEventVoice(client, api, discordUserId, event);
}

/**
 * The voice side of a stopped event: deletes its voice channel when empty and clears the binding.
 * An occupied channel stays; the voice sweep removes it once it empties.
 */
export async function releaseEventVoice(client: Client, api: ApiClient, discordUserId: string, event: EventDetailView): Promise<StoppedDiscordEvent> {
  const eventId = event.id;
  const voiceChannelId = event.discord_voice_channel_id;
  if (!voiceChannelId) return { event, voiceChannelDeleted: false, voiceChannelOccupied: false };
  let channel;
  try { channel = await client.channels.fetch(voiceChannelId); } catch { channel = null; }
  if (!channel) {
    const cleared = await api.delete<EventDetailView>(`api/events/${eventId}/discord-voice-channel`, discordUserId);
    return { event: cleared ?? event, voiceChannelDeleted: true, voiceChannelOccupied: false };
  }
  if (!channel.isVoiceBased()) throw new Error("The event's stored Discord channel is not a voice channel.");
  if (voiceChannelOccupantCount(channel) > 0) return { event, voiceChannelDeleted: false, voiceChannelOccupied: true };
  await channel.delete(`Event #${eventId} stopped and voice channel was empty`);
  const cleared = await api.delete<EventDetailView>(`api/events/${eventId}/discord-voice-channel`, discordUserId);
  return { event: cleared ?? event, voiceChannelDeleted: true, voiceChannelOccupied: false };
}

export function buildEventVoiceChannelName(eventId: number, title: string): string {
  return Array.from(`Event ${eventId} — ${title.trim() || "Live event"}`).slice(0, 100).join("");
}
