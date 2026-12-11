import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import {
  progressionAdjustForm,
  progressionBoardMine,
  progressionBoardPage,
  progressionCard,
  progressionFix,
  progressionPick,
  progressionUndo,
} from './index.js';
import { BOARD_FIRST_PAGE_ID } from './view.js';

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
    .on('GET', 'api/progression/users/{id}', snapshot({ level: 9, xp: 4100, multiplier: '1.2' }))
    .on('POST', 'api/progression/users/{id}/adjust', snapshot());
}

function adjust(options: Record<string, unknown>, extra: Record<string, unknown> = {}): Fake {
  return fakeCommand({ name: 'xp', sub: 'adjust', options: { user: FOXY, ...options }, members: [FOXY.id], ...extra }) as Fake;
}

// ── /xp adjust ──────────────────────────────────────────────────────────────

test('/xp adjust adds XP and answers with Undo (the same XP removed) and the XP card', async () => {
  const api = adjustingApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
  const interaction = adjust({ mode: 'add', value: 500, reason: 'ZvZ organisation' });
  await router.dispatch(interaction);
  assert.deepEqual(api.writes()[1], { method: 'POST', path: 'api/progression/users/41/adjust', body: { reason: 'ZvZ organisation', add_xp: 500 } });
  assert.ok(!api.calls.some((c) => c.method === 'GET'), 'added XP is undone without reading first');
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⚔ XP · <@333333333333333333>/);
  assert.match(text, /### ✅ \+500 XP/);
  assert.match(text, /📝 “ZvZ organisation”/);
  assert.match(text, /📈 Now level \*\*11\*\* · 5,200 XP/);
  assert.match(text, new RegExp(progressionUndo.encode({ user: 41, discord: FOXY.id, kind: 'add', value: '-500' })));
  assert.match(text, new RegExp(progressionCard.encode({ user: 41, discord: FOXY.id })));
});

test('/xp adjust set reads the XP first, so Undo puts it back', async () => {
  const api = adjustingApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
  const interaction = adjust({ mode: 'set', value: 5200, reason: 'fix' });
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('editReply')[0]), new RegExp(progressionUndo.encode({ user: 41, discord: FOXY.id, kind: 'xp', value: '4100' })));
});

test('/xp adjust sets a multiplier with an expiry; Undo restores the multiplier before', async () => {
  const api = adjustingApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
  const interaction = adjust({ mode: 'multiplier', value: 1.5, reason: 'event bonus', days: 7 }, { locale: 'it' });
  await router.dispatch(interaction);
  const body = api.writes()[1].body as Record<string, unknown>;
  assert.equal(body.set_multiplier, 1.5);
  assert.ok(Date.parse(String(body.multiplier_expires_at)) > Date.now() + 6 * 86_400_000);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /✅ Moltiplicatore ×1,5/);
  assert.match(text, /⏳ Fino a <t:\d+:R> · 📝 «event bonus»/);
  assert.match(text, new RegExp(progressionUndo.encode({ user: 41, discord: FOXY.id, kind: 'mult', value: '1.2' })));
});

for (const [mode, value, days, title] of [
  ['add', 0, null, 'XP not valid'],
  ['set', -5, null, 'XP not valid'],
  ['level', 2.5, null, 'Level not valid'],
  ['multiplier', 7, null, 'Multiplier out of range'],
  ['add', 10, 3, 'Days without a multiplier'],
] as const) {
  test(`/xp adjust refuses ${mode}=${value}${days ? ` days=${days}` : ''} before writing anything, with Fix`, async () => {
    const api = adjustingApi();
    const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
    const interaction = adjust({ mode, value, reason: 'x', days });
    await router.dispatch(interaction);
    assert.deepEqual(api.calls, []);
    const text = textOf(interaction.of('editReply')[0]);
    assert.match(text, new RegExp(`⚠️ ${title}`));
    assert.match(text, new RegExp(progressionFix.encode({ discord: FOXY.id, username: 'foxy', member: true, mode })));
  });
}

test('"✏️ Fix" opens the adjust form with the mode picked, and the form adjusts', async () => {
  const api = adjustingApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] } });
  const fix = fakeButton(progressionFix.encode({ discord: FOXY.id, username: 'foxy', member: true, mode: 'multiplier' })) as Fake;
  await router.dispatch(fix);
  const [form] = fix.of('showModal') as Array<{ custom_id: string; title: string }>;
  assert.equal(form.custom_id, progressionAdjustForm.encode({ discord: FOXY.id, username: 'foxy', member: true }));
  assert.match(textOf(form), /"value":"multiplier","default":true/);
  assert.equal(api.calls.length, 0);

  const submit = fakeModal(form.custom_id, { mode: ['multiplier'], value: '1,5', reason: ' bonus ', days: '' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes()[1].body, { reason: 'bonus', set_multiplier: 1.5 });

  const wrong = fakeModal(form.custom_id, { mode: ['multiplier'], value: 'lots', reason: 'x', days: '' }) as Fake;
  const again = testRouter({ api: adjustingApi(), caps: { permissions: ['progression.adjust'] } });
  await again.router.dispatch(wrong);
  assert.equal(again.api.calls.length, 0);
  assert.match(textOf(wrong.of('editReply')[0]), /Multiplier out of range/);
});

