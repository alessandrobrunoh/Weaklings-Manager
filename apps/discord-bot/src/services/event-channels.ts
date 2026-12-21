import type { EventView } from '../api/types.js';

/**
 * The one place an event's announcement channel is decided.
 *
 * Routing keys on `audience` only: Guild events (organized and flash) go to the
 * guild events channel, Community events (they ping the Community role) to the
 * Community channel. Every destination question goes through this pure
 * function (announce loop and calendars both call it; they must never disagree).
 *
 * `event_kind` and `call_to_arms` never pick a route. A Community event has no
 * fallback: an unconfigured Community channel blocks the announcement loudly
 * instead of leaking it into the guild channel.
 */
export interface EventChannelRoutes {
  events: string | null;
  community: string | null;
}

/** The event's audience; a backend that predates it reports none, which is Guild. */
export function isCommunityEvent(event: Pick<EventView, 'audience'>): boolean {
  return event.audience === 'community';
}

export function destinationChannel(
  event: Pick<EventView, 'audience'>,
  routes: EventChannelRoutes,
): string | null {
  return isCommunityEvent(event) ? routes.community : routes.events;
}

/** Channel label for logs and admin-facing "not configured" warnings. */
export function destinationChannelLabel(
  event: Pick<EventView, 'audience' | 'event_kind' | 'call_to_arms'>,
): string {
  const audience = isCommunityEvent(event) ? 'Community' : 'Guild';
  if (event.event_kind === 'flash') return `${audience} flash mass`;
  return event.call_to_arms ? `${audience} Call to Arms (priority)` : `${audience} event`;
}

/**
 * Channels that may host a persistent calendar. Only the guild channel: Community
 * events are always announced as messages, never on a calendar.
 */
export function calendarChannelIds(routes: EventChannelRoutes): string[] {
  return routes.events ? [routes.events] : [];
}
