import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, MessageFlags, type Client, type ThreadChannel } from "discord.js";
import type { ApiClient } from "../api/client.js";
import type {
  SplitDiscordSync,
  UpdateSplitDiscordSyncState,
} from "../api/types.js";
import { translator } from "../copy/index.js";
import { createKit } from "../ui/index.js";
import { SplitForumAdapter } from "./split-forum.js";

const detail = {
  id: 42,
  created_by_username: "leader",
  status: "pending" as const,
  estimated_market_value: 100,
  fee: 0,
  repair_value: 0,
  bags_value: 0,
  net_value: 100,
  note: null,
  event_id: null,
  event_title: null,
  island_id: 1,
  island_name: "Island",
  island_city: "City",
  island_tab_id: 1,
  island_tab_name: "Tab",
  participant_count: 0,
  created_at: "2026-01-01T00:00:00Z",
  finalized_at: null,
  archived_at: null,
  participants: [],
};

function syncItem(): SplitDiscordSync {
  return {
    split_id: detail.id,
    detail,
    audit: [{
      id: 7,
      action: "TRANSACTION_CREATED",
      entity_type: "transaction",
      entity_id: 9,
      split_id: detail.id,
      user_id: 1,
      details: { amount: 100 },
      created_at: "2026-01-01T00:00:01Z",
    }],
    transactions: [{
      id: 9,
      to_user_id: 1,
      to_username: "player",
      to_label: "player",
      to_guild_bank: false,
      amount: 100,
      status: "pending",
      type: "credit",
      split_id: detail.id,
      from_user_id: null,
      from_label: "Guild Bank",
      created_at: "2026-01-01T00:00:01Z",
      requested_at: null,
      withdrawn_at: null,
    }],
    next_audit_cursor: 7,
    next_transaction_cursor: 9,
    thread_id: "123456789012345678",
    summary_message_id: "223456789012345678",
  };
}

test("split sync updates only the summary and acknowledges both incremental cursors", async () => {
  const sent: unknown[] = [];
  const edits: unknown[] = [];
  const states: UpdateSplitDiscordSyncState[] = [];
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    name: "Split #42 — No event",
    isThread: () => true,
    messages: {
      fetch: async () => ({
        edit: async (payload: unknown) => edits.push(payload),
      }),
    },
    setName: async () => undefined,
    send: async (payload: unknown) => sent.push(payload),
  } as unknown as ThreadChannel;
  const client = {
    channels: { fetch: async () => thread },
  } as unknown as Client;
  const api = {
    put: async (_path: string, state: UpdateSplitDiscordSyncState) => {
      states.push(state);
      return undefined;
    },
  } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel").sync(syncItem());

  assert.equal(result, true);
  assert.equal(edits.length, 1);
  assert.deepEqual(sent, []);
  assert.deepEqual(states, [{
    thread_id: "123456789012345678",
    summary_message_id: "223456789012345678",
    last_audit_id: 7,
    last_transaction_id: 9,
  }]);
});

test("split sync unarchives an auto-archived Forum post before updating and closing it", async () => {
  const edits: unknown[] = [];
  const archiveCalls: boolean[] = [];
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    name: "Split #42 — No event",
    archived: true,
    locked: false,
    isThread: () => true,
    messages: {
      fetch: async () => ({
        edit: async (payload: unknown) => edits.push(payload),
      }),
    },
    setName: async () => undefined,
    setArchived: async (value: boolean) => {
      archiveCalls.push(value);
      thread.archived = value;
      return thread;
    },
    setLocked: async (value: boolean) => {
      if (thread.archived) {
        throw Object.assign(new Error("Thread is archived"), { code: 50083 });
      }
      thread.locked = value;
      return thread;
    },
  };
  const client = {
    channels: { fetch: async () => thread },
  } as unknown as Client;
  const states: UpdateSplitDiscordSyncState[] = [];
  const api = {
    put: async (_path: string, state: UpdateSplitDiscordSyncState) => {
      states.push(state);
      return undefined;
    },
  } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel").sync({
    ...syncItem(),
    detail: { ...detail, status: "completed" },
  });

  assert.equal(result, true);
  assert.equal(edits.length, 1);
  assert.deepEqual(archiveCalls, [false, true]);
  assert.equal(thread.locked, true);
  assert.equal(thread.archived, true);
  assert.equal(states.length, 1);
});