test('"↩ Undo" writes the previous value back and replaces the confirmation', async () => {
  const api = new FakeActorApi().on('POST', 'api/progression/users/{id}/adjust', snapshot({ xp: 4100, level: 9 }));
  const { router } = testRouter({ api, caps: { permissions: ['progression.adjust'] }, publicLocale: 'it' });
  const click = fakeButton(progressionUndo.encode({ user: 41, discord: FOXY.id, kind: 'xp', value: '4100' })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes(), [
    { method: 'POST', path: 'api/progression/users/41/adjust', body: { reason: 'Annullata una modifica fatta da Discord', set_xp: 4100 } },
  ]);
  assert.equal(click.of('deferUpdate').length, 1);
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /↩ Change undone/);
  assert.match(text, /Now level \*\*9\*\* · 4,100 XP/);

  const add = testRouter({ api: new FakeActorApi().on('POST', 'api/progression/users/{id}/adjust', snapshot()), caps: { permissions: ['progression.adjust'] } });
  await add.router.dispatch(fakeButton(progressionUndo.encode({ user: 41, discord: FOXY.id, kind: 'add', value: '-500' })) as Fake);
  assert.equal((add.api.writes()[0].body as Record<string, unknown>).add_xp, -500);
});

// ── XP card ─────────────────────────────────────────────────────────────────

function cardApi(me: Record<string, unknown>): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/progression/me', snapshot(me))
    .on('GET', 'api/progression/users/{id}', snapshot())
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/progression/leaderboard', { items: [], total_items: 84, total_pages: 84, current_page: 1, limit: 1 });
}

