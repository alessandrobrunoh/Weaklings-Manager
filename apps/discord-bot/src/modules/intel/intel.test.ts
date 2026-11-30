import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeCommand, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';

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

test('/intel report reads the default window and answers privately with a link to the report', async () => {
  const api = new FakeActorApi().on('GET', 'api/intel/report', {
    from: '2026-11-02T00:00:00Z',
    to: '2026-12-02T00:00:00Z',
    overview: OVERVIEW,
    enemies: [{ scouted_comp_id: 77, name: 'Nebbia ZvZ', opponent_guild_name: 'Nebbia', category: 'zvz', player_count: 20, wins: 3, losses: 1, threat_score: 80, last_seen: '2026-12-02T20:40:00Z' }],
  });
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const interaction = fakeCommand({ name: 'intel', sub: 'report' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => [c.method, c.path, c.params]), [['GET', 'api/intel/report', undefined]]);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /Fights \*\*4\*\* · won \*\*3\*\*, lost \*\*1\*\* · win rate \*\*75%\*\*/);
  assert.match(reply, /\*\*Nebbia ZvZ\*\* \(Nebbia\) · 3–1/);
  assert.match(reply, /guild\.example\/intel"/);
});

test('/intel player resolves the member, then shows their record', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/intel/players/{id}', {
      user_id: 41, username: 'rek', albion_name: null, role: 'Member', is_officer: false, linked: false,
      from: '2026-11-02T00:00:00Z', to: '2026-12-02T00:00:00Z', win_streak: 0, recent_fights: [],
      weekly: [{ week_start: '2026-11-23', fights: 0, wins: 0, losses: 0, win_rate: 0, kills: 0, deaths: 0, kill_fame: 0, silver_lost: 0 }],
      member: { user_id: 41, username: 'rek', fights: 0, kills: 0, deaths: 0, kill_death_ratio: 0, kill_fame: 0, silver_lost: 0, events_signed: 2, fill_rate: 50 },
    });
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const interaction = fakeCommand({ name: 'intel', sub: 'player', options: { user: REK }, members: [REK.id], locale: 'it' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => c.path), ['api/members/ensure', 'api/intel/players/41']);
  const reply = text(interaction.of('editReply')[0]);
  assert.match(reply, /### rek · /);
  assert.match(reply, /Nessuno scontro in questo periodo/);
  assert.match(reply, /Nessun personaggio Albion collegato/);
  assert.match(reply, /guild\.example\/intel\/players\/41/);
});

test('/intel player refuses someone outside the server without asking the backend', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['intel.report.view'] } });
  const interaction = fakeCommand({ name: 'intel', sub: 'player', options: { user: REK }, members: [] }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls, []);
  assert.match(text(interaction.of('editReply')[0]), /is not in this server/);
});