test("split sync deletes a pending Forum post when the split is archived", async () => {
  const deletes: string[] = [];
  const edits: unknown[] = [];
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    name: "Split #42 — No event",
    archived: false,
    isThread: () => true,
    messages: {
      fetch: async () => ({
        edit: async (payload: unknown) => edits.push(payload),
      }),
    },
    delete: async (reason?: string) => {
      deletes.push(reason ?? "");
    },
  };
  const client = {
    channels: { fetch: async () => thread },
  } as unknown as Client;
  const states: UpdateSplitDiscordSyncState[] = [];
  const api = {
    put: async (_path: string, state: UpdateSplitDiscordSyncState) => {
      states.push(state);
      return undefined;
    },
  } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel").sync({
    ...syncItem(),
    detail: { ...detail, archived_at: "2026-09-05T12:00:00Z" },
  });

  assert.equal(result, true);
  assert.deepEqual(deletes, ["Split #42 archived"]);
  assert.deepEqual(edits, []);
  assert.equal(states.length, 1);
});

test("split sync does not create a Forum post for an archived pending split", async () => {
  const creates: unknown[] = [];
  const client = {
    channels: {
      fetch: async () => {
        creates.push("fetch");
        return { type: 15, threads: { create: async (payload: unknown) => creates.push(payload) } };
      },
    },
  } as unknown as Client;
  const states: UpdateSplitDiscordSyncState[] = [];
  const api = {
    put: async (_path: string, state: UpdateSplitDiscordSyncState) => {
      states.push(state);
      return undefined;
    },
  } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel").sync({
    ...syncItem(),
    thread_id: null,
    summary_message_id: null,
    detail: { ...detail, archived_at: "2026-09-05T12:00:00Z" },
  });

  assert.equal(result, true);
  assert.deepEqual(creates, []);
  assert.equal(states.length, 1);
});

test("archived event-linked completed split deletes its Forum post", async () => {
  const deletes: string[] = [];
  const states: UpdateSplitDiscordSyncState[] = [];
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    isThread: () => true,
    delete: async (reason: string) => { deletes.push(reason); },
  };
  const client = { channels: { fetch: async () => thread } } as unknown as Client;
  const api = {
    put: async (_path: string, state: UpdateSplitDiscordSyncState) => { states.push(state); },
  } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel").sync({
    ...syncItem(),
    detail: { ...detail, event_id: 7, status: "completed", archived_at: "2026-09-05T12:00:00Z" },
  });
  assert.equal(result, true);
  assert.deepEqual(deletes, ["Split #42 archived"]);
  assert.equal(states.length, 1);
});

test("event-linked split deletion failure is retried without acknowledging the cursor", async () => {
  let acknowledgements = 0;
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    isThread: () => true,
    delete: async () => { throw new Error("Missing Permissions"); },
  };
  const client = { channels: { fetch: async () => thread } } as unknown as Client;
  const api = { put: async () => { acknowledgements++; } } as unknown as ApiClient;
  const result = await new SplitForumAdapter(client, api, "forum-channel").sync({
    ...syncItem(),
    detail: { ...detail, event_id: 7, status: "completed", archived_at: "2026-09-05T12:00:00Z" },
  });
  assert.equal(result, false);
  assert.equal(acknowledgements, 0);
});

test("a transient Forum fetch failure does not acknowledge an archived split", async () => {
  let acknowledgements = 0;
  const client = {
    channels: { fetch: async () => { throw new Error("network unavailable"); } },
  } as unknown as Client;
  const api = { put: async () => { acknowledgements++; } } as unknown as ApiClient;
  const result = await new SplitForumAdapter(client, api, "forum-channel").sync({
    ...syncItem(),
    detail: { ...detail, event_id: 7, archived_at: "2026-09-05T12:00:00Z" },
  });
  assert.equal(result, false);
  assert.equal(acknowledgements, 0);
});

test("split sync closes an archived Forum post when Discord rejects the delete", async () => {
  const archiveCalls: boolean[] = [];
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    name: "Split #42 — No event",
    archived: false,
    locked: false,
    isThread: () => true,
    delete: async () => {
      throw new Error("Missing Permissions");
    },
    setArchived: async (value: boolean) => {
      archiveCalls.push(value);
      thread.archived = value;
      return thread;
    },
    setLocked: async (value: boolean) => {
      thread.locked = value;
      return thread;
    },
  };
  const client = {
    channels: { fetch: async () => thread },
  } as unknown as Client;
  const api = {
    put: async () => undefined,
  } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel").sync({
    ...syncItem(),
    detail: { ...detail, archived_at: "2026-09-05T12:00:00Z" },
  });

  assert.equal(result, true);
  assert.equal(thread.locked, true);
  assert.equal(thread.archived, true);
  assert.deepEqual(archiveCalls, [true]);
});

const italianKit = createKit({ brand: "Iron Wolves", t: translator("it"), frontendUrl: "https://guild.example" });

const roster = {
  ...detail,
  event_id: 7,
  event_title: "ZvZ Mercoledì",
  estimated_market_value: "48300000.00",
  market_tax: "6",
  fee: "15",
  net_value: "35420000.00",
  created_at: "2026-12-03T20:00:00Z",
  participants: [
    { user_id: 1, username: "kaelthar", discord_id: "222222222222222222", weight: 1, share_amount: "1540000.00" },
    { user_id: 2, username: "nyx", discord_id: null, weight: 1, share_amount: "1540000.00" },
  ],
};

