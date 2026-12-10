import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { progressionBoardPage } from './index.js';

type Fake = Interaction & FakeRecord;

const FOXY = { id: '333333333333333333', username: 'foxy', globalName: 'Foxy' };
const SEASON = { id: 1, name: 'Winter', starts_at: '', ends_at: '', is_active: true };

function textOf(payload: unknown): string {
  return JSON.stringify(payload);
}

function snapshot(extra: Record<string, unknown> = {}) {
  return { season: SEASON, level: 11, xp: 5200, xp_to_next: 800, next_level_at: 6000, rank: 9, multiplier: '1.0', lifetime_xp: 5200, ...extra };
}

function adjustingApi(): FakeActorApi {
  return new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('POST', 'api/progression/users/{id}/adjust', snapshot());
}

test('/xp adjust adds XP and reports the new level', async () => {
  const api = adjustingApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
  const interaction = fakeCommand({
    name: 'xp',
    sub: 'adjust',
    options: { user: FOXY, mode: 'add', value: 500, reason: 'ZvZ organisation' },
    members: [FOXY.id],
  }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes()[1], { method: 'POST', path: 'api/progression/users/41/adjust', body: { reason: 'ZvZ organisation', add_xp: 500 } });
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /XP updated for <@333333333333333333>/);
  assert.match(text, /\*\*\+500 XP\*\* · reason “ZvZ organisation” · now level 11/);
});

test('/xp adjust sets a multiplier with an expiry', async () => {
  const api = adjustingApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
  const interaction = fakeCommand({
    name: 'xp',
    sub: 'adjust',
    options: { user: FOXY, mode: 'multiplier', value: 1.5, reason: 'event bonus', days: 7 },
    members: [FOXY.id],
    locale: 'it',
  }) as Fake;
  await router.dispatch(interaction);
  const body = api.writes()[1].body as Record<string, unknown>;
  assert.equal(body.set_multiplier, 1.5);
  assert.ok(Date.parse(String(body.multiplier_expires_at)) > Date.now() + 6 * 86_400_000);
  assert.match(textOf(interaction.of('editReply')[0]), /Moltiplicatore \*\*×1,5\*\* fino a <t:\d+:R>/);
});

for (const [mode, value, days] of [['add', 0, null], ['set', -5, null], ['level', 2.5, null], ['multiplier', 7, null], ['add', 10, 3]] as const) {
  test(`/xp adjust refuses ${mode}=${value}${days ? ` days=${days}` : ''} before writing anything`, async () => {
    const api = adjustingApi();
    const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
    const interaction = fakeCommand({
      name: 'xp',
      sub: 'adjust',
      options: { user: FOXY, mode, value, reason: 'x', days },
      members: [FOXY.id],
    }) as Fake;
    await router.dispatch(interaction);
    assert.deepEqual(api.calls, []);
    assert.match(textOf(interaction.of('editReply')[0]), /That value does not work/);
  });
}

