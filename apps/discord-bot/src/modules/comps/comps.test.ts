import assert from 'node:assert/strict';
import test from 'node:test';
import { ApplicationCommandOptionType, AttachmentBuilder, type Interaction } from 'discord.js';
import { translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeCapabilities } from '../../testing/fake-caps.js';
import { fakeCommand, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { buildCommand } from './index.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;

function text(payload: unknown): string {
  return JSON.stringify(payload);
}

function build(id: number, name: string, creator: string) {
  return {
    id, name, role: 'healer', category_id: 3, category_name: 'ZvZ', created_by_id: 4, created_by_username: creator,
    updated_at: '2026-11-01T00:00:00Z', item_count: 1, main_item_count: 1, version: 1,
  };
}

function detail(id: number) {
  return {
    ...build(id, 'Hallowfall', 'Nyx'),
    items: [{ loadout: 'main', slot: 'weapon', openalbion_item_type: 'weapon', openalbion_item_id: 1, openalbion_item_name: 'Hallowfall', openalbion_item_icon: null, openalbion_item_quality: 1, openalbion_item_enchantment: 0 }],
  };
}

function page(items: unknown[]) {
  return { items, total_items: items.length, total_pages: 1, current_page: 1, limit: 100 };
}

test('/build view posts the build publicly, in the server language, with the collage attached', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/comps/builds', page([build(12, 'Hallowfall', 'Nyx'), build(13, 'Hallowfall', 'Rek')]))
    .on('GET', 'api/comps/builds/{id}', detail(12));
  const { router } = testRouter({ api, caps: { permissions: ['comps.builds.view'] }, publicLocale: 'it' });
  const interaction = fakeCommand({ name: 'build', sub: 'view', options: { name: 'hallowfall zvz nyx' }, locale: 'en-US' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => [c.path, c.params]), [
    ['api/comps/builds', { q: 'hallowfall', page: 1, limit: 100, sort: 'name', order: 'asc' }],
    ['api/comps/builds/12', undefined],
  ]);
  assert.deepEqual(interaction.of('deferReply'), [{}], 'public on purpose');
  const post = interaction.of('editReply')[0] as { files?: unknown[] };
  assert.match(text(post), /⚔ Iron Wolves · Build/, 'the server language, not the member one');
  assert.match(text(post), /Categoria \*\*ZvZ\*\* · creata da \*\*Nyx\*\*/);
  assert.match(text(post), /attachment:\/\/build\.png/);
  assert.match(text(post), /guild\.example\/builds\/12/);
  assert.equal(post.files?.length, 1);
  assert.ok(post.files?.[0] instanceof AttachmentBuilder);
  assert.equal((post.files?.[0] as AttachmentBuilder).name, 'build.png');
});

test('/build view tells only the member when the name matches several builds', async () => {
  const api = new FakeActorApi().on('GET', 'api/comps/builds', page([build(12, 'Hallowfall', 'Nyx'), build(13, 'Hallowfall', 'Rek')]));
  const { router } = testRouter({ api, caps: { permissions: ['comps.builds.view'] } });
  const interaction = fakeCommand({ name: 'build', sub: 'view', options: { name: 'Hallowfall' } }) as Fake;
  await router.dispatch(interaction);

  const [notice] = interaction.of('followUp') as Array<{ flags: number }>;
  assert.ok(notice.flags & EPHEMERAL, 'the miss is private');
  assert.match(text(notice), /More than one build matches/);
  assert.match(text(notice), /`Hallowfall ZvZ Nyx`/);
  assert.deepEqual(interaction.of('editReply'), [], 'nothing was posted in the channel');
  assert.equal(interaction.responses.at(-1)?.kind, 'deleteReply', 'the public "thinking…" is removed');
});

test('/build view opens an autocomplete pick by id', async () => {
  const api = new FakeActorApi().on('GET', 'api/comps/builds/{id}', { ...detail(13), items: [] });
  const { router } = testRouter({ api, caps: { permissions: ['comps.builds.view'] } });
  const interaction = fakeCommand({ name: 'build', sub: 'view', options: { name: '#13' } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls.map((c) => c.path), ['api/comps/builds/13']);
  const post = interaction.of('editReply')[0] as { files?: unknown[] };
  assert.equal(post.files, undefined, 'no items, no collage');
  assert.match(text(post), /This build has no items yet/);
});

test('/build view autocomplete offers full names whose value is the build id', async () => {
  const api = new FakeActorApi().on('GET', 'api/comps/builds', page([build(12, 'Hallowfall', 'Nyx'), build(14, 'Hallowed', 'Ash')]));
  const entry = buildCommand.entries.get('view')!;
  const ask = (value: string) =>
    entry.autocomplete!({
      api,
      caps: fakeCapabilities({ permissions: ['comps.builds.view'] }),
      t: translator('en'),
      locale: 'en',
      guildId: api.guildId,
      user: { id: '1', username: 'x', displayName: 'x' },
      settings: {
        read: async () => {
          throw new Error('build autocomplete reads no settings');
        },
        forget: () => {},
      },
      focused: { name: 'name', value, type: ApplicationCommandOptionType.String, focused: true },
      options: null,
    });

  // One backend search on the first word, then the full key is filtered here.
  assert.deepEqual(await ask('hallow nyx'), []);
  assert.deepEqual(await ask('Hallowfall  zvz'), [{ name: 'Hallowfall ZvZ Nyx', value: '#12' }]);
  assert.deepEqual(await ask('hallow'), [
    { name: 'Hallowfall ZvZ Nyx', value: '#12' },
    { name: 'Hallowed ZvZ Ash', value: '#14' },
  ]);
  assert.deepEqual(api.calls.map((c) => [c.params?.q, c.params?.limit]), [['hallow', 25], ['Hallowfall', 25], ['hallow', 25]]);
});

test('/comp view answers privately with the builds per role', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/comps', page([{ id: 8, name: 'Brawl 20', category_name: 'ZvZ' }]))
    .on('GET', 'api/comps/{id}', {
      id: 8, name: 'Brawl 20', category_id: 1, category_name: 'ZvZ', created_by_id: 4, created_by_username: 'Kaelthar',
      created_at: '2026-11-01T00:00:00Z', build_count: 2, total_quantity: 6, version: 1,
      builds: [
        { build_id: 1, quantity: 2, build: { ...build(1, 'Hand of Justice', 'Nyx'), role: 'tank' } },
        { build_id: 2, quantity: 4, build: build(2, 'Hallowfall', 'Nyx') },
      ],
    });
  const { router } = testRouter({ api, caps: { permissions: ['comps.comps.view'] } });
  const interaction = fakeCommand({ name: 'comp', sub: 'view', options: { name: 'brawl 20' } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /Brawl 20 · 6 players/);
  assert.match(reply, /\*\*Tank\*\* 2 · \*\*Healer\*\* 4/);
  assert.match(reply, /\*\*Tank\*\* Hand of Justice ×2/);
  assert.match(reply, /guild\.example\/comps\/8/);
});

test('/comp view says so when no comp has that name', async () => {
  const api = new FakeActorApi().on('GET', 'api/comps', page([]));
  const { router } = testRouter({ api, caps: { permissions: ['comps.comps.view'] } });
  const interaction = fakeCommand({ name: 'comp', sub: 'view', options: { name: 'nothing' } }) as Fake;
  await router.dispatch(interaction);
  assert.match(text(interaction.of('editReply')[0]), /Comp not found/);
});
