import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, type Client, type VoiceBasedChannel } from "discord.js";
import type { ApiClient } from "../api/client.js";
import type { EventDetailView } from "../api/types.js";
import {
  massDiscordEvent,
  nextVoiceIdle,
  stopDiscordEvent,
  VOICE_IDLE_MS,
  voiceChannelOccupantCount,
} from "./event-lifecycle.js";
import { initSettingsService } from "./settings.js";

function mockVoiceChannel(
  channelId: string,
  occupantChannelIds: string[],
  membersSize = 0,
): VoiceBasedChannel & { deletedReason: string | null } {
  const channel = {
    id: channelId,
    deletedReason: null as string | null,
    isVoiceBased: () => true,
    members: { size: membersSize },
    guild: {
      voiceStates: {
        cache: {
          filter: (predicate: (state: { channelId: string | null }) => boolean) => ({
            size: occupantChannelIds.map((id) => ({ channelId: id })).filter(predicate).length,
          }),
        },
      },
    },
    delete: async (reason?: string) => {
      channel.deletedReason = reason ?? "";
    },
  };
  return channel as unknown as VoiceBasedChannel & { deletedReason: string | null };
}

function liveEvent(): EventDetailView {
  return {
    id: 41,
    title: "Castle Fight",
    description: null,
    call_to_arms: false,
    discord_role_ids: [],
    regear: false,
    comp_id: 7,
    comp_name: "Main ZvZ",
    created_by: 1,
    created_by_username: "Officer",
    event_date_utc: "2026-09-01T20:00:00Z",
    mass_time_utc: "2026-09-01T19:30:00Z",
    start_time_utc: "2026-09-01T20:00:00Z",
    created_at: "2026-09-01T10:00:00Z",
    updated_at: "2026-09-01T20:00:00Z",
    status: "live",
    started_at: "2026-09-01T20:00:00Z",
    stopped_at: null,
    auto_stop_deadline: null,
    link_status: "in_progress",
    discord_voice_channel_id: "voice-41",
    active_comp_id: 7,
    active_comp_name: "Main ZvZ",
    active_comp_capacity: 20,
    participants: [],
  };
}

test("an empty voice channel starts its idle count and expires after exactly one hour", () => {
  const start = 1_000_000;
  assert.deepEqual(nextVoiceIdle(null, 0, start), { emptySinceMs: start, expired: false });
  assert.deepEqual(nextVoiceIdle(start, 0, start + VOICE_IDLE_MS - 1000), {
    emptySinceMs: start,
    expired: false,
  });
  assert.deepEqual(nextVoiceIdle(start, 0, start + VOICE_IDLE_MS), { emptySinceMs: start, expired: true });
});

test("anyone in the voice channel resets the idle count", () => {
  const start = 1_000_000;
  assert.deepEqual(nextVoiceIdle(start, 2, start + VOICE_IDLE_MS + 5), { emptySinceMs: null, expired: false });
  assert.deepEqual(nextVoiceIdle(null, 0, start + VOICE_IDLE_MS + 10), {
    emptySinceMs: start + VOICE_IDLE_MS + 10,
    expired: false,
  });
});

