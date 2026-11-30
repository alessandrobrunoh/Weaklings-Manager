import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { albionRosterPage } from './index.js';

type Fake = Interaction & FakeRecord;

const REK = { id: '222222222222222222', username: 'rek' };
const REK_AO = 'Uo3eaSQOQeiS4akPWd5WCg';
const PLAYER = { id: REK_AO, name: 'RekAO', guildName: 'Iron Wolves', allianceName: 'IRON', killFame: 48_200_000, deathFame: 12_100_000, pveFame: 3_000_000, gatheringFame: 0, craftingFame: 1200 };

function textOf(payload: unknown): string {
  return JSON.stringify(payload);
}

test('/albion register links by name and shows guild and alliance', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/albion/link/me', { linked: false })
    .on('POST', 'api/albion/register', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('GET', 'api/albion/players/{id}', PLAYER);
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'register', options: { ign: ' RekAO ' } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/albion/register', { ign: 'RekAO' }]]);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /✅ Character linked/);
  assert.match(text, /\*\*RekAO\*\* · guild Iron Wolves · alliance IRON/);
  assert.match(text, /You can now sign up for events/);
});

test('/albion register and /albion link answer in the same format', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/albion/link/me', { linked: false })
    .on('POST', 'api/albion/register', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('POST', 'api/albion/link', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('GET', 'api/albion/players/{id}', PLAYER);
  const { router } = testRouter({ api });
  const register = fakeCommand({ name: 'albion', sub: 'register', options: { ign: 'RekAO' } }) as Fake;
  const link = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO } }) as Fake;
  await router.dispatch(register);
  await router.dispatch(link);
  assert.equal(textOf(register.of('editReply')[0]), textOf(link.of('editReply')[0]));
  assert.deepEqual(api.writes()[1].body, { albion_player_id: REK_AO, albion_player_name: REK_AO });
});

test('/albion register is safe to repeat: an existing link is shown, nothing is written', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/albion/link/me', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('GET', 'api/albion/players/{id}', PLAYER);
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'register', options: { ign: 'RekAO' } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes(), []);
  assert.match(textOf(interaction.of('editReply')[0]), /already linked/);
});

test('/albion register explains an unknown, an ambiguous and a taken name', async () => {
  for (const [status, expected] of [[404, /No character called “Rek”/], [400, /Several characters are called “Rek”/], [409, /belongs to someone else/]] as const) {
    const api = new FakeActorApi().on('GET', 'api/albion/link/me', { linked: false }).fail('POST', 'api/albion/register', status);
    const { router } = testRouter({ api });
    const interaction = fakeCommand({ name: 'albion', sub: 'register', options: { ign: 'Rek' } }) as Fake;
    await router.dispatch(interaction);
    assert.match(textOf(interaction.of('editReply')[0]), expected);
  }
});

test('/albion link with a typed name picks the exact match, preferring the guild member', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/albion/search', {
      players: [
        { id: 'a'.repeat(22), name: 'Rekao', in_guild: false },
        { id: REK_AO, name: 'RekAO', in_guild: true },
        { id: 'b'.repeat(22), name: 'RekAO2' },
      ],
      guilds: [],
    })
    .on('POST', 'api/albion/link', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('GET', 'api/albion/players/{id}', PLAYER);
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: 'rekao' } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes()[0].body, { albion_player_id: REK_AO, albion_player_name: 'RekAO' });
});

test('/albion link user: needs roles.manage, refused before any request', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO, user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('editReply')[0]), /🔒[\s\S]*roles\.manage/);
  assert.deepEqual(api.calls, []);
});

test('/albion link user: lets an officer move a character to a member', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('POST', 'api/albion/link/users/{id}', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('GET', 'api/albion/players/{id}', PLAYER);
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO, user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/members/ensure', 'api/albion/link/users/41']);
  assert.match(textOf(interaction.of('editReply')[0]), /Character linked to <@222222222222222222>/);
});

test('/albion unlink says so when there was nothing to unlink', async () => {
  const api = new FakeActorApi().fail('DELETE', 'api/albion/link', 404);
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'unlink' }) as Fake;
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('editReply')[0]), /No character linked/);
});

test('/albion player shows the intel button only to members with intel.report.view', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/albion/search', { players: [{ id: REK_AO, name: 'RekAO' }, { id: 'c'.repeat(22), name: 'RekBO' }], guilds: [] })
    .on('GET', 'api/albion/players/{id}', PLAYER);

  const plain = testRouter({ api });
  const asMember = fakeCommand({ name: 'albion', sub: 'player', options: { name: 'Rek' } }) as Fake;
  await plain.router.dispatch(asMember);
  const seen = textOf(asMember.of('editReply')[0]);
  assert.match(seen, /Kill fame \*\*48\.2 M\*\* · death fame \*\*12\.1 M\*\* · ratio \*\*3\.98\*\*/);
  assert.match(seen, /Other matches: RekBO/);
  assert.doesNotMatch(seen, /intel/i);

  const officer = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const asOfficer = fakeCommand({ name: 'albion', sub: 'player', options: { name: 'Rek' } }) as Fake;
  await officer.router.dispatch(asOfficer);
  assert.match(textOf(asOfficer.of('editReply')[0]), /Intel report[\s\S]*guild\.example\/intel\/players/);
});

test('/albion roster pages keep the search', async () => {
  const api = new FakeActorApi().on('GET', 'api/albion/guild/roster', (call) => ({
    items: [{ id: REK_AO, name: `Rek${call.params?.page}`, guild_name: 'Iron Wolves', kill_fame: 58940 }],
    total_items: 45,
    total_pages: 3,
    current_page: call.params?.page,
    limit: 20,
  }));
  const { router } = testRouter({ api });
  const first = fakeCommand({ name: 'albion', sub: 'roster', options: { search: 'rek' } }) as Fake;
  await router.dispatch(first);
  const shown = textOf(first.of('editReply')[0]);
  assert.match(shown, /Roster · “rek” · 45 members/);
  assert.match(shown, /\*\*Rek1\*\* · 58\.9 k kill fame/);
  assert.match(shown, new RegExp(albionRosterPage.encode({ page: 2, q: 'rek' })));
  assert.deepEqual(api.calls[0].params, { page: 1, limit: 20, q: 'rek' });

  const next = fakeButton(albionRosterPage.encode({ page: 2, q: 'rek' })) as Fake;
  await router.dispatch(next);
  assert.equal(next.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls[1].params, { page: 2, limit: 20, q: 'rek' });
  assert.match(textOf(next.of('editReply')[0]), /Page 2 of 3/);
});
