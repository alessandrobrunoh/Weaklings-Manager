import type { EventsRuntime } from "../modules/events/runtime.js";
import { getPoller } from "./poller.js";

/**
 * The events module's port onto the rest of the bot: every Discord side effect goes through the
 * guild's poller, which owns the event threads, cards, voice channels and calendars. Without a
 * poller (a guild still seeding, or tests) the calls are no-ops and the module tells the member
 * so where it matters.
 */
export const eventsRuntimeAdapter: EventsRuntime = {
  async refresh(guildId) {
    await getPoller(guildId)?.pollNow();
  },

  async addToThread(guildId, eventId, discordUserId) {
    await getPoller(guildId)?.addMemberToEventThread(eventId, discordUserId);
  },

  eventForThread(guildId, threadId) {
    return getPoller(guildId)?.findEventIdForThread(threadId) ?? null;
  },

  threadFor(guildId, eventId) {
    return getPoller(guildId)?.eventThreadIdFor(eventId) ?? null;
  },

  async postInThread(guildId, eventId, message, fallbackThreadId) {
    return (await getPoller(guildId)?.postInEventThread(eventId, message, fallbackThreadId ?? null)) ?? false;
  },

  async started(guildId, eventId) {
    await getPoller(guildId)?.announceStarted(eventId);
  },

  async stopped(guildId, eventId) {
    await getPoller(guildId)?.releaseStoppedEvent(eventId);
  },

  async refreshCalendars(guildId, discordUserId) {
    const poller = getPoller(guildId);
    if (!poller) return null;
    return poller.refreshEventCalendars(discordUserId);
  },
};
