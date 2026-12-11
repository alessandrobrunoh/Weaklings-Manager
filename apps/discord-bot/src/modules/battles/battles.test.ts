import assert from 'node:assert/strict';
import test from 'node:test';
import { ApplicationCommandOptionType, type Interaction } from 'discord.js';
import { translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeCapabilities } from '../../testing/fake-caps.js';
import { fakeButton, fakeCommand, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { intelScout } from '../intel/index.js';
import { battleCommand, battleFilter, battleList, battleOpen, battlePage, battleScout } from './index.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;

function text(payload: unknown): string {
  return JSON.stringify(payload);
}

function battle(id: number, extra: Record<string, unknown> = {}) {
  return {
    battle_id: id,
    start_time: '2026-12-02T20:40:00Z',
    end_time: '2026-12-02T20:58:00Z',
    total_players: 64,
    total_kills: 68,
    total_fame: 20_000_000,
    outcome: 'victory',
    guilds: [
      { id: 'g1', name: 'Iron Wolves', players: 30, kills: 42, deaths: 6, kill_fame: 12_400_000, winner: true, average_item_power: 1300, is_own: true, is_friendly: true },
      { id: 'g2', name: 'Nebbia', players: 20, kills: 17, deaths: 30, kill_fame: 4_000_000, winner: false, average_item_power: 1250 },
    ],
    ...extra,
  };
}

function page(items: unknown[], current: number, pages: number) {
  return { items, total_items: items.length * pages, total_pages: pages, current_page: current, limit: 8 };
}

function battlesApi(): FakeActorApi {
  return new FakeActorApi().on('GET', 'api/battles', (call) => {
    const current = Number(call.params?.page ?? 1);
    return page([battle(100 + current)], current, 3);
  });
}

test('/battle without an id answers privately with the list, the filter and the page buttons', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const interaction = fakeCommand({ name: 'battle' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  assert.deepEqual(api.calls.map((c) => [c.method, c.path, c.params]), [['GET', 'api/battles', { page: 1, limit: 8 }]]);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /⚔️ Recent battles/);
  assert.match(reply, /🏆 \*\*#101\*\*/);
  assert.match(reply, /⚔️ 42 · 💀 6 · 👥 64/);
  assert.match(reply, new RegExp(battleOpen.encode({ battle: 101 })));
  assert.match(reply, new RegExp(`"${battleFilter.encode({})}"`));
  assert.match(reply, new RegExp(`"${battleList.encode({ filter: 'all', page: 2 })}"`));
  assert.match(reply, /Page 1 of 3/);
});

test('/battle with an id answers in the member language with the report', async () => {
  const api = new FakeActorApi().on('GET', 'api/battles/{id}', battle(101, { outcome: null }));
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] }, publicLocale: 'en' });
  const interaction = fakeCommand({ name: 'battle', options: { id: 101 }, locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  assert.deepEqual(api.calls.map((c) => c.path), ['api/battles/101']);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /## ❔ Esito sconosciuto/, 'no outcome is never guessed');
  assert.match(reply, /Battaglia · #101/);
  assert.match(reply, /⏱️ 18 min/);
  assert.match(reply, /📊 Dettaglio/);
  assert.doesNotMatch(reply, /v1:battle:scout/, 'no scout button without intel.create');
});

test('/battle refuses a member without fights.view before reading', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'battle' }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls, []);
  assert.match(text(interaction.last()), /fights\.view/);
});

test('/battle autocomplete offers recent battles matching what was typed, by id', async () => {
  const api = new FakeActorApi().on('GET', 'api/battles', page([battle(1234567), battle(1234500, { outcome: 'defeat', total_players: 30 })], 1, 1));
  const entry = battleCommand.entries.get('')!;
  const ask = (value: string) =>
    entry.autocomplete!({
      api,
      caps: fakeCapabilities({ permissions: ['fights.view'] }),
      t: translator('en'),
      locale: 'en',
      guildId: api.guildId,
      user: { id: '1', username: 'x', displayName: 'x' },
      settings: { read: async () => { throw new Error('no settings'); }, forget: () => {} },
      focused: { name: 'id', value, type: ApplicationCommandOptionType.Integer, focused: true },
      options: null,
    });

  assert.deepEqual(await ask('12345'), [
    { name: '🏆 #1234567 · 2026-12-02 · 64 players', value: 1234567 },
    { name: '💀 #1234500 · 2026-12-02 · 30 players', value: 1234500 },
  ]);
  assert.deepEqual(await ask(''), (await ask('12345')));
  assert.deepEqual(api.calls.map((c) => c.params), [
    { page: 1, limit: 25, search: '12345' },
    { page: 1, limit: 25 },
    { page: 1, limit: 25, search: '12345' },
  ]);

  const failing = new FakeActorApi().fail('GET', 'api/battles', 500);
  const quiet = await battleCommand.entries.get('')!.autocomplete!({
    api: failing,
    caps: fakeCapabilities({ permissions: ['fights.view'] }),
    t: translator('en'),
    locale: 'en',
    guildId: failing.guildId,
    user: { id: '1', username: 'x', displayName: 'x' },
    settings: { read: async () => { throw new Error('no settings'); }, forget: () => {} },
    focused: { name: 'id', value: '9', type: ApplicationCommandOptionType.Integer, focused: true },
    options: null,
  });
  assert.deepEqual(quiet, [], 'a failing search offers nothing rather than an error');
});

