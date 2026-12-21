import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ChannelType,
  Collection,
  DiscordAPIError,
  OverwriteType,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type Guild,
  type VoiceState,
} from 'discord.js';
import type { VoiceHub } from '../api/types.js';
import {
  TempVoiceService,
  TempVoiceStore,
  hubForTrigger,
  tempChannelName,
  tempChannelOverwrites,
} from './temp-voice.js';

const GUILD = '900000000000000001';
const TRIGGER = '100000000000000001';
const CATEGORY = '200000000000000001';
const EVERYONE = GUILD;
const ALICE = '300000000000000001';
const BOB = '300000000000000002';

const HUB: VoiceHub = { trigger_channel_id: TRIGGER, category_id: CATEGORY, name_template: '🔊 {user}' };

test('tempChannelName fills in the member and stays within 100 characters', () => {
  assert.equal(tempChannelName('🔊 {user}', 'Alice'), '🔊 Alice');
  assert.equal(tempChannelName('', 'Alice'), 'Alice');
  assert.equal(tempChannelName('   ', 'Alice'), 'Alice');
  assert.equal(tempChannelName('{user} & {user}', 'A'), 'A & A');
  assert.equal([...tempChannelName('{user}', 'é'.repeat(150))].length, 100);
});

test('hubForTrigger matches only the trigger channel', () => {
  assert.equal(hubForTrigger([HUB], TRIGGER), HUB);
  assert.equal(hubForTrigger([HUB], CATEGORY), undefined);
});

test('tempChannelOverwrites keeps the category and lets the owner manage the channel', () => {
  const category = [
    { id: EVERYONE, type: OverwriteType.Role, allow: 0n, deny: PermissionFlagsBits.ViewChannel },
    {
      id: ALICE,
      type: OverwriteType.Member,
      allow: PermissionFlagsBits.AttachFiles,
      deny: PermissionFlagsBits.Connect,
    },
  ];
  const result = tempChannelOverwrites(category, ALICE, true);
  assert.deepEqual(result[0], category[0]);
  assert.equal(result.length, 2);
  const owner = result[1];
  assert.equal(owner.id, ALICE);
  assert.equal(owner.type, OverwriteType.Member);
  for (const flag of [
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.Connect,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.MoveMembers,
  ]) {
    assert.ok(owner.allow & flag, `owner allow has ${flag}`);
  }
  assert.equal(owner.deny & PermissionFlagsBits.Connect, 0n);

  const withoutManage = tempChannelOverwrites([], BOB, false);
  assert.equal(withoutManage[0].allow & PermissionFlagsBits.ManageRoles, 0n);
  assert.ok(withoutManage[0].allow & PermissionFlagsBits.ManageChannels);
});

