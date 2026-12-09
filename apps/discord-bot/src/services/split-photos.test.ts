import assert from "node:assert/strict";
import test from "node:test";
import {
  forgetSplitPhotos,
  photoBody,
  recordSplitPhotos,
  type PhotoMessage,
  type SplitPhotoDeps,
} from "./split-photos.js";

const FORUM = "500";

function deps(registered = true) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const value: SplitPhotoDeps = {
    isRegistered: async () => registered,
    splitsForumChannelId: async () => FORUM,
    api: () => ({
      post: async <T>(path: string, body: unknown) => {
        calls.push({ method: "POST", path, body });
        return {} as T;
      },
      delete: async <T>(path: string) => {
        calls.push({ method: "DELETE", path });
        return null as T | null;
      },
    }),
  };
  return { value, calls };
}

function message(overrides: Partial<PhotoMessage> = {}): PhotoMessage {
  return {
    id: "700",
    guildId: "1",
    createdAt: new Date("2026-12-09T10:00:00Z"),
    author: { id: "42", bot: false },
    parentId: FORUM,
    channelId: "900",
    attachments: [
      { id: "a1", url: "https://cdn.discordapp.com/a1.png?ex=1", name: "loot.png", contentType: "image/png", width: 800, height: 600, size: 10 },
      { id: "a2", url: "https://cdn.discordapp.com/a2.pdf", name: "notes.pdf", contentType: "application/pdf", width: null, height: null, size: 5 },
    ],
    ...overrides,
  };
}

test("photoBody keeps only the images and names the thread", () => {
  const body = photoBody(message());
  assert.ok(body);
  assert.equal(body.thread_id, "900");
  assert.equal(body.posted_at, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(body.attachments.map((a) => a.id), ["a1"]);
  assert.equal(photoBody(message({ attachments: [] })), null);
});

test("records images posted in a split Forum post", async () => {
  const { value, calls } = deps();
  assert.equal(await recordSplitPhotos(value, message()), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "api/splits/discord-photos");
});

test("ignores bots, other channels, unregistered guilds and messages without images", async () => {
  for (const [registered, msg] of [
    [true, message({ author: { id: "1", bot: true } })],
    [true, message({ parentId: "999" })],
    [true, message({ parentId: null })],
    [false, message()],
    [true, message({ attachments: [] })],
  ] as const) {
    const { value, calls } = deps(registered);
    assert.equal(await recordSplitPhotos(value, msg), false);
    assert.equal(calls.length, 0);
  }
});

test("forgets the photos of a message deleted from a split Forum post", async () => {
  const { value, calls } = deps();
  assert.equal(await forgetSplitPhotos(value, { id: "700", guildId: "1", parentId: FORUM }), true);
  assert.deepEqual(calls, [{ method: "DELETE", path: "api/splits/discord-photos/messages/700" }]);

  const other = deps();
  assert.equal(await forgetSplitPhotos(other.value, { id: "700", guildId: "1", parentId: "999" }), false);
  assert.equal(other.calls.length, 0);
});