test("an old embed post is converted in place to the kit post, in the server's language", async () => {
  const edits: Array<Record<string, unknown>> = [];
  const names: string[] = [];
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    name: "Split #42 — ZvZ Mercoledì",
    isThread: () => true,
    messages: {
      fetch: async () => ({
        content: "<@222222222222222222>",
        edit: async (payload: Record<string, unknown>) => edits.push(payload),
      }),
    },
    setName: async (name: string) => names.push(name),
  } as unknown as ThreadChannel;
  const client = { channels: { fetch: async () => thread } } as unknown as Client;
  const api = { put: async () => undefined } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel", italianKit).sync({ ...syncItem(), detail: roster });

  assert.equal(result, true);
  assert.equal(edits.length, 1, "the same message is edited, no new post");
  const [payload] = edits;
  assert.deepEqual(payload.embeds, [], "the old embed is removed");
  assert.equal(payload.content, "", "the old mention line is removed");
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  const text = JSON.stringify(payload);
  assert.match(text, /⚔ Iron Wolves · Split #42 · ⏳ In attesa/);
  assert.match(text, /### 💰 A testa \*\*1\.540\.000\*\*/);
  assert.match(text, /💰 Totale \*\*48\.300\.000\*\* · 👥 \*\*2\*\*/);
  assert.match(text, /-# Tassa gilda 15% · mercato 6%/);
  assert.match(text, /<@222222222222222222> \*\*nyx\*\*/);
  assert.match(text, /v1:split:participants:42/, "the Shares button opens the participants privately");
  assert.deepEqual(names, ["Split #42 · ZvZ Mercoledì · 3 dic"]);
});

test("a new split gets a kit Forum post that pings who took part", async () => {
  const creates: Array<Record<string, unknown>> = [];
  const forum = {
    id: "forum-channel",
    type: ChannelType.GuildForum,
    flags: { has: () => false },
    availableTags: [],
    permissionsFor: () => ({ has: () => true }),
    threads: {
      create: async (options: Record<string, unknown>) => {
        creates.push(options);
        return {
          id: "323456789012345678",
          name: options.name,
          appliedTags: [],
          fetchStarterMessage: async () => ({ id: "323456789012345678" }),
          messages: { fetch: async () => ({ content: "", edit: async () => undefined }) },
          setName: async () => undefined,
        };
      },
    },
  };
  const client = { user: {}, channels: { fetch: async () => forum } } as unknown as Client;
  const api = { put: async () => undefined } as unknown as ApiClient;

  const result = await new SplitForumAdapter(client, api, "forum-channel", italianKit).sync({
    ...syncItem(),
    thread_id: null,
    summary_message_id: null,
    detail: roster,
  });

  assert.equal(result, true);
  assert.equal(creates.length, 1);
  assert.equal(creates[0].name, "Split #42 · ZvZ Mercoledì · 3 dic");
  const message = creates[0].message as { flags: number; allowedMentions: { users: string[] } };
  assert.equal(message.flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(message.allowedMentions.users, ["222222222222222222"]);
});

test("the Forum post lists buffed participants with their buffs and the silver they change", async () => {
  const edits: Array<Record<string, unknown>> = [];
  const thread = {
    id: "123456789012345678",
    parentId: "forum-channel",
    name: "Split #42 · ZvZ Mercoledì · 3 dic",
    isThread: () => true,
    messages: { fetch: async () => ({ content: "", edit: async (payload: Record<string, unknown>) => edits.push(payload) }) },
    setName: async () => undefined,
  } as unknown as ThreadChannel;
  const client = { channels: { fetch: async () => thread } } as unknown as Client;
  const api = { put: async () => undefined } as unknown as ApiClient;
  const buffed = {
    ...roster,
    participants: [
      {
        ...roster.participants[0],
        effective_weight: "1.03",
        share_amount: "1563251.23",
        buff_delta: "23251.23",
        buffs: [{ name: "Caller's Cut", icon: null, percent: "3", source: "rule" }],
      },
      { ...roster.participants[1], effective_weight: "1", share_amount: "1516748.77", buff_delta: "-23251.23", buffs: [] },
    ],
  };

  await new SplitForumAdapter(client, api, "forum-channel", italianKit).sync({ ...syncItem(), detail: buffed });

  const text = JSON.stringify(edits[0]);
  assert.match(text, /\*\*✨ Buff\*\*\\n<@222222222222222222> · Caller's Cut \+3% · \*\*\+23\.251\*\*/);
  assert.doesNotMatch(text, /\*\*nyx\*\* ·/, "a participant without buffs is not listed under Buff");
  assert.doesNotMatch(text, /A testa/, "buffed shares differ, so there is no single share");
  assert.match(text, /### 💰 Da dividere/);
});