test('TempVoiceStore survives a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'temp-voice-'));
  try {
    const store = new TempVoiceStore(dir);
    store.add(GUILD, 'c1', { owner_id: ALICE, trigger_channel_id: TRIGGER });
    store.add(GUILD, 'c2', { owner_id: BOB, trigger_channel_id: TRIGGER });
    assert.equal(store.remove(GUILD, 'c2'), true);
    assert.equal(store.remove(GUILD, 'c2'), false);

    const reopened = new TempVoiceStore(dir);
    assert.deepEqual([...reopened.channels(GUILD).keys()], ['c1']);
    assert.equal(reopened.ownedBy(GUILD, ALICE, TRIGGER), 'c1');
    assert.equal(reopened.ownedBy(GUILD, ALICE, 'other'), undefined);
    assert.ok(JSON.parse(readFileSync(join(dir, `temp-voice-${GUILD}.json`), 'utf-8')).channels.c1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── A small Discord server: voice channels, a category and members who move between them ──

interface FakeVoice {
  id: string;
  type: ChannelType;
  name: string;
  parentId: string | null;
  members: Collection<string, FakeMember>;
  deleted: boolean;
  overwrites: unknown[];
  isVoiceBased(): boolean;
  delete(): Promise<void>;
}

interface FakeMember {
  id: string;
  displayName: string;
  user: { bot: boolean; tag: string };
  guild: Guild;
  voice: { channelId: string | null; setChannel(channel: FakeVoice): Promise<void> };
}

function world(options: { refuseManageRoles?: boolean; failMove?: boolean } = {}) {
  const channels = new Map<string, FakeVoice>();
  const created: Array<{ name: string; parent: string; overwrites: unknown[] }> = [];
  let next = 1;
  const guild = {
    id: GUILD,
    channels: {
      cache: channels,
      fetch: async (id: string) => channels.get(id) ?? null,
      create: async (opts: {
        name: string;
        parent: string;
        permissionOverwrites: Array<{ allow: bigint }>;
      }) => {
        if (
          options.refuseManageRoles &&
          opts.permissionOverwrites.some((o) => o.allow & PermissionFlagsBits.ManageRoles)
        ) {
          throw Object.assign(Object.create(DiscordAPIError.prototype), {
            code: RESTJSONErrorCodes.MissingPermissions,
          });
        }
        created.push({ name: opts.name, parent: opts.parent, overwrites: opts.permissionOverwrites });
        return voice(`temp-${next++}`, ChannelType.GuildVoice, opts.name, opts.parent, opts.permissionOverwrites);
      },
    },
  } as unknown as Guild;

  function voice(id: string, type: ChannelType, name: string, parentId: string | null, overwrites: unknown[] = []) {
    const channel: FakeVoice = {
      id,
      type,
      name,
      parentId,
      members: new Collection(),
      deleted: false,
      overwrites,
      isVoiceBased: () => type === ChannelType.GuildVoice,
      delete: async () => {
        channel.deleted = true;
        channels.delete(id);
      },
    };
    Object.assign(channel, { guild });
    channels.set(id, channel);
    return channel;
  }

  const category = voice(CATEGORY, ChannelType.GuildCategory, 'Guild', null);
  Object.assign(category, {
    guild,
    permissionOverwrites: {
      cache: new Collection([
        [
          EVERYONE,
          {
            id: EVERYONE,
            type: OverwriteType.Role,
            allow: { bitfield: 0n },
            deny: { bitfield: PermissionFlagsBits.ViewChannel },
          },
        ],
      ]),
    },
  });
  voice(TRIGGER, ChannelType.GuildVoice, '➕ Create a channel', CATEGORY);

  function member(id: string, displayName: string, bot = false): FakeMember {
    const m: FakeMember = {
      id,
      displayName,
      user: { bot, tag: displayName },
      guild,
      voice: {
        channelId: null,
        setChannel: async (channel) => {
          if (options.failMove) throw new Error('Target user is not connected to voice.');
          await move(m, channel.id);
        },
      },
    };
    return m;
  }

  const service = new TempVoiceService({
    store: new TempVoiceStore(mkdtempSync(join(tmpdir(), 'temp-voice-'))),
    isRegistered: async () => true,
    hubs: async () => [HUB],
  });

  /** Moves a member like Discord does: caches first, then the event. */
  async function move(m: FakeMember, to: string | null): Promise<void> {
    const from = m.voice.channelId;
    if (from) channels.get(from)?.members.delete(m.id);
    if (to) channels.get(to)?.members.set(m.id, m);
    m.voice.channelId = to;
    const state = (channelId: string | null) =>
      ({
        channelId,
        channel: channelId ? channels.get(channelId) ?? null : null,
        member: m,
        guild,
      }) as unknown as VoiceState;
    await service.onVoiceStateUpdate(state(from), state(to));
  }

  return { guild, channels, created, member, move, service, voice };
}

const tempChannels = (channels: Map<string, FakeVoice>) =>
  [...channels.values()].filter((channel) => channel.id.startsWith('temp-') && !channel.deleted);

test('joining the trigger creates a channel in the category and moves the member into it', async () => {
  const w = world();
  const alice = w.member(ALICE, 'Alice');
  await w.move(alice, TRIGGER);

  assert.equal(w.created.length, 1);
  assert.equal(w.created[0].name, '🔊 Alice');
  assert.equal(w.created[0].parent, CATEGORY);
  const [channel] = tempChannels(w.channels);
  assert.equal(alice.voice.channelId, channel.id);
  assert.equal(w.channels.get(TRIGGER)?.members.size, 0);
});

test('the channel stays while someone is in it and goes when the last human leaves', async () => {
  const w = world();
  const alice = w.member(ALICE, 'Alice');
  const bob = w.member(BOB, 'Bob');
  const musicBot = w.member('300000000000000099', 'Music', true);
  await w.move(alice, TRIGGER);
  const [channel] = tempChannels(w.channels);
  await w.move(bob, channel.id);
  await w.move(musicBot, channel.id);

  await w.move(alice, null);
  assert.equal(channel.deleted, false, 'Bob is still there');
  await w.move(bob, null);
  assert.equal(channel.deleted, true, 'only a bot is left');
});

test('leaving a channel the bot did not create never deletes it', async () => {
  const w = world();
  const permanent = w.voice('400000000000000001', ChannelType.GuildVoice, 'General', CATEGORY);
  const alice = w.member(ALICE, 'Alice');
  await w.move(alice, permanent.id);
  await w.move(alice, null);
  assert.equal(permanent.deleted, false);
});

test('an owner who joins the trigger again goes back to their channel', async () => {
  const w = world();
  const alice = w.member(ALICE, 'Alice');
  const bob = w.member(BOB, 'Bob');
  await w.move(alice, TRIGGER);
  const [channel] = tempChannels(w.channels);
  await w.move(bob, channel.id);

  await w.move(alice, TRIGGER);
  assert.equal(w.created.length, 1);
  assert.equal(alice.voice.channelId, channel.id);
});

test('without Manage Roles the channel is still created, without Manage Permissions', async () => {
  const w = world({ refuseManageRoles: true });
  const alice = w.member(ALICE, 'Alice');
  await w.move(alice, TRIGGER);
  assert.equal(w.created.length, 1);
  assert.equal(tempChannels(w.channels).length, 1);
});

test('a member who cannot be moved leaves no empty channel behind', async () => {
  const w = world({ failMove: true });
  const alice = w.member(ALICE, 'Alice');
  await w.move(alice, TRIGGER);
  assert.equal(w.created.length, 1);
  assert.equal(tempChannels(w.channels).length, 0);
});

test('sweep deletes empty leftovers and serves members waiting in a trigger', async () => {
  const w = world();
  const alice = w.member(ALICE, 'Alice');
  await w.move(alice, TRIGGER);
  const [first] = tempChannels(w.channels);
  // Alice disconnected while the bot was offline: no event, the channel is left empty.
  first.members.delete(ALICE);
  alice.voice.channelId = null;
  // Bob joined the trigger while the bot was offline.
  const bob = w.member(BOB, 'Bob');
  w.channels.get(TRIGGER)?.members.set(BOB, bob);
  bob.voice.channelId = TRIGGER;

  await w.service.sweep(w.guild);
  assert.equal(first.deleted, true);
  assert.equal(w.created.length, 2);
  assert.equal(w.created[1].name, '🔊 Bob');
});
