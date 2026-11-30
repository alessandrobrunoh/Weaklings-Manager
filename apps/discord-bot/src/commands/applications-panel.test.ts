import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatInputCommandInteraction } from "discord.js";
import { ApiError, type ApiClient } from "../api/client.js";
import type { GuildSettingsView } from "../api/types.js";
import { execute } from "./applications-panel.js";

const USER_ID = "900000000000000001";
const CHANNEL_ID = "300000000000000001";

function fakeInteraction() {
  const sent: unknown[] = [];
  const replies: unknown[] = [];
  const channel = {
    isTextBased: () => true,
    isDMBased: () => false,
    async send(payload: unknown) {
      sent.push(payload);
      return { id: "500000000000000001" };
    },
  };
  const interaction = {
    user: { id: USER_ID },
    client: { channels: { fetch: async () => channel } },
    async deferReply() {},
    async editReply(payload: unknown) {
      replies.push(payload);
    },
  };
  return { interaction: interaction as unknown as ChatInputCommandInteraction, sent, replies };
}

function fakeApi(settings: () => GuildSettingsView) {
  const calls: string[] = [];
  const api = {
    guildId: "100000000000000001",
    async get(path: string, discordId?: string) {
      calls.push(`GET ${path} as ${discordId ?? "system"}`);
      return settings();
    },
    async put(path: string) {
      calls.push(`PUT ${path}`);
      return null;
    },
  };
  return { api: api as unknown as ApiClient, calls };
}

describe("/applications-panel", () => {
  it("posts nothing when the member lacks admin.settings.manage", async () => {
    const { interaction, sent } = fakeInteraction();
    const { api, calls } = fakeApi(() => {
      throw new ApiError(403, "Missing permission: admin.settings.manage");
    });

    await assert.rejects(execute(interaction, api), /admin\.settings\.manage/);
    assert.equal(sent.length, 0);
    assert.deepEqual(calls, [`GET api/admin/settings as ${USER_ID}`]);
  });

  it("reads the settings as the member, then posts and records the panel", async () => {
    const { interaction, sent } = fakeInteraction();
    const { api, calls } = fakeApi(
      () => ({ discord_applications_channel_id: CHANNEL_ID, discord_applications_open: true }) as GuildSettingsView,
    );

    await execute(interaction, api);

    assert.equal(sent.length, 1);
    assert.deepEqual(calls, [`GET api/admin/settings as ${USER_ID}`, "PUT api/admin/settings"]);
  });
});