function voiceProvisioningHarness(audience: "guild" | "community", categories: { guild: string | null; community: string | null }) {
  const scheduled = { ...liveEvent(), status: "scheduled" as const, discord_voice_channel_id: null, audience };
  let bound: string | null = null;
  const created: Array<{ parent: unknown; permissionOverwrites: unknown }> = [];
  const fetchedCategories: string[] = [];
  initSettingsService({
    withGuild: () => ({
      get: async () => ({
        discord_event_voice_category_id: categories.guild,
        discord_community_voice_category_id: categories.community,
      }),
    }),
  } as unknown as ApiClient);
  const api = {
    guildId: "1",
    get: async () => ({ ...scheduled, discord_voice_channel_id: bound }),
    put: async (_path: string, body: { channel_id: string }) => {
      bound = body.channel_id;
      return null;
    },
  } as unknown as ApiClient;
  const category = (id: string) => ({
    id,
    type: ChannelType.GuildCategory,
    permissionOverwrites: { cache: [{ id: `${id}-role`, allow: "1024", deny: "0", type: 0 }] },
  });
  const client = {
    channels: {
      fetch: async (id: string) => {
        fetchedCategories.push(id);
        return category(id);
      },
    },
    guilds: {
      fetch: async () => ({
        channels: {
          create: async (options: { parent: unknown; permissionOverwrites: unknown }) => {
            created.push(options);
            return { id: "voice-new", delete: async () => undefined };
          },
        },
      }),
    },
  } as unknown as Client;
  return { api, client, created, fetchedCategories };
}

test("a Community event's voice channel goes under the Community category with its permissions", async () => {
  const { api, client, created } = voiceProvisioningHarness("community", { guild: "guild-cat", community: "community-cat" });
  const result = await massDiscordEvent(client, api, "", 41);
  assert.equal(result.voiceChannelId, "voice-new");
  assert.equal(created.length, 1);
  assert.equal(created[0]!.parent, "community-cat");
  assert.deepEqual(created[0]!.permissionOverwrites, [{ id: "community-cat-role", allow: "1024", deny: "0", type: 0 }]);
});

test("a Guild event's voice channel goes under the Guild category", async () => {
  const { api, client, created } = voiceProvisioningHarness("guild", { guild: "guild-cat", community: "community-cat" });
  await massDiscordEvent(client, api, "", 41);
  assert.equal(created[0]!.parent, "guild-cat");
});

test("a Community event without a Community category gets no voice channel and no Guild fallback", async () => {
  const { api, client, created, fetchedCategories } = voiceProvisioningHarness("community", { guild: "guild-cat", community: null });
  await assert.rejects(massDiscordEvent(client, api, "", 41), /No Community event voice category/);
  assert.equal(created.length, 0);
  assert.deepEqual(fetchedCategories, []);
});

test("voice occupancy uses guild voice states, not channel.members", () => {
  const occupied = mockVoiceChannel("voice-41", ["voice-41"], 0);
  const empty = mockVoiceChannel("voice-41", [], 4);
  assert.equal(voiceChannelOccupantCount(occupied), 1);
  assert.equal(voiceChannelOccupantCount(empty), 0);
});

test("stopDiscordEvent keeps a channel whose voice states are occupied even if members is empty", async () => {
  const channel = mockVoiceChannel("voice-41", ["voice-41"], 0);
  const event = liveEvent();
  const api = {
    post: async () => event,
    delete: async () => {
      throw new Error("must not clear a still-occupied voice channel");
    },
  } as unknown as ApiClient;
  const client = {
    channels: {
      fetch: async () => channel,
    },
  } as unknown as Client;

  const result = await stopDiscordEvent(client, api, "1", 41);
  assert.equal(result.voiceChannelOccupied, true);
  assert.equal(result.voiceChannelDeleted, false);
  assert.equal(channel.deletedReason, null);
});

test("stopDiscordEvent deletes an empty voice channel after stop", async () => {
  const channel = mockVoiceChannel("voice-41", [], 0);
  const event = liveEvent();
  const stopped = { ...event, status: "stopped" as const };
  const cleared = { ...stopped, discord_voice_channel_id: null };
  const api = {
    post: async () => stopped,
    delete: async () => cleared,
  } as unknown as ApiClient;
  const client = {
    channels: {
      fetch: async () => channel,
    },
  } as unknown as Client;

  const result = await stopDiscordEvent(client, api, "1", 41);
  assert.equal(result.voiceChannelOccupied, false);
  assert.equal(result.voiceChannelDeleted, true);
  assert.match(String(channel.deletedReason), /empty/);
  assert.equal(result.event.discord_voice_channel_id, null);
});