test('/rank shows the caller, with the bar and the position out of the ranked members', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/progression/me', snapshot({ level: 14, xp: 8420, next_level_at: 10000, xp_to_next: 1580, rank: 6, multiplier: '1.2' }))
    .on('GET', 'api/progression/leaderboard', { items: [], total_items: 84, total_pages: 84, current_page: 1, limit: 1 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'] }, publicLocale: 'en' });
  const interaction = fakeCommand({ name: 'rank', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Stagione Winter/);
  assert.match(text, /<@100000000000000001> · livello 14/);
  // Italian groups thousands from five digits on (CLDR): 8420, 10.000.
  assert.match(text, /`██████████░░` 8420 \/ 10\.000 XP/);
  assert.match(text, /Posizione \*\*#6\*\* su 84 · moltiplicatore ×1,2/);
  assert.match(text, /1580 XP al livello 15/);
});

test('/rank shows the next guild rank with the XP still missing and the next pass reward', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/progression/me', snapshot({
      level: 14,
      xp: 8420,
      next_level_at: 10000,
      xp_to_next: 1580,
      next_guild_rank: { name: 'Veteran', min_level: 16, min_xp: 12000, discord_role_id: null },
      next_reward: { level: 15, title: 'Swift mount', kind: 'item' },
    }))
    .on('GET', 'api/progression/leaderboard', { items: [], total_items: 84, total_pages: 84, current_page: 1, limit: 1 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const interaction = fakeCommand({ name: 'rank' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /Next rank \*\*Veteran\*\* at level 16 · 3,580 XP to go/);
  assert.match(text, /Next reward \*\*Swift mount\*\* at level 15 · item/);

  const it = fakeCommand({ name: 'rank', locale: 'it' }) as Fake;
  await router.dispatch(it);
  const itText = textOf(it.of('editReply')[0]);
  assert.match(itText, /Prossimo grado \*\*Veteran\*\* al livello 16 · mancano 3580 XP/);
  assert.match(itText, /Prossima ricompensa \*\*Swift mount\*\* al livello 15 · oggetto/);
});

test('/rank leaves the rank and reward lines out at the top rank and with no reward ahead', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/progression/me', snapshot({ next_guild_rank: null, next_reward: null }))
    .on('GET', 'api/progression/leaderboard', { items: [], total_items: 30, total_pages: 30, current_page: 1, limit: 1 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const interaction = fakeCommand({ name: 'rank' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.doesNotMatch(text, /Next rank/);
  assert.doesNotMatch(text, /Next reward/);
});

test("/rank member: needs progression.adjust or warns.view, checked before the member row is touched", async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/progression/users/{id}', snapshot())
    .on('GET', 'api/progression/leaderboard', { items: [], total_items: 30, total_pages: 30, current_page: 1, limit: 1 });

  const plain = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const refused = fakeCommand({ name: 'rank', options: { member: FOXY }, members: [FOXY.id] }) as Fake;
  await plain.router.dispatch(refused);
  assert.match(textOf(refused.of('editReply')[0]), /🔒/);
  assert.match(textOf(refused.of('editReply')[0]), /progression\.adjust/);
  assert.equal(api.calls.length, 0, 'nothing read or written');

  const officer = testRouter({ api, caps: { permissions: ['progression.view', 'warns.view'] } });
  const allowed = fakeCommand({ name: 'rank', options: { member: FOXY }, members: [FOXY.id] }) as Fake;
  await officer.router.dispatch(allowed);
  assert.ok(api.calls.some((c) => c.path === 'api/progression/users/41'));
  assert.match(textOf(allowed.of('editReply')[0]), /<@333333333333333333> · level 11/);
});

function boardApi(items: Array<{ user_id: number; username: string; rank: number }>, me: Record<string, unknown>) {
  return new FakeActorApi()
    .on('GET', 'api/progression/leaderboard', (call) => ({
      items: items.map((i) => ({ ...i, xp: 20000 - i.rank * 1000, level: 20 - i.rank })),
      total_items: 45,
      total_pages: 5,
      current_page: call.params?.page,
      limit: 10,
    }))
    .on('GET', 'api/progression/me', snapshot(me));
}

test('/leaderboard always shows the caller, also off the page', async () => {
  const api = boardApi([{ user_id: 1, username: 'Kaelthar', rank: 1 }, { user_id: 2, username: 'Ombra', rank: 2 }, { user_id: 4, username: 'Liria', rank: 4 }], { rank: 37, level: 6, xp: 2100 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'], userId: 7 } });
  const interaction = fakeCommand({ name: 'leaderboard' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /Leaderboard · Season Winter/);
  assert.match(text, /🥇 \*\*Kaelthar\*\* · level 19/);
  assert.match(text, /4\. \*\*Liria\*\*/);
  assert.match(text, /\*\*37\. You\*\* · level 6 · 2,100 XP/);
  assert.match(text, /Page 1 of 5/);
});

test('/leaderboard marks the caller in place when they are on the page', async () => {
  const api = boardApi([{ user_id: 1, username: 'Kaelthar', rank: 1 }, { user_id: 7, username: 'Nyx', rank: 2 }], { rank: 2, level: 18, xp: 18000 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'], userId: 7 } });
  const interaction = fakeCommand({ name: 'leaderboard', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /\*\*2\. Tu\*\* · livello 18/);
  assert.doesNotMatch(text, /Nyx/);
  assert.equal(text.match(/\. Tu\*\*/g)?.length, 1, 'the caller is listed once');
});

test('the page buttons read the next page and replace the message', async () => {
  const api = boardApi([{ user_id: 11, username: 'Arden', rank: 11 }], { rank: 3, level: 17, xp: 17000 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'], userId: 7 } });
  const click = fakeButton(progressionBoardPage.encode({ page: 2 })) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls.find((c) => c.path === 'api/progression/leaderboard')?.params, { page: 2, limit: 10 });
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /Page 2 of 5/);
  assert.match(text, /v1:progression:board-page:1/);
  assert.match(text, /v1:progression:board-page:3/);
  assert.match(text, /\*\*3\. You\*\*/);
});