test('the XP card shows the reader: level and position, the bar, the multiplier and what is left', async () => {
  const api = cardApi({ level: 14, xp: 8420, next_level_at: 10000, xp_to_next: 1580, rank: 6, multiplier: '1.2' });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'], userId: 7 } });
  const click = fakeButton(progressionCard.encode({ user: 0, discord: '100000000000000001' }), { locale: 'it' }) as Fake;
  await router.dispatch(click);
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Stagione Winter/);
  assert.match(text, /## 📈 <@100000000000000001>/);
  assert.match(text, /### Livello 14 · #6 su 84/);
  // Italian groups thousands from five digits on (CLDR): 8420, 10.000.
  assert.match(text, /`██████████░░` 8420 \/ 10\.000 XP/);
  assert.match(text, /-# Moltiplicatore ×1,2 · 1580 XP al livello 15/);
  assert.match(text, new RegExp(BOARD_FIRST_PAGE_ID));
  assert.match(text, /guild\.example\/users\/7/);
});

test('the leaderboard button id other modules use is the real first page', () => {
  assert.equal(BOARD_FIRST_PAGE_ID, progressionBoardPage.encode({ page: 1 }));
});

test('the XP card shows the next guild rank with the XP still missing and the next pass reward', async () => {
  const api = cardApi({
    level: 14,
    xp: 8420,
    next_level_at: 10000,
    xp_to_next: 1580,
    next_guild_rank: { name: 'Veteran', min_level: 16, min_xp: 12000, discord_role_id: null },
    next_reward: { level: 15, title: 'Swift mount', kind: 'item' },
  });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const click = fakeButton(progressionCard.encode({ user: 0, discord: '100000000000000001' })) as Fake;
  await router.dispatch(click);
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /🎖️ Next rank \*\*Veteran\*\* · level 16 · 3,580 XP to go/);
  assert.match(text, /🎁 Next reward \*\*Swift mount\*\* · level 15/);
});

test('the XP card leaves the rank and reward lines out with nothing ahead', async () => {
  const api = cardApi({ next_guild_rank: null, next_reward: null });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const click = fakeButton(progressionCard.encode({ user: 0, discord: '100000000000000001' })) as Fake;
  await router.dispatch(click);
  const text = textOf(click.of('editReply')[0]);
  assert.doesNotMatch(text, /Next rank|Next reward/);
});

test("another member's XP card needs progression.adjust or warns.view, checked before anything is read", async () => {
  const api = cardApi({});
  const plain = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const refused = fakeButton(progressionCard.encode({ user: 41, discord: FOXY.id })) as Fake;
  await plain.router.dispatch(refused);
  assert.match(textOf(refused.of('editReply')[0]), /🔒/);
  assert.match(textOf(refused.of('editReply')[0]), /progression\.adjust/);
  assert.equal(api.calls.length, 0, 'nothing read or written');

  const officer = testRouter({ api, caps: { permissions: ['progression.view', 'warns.view'] } });
  const allowed = fakeButton(progressionCard.encode({ user: 41, discord: FOXY.id })) as Fake;
  await officer.router.dispatch(allowed);
  assert.ok(api.calls.some((c) => c.path === 'api/progression/users/41'));
  assert.match(textOf(allowed.of('editReply')[0]), /## 📈 <@333333333333333333>/);
});

function withMembers<T extends Fake>(interaction: T, members: Array<{ id: string; username: string }>): T {
  const guild = {
    id: '300000000000000001',
    members: {
      fetch: async (id: string) => {
        const found = members.find((m) => m.id === id);
        if (!found) throw new Error('Unknown Member');
        return { id, user: { id, username: found.username, bot: false } };
      },
    },
  };
  return Object.assign(interaction, { guild });
}

test("the leaderboard's member picker opens another member's card for officers only", async () => {
  const api = cardApi({});
  const plain = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const refused = withMembers(fakeSelect(progressionPick.encode({}), [FOXY.id]) as Fake, [FOXY]);
  await plain.router.dispatch(refused);
  assert.match(textOf(refused.of('editReply')[0]), /🔒/);
  assert.equal(api.calls.length, 0);

  const officer = testRouter({ api, caps: { permissions: ['progression.view', 'progression.adjust'] } });
  const picked = withMembers(fakeSelect(progressionPick.encode({}), [FOXY.id]) as Fake, [FOXY]);
  await officer.router.dispatch(picked);
  assert.deepEqual(api.writes().map((c) => c.body), [{ discord_id: FOXY.id, username: 'foxy' }]);
  assert.match(textOf(picked.of('editReply')[0]), /## 📈 <@333333333333333333>/);

  const self = testRouter({ api: cardApi({}), caps: { permissions: ['progression.view'] } });
  const mine = withMembers(fakeSelect(progressionPick.encode({}), ['100000000000000001']) as Fake, []);
  await self.router.dispatch(mine);
  assert.match(textOf(mine.of('editReply')[0]), /## 📈 <@100000000000000001>/, 'picking yourself needs nothing more');
});

// ── /leaderboard ────────────────────────────────────────────────────────────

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

test('/leaderboard always shows the caller, also off the page, with "My position"', async () => {
  const api = boardApi([{ user_id: 1, username: 'Kaelthar', rank: 1 }, { user_id: 2, username: 'Ombra', rank: 2 }, { user_id: 4, username: 'Liria', rank: 4 }], { rank: 37, level: 6, xp: 2100 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'], userId: 7 } });
  const interaction = fakeCommand({ name: 'leaderboard' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Leaderboard · Season Winter/);
  assert.match(text, /## 🏆 Leaderboard/);
  assert.match(text, /🥇 \*\*Kaelthar\*\* · lv 19/);
  assert.match(text, /`4` \*\*Liria\*\*/);
  assert.match(text, /👉 `37` \*\*You\*\* · lv 6 · 2,100 XP/);
  assert.match(text, /Page 1 of 5/);
  assert.match(text, new RegExp(progressionBoardMine.encode({})));
  assert.doesNotMatch(text, /v1:progression:pick/, 'the member picker is for officers');
});

test('/leaderboard marks the caller in place when they are on the page', async () => {
  const api = boardApi([{ user_id: 1, username: 'Kaelthar', rank: 1 }, { user_id: 7, username: 'Nyx', rank: 2 }], { rank: 2, level: 18, xp: 18000 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view', 'progression.adjust'], userId: 7 } });
  const interaction = fakeCommand({ name: 'leaderboard', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /👉 `2` \*\*Tu\*\* · lv 18/);
  assert.doesNotMatch(text, /Nyx/);
  assert.equal(text.match(/\*\*Tu\*\*/g)?.length, 1, 'the caller is listed once');
  assert.doesNotMatch(text, /board-mine/, '"My position" only when off the page');
  assert.match(text, new RegExp(progressionPick.encode({})));
});

test('"My position" jumps to the page with the caller', async () => {
  const api = boardApi([{ user_id: 7, username: 'Nyx', rank: 37 }], { rank: 37, level: 6, xp: 2100 });
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'], userId: 7 } });
  const click = fakeButton(progressionBoardMine.encode({})) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls.find((c) => c.path === 'api/progression/leaderboard')?.params, { page: 4, limit: 10 });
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
  assert.match(text, /👉 `3` \*\*You\*\*/);
});