test('the page buttons replace the private list in place and keep the filter', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const click = fakeButton(battleList.encode({ filter: 'defeat', page: 2 })) as Fake;
  await router.dispatch(click);

  assert.equal(click.responses[0].kind, 'deferUpdate');
  assert.deepEqual(api.calls.map((c) => c.params), [{ page: 2, limit: 8, outcome: 'defeat' }]);
  const updated = text(click.of('editReply')[0]);
  assert.match(updated, /#102/);
  assert.match(updated, /Page 2 of 3/);
  assert.match(updated, new RegExp(`"${battleList.encode({ filter: 'defeat', page: 1 })}"`), 'back to page 1');
  assert.match(updated, new RegExp(`"${battleList.encode({ filter: 'defeat', page: 3 })}"`), 'on to page 3');
  assert.match(updated, /"label":"Defeats","value":"defeat","emoji":\{"name":"💀"\},"default":true/);
  assert.deepEqual(api.writes(), []);
});

test('page buttons of lists posted before the filter still turn the unfiltered page', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const click = fakeButton(battlePage.encode({ page: 3 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.calls.map((c) => c.params), [{ page: 3, limit: 8 }]);
  assert.match(text(click.of('editReply')[0]), /#103/);
});

test('the filter select shows page 1 of the filtered list in place', async () => {
  const api = new FakeActorApi().on('GET', 'api/battles', page([], 1, 1));
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const pick = fakeSelect(battleFilter.encode({}), ['victory']) as Fake;
  await router.dispatch(pick);
  assert.equal(pick.responses[0].kind, 'deferUpdate');
  assert.deepEqual(api.calls.map((c) => c.params), [{ page: 1, limit: 8, outcome: 'victory' }]);
  const updated = text(pick.of('editReply')[0]);
  assert.match(updated, /No battles with this filter/);
  assert.match(updated, new RegExp(`"${battleFilter.encode({})}"`), 'the filter stays to pick another');
});

test('the list buttons refuse a member without fights.view before reading', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const click = fakeButton(battleList.encode({ filter: 'all', page: 2 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.calls, []);
  assert.equal(click.responses[0].kind, 'reply');
  assert.match(text(click.last()), /fights\.view/);
});

test('"Open" shows the report privately; the scout button only for members who can scout', async () => {
  const detail = battle(101, {
    players: [
      { id: 'p1', name: 'Kaelthar', guild_id: 'g1', guild_name: 'Iron Wolves', kills: 9, deaths: 0, kill_fame: 3_000_000, death_fame: 0, item_power: 1400, is_friendly: true },
      { id: 'p2', name: 'Brume', guild_id: 'g2', guild_name: 'Nebbia', kills: 5, deaths: 2, kill_fame: 9_000_000, death_fame: 0, item_power: 1300, is_friendly: false },
    ],
    linked_event: { id: 5, title: 'ZvZ Wednesday', call_to_arms: false, regear: true },
  });
  const api = new FakeActorApi().on('GET', 'api/battles/{id}', detail);

  const viewer = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const asViewer = fakeButton(battleOpen.encode({ battle: 101 })) as Fake;
  await viewer.router.dispatch(asViewer);
  assert.deepEqual(asViewer.of('deferReply'), [{ flags: EPHEMERAL }]);
  const seen = text(asViewer.of('editReply')[0]);
  assert.match(seen, /## 🏆 Victory/);
  assert.match(seen, /🌟 MVP \*\*Kaelthar\*\*/, 'the best player is on our side');
  assert.match(seen, /🗓️ \*\*ZvZ Wednesday\*\*/);
  assert.match(seen, /guild\.example\/battles\/101/);
  assert.doesNotMatch(seen, /v1:battle:scout/);

  const officer = testRouter({ api, caps: { permissions: ['fights.view', 'intel.create'] } });
  const asOfficer = fakeButton(battleOpen.encode({ battle: 101 })) as Fake;
  await officer.router.dispatch(asOfficer);
  assert.match(text(asOfficer.of('editReply')[0]), new RegExp(battleScout.encode({ battle: 101 })));

  const intelOff = testRouter({ api, caps: { permissions: ['fights.view', 'intel.create'], disabled: ['intel'] } });
  const withoutIntel = fakeButton(battleOpen.encode({ battle: 101 })) as Fake;
  await intelOff.router.dispatch(withoutIntel);
  assert.doesNotMatch(text(withoutIntel.of('editReply')[0]), /v1:battle:scout/, 'no scout button when intel is off');
});

test('"Scout" checks the permission of whoever clicks, then offers the scouted comps in a select', async () => {
  const outcomes = [
    { name: 'Nebbia ZvZ', opponent_guild_name: 'Nebbia', category: 'zvz', player_count: 20, weapon_sample_size: 18, merged: false, already_linked: false, scouted_comp_id: 77 },
  ];
  const api = new FakeActorApi().on('POST', 'api/intel/scouts/from-battle/{id}', outcomes);

  // The public report shows the button to everyone: a member without the permission is refused.
  const member = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const refused = fakeButton(battleScout.encode({ battle: 101 })) as Fake;
  await member.router.dispatch(refused);
  assert.deepEqual(api.calls, [], 'nothing reaches the backend');
  assert.equal(refused.responses.length, 1);
  assert.equal(refused.responses[0].kind, 'reply');
  assert.ok((refused.responses[0].payload as { flags: number }).flags & EPHEMERAL, 'the refusal is private');
  assert.match(text(refused.last()), /🔒/);
  assert.match(text(refused.last()), /intel\.create/);

  const officer = testRouter({ api, caps: { permissions: ['intel.create'] } });
  const allowed = fakeButton(battleScout.encode({ battle: 101 })) as Fake;
  await officer.router.dispatch(allowed);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['POST', 'api/intel/scouts/from-battle/101']]);
  assert.deepEqual(allowed.of('deferReply'), [{ flags: EPHEMERAL }], 'the result is private, the report stays');
  const result = text(allowed.of('editReply')[0]);
  assert.match(result, /✅ Battle #101 · 1 comp/);
  assert.match(result, /🆕 \*\*Nebbia ZvZ\*\* · Nebbia · zvz · 👥 20/);
  assert.match(result, new RegExp(`"custom_id":"${intelScout.encode({})}"`));
  assert.match(result, /"label":"Nebbia ZvZ","value":"77"/);
});

test('"Scout" says the module is off before scouting', async () => {
  const api = new FakeActorApi().on('POST', 'api/intel/scouts/from-battle/{id}', []);
  const { router } = testRouter({ api, caps: { permissions: ['intel.create'], disabled: ['intel'] } });
  const click = fakeButton(battleScout.encode({ battle: 101 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.calls, []);
  assert.match(text(click.last()), /The Intel module is not active/);
});

test('"Scout" on a battle the backend has not stored yet offers "Try again"', async () => {
  const api = new FakeActorApi().fail('POST', 'api/intel/scouts/from-battle/{id}', 404);
  const { router } = testRouter({ api, caps: { permissions: ['intel.create'] } });
  const click = fakeButton(battleScout.encode({ battle: 555 })) as Fake;
  await router.dispatch(click);
  const reply = text(click.of('editReply')[0]);
  assert.match(reply, /Battle #555 not stored yet/);
  assert.match(reply, new RegExp(`"custom_id":"${battleScout.encode({ battle: 555 })}"`), 'try again scouts the same battle');
});

test('"Scout" with only friendly guilds has nothing to scout', async () => {
  const api = new FakeActorApi().on('POST', 'api/intel/scouts/from-battle/{id}', []);
  const { router } = testRouter({ api, caps: { permissions: ['intel.create'] } });
  const click = fakeButton(battleScout.encode({ battle: 9 }), { locale: 'it' }) as Fake;
  await router.dispatch(click);
  const reply = text(click.of('editReply')[0]);
  assert.match(reply, /Niente da registrare/);
  assert.match(reply, /Nella battaglia #9 tutte le gilde/);
});
