import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeCommand, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { windowParams } from './api.js';
import { intelPeriod, intelScout } from './index.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;
const REK = { id: '222222222222222222', username: 'rek' };

function text(payload: unknown): string {
  return JSON.stringify(payload);
}

const OVERVIEW = {
  fights: 4, wins: 3, losses: 1, win_rate: 75, kills: 120, deaths: 60, kill_death_ratio: 2, kill_fame: 45_200_000,
  silver_lost: 12_000_000, avg_item_power: 1320, enemy_avg_item_power: 1290, item_power_delta: 30, win_streak: 2,
  attributed_fights: 3, best_fight: null, worst_fight: null,
};

const REPORT = {
  from: '2026-11-02T00:00:00Z',
  to: '2026-12-02T00:00:00Z',
  overview: OVERVIEW,
  enemies: [{ scouted_comp_id: 77, name: 'Nebbia ZvZ', opponent_guild_name: 'Nebbia', category: 'zvz', player_count: 20, wins: 3, losses: 1, threat_score: 80, last_seen: '2026-12-02T20:40:00Z' }],
};

const PLAYER = {
  user_id: 41, username: 'rek', albion_name: null, role: 'Member', is_officer: false, linked: false,
  from: '2026-11-02T00:00:00Z', to: '2026-12-02T00:00:00Z', win_streak: 0, recent_fights: [],
  weekly: [{ week_start: '2026-11-23', fights: 0, wins: 0, losses: 0, win_rate: 0, kills: 0, deaths: 0, kill_fame: 0, silver_lost: 0 }],
  member: { user_id: 41, username: 'rek', fights: 0, kills: 0, deaths: 0, kill_death_ratio: 0, kill_fame: 0, silver_lost: 0, events_signed: 2, fill_rate: 50 },
};

test('/intel without a user reads the default window and answers privately with the guild report', async () => {
  const api = new FakeActorApi().on('GET', 'api/intel/report', REPORT);
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const interaction = fakeCommand({ name: 'intel' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => [c.method, c.path, c.params]), [['GET', 'api/intel/report', undefined]]);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /## 📊 Guild report/);
  assert.match(reply, /⚔️ Fights \*\*4\*\* · 🏆 \*\*3\*\* · 💀 \*\*1\*\* · \*\*75%\*\*/);
  assert.match(reply, /\*\*Nebbia ZvZ\*\* \(Nebbia\) · 3–1/);
  assert.match(reply, new RegExp(`"custom_id":"${intelPeriod.encode({ user: 0 })}"`));
  assert.match(reply, /"label":"30 days","value":"30","default":true/);
  assert.match(reply, new RegExp(`"custom_id":"${intelScout.encode({})}"`));
  assert.match(reply, /"label":"Nebbia ZvZ","value":"77"/);
});

test('/intel with a user resolves the member, then shows their record', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/intel/players/{id}', PLAYER);
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const interaction = fakeCommand({ name: 'intel', options: { user: REK }, members: [REK.id], locale: 'it' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => c.path), ['api/members/ensure', 'api/intel/players/41']);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /## 📊 rek/);
  assert.match(reply, /Nessun personaggio collegato/);
  assert.match(reply, /guild\.example\/intel\/players\/41/);
  assert.match(reply, new RegExp(`"custom_id":"${intelPeriod.encode({ user: 41 })}"`));
});

test('/intel with someone outside the server answers without asking the backend', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const interaction = fakeCommand({ name: 'intel', options: { user: REK }, members: [] }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls, []);
  assert.match(text(interaction.of('editReply')[0]), /is not in this server/);
});

test('/intel refuses a member without intel.report.view before reading', async () => {
  const api = new FakeActorApi().on('GET', 'api/intel/report', REPORT);
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'intel' }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls, []);
  assert.match(text(interaction.last()), /intel\.report\.view/);
});

test('the period select reads the guild report over the picked window, in place', async () => {
  const api = new FakeActorApi().on('GET', 'api/intel/report', { ...REPORT, overview: { ...OVERVIEW, fights: 0 }, enemies: [] });
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const pick = fakeSelect(intelPeriod.encode({ user: 0 }), ['7']) as Fake;
  await router.dispatch(pick);

  assert.equal(pick.responses[0].kind, 'deferUpdate');
  const [call] = api.calls;
  assert.equal(call.path, 'api/intel/report');
  assert.match(String(call.params?.from), /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/, 'from midnight UTC');
  const updated = text(pick.of('editReply')[0]);
  assert.match(updated, /No fights in the last 7 days/);
  assert.match(updated, /"label":"7 days","value":"7","default":true/);
});

test('the period select of a member report keeps the member', async () => {
  const api = new FakeActorApi().on('GET', 'api/intel/players/{id}', PLAYER);
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const pick = fakeSelect(intelPeriod.encode({ user: 41 }), ['90']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.calls.map((c) => c.path), ['api/intel/players/41']);
  assert.ok(api.calls[0].params?.from, 'a 90-day window');
  assert.match(text(pick.of('editReply')[0]), /"label":"90 days","value":"90","default":true/);
});

test('the period select refuses a member without intel.report.view before reading', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const pick = fakeSelect(intelPeriod.encode({ user: 0 }), ['7']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.calls, []);
  assert.match(text(pick.last()), /intel\.report\.view/);
});

test('the default window sends no dates; the others start at midnight UTC', () => {
  const now = Date.parse('2026-12-11T15:30:00Z');
  assert.equal(windowParams(30, now), undefined);
  assert.deepEqual(windowParams(7, now), { from: '2026-12-04T00:00:00.000Z' });
  assert.deepEqual(windowParams(90, now), { from: '2026-09-12T00:00:00.000Z' });
});

test('"Open a threat" shows the scouted comp privately', async () => {
  const api = new FakeActorApi().on('GET', 'api/intel/scouts/{id}', {
    id: 77, name: 'Nebbia ZvZ', opponent_guild_name: 'Nebbia', category: 'zvz', player_count: 20, avg_ip: 1290,
    first_seen_at: '2026-11-20T20:00:00Z', saved_at: '2026-12-02T20:40:00Z', full_weapon_coverage: true, is_archived: false,
    source_battle_count: 2, threat_score: 22, weapon_sample_size: 20, roles: { Healer: 4 }, weapons: { Mace: 2 },
    fingerprint: 'x', matchup_coverage: {}, matchups: [], players: [], source_battle_ids: [1], recommended_counter: null,
  });
  const { router } = testRouter({ api, caps: { permissions: ['intel.create'] } });
  const pick = fakeSelect(intelScout.encode({}), ['77']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(pick.of('deferReply'), [{ flags: EPHEMERAL }]);
  assert.deepEqual(api.calls.map((c) => c.path), ['api/intel/scouts/77']);
  const reply = text(pick.of('editReply')[0]);
  assert.match(reply, /## 🕵️ Nebbia ZvZ/);
  assert.match(reply, /\*\*Roles\*\* Healer 4/);
  assert.match(reply, /guild\.example\/intel\/opponents\/scouts\/77/);
});

test('"Open a threat" refuses a member with neither report nor scout rights', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['fights.view'] } });
  const pick = fakeSelect(intelScout.encode({}), ['77']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.calls, []);
  assert.match(text(pick.last()), /🔒/);
});
