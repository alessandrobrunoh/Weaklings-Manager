import {
  ChannelType,
  Message,
  ThreadAutoArchiveDuration,
  type TextChannel,
  type ThreadChannel,
} from "discord.js";
import type { EventView } from "../api/types.js";
import { EVENT_IDS } from "../modules/events/index.js";
import { asEdit, carriesSignupButton } from "../modules/events/posts.js";
import type { UiMessage } from "../ui/index.js";
import {
  isUnknownDiscordChannel,
  lockAndArchiveThread,
  withReopenedThread,
} from "./discord-thread.js";

export type EventAnnouncementThread = ThreadChannel;

/**
 * Discord thread names are capped at 100 characters, so event titles must be trimmed without
 * slicing through UTF-16 surrogate pairs. Keeping this helper shared prevents the slash command and
 * poller from drifting when both announce the same event type.
 *
 * @example
 * const name = buildEventThreadName('Bomb with ally');
 * // "Event: Bomb with ally"
 */
export function buildEventThreadName(eventTitle: string): string {
  const maxThreadNameCharacters = 100;
  const normalizedTitle = eventTitle.trim() || "Call to Arms";
  const threadName = `Event: ${normalizedTitle}`;

  return Array.from(threadName).slice(0, maxThreadNameCharacters).join("");
}

/**
 * Opens the tactical discussion thread on the announcement message users can already see.
 *
 * Discord can accept the announcement but reject the thread when the bot lacks `Create Public
 * Threads` or `Send Messages in Threads`. Returning `null` lets callers keep the event creation
 * successful while skipping thread-only follow-up messages.
 *
 * @example
 * const thread = await createEventAnnouncementThread(message, event, 'Poller');
 * if (thread) await thread.send('Pick your role below.');
 */
export async function createEventAnnouncementThread(
  message: Message,
  event: EventView,
  sourceLabel: string,
): Promise<EventAnnouncementThread | null> {
  try {
    const thread = await message.startThread({
      name: buildEventThreadName(event.title),
      autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
      reason: `Event #${event.id} ${sourceLabel} discussion`,
    });
    console.log(
      `[${sourceLabel}] Created Discord thread for event #${event.id} on message ${message.id}`,
    );
    return thread;
  } catch (error: unknown) {
    console.warn(
      `[${sourceLabel}] Failed to create Discord thread for event #${event.id} on message ${message.id}:`,
      error,
    );
    return null;
  }
}

/**
 * Creates the private discussion thread used by calendar delivery for organized events.
 *
 * Calendar delivery keeps the events channel down to the single persistent panel:
 * the discussion (and the signup card) live in a `GuildPrivateThread` that only
 * invited members can read, and the calendar panel links to it. The organizer is
 * added at creation so the thread is usable immediately.
 */
export async function createPrivateEventThread(
  channel: TextChannel,
  event: EventView,
  organizerDiscordId: string | null,
  sourceLabel: string,
): Promise<EventAnnouncementThread | null> {
  try {
    const thread = await channel.threads.create({
      name: buildEventThreadName(event.title),
      autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
      type: ChannelType.GuildPrivateThread,
      reason: `Event #${event.id} ${sourceLabel} private discussion`,
    });
    console.log(
      `[${sourceLabel}] Created private thread for event #${event.id} in channel ${channel.id}`,
    );
    if (organizerDiscordId) {
      await addEventThreadMember(thread, organizerDiscordId, event.id, sourceLabel);
    }
    return thread;
  } catch (error: unknown) {
    console.warn(
      `[${sourceLabel}] Failed to create private thread for event #${event.id}:`,
      error,
    );
    return null;
  }
}

/**
 * Adds a member to an event's private discussion thread.
 *
 * Public threads are visible to everyone who can see the parent channel, so the
 * call is skipped for them. Failures are logged, never fatal: the website signup
 * already succeeded and must not be rolled back because Discord membership lagged.
 */
export async function addEventThreadMember(
  thread: ThreadChannel,
  userId: string,
  eventId: number,
  sourceLabel: string,
): Promise<boolean> {
  if (thread.type !== ChannelType.GuildPrivateThread) return false;
  try {
    await thread.members.add(userId);
    console.log(
      `[${sourceLabel}] Added member ${userId} to private thread for event #${eventId}`,
    );
    return true;
  } catch (error: unknown) {
    console.warn(
      `[${sourceLabel}] Could not add member ${userId} to private thread for event #${eventId}:`,
      error,
    );
    return false;
  }
}

