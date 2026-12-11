import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import {
  albionLinkForm,
  albionLinkStart,
  albionPick,
  albionPlayerPick,
  albionRosterForm,
  albionRosterOpen,
  albionRosterPage,
  albionRosterSearch,
  albionUnlink,
} from './index.js';
import { TICKET_BUTTON_ID } from './view.js';

type Fake = Interaction & FakeRecord;

const REK = { id: '222222222222222222', username: 'rek' };
const REK_AO = 'Uo3eaSQOQeiS4akPWd5WCg';
const PLAYER = { id: REK_AO, name: 'RekAO', guildName: 'Iron Wolves', allianceName: 'IRON', killFame: 48_200_000, deathFame: 12_100_000, pveFame: 3_000_000, gatheringFame: 0, craftingFame: 1200 };
const SELF = { user: 0, discord: '0' };
const FOR_REK = { user: 41, discord: REK.id };

function textOf(payload: unknown): string {
  return JSON.stringify(payload);
}

function linkApi(): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/albion/link/me', { linked: false })
    .on('POST', 'api/albion/link', (call) => {
      const body = call.body as { albion_player_id: string; albion_player_name: string };
      return { linked: true, albion_player_id: body.albion_player_id, albion_player_name: body.albion_player_name };
    })
    .on('GET', 'api/albion/players/{id}', PLAYER);
}

// ── /albion link ────────────────────────────────────────────────────────────

test('/albion link with an autocomplete pick links it with its real name and offers events and Unlink', async () => {
  const api = linkApi();
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/albion/link', { albion_player_id: REK_AO, albion_player_name: 'RekAO' }]]);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /-# ⚔ Albion\\n### ✅ Character linked/);
  assert.match(text, /🧑 \*\*RekAO\*\* · 🛡️ Iron Wolves · 🤝 IRON/);
  assert.match(text, /You can now sign up for events/);
  assert.match(text, /guild\.example\/events/);
  assert.match(text, new RegExp(albionUnlink.encode(SELF)));
});

test('/albion link with a typed name picks the exact match, preferring the guild member', async () => {
  const api = linkApi().on('GET', 'api/albion/search', {
    players: [
      { id: 'a'.repeat(22), name: 'Rekao', in_guild: false },
      { id: REK_AO, name: 'RekAO', in_guild: true },
      { id: 'b'.repeat(22), name: 'RekAO2' },
    ],
    guilds: [],
  });
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: 'rekao' } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes()[0].body, { albion_player_id: REK_AO, albion_player_name: 'RekAO' });
});

test('/albion link is safe to repeat: the same character linked again writes nothing', async () => {
  const api = linkApi().on('GET', 'api/albion/link/me', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' });
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes(), []);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /✅ Already linked/);
  assert.match(text, /Nothing changed/);
  assert.match(text, new RegExp(albionLinkStart.encode(SELF)), '"Change character" is right there');
});

test('/albion link with an ambiguous name offers the characters in a select, and the pick links one', async () => {
  const api = linkApi().on('GET', 'api/albion/search', {
    players: [
      { id: 'a'.repeat(22), name: 'Rek', guild_name: 'Iron Wolves' },
      { id: 'b'.repeat(22), name: 'Rek', guild_name: 'Nebbia' },
    ],
    guilds: [],
  });
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: 'Rek' } }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /Several characters are named “Rek”/);
  assert.match(text, new RegExp(albionPick.encode(SELF)));
  assert.match(text, /Rek · Nebbia/);
  assert.deepEqual(api.writes(), []);

  const pick = fakeSelect(albionPick.encode(SELF), [`${'b'.repeat(22)}:Rek`]) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes()[0].body, { albion_player_id: 'b'.repeat(22), albion_player_name: 'Rek' });
});

test('/albion link with an unknown name suggests similar names and a new search', async () => {
  const api = linkApi().on('GET', 'api/albion/search', { players: [{ id: 'd'.repeat(22), name: 'RekAO' }, { id: 'e'.repeat(22), name: 'Rekkr' }], guilds: [] });
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: 'Rek' } }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /No character named “Rek”/);
  assert.match(text, /Did you mean:/);
  assert.match(text, /Rekkr/);
  assert.match(text, new RegExp(albionLinkStart.encode(SELF)), '"Search another name" reopens the form');
});

test('a character linked to another account offers to ask an officer in a ticket', async () => {
  const api = linkApi().fail('POST', 'api/albion/link', 409);
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO } }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /🔒 Character already linked/);
  assert.match(text, new RegExp(TICKET_BUTTON_ID));
});

