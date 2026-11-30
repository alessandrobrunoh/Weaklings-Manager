import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { battleOpen, battlePage, battleScout } from './index.js';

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

test('/battle list answers privately with one "Open" per battle and the page buttons', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const interaction = fakeCommand({ name: 'battle', sub: 'list' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  assert.deepEqual(api.calls.map((c) => [c.method, c.path, c.params]), [['GET', 'api/battles', { page: 1, limit: 8 }]]);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /Recent battles/);
  assert.match(reply, /🏆 \*\*#101\*\*/);
  assert.match(reply, /42 kills · 6 deaths · 64 players/);
  assert.match(reply, new RegExp(battleOpen.encode({ battle: 101 })));
  assert.match(reply, new RegExp(`"${battlePage.encode({ page: 2 })}"`));
  assert.match(reply, /Page 1 of 3/);
});

test('the page buttons replace the private list in place with the next page', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const click = fakeButton(battlePage.encode({ page: 2 })) as Fake;
  await router.dispatch(click);

  assert.equal(click.responses[0].kind, 'deferUpdate');
  assert.deepEqual(api.calls.map((c) => c.params?.page), [2]);
  const updated = text(click.of('editReply')[0]);
  assert.match(updated, /#102/);
  assert.match(updated, /Page 2 of 3/);
  assert.match(updated, new RegExp(`"${battlePage.encode({ page: 1 })}"`), 'back to page 1');
  assert.match(updated, new RegExp(`"${battlePage.encode({ page: 3 })}"`), 'on to page 3');
  assert.deepEqual(api.writes(), []);
});

test('the page buttons refuse a member without fights.view before reading', async () => {
  const api = battlesApi();
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const click = fakeButton(battlePage.encode({ page: 2 })) as Fake;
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
  assert.match(seen, /Victory/);
  assert.match(seen, /best player \*\*Kaelthar\*\*/, 'the best player is on our side');
  assert.match(seen, /Event \*\*ZvZ Wednesday\*\*/);
  assert.match(seen, /guild\.example\/battles\/101/);
  assert.doesNotMatch(seen, /v1:battle:scout/);

  const officer = testRouter({ api, caps: { permissions: ['fights.view', 'intel.manage'] } });
  const asOfficer = fakeButton(battleOpen.encode({ battle: 101 })) as Fake;
  await officer.router.dispatch(asOfficer);
  assert.match(text(asOfficer.of('editReply')[0]), new RegExp(battleScout.encode({ battle: 101 })));

  const intelOff = testRouter({ api, caps: { permissions: ['fights.view', 'intel.manage'], disabled: ['intel'] } });
  const withoutIntel = fakeButton(battleOpen.encode({ battle: 101 })) as Fake;
  await intelOff.router.dispatch(withoutIntel);
  assert.doesNotMatch(text(withoutIntel.of('editReply')[0]), /v1:battle:scout/, 'no scout button when intel is off');
});

test('"Scout in Intel" checks the permission of whoever clicks, before scouting', async () => {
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
  assert.match(text(refused.last()), /intel\.manage/);

  const officer = testRouter({ api, caps: { permissions: ['intel.manage'] } });
  const allowed = fakeButton(battleScout.encode({ battle: 101 })) as Fake;
  await officer.router.dispatch(allowed);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['POST', 'api/intel/scouts/from-battle/101']]);
  assert.deepEqual(allowed.of('deferReply'), [{ flags: EPHEMERAL }], 'the result is private, the report stays');
  const result = text(allowed.of('editReply')[0]);
  assert.match(result, /Battle #101: 1 comp scouted/);
  assert.match(result, /\*\*Nebbia ZvZ\*\* · Nebbia · zvz · 20 players — new scout/);
  assert.match(result, /guild\.example\/intel\/opponents\/scouts\/77/);
});

test('"Scout in Intel" says the module is off before scouting', async () => {
  const api = new FakeActorApi().on('POST', 'api/intel/scouts/from-battle/{id}', []);
  const { router } = testRouter({ api, caps: { permissions: ['intel.manage'], disabled: ['intel'] } });
  const click = fakeButton(battleScout.encode({ battle: 101 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.calls, []);
  assert.match(text(click.last()), /The Intel module is not active/);
});

test('/battle scout explains a battle the backend has not stored yet', async () => {
  const api = new FakeActorApi().fail('POST', 'api/intel/scouts/from-battle/{id}', 404);
  const { router } = testRouter({ api, caps: { permissions: ['intel.manage'] } });
  const interaction = fakeCommand({ name: 'battle', sub: 'scout', options: { id: 555 } }) as Fake;
  await router.dispatch(interaction);
  assert.match(text(interaction.of('editReply')[0]), /Battle #555 is not stored yet/);
});

test('/battle scout with only friendly guilds has nothing to scout', async () => {
  const api = new FakeActorApi().on('POST', 'api/intel/scouts/from-battle/{id}', []);
  const { router } = testRouter({ api, caps: { permissions: ['intel.manage'] } });
  const interaction = fakeCommand({ name: 'battle', sub: 'scout', options: { id: 9 }, locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  assert.match(text(interaction.of('editReply')[0]), /Niente da registrare nella battaglia #9/);
});

test('/battle view answers in the member language with the report', async () => {
  const api = new FakeActorApi().on('GET', 'api/battles/{id}', battle(101, { outcome: null }));
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] }, publicLocale: 'en' });
  const interaction = fakeCommand({ name: 'battle', sub: 'view', options: { id: 101 }, locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /❔ Esito sconosciuto/, 'no outcome is never guessed');
  assert.match(reply, /Durata 18 min/);
  assert.match(reply, /Dettaglio sul sito/);
});