/** Archives and locks an event discussion thread without deleting its history. */
export async function closeEventAnnouncementThread(
  thread: ThreadChannel,
  eventId: number,
  sourceLabel: string,
): Promise<boolean> {
  const reason = `Event #${eventId} closed (${sourceLabel})`;
  try {
    await lockAndArchiveThread(thread, reason);
    console.log(`[${sourceLabel}] Closed Discord thread for event #${eventId}`);
    return true;
  } catch (error: unknown) {
    if (isUnknownDiscordChannel(error)) {
      console.warn(
        `[${sourceLabel}] Discord thread for event #${eventId} is already gone`,
      );
      return true;
    }
    console.warn(`[${sourceLabel}] Failed to close Discord thread for event #${eventId}:`, error);
    return false;
  }
}

/**
 * Deletes the parent announcement message (and its discussion thread) when an event is archived.
 *
 * Stopped/cancelled events keep locked history. Archive means the call should disappear from the
 * events channel; if Discord rejects the delete, the thread is closed instead.
 */
export async function deleteEventAnnouncement(
  thread: ThreadChannel,
  eventId: number,
  sourceLabel: string,
): Promise<boolean> {
  const reason = `Event #${eventId} archived (${sourceLabel})`;
  try {
    const starter = await thread.fetchStarterMessage().catch(() => null);
    if (starter) {
      await starter.delete();
    } else {
      await thread.delete(reason);
    }
    console.log(`[${sourceLabel}] Deleted Discord announcement for event #${eventId}`);
    return true;
  } catch (error: unknown) {
    if (isUnknownDiscordChannel(error)) {
      console.warn(
        `[${sourceLabel}] Discord announcement for event #${eventId} is already gone`,
      );
      return true;
    }
    console.warn(
      `[${sourceLabel}] Failed to delete Discord announcement for event #${eventId}; closing instead:`,
      error,
    );
    return closeEventAnnouncementThread(thread, eventId, sourceLabel);
  }
}

/**
 * Posts the signup card (`eventCard` of the events module) inside an event thread.
 *
 * The parent announcement pings and links to the thread and the website. The card keeps the
 * roster of who signed up current and carries Join, Change build, Leave and Manage (Coming, Not
 * coming, Ping and Manage on flash masses).
 */
export async function sendEventSignupMessage(
  thread: EventAnnouncementThread,
  event: Pick<EventView, "id">,
  card: UiMessage,
  sourceLabel: string,
): Promise<string | null> {
  try {
    const message = await thread.send(card);
    console.log(
      `[${sourceLabel}] Published signup message in thread for event #${event.id}`,
    );
    return message.id;
  } catch (error: unknown) {
    console.warn(
      `[${sourceLabel}] Failed to publish signup message in thread for event #${event.id}:`,
      error,
    );
    return null;
  }
}

/**
 * The signup card: a message with the card's own Join button (`ev:join`; reminders and start
 * notices in the thread use `ev:signup`) or its Roster button (final cards, and cards posted while
 * signups were website-only).
 */
function isEventSignupMessage(message: Message, eventId: number): boolean {
  return carriesSignupButton(message.components, eventId, [EVENT_IDS.join(eventId), EVENT_IDS.roster(eventId)]);
}

async function findEventSignupMessage(
  thread: ThreadChannel,
  eventId: number,
  messageId?: string | null,
): Promise<Message | null> {
  if (!thread.messages) return null;
  if (messageId) {
    try {
      const stored = await thread.messages.fetch(messageId);
      if (isEventSignupMessage(stored, eventId)) return stored;
    } catch {
      // Fall through to a scan of recent thread messages.
    }
  }
  const fetched = await thread.messages.fetch({ limit: 50 });
  for (const message of fetched.values()) {
    if (isEventSignupMessage(message, eventId)) return message;
  }
  return null;
}

/**
 * Rewrites the signup card with `card` so website roster and status changes appear on Discord.
 * An older embed card becomes the Components V2 one in place.
 *
 * Returns the message id that was edited, or `null` when the card could not be found.
 */
export async function refreshEventSignupCard(
  thread: ThreadChannel,
  event: Pick<EventView, "id">,
  card: UiMessage,
  sourceLabel: string,
  messageId?: string | null,
): Promise<string | null> {
  try {
    return await withReopenedThread(
      thread,
      `Refresh event #${event.id} signup card (${sourceLabel})`,
      async (active) => {
        const message = await findEventSignupMessage(active, event.id, messageId);
        if (!message) {
          console.warn(
            `[${sourceLabel}] No signup card found in thread for event #${event.id}`,
          );
          return null;
        }
        await message.edit(asEdit(card));
        return message.id;
      },
    );
  } catch (error: unknown) {
    console.warn(
      `[${sourceLabel}] Failed to refresh signup card for event #${event.id}:`,
      error,
    );
    return null;
  }
}
