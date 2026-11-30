import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MessageFlags, type ButtonInteraction } from "discord.js";
import type { ApiClient } from "../api/client.js";
import type { EventDetailView, EventParticipant } from "../api/types.js";
import { handleButton } from "./button.js";

const USER_ID = "900000000000000001";

function participant(): EventParticipant {
  return {
    user_id: 7,
    username: "Nyx",
    discord_id: USER_ID,
    primary_build_id: null,
    primary_build_name: "Fill",
    secondary_build_id: null,
    secondary_build_name: null,
  };
}

function detail(kind: "organized" | "flash", participants: EventParticipant[]): EventDetailView {
  return {
    id: 42,
    title: "ZvZ",
    description: null,
    call_to_arms: false,
    event_kind: kind,
    discord_role_ids: [],
    regear: false,
    comp_id: null,
    comp_name: null,
    created_by: 1,
    created_by_username: "Officer",
    event_date_utc: "2027-01-01T20:00:00Z",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    status: "scheduled",
    started_at: null,
    stopped_at: null,
    auto_stop_deadline: null,
    link_status: "pending",
    discord_voice_channel_id: null,
    active_comp_id: null,
    active_comp_name: null,
    active_comp_capacity: null,
    comp_builds: [],
    participants,
  } as EventDetailView;
}

/** Records what the handler sent; `edit` stands in for the channel endpoint. */
function fakeButton(customId: string, source: { ephemeral: boolean; editFails?: boolean }) {
  const replies: Array<{ title?: string }> = [];
  const edits: unknown[] = [];
  const interaction = {
    customId,
    user: { id: USER_ID, username: "nyx" },
    locale: "en-US",
    guildId: "100000000000000001",
    guild: { id: "100000000000000001", preferredLocale: "en-US" },
    replied: false,
    deferred: false,
    message: {
      id: "500000000000000001",
      flags: { has: (flag: number) => source.ephemeral && flag === MessageFlags.Ephemeral },
      async edit(payload: unknown) {
        edits.push(payload);
        // Discord answers 10008 Unknown Message for an ephemeral message edited through the channel.
        if (source.editFails) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
      },
    },
    async deferReply() {
      interaction.deferred = true;
    },
    async editReply(payload: { embeds?: Array<{ toJSON(): { title?: string } }> }) {
      replies.push({ title: payload.embeds?.[0]?.toJSON().title });
    },
    async followUp(payload: { embeds?: Array<{ toJSON(): { title?: string } }> }) {
      replies.push({ title: payload.embeds?.[0]?.toJSON().title });
    },
    async reply(payload: { embeds?: Array<{ toJSON(): { title?: string } }> }) {
      replies.push({ title: payload.embeds?.[0]?.toJSON().title });
    },
  };
  return { interaction: interaction as unknown as ButtonInteraction, replies, edits };
}

function fakeApi(options: { before: EventDetailView; after: EventDetailView }) {
  const writes: string[] = [];
  let reads = 0;
  const api = {
    guildId: "100000000000000001",
    async get() {
      reads += 1;
      return reads === 1 ? options.before : options.after;
    },
    async delete(path: string) {
      writes.push(`DELETE ${path}`);
      return null;
    },
    async post(path: string) {
      writes.push(`POST ${path}`);
      return options.after;
    },
  };
  return { api: api as unknown as ApiClient, writes };
}

describe("event buttons on an ephemeral message", () => {
  it("reports a successful leave without editing the private copy", async () => {
    const { interaction, replies, edits } = fakeButton("event:leave:42", { ephemeral: true, editFails: true });
    const { api, writes } = fakeApi({
      before: detail("organized", [participant()]),
      after: detail("organized", []),
    });

    await handleButton(interaction, api);

    assert.deepEqual(writes, ["DELETE api/events/42/participate"]);
    assert.equal(edits.length, 0);
    assert.match(replies.at(-1)?.title ?? "", /Left Event/);
  });

  it("still reports the leave when refreshing a public card fails", async () => {
    const { interaction, replies, edits } = fakeButton("event:leave:42", { ephemeral: false, editFails: true });
    const { api } = fakeApi({
      before: detail("organized", [participant()]),
      after: detail("organized", []),
    });

    await handleButton(interaction, api);

    assert.equal(edits.length, 1);
    assert.match(replies.at(-1)?.title ?? "", /Left Event/);
  });
});
