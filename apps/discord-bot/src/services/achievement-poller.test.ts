import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Client } from "discord.js";
import type { ApiClient } from "../api/client.js";
import { Poller } from "./poller.js";
import type { SettingsService } from "./settings.js";

const PENDING = "api/progression/achievements/announcements/pending";
const ack = (id: number) => `api/progression/achievements/announcements/${id}/ack`;

function unlock(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    user_id: 40 + id,
    discord_id: String(222222222222222200n + BigInt(id)),
    username: `member${id}`,
    name: "Podium",
    description: "Finished a season in the top 3 of the XP leaderboard.",
    icon: "medal",
    tier: 2,
    scope: "seasonal",
    rarity_percent: 4.2,
    xp_awarded: 0,
    ...extra,
  };
}

interface Harness {
  sent: unknown[];
  acks: string[];
  fetched: string[];
  /** The backend's queue: acked items leave it. */
  queue: Array<ReturnType<typeof unlock>>;
  channelId: string | null;
  failSend: number;
  failAck: number;
  tick(): Promise<void>;
}

function harness(directory: string, items: Array<ReturnType<typeof unlock>>, channelId: string | null = "300"): Harness {
  const h: Harness = {
    sent: [],
    acks: [],
    fetched: [],
    queue: [...items],
    channelId,
    failSend: 0,
    failAck: 0,
    tick: async () => {},
  };
  const api = {
    guildId: "100000000000000001",
    get: async (path: string) => {
      assert.equal(path, PENDING);
      // The backend answers an empty list when no channel is set.
      return { channel_id: h.channelId, items: h.channelId ? h.queue : [] };
    },
    post: async (path: string, body: unknown) => {
      assert.deepEqual(body, {});
      if (h.failAck > 0) {
        h.failAck--;
        throw new Error("backend unavailable");
      }
      h.acks.push(path);
      const before = h.queue.length;
      h.queue = h.queue.filter((item) => ack(item.id) !== path);
      return h.queue.length < before;
    },
  } as unknown as ApiClient;
  const channel = {
    isTextBased: () => true,
    send: async (message: unknown) => {
      if (h.failSend > 0) {
        h.failSend--;
        throw new Error("Discord unavailable");
      }
      h.sent.push(message);
      return { id: `m${h.sent.length}` };
    },
  };
  const client = {
    channels: {
      fetch: async (id: string) => {
        h.fetched.push(id);
        return channel;
      },
    },
  } as unknown as Client;
  const poller = new Poller(client, api, {} as SettingsService, 60_000, directory);
  h.tick = () => (poller as unknown as { checkAchievementAnnouncements(): Promise<void> }).checkAchievementAnnouncements();
  return h;
}

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "achievement-poller-"));
  try {
    await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("each pending unlock is posted once in the configured channel, then acked", async () => {
  await withDirectory(async (directory) => {
    const h = harness(directory, [unlock(7), unlock(8, { discord_id: null, username: "Foxy", tier: null, icon: "🦊" })]);
    await h.tick();
    assert.deepEqual(h.fetched, ["300"]);
    assert.equal(h.sent.length, 2);
    assert.deepEqual(h.acks, [ack(7), ack(8)]);

    const first = JSON.stringify(h.sent[0]);
    assert.match(first, /🏅 Podium/);
    assert.match(first, /<@222222222222222207> earned this achievement\./);
    assert.match(first, /Finished a season in the top 3/);
    assert.match(first, /Tier 2 · held by 4\.2% of members/);
    // Only the member who earned it is pinged.
    assert.deepEqual((h.sent[0] as { allowedMentions: { users: string[] } }).allowedMentions.users, ["222222222222222207"]);

    const second = JSON.stringify(h.sent[1]);
    assert.match(second, /🦊 Podium/);
    assert.match(second, /\*\*Foxy\*\* earned this achievement\./);
    assert.doesNotMatch(second, /Tier/);
    assert.deepEqual((h.sent[1] as { allowedMentions: { users: string[] } }).allowedMentions.users, []);

    await h.tick();
    assert.equal(h.sent.length, 2, "an acked unlock is not posted again");
  });
});

test("without a channel or with an empty queue nothing is fetched, posted or acked", async () => {
  await withDirectory(async (directory) => {
    const noChannel = harness(directory, [unlock(7)], null);
    await noChannel.tick();
    assert.deepEqual([noChannel.fetched, noChannel.sent, noChannel.acks], [[], [], []]);

    const empty = harness(directory, []);
    await empty.tick();
    assert.deepEqual([empty.fetched, empty.sent, empty.acks], [[], [], []]);
  });
});

test("a failed post is not acked and is retried on the next tick, in order", async () => {
  await withDirectory(async (directory) => {
    const h = harness(directory, [unlock(7), unlock(8)]);
    h.failSend = 1;
    await h.tick();
    assert.equal(h.sent.length, 0);
    assert.deepEqual(h.acks, [], "nothing is acked behind a failed post");

    await h.tick();
    assert.equal(h.sent.length, 2);
    assert.deepEqual(h.acks, [ack(7), ack(8)]);
  });
});

test("a failed ack is retried without posting the unlock twice, across restarts", async () => {
  await withDirectory(async (directory) => {
    const first = harness(directory, [unlock(7)]);
    first.failAck = 1;
    await first.tick();
    assert.equal(first.sent.length, 1);
    assert.deepEqual(first.acks, []);

    // A new poller on the same checkpoint directory: the posted id survived the restart.
    const second = harness(directory, first.queue);
    await second.tick();
    assert.equal(second.sent.length, 0, "the unlock is not posted again");
    assert.deepEqual(second.acks, [ack(7)]);
  });
});
