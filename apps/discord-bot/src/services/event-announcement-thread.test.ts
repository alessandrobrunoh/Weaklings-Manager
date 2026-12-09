import assert from "node:assert/strict";
import test from "node:test";
import { MessageFlags, type ThreadChannel } from "discord.js";
import { EVENT_IDS } from "../modules/events/index.js";
import type { UiMessage } from "../ui/index.js";
import {
  deleteEventAnnouncement,
  refreshEventSignupCard,
  sendEventSignupMessage,
} from "./event-announcement-thread.js";

const CARD: UiMessage = {
  flags: MessageFlags.IsComponentsV2,
  components: [],
  allowedMentions: { parse: [], users: [], roles: [] },
};

/** A thread whose recent messages are `messages`; `edit` records what each message became. */
function threadWith(messages: { id: string; components: unknown }[]) {
  const edits: Array<{ id: string; payload: unknown }> = [];
  const stored = messages.map((message) => ({
    ...message,
    edit: async (payload: unknown) => {
      edits.push({ id: message.id, payload });
      return message;
    },
  }));
  const thread = {
    id: "thread-42",
    isThread: () => true,
    archived: false,
    messages: {
      fetch: async (arg: unknown) => {
        if (typeof arg === "string") {
          const found = stored.find((message) => message.id === arg);
          if (!found) throw new Error("Unknown Message");
          return found;
        }
        return new Map(stored.map((message) => [message.id, message]));
      },
    },
  } as unknown as ThreadChannel;
  return { thread, edits };
}

test("refreshEventSignupCard turns a pre-migration card into the new one in place", async () => {
  const { thread, edits } = threadWith([
    { id: "chatter", components: [] },
    { id: "signup-42", components: [{ components: [{ customId: "event:join:42" }] }] },
  ]);
  const messageId = await refreshEventSignupCard(thread, { id: 42 }, CARD, "Test", "signup-42");
  assert.equal(messageId, "signup-42");
  assert.deepEqual(edits, [{ id: "signup-42", payload: { ...CARD, content: null, embeds: [] } }]);
});

test("refreshEventSignupCard finds a Components V2 card by its framework join button", async () => {
  const joinId = EVENT_IDS.join(42);
  const { thread, edits } = threadWith([
    { id: "other-event", components: [{ data: { components: [{ custom_id: EVENT_IDS.join(7) }] } }] },
    { id: "card", components: [{ components: [{ components: [{ customId: joinId }] }] }] },
  ]);
  const messageId = await refreshEventSignupCard(thread, { id: 42 }, CARD, "Test", "gone");
  assert.equal(messageId, "card");
  assert.equal(edits.length, 1);
});

test("refreshEventSignupCard finds a website-signup card by its Roster button", async () => {
  const { thread, edits } = threadWith([
    { id: "other-event", components: [{ components: [{ components: [{ customId: EVENT_IDS.roster(7) }] }] }] },
    { id: "card", components: [{ components: [{ components: [{ customId: EVENT_IDS.roster(42) }] }] }] },
  ]);
  const messageId = await refreshEventSignupCard(thread, { id: 42 }, CARD, "Test", "gone");
  assert.equal(messageId, "card");
  assert.equal(edits.length, 1);
});

test("refreshEventSignupCard reports a thread without a card", async () => {
  const { thread, edits } = threadWith([{ id: "chatter", components: [] }]);
  assert.equal(await refreshEventSignupCard(thread, { id: 42 }, CARD, "Test"), null);
  assert.equal(edits.length, 0);
});

test("sendEventSignupMessage posts the card it is given", async () => {
  const sent: unknown[] = [];
  const thread = {
    send: async (payload: unknown) => {
      sent.push(payload);
      return { id: "card-1" };
    },
  } as unknown as ThreadChannel;
  assert.equal(await sendEventSignupMessage(thread, { id: 42 }, CARD, "Test"), "card-1");
  assert.deepEqual(sent, [CARD]);
});

test("deleteEventAnnouncement removes the parent starter message", async () => {
  const deleted: string[] = [];
  const starter = {
    id: "starter-42",
    delete: async () => {
      deleted.push("starter-42");
    },
  };
  const thread = {
    id: "thread-42",
    isThread: () => true,
    fetchStarterMessage: async () => starter,
    delete: async () => {
      deleted.push("thread");
    },
  } as unknown as ThreadChannel;

  const result = await deleteEventAnnouncement(thread, 42, "Test");
  assert.equal(result, true);
  assert.deepEqual(deleted, ["starter-42"]);
});

test("deleteEventAnnouncement closes the thread when Discord rejects the delete", async () => {
  const archiveCalls: boolean[] = [];
  const thread = {
    id: "thread-42",
    isThread: () => true,
    archived: false,
    locked: false,
    fetchStarterMessage: async () => ({
      delete: async () => {
        throw new Error("Missing Permissions");
      },
    }),
    setArchived: async (value: boolean) => {
      archiveCalls.push(value);
      thread.archived = value;
      return thread;
    },
    setLocked: async (value: boolean) => {
      thread.locked = value;
      return thread;
    },
  } as unknown as ThreadChannel & { archived: boolean; locked: boolean };

  const result = await deleteEventAnnouncement(thread, 42, "Test");
  assert.equal(result, true);
  assert.equal(thread.locked, true);
  assert.equal(thread.archived, true);
  assert.deepEqual(archiveCalls, [true]);
});