test('/albion link without a character shows the link, or "Link a character"', async () => {
  const linked = testRouter({ api: linkApi().on('GET', 'api/albion/link/me', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' }) });
  const shown = fakeCommand({ name: 'albion', sub: 'link' }) as Fake;
  await linked.router.dispatch(shown);
  const text = textOf(shown.of('editReply')[0]);
  assert.match(text, /✅ Linked character/);
  assert.match(text, new RegExp(albionUnlink.encode(SELF)));
  assert.deepEqual(linked.api.writes(), []);

  const none = testRouter({ api: linkApi() });
  const empty = fakeCommand({ name: 'albion', sub: 'link' }) as Fake;
  await none.router.dispatch(empty);
  const prompt = textOf(empty.of('editReply')[0]);
  assert.match(prompt, /🔗 No character linked/);
  assert.match(prompt, new RegExp(albionLinkStart.encode(SELF)));
});

test('"Link a character" opens the name form, and the form links the exact match', async () => {
  const api = linkApi().on('GET', 'api/albion/search', { players: [{ id: REK_AO, name: 'RekAO' }], guilds: [] });
  const { router } = testRouter({ api });
  const click = fakeButton(albionLinkStart.encode(SELF)) as Fake;
  await router.dispatch(click);
  const [form] = click.of('showModal') as Array<{ custom_id: string }>;
  assert.equal(form.custom_id, albionLinkForm.encode(SELF));
  assert.equal(api.calls.length, 0);

  const submit = fakeModal(form.custom_id, { name: ' RekAO ' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes()[0].body, { albion_player_id: REK_AO, albion_player_name: 'RekAO' });
});

test("someone else's link needs roles.manage, from the command and from the buttons, before any request", async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const command = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO, user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(command);
  assert.match(textOf(command.of('editReply')[0]), /🔒[\s\S]*roles\.manage/);
  for (const id of [albionUnlink.encode(FOR_REK), albionLinkStart.encode(FOR_REK)]) {
    const click = fakeButton(id) as Fake;
    await router.dispatch(click);
    assert.match(textOf(click.last()), /🔒[\s\S]*roles\.manage/, id);
    assert.equal(click.of('showModal').length, 0);
  }
  const pick = fakeSelect(albionPick.encode(FOR_REK), [`${REK_AO}:RekAO`]) as Fake;
  await router.dispatch(pick);
  assert.match(textOf(pick.last()), /🔒[\s\S]*roles\.manage/);
  assert.deepEqual(api.calls, []);
});

test('/albion link user: lets an officer move a character to a member, then see and unlink it', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('POST', 'api/albion/link/users/{id}', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('GET', 'api/albion/link/users/{id}', { linked: true, albion_player_id: REK_AO, albion_player_name: 'RekAO' })
    .on('DELETE', 'api/albion/link/users/{id}', {})
    .on('GET', 'api/albion/players/{id}', PLAYER);
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });
  const interaction = fakeCommand({ name: 'albion', sub: 'link', options: { player: REK_AO, user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/members/ensure', 'api/albion/link/users/41']);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /✅ Linked to <@222222222222222222>/);
  assert.match(text, /guild\.example\/users\/41/);

  const panel = fakeCommand({ name: 'albion', sub: 'link', options: { user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(panel);
  const shown = textOf(panel.of('editReply')[0]);
  assert.match(shown, /✅ <@222222222222222222>'s character/);
  assert.match(shown, new RegExp(albionUnlink.encode(FOR_REK)));

  const unlink = fakeButton(albionUnlink.encode(FOR_REK)) as Fake;
  await router.dispatch(unlink);
  assert.ok(api.writes().some((c) => c.method === 'DELETE' && c.path === 'api/albion/link/users/41'));
  assert.match(textOf(unlink.of('editReply')[0]), /<@222222222222222222>'s character unlinked/);
});

test('"Unlink" unlinks your character and offers to link another; nothing linked says so', async () => {
  const api = new FakeActorApi().on('DELETE', 'api/albion/link', {});
  const { router } = testRouter({ api });
  const click = fakeButton(albionUnlink.encode(SELF)) as Fake;
  await router.dispatch(click);
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /✅ Character unlinked/);
  assert.match(text, new RegExp(albionLinkStart.encode(SELF)));

  const none = testRouter({ api: new FakeActorApi().fail('DELETE', 'api/albion/link', 404) });
  const again = fakeButton(albionUnlink.encode(SELF)) as Fake;
  await none.router.dispatch(again);
  assert.match(textOf(again.of('editReply')[0]), /No character linked/);
});

// ── /albion player ──────────────────────────────────────────────────────────

test('/albion player shows the intel button only to members with intel.report.view, other hits in a select', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/albion/search', { players: [{ id: REK_AO, name: 'RekAO' }, { id: 'c'.repeat(22), name: 'RekBO' }], guilds: [] })
    .on('GET', 'api/albion/players/{id}', PLAYER);

  const plain = testRouter({ api });
  const asMember = fakeCommand({ name: 'albion', sub: 'player', options: { name: 'Rek' } }) as Fake;
  await plain.router.dispatch(asMember);
  const seen = textOf(asMember.of('editReply')[0]);
  assert.match(seen, /## 🧑 RekAO/);
  assert.match(seen, /### 🛡️ Iron Wolves · 🤝 IRON/);
  assert.match(seen, /⚔️ Kill \*\*48\.2 M\*\* · 💀 Death \*\*12\.1 M\*\* · 📈 \*\*3\.98\*\*/);
  assert.match(seen, new RegExp(albionPlayerPick.encode({ q: 'Rek' })));
  assert.match(seen, /RekBO/);
  assert.doesNotMatch(seen, /intel/i);

  const officer = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const asOfficer = fakeCommand({ name: 'albion', sub: 'player', options: { name: 'Rek' } }) as Fake;
  await officer.router.dispatch(asOfficer);
  assert.match(textOf(asOfficer.of('editReply')[0]), /Intel card[\s\S]*guild\.example\/intel\/players/);
});

test('"Other results…" shows the picked player in place', async () => {
  const other = 'c'.repeat(22);
  const api = new FakeActorApi()
    .on('GET', 'api/albion/search', { players: [{ id: REK_AO, name: 'RekAO' }, { id: other, name: 'RekBO' }], guilds: [] })
    .on('GET', 'api/albion/players/{id}', (call) => (call.path.endsWith(other) ? { ...PLAYER, id: other, name: 'RekBO', guildName: null, allianceName: null } : PLAYER));
  const { router } = testRouter({ api });
  const pick = fakeSelect(albionPlayerPick.encode({ q: 'Rek' }), [other]) as Fake;
  await router.dispatch(pick);
  assert.equal(pick.of('deferUpdate').length, 1);
  const text = textOf(pick.of('editReply')[0]);
  assert.match(text, /## 🧑 RekBO/);
  assert.match(text, /### No guild/);
  assert.match(text, /"label":"RekAO"/, 'the first hit moves into the select');
});

// ── /albion roster ──────────────────────────────────────────────────────────

function rosterApi(items = 1): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/albion/guild/roster', (call) => ({
      items: items ? [{ id: REK_AO, name: `Rek${call.params?.page}`, guild_name: 'Iron Wolves', kill_fame: 58940 }] : [],
      total_items: items ? 45 : 0,
      total_pages: items ? 3 : 1,
      current_page: call.params?.page,
      limit: 20,
    }))
    .on('GET', 'api/albion/players/{id}', PLAYER);
}

test('/albion roster pages keep the search', async () => {
  const api = rosterApi();
  const { router } = testRouter({ api });
  const first = fakeCommand({ name: 'albion', sub: 'roster', options: { search: 'rek' } }) as Fake;
  await router.dispatch(first);
  const shown = textOf(first.of('editReply')[0]);
  assert.match(shown, /## 🛡️ Iron Wolves/);
  assert.match(shown, /### 🔎 “rek” · 45 members/);
  assert.match(shown, /\*\*Rek1\*\* · ⚔️ 58\.9 k/);
  assert.match(shown, new RegExp(albionRosterPage.encode({ page: 2, q: 'rek' })));
  assert.match(shown, new RegExp(albionRosterOpen.encode({})));
  assert.deepEqual(api.calls[0].params, { page: 1, limit: 20, q: 'rek' });

  const next = fakeButton(albionRosterPage.encode({ page: 2, q: 'rek' })) as Fake;
  await router.dispatch(next);
  assert.equal(next.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls[1].params, { page: 2, limit: 20, q: 'rek' });
  assert.match(textOf(next.of('editReply')[0]), /Page 2 of 3/);
});

test('"Open a member…" on the roster shows their player card', async () => {
  const api = rosterApi();
  const { router } = testRouter({ api });
  const pick = fakeSelect(albionRosterOpen.encode({}), [`${REK_AO}:RekAO`]) as Fake;
  await router.dispatch(pick);
  assert.match(textOf(pick.of('editReply')[0]), /## 🧑 RekAO/);
});

test('an empty roster offers a new search, and the search form shows the roster', async () => {
  const empty = testRouter({ api: rosterApi(0) });
  const command = fakeCommand({ name: 'albion', sub: 'roster', options: { search: 'zz' } }) as Fake;
  await empty.router.dispatch(command);
  const text = textOf(command.of('editReply')[0]);
  assert.match(text, /🔎 Nobody found/);
  assert.match(text, new RegExp(albionRosterSearch.encode({})));

  const { router, api } = testRouter({ api: rosterApi() });
  const click = fakeButton(albionRosterSearch.encode({})) as Fake;
  await router.dispatch(click);
  assert.equal((click.of('showModal')[0] as { custom_id: string }).custom_id, albionRosterForm.encode({}));
  const submit = fakeModal(albionRosterForm.encode({}), { search: ' re:k ' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.calls[0].params, { page: 1, limit: 20, q: 'rek' });
});
