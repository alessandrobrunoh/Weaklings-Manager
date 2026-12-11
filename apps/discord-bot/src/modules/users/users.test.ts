import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, fakeUserMenu, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import {
  meEvents,
  meVod,
  meVodForm,
  meVodSubmit,
  meXp,
  usersBlock,
  usersBlockForm,
  usersCard,
  usersRolesOpen,
  usersRolesPick,
  usersUnblock,
  usersWeaponCert,
  usersWeaponPick,
  usersWeaponSet,
  usersWeaponsOpen,
} from './index.js';
import { certValue } from './view.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;
const ME_ID = '100000000000000001';
const REK = { id: '222222222222222222', username: 'rek', globalName: 'Rek' };
const IDS = { user: 41, discord: REK.id };
const HALLOWFALL = 'weapon:2H_HOLYSTAFF_HELL';

function textOf(payload: unknown): string {
  return JSON.stringify(payload);
}

function confirmIdOf(payload: unknown): string {
  return textOf(payload).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];
}

function role(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { role_id: id, role_name: name, priority: 10, discord_role_id: `9${id}`, is_default: false, is_staff: false, grants_staff: false, held: false, assignable: true, ...extra };
}

function rolesDoc(held: string[]) {
  return {
    discord_id: REK.id,
    highest_role: 'Member',
    roles: [
      role('member', 'Member', { priority: 1, held: held.includes('member') }),
      role('officer', 'Officer', { priority: 50, held: held.includes('officer') }),
      role('bank', 'Bank', { priority: 20, discord_role_id: null, held: held.includes('bank') }),
      role('staff', 'Staff', { priority: 99, is_staff: true, assignable: false, held: true }),
    ],
  };
}

function meApi(): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/users/me', { id: 7, username: 'officer', role: 'Officer', blocked: false })
    .on('GET', 'api/albion/link/me', { linked: true, albion_player_id: 'aPngkjfLT2CGiZoWXLr8UQ', albion_player_name: 'NyxAO' })
    .on('GET', 'api/bank/balance', { user_id: 7, pending_total: 12_450_000, pending_count: 3, requested_total: 0, requested_count: 0 })
    .on('GET', 'api/progression/me', { season: { id: 1, name: 'Winter' }, level: 14, xp: 8420, xp_to_next: 1580, next_level_at: 10000, rank: 6, multiplier: '1.2', lifetime_xp: 9000 })
    .on('GET', 'api/progression/leaderboard', { items: [], total_items: 84, total_pages: 84, current_page: 1, limit: 1 })
    .on('GET', 'api/users/me/metrics', { next_event_title: 'ZvZ Wednesday', next_event_at: '2026-12-02T20:00:00Z', attendance_rate: 72.4, attendance_streak: 4 })
    .on('GET', 'api/events', { items: [{ id: 3, title: 'ZvZ Wednesday', start_time_utc: '2026-12-02T20:00:00Z' }], total_items: 1, total_pages: 1, current_page: 1, limit: 5 })
    .on('GET', 'api/vods/me', [{ id: 2, url: 'https://youtu.be/abc', created_at: '2026-11-20T10:00:00Z', user_id: 7, season_id: 1 }])
    .on('GET', 'api/warns', { items: [], total_items: 0, total_pages: 1, current_page: 1, limit: 1 });
}

// ── /me ─────────────────────────────────────────────────────────────────────

test('/me and its buttons are always private and only read', async () => {
  const caps = { permissions: ['progression.view', 'vod.submit', 'events.view'] };
  for (const interaction of [
    fakeCommand({ name: 'me' }) as Fake,
    fakeButton(meXp.encode({})) as Fake,
    fakeButton(meEvents.encode({})) as Fake,
    fakeButton(meVod.encode({})) as Fake,
  ]) {
    const api = meApi();
    const { router } = testRouter({ api, caps });
    await router.dispatch(interaction);
    assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }], 'deferred privately');
    assert.equal(interaction.of('followUp').length, 0, 'nothing posted to the channel');
    assert.equal(interaction.of('editReply').length, 1);
    assert.doesNotMatch(textOf(interaction.of('editReply')[0]), /Something went wrong/);
    assert.deepEqual(api.writes(), [], '/me only reads');
  }
});

test('/me sums up bank, season, next event and warns, each with its button', async () => {
  const api = meApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.view', 'warns.view'] } });
  const interaction = fakeCommand({ name: 'me' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Profile/);
  assert.match(text, /### NyxAO · Officer/);
  assert.match(text, /💰 \*\*12,450,000\*\* silver/);
  assert.match(text, /📈 Level \*\*14\*\* · #6/);
  assert.match(text, /🗓️ ZvZ Wednesday <t:\d+:R>/);
  assert.match(text, /⚠️ No warns/);
  for (const id of ['v1:bank:open', meXp.encode({}), meEvents.encode({}), meVod.encode({})]) assert.match(text, new RegExp(`"${id}"`));
  assert.match(text, /guild\.example\/profile/);
  assert.doesNotMatch(text, /`\/bank/, 'no "use /command" footer');
  assert.deepEqual(api.calls.find((c) => c.path === 'api/warns')?.params, { user_id: 7, revoked: false, page: 1, limit: 1 });
});

test('/me leaves out warns for a member who cannot read them, and the buttons of switched-off modules', async () => {
  const api = meApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'], disabled: ['bank'] } });
  const interaction = fakeCommand({ name: 'me', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.doesNotMatch(text, /warn/i);
  assert.doesNotMatch(text, /v1:bank:open|💰/);
  assert.match(text, /📈 Livello \*\*14\*\*/);
  assert.ok(!api.calls.some((c) => c.path === 'api/warns' || c.path === 'api/bank/balance'));
});

test('without a character the first button links one on the website', async () => {
  const api = meApi().on('GET', 'api/albion/link/me', { linked: false });
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'me' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /### No character linked/);
  assert.match(text, /"label":"🔗 Link character","url":"https:\/\/guild\.example\/profile"/);
});

test('"📈 XP" shows the rank, "🗓️ Events" links each event to its signup page', async () => {
  const { router } = testRouter({ api: meApi(), caps: { permissions: ['progression.view', 'events.view'] } });
  const xp = fakeButton(meXp.encode({})) as Fake;
  await router.dispatch(xp);
  assert.match(textOf(xp.of('editReply')[0]), /level 14/i);

  const events = fakeButton(meEvents.encode({})) as Fake;
  await router.dispatch(events);
  const text = textOf(events.of('editReply')[0]);
  assert.match(text, /### ⏳ Next: \*\*ZvZ Wednesday\*\* <t:\d+:R>/);
  assert.match(text, /✅ Attendance \*\*72%\*\* · 🔥 streak of \*\*4\*\*/);
  assert.match(text, /guild\.example\/events\/3/);
});

test('"🎬 VOD" lists the VODs with "Submit a VOD"; the form works only in the member\'s own forum post', async () => {
  const api = meApi()
    .on('GET', 'api/progression/settings', { vod_forum_channel_id: '600000000000000001' })
    .on('POST', 'api/vods', { id: 9 });
  const { router } = testRouter({ api, caps: { permissions: ['vod.submit'] } });
  const list = fakeButton(meVod.encode({})) as Fake;
  await router.dispatch(list);
  assert.match(textOf(list.of('editReply')[0]), new RegExp(meVodSubmit.encode({})));

  const away = fakeButton(meVodSubmit.encode({})) as Fake;
  await router.dispatch(away);
  assert.equal(away.of('showModal').length, 0);
  assert.match(textOf(away.of('reply')[0]), /<#600000000000000001>/);

  const post = { id: '700000000000000001', thread: true, parentId: '600000000000000001', ownerId: ME_ID };
  const here = fakeButton(meVodSubmit.encode({}), { channel: post }) as Fake;
  await router.dispatch(here);
  assert.equal((here.of('showModal')[0] as { custom_id: string }).custom_id, meVodForm.encode({}));

  const submit = fakeModal(meVodForm.encode({}), { url: 'https://youtu.be/xyz' }, { channel: post }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [[
    'api/vods',
    { url: 'https://youtu.be/xyz', discord_thread_id: post.id, discord_message_id: '', forum_channel_id: post.parentId, thread_owner_discord_id: ME_ID },
  ]]);
  assert.match(textOf(submit.of('editReply')[0]), /VOD submitted/);
});

// ── /member ─────────────────────────────────────────────────────────────────

function cardApi(profile: Record<string, unknown> = {}): FakeActorApi {
  return new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/users/{id}', { id: 41, username: 'rek', role: 'Member', blocked: false, ...profile })
    .on('GET', 'api/albion/link/users/{id}', { linked: true, albion_player_name: 'RekAO' });
}

test('/member shows the card with the actions the officer may take', async () => {
  const api = cardApi();
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });
  const interaction = fakeCommand({ name: 'member', options: { user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Member/);
  assert.match(text, new RegExp(`## 🧑 <@${REK.id}>`));
  assert.match(text, /### RekAO · Member/);
  assert.match(text, new RegExp(usersRolesOpen.encode(IDS)));
  assert.match(text, new RegExp(usersBlock.encode(IDS)));
  assert.doesNotMatch(text, /member:weapons/, 'no weapons button without users.weapons.certify');
  assert.doesNotMatch(text, /\/warn/, 'no "use /warn" hint');
  assert.ok(!api.calls.some((c) => ['api/warns', 'api/bank/balance'].includes(c.path) || c.path.startsWith('api/progression')), 'reads only what the officer may see');
});

test('/member for a certifier only: the card with Weapons and nothing to manage', async () => {
  const { router } = testRouter({ api: cardApi(), caps: { permissions: ['users.weapons.certify'] } });
  const interaction = fakeCommand({ name: 'member', options: { user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, new RegExp(usersWeaponsOpen.encode(IDS)));
  assert.doesNotMatch(text, /member:roles|member:block|member:unblock/);
});

test('Apps → Member is the same card, and refuses someone outside the server without a call', async () => {
  const api = cardApi({ blocked: true, blocked_by: 'Kaelthar', blocked_at: '2026-11-01T00:00:00Z', blocked_reason: 'spam' });
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage', 'users.weapons.certify'] } });
  const menu = fakeUserMenu({ name: 'Profile', target: REK }) as Fake;
  await router.dispatch(menu);
  assert.deepEqual(menu.of('deferReply'), [{ flags: EPHEMERAL }]);
  const text = textOf(menu.of('editReply')[0]);
  assert.match(text, /Member · Blocked/);
  assert.match(text, /🔒 By Kaelthar <t:\d+:R> · «spam»/);
  assert.match(text, new RegExp(`"style":3,"label":"🔓 Unblock","custom_id":"${usersUnblock.encode(IDS)}"`));
  assert.match(text, /v1:member:weapons:41:/);

  const outsideApi = new FakeActorApi();
  const outside = testRouter({ api: outsideApi, caps: { permissions: ['roles.manage'] } });
  const away = fakeUserMenu({ name: 'Profile', target: REK, targetIsMember: false }) as Fake;
  await outside.router.dispatch(away);
  assert.match(textOf(away.of('editReply')[0]), /is not in this server/);
  assert.equal(outsideApi.calls.length, 0);
});

test('the "Roles" multi-select adds and removes to match the pick, and says what changed', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/users/{id}/roles', rolesDoc(['member', 'bank']))
    .on('POST', 'api/users/{id}/roles', rolesDoc(['member', 'bank', 'officer']))
    .on('DELETE', 'api/users/{id}/roles/{role}', rolesDoc(['member', 'officer']));
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });

  const open = fakeButton(usersRolesOpen.encode(IDS)) as Fake;
  await router.dispatch(open);
  const view = textOf(open.of('editReply')[0]);
  assert.match(view, /⚔ Member · Roles/);
  assert.match(view, /🔒 \*\*Staff\*\* · automatic/);
  assert.match(view, /"min_values":0/);
  assert.match(view, /"value":"member","description":"[^"]+","default":true/);
  assert.match(view, /"value":"bank","description":"[^"]+","default":true/);
  assert.match(view, /"value":"officer","description":"[^"]+"\}/);
  assert.doesNotMatch(view, /"value":"staff"/, 'the automatic staff role is not offered');

  const pick = fakeSelect(usersRolesPick.encode({ ...IDS, mode: 'set' }), ['member', 'officer']) as Fake;
  await router.dispatch(pick);
  assert.equal(pick.of('deferUpdate').length, 1, 'the select updates the message in place');
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [
    ['POST', 'api/users/41/roles'],
    ['DELETE', 'api/users/41/roles/bank'],
  ]);
  const text = textOf(pick.of('editReply')[0]);
  assert.match(text, /➕ \*\*Officer\*\* · ➖ \*\*Bank\*\*/);
  assert.match(text, /"value":"officer","description":"[^"]+","default":true/, 'the select stays open with the new state');
});

test('a role select posted by the old /member roles add only adds', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/users/{id}/roles', rolesDoc(['member']))
    .on('POST', 'api/users/{id}/roles', rolesDoc(['member', 'officer']));
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });
  const pick = fakeSelect(usersRolesPick.encode({ ...IDS, mode: 'add' }), ['officer']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path, c.body]), [['POST', 'api/users/41/roles', { role_id: 'officer' }]]);
});

test('Block asks for a reason, then for confirmation, before anything is written', async () => {
  const api = new FakeActorApi().on('POST', 'api/users/{id}/block', null);
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });

  const open = fakeButton(usersBlock.encode(IDS)) as Fake;
  await router.dispatch(open);
  assert.equal((open.of('showModal')[0] as { custom_id: string }).custom_id, usersBlockForm.encode(IDS));

  const submit = fakeModal(usersBlockForm.encode(IDS), { reason: 'spam' }) as Fake;
  await router.dispatch(submit);
  const prompt = submit.of('reply')[0];
  assert.ok((prompt as { flags: number }).flags & EPHEMERAL);
  assert.match(textOf(prompt), /Block <@222222222222222222>\?/);
  assert.match(textOf(prompt), /no kick, no ban/);
  assert.equal(api.calls.length, 0, 'the prompt sends nothing');

  const click = fakeButton(confirmIdOf(prompt)) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/users/41/block', { reason: 'spam' }]]);
  const done = textOf(click.of('editReply')[0]);
  assert.match(done, /🔒 <@222222222222222222> is blocked/);
  assert.match(done, new RegExp(usersUnblock.encode(IDS)), '"Undo" right away');
});

test('Unblock asks for confirmation; "Back" changes nothing; done offers the card again', async () => {
  const api = cardApi().on('DELETE', 'api/users/{id}/block', null);
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });

  const unblock = fakeButton(usersUnblock.encode(IDS)) as Fake;
  await router.dispatch(unblock);
  assert.match(textOf(unblock.of('reply')[0]), /Unblock <@222222222222222222>\?/);
  const cancel = textOf(unblock.of('reply')[0]).match(/v1:fw:cancel:[0-9a-f]{16}/)![0];
  await router.dispatch(fakeButton(cancel) as Fake);
  assert.equal(api.writes().length, 0, '"Back" changes nothing');

  const again = fakeButton(usersUnblock.encode(IDS)) as Fake;
  await router.dispatch(again);
  const click = fakeButton(confirmIdOf(again.of('reply')[0])) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['DELETE', 'api/users/41/block']]);
  assert.match(textOf(click.of('editReply')[0]), new RegExp(usersCard.encode(IDS)));

  const card = fakeButton(usersCard.encode(IDS)) as Fake;
  await router.dispatch(card);
  assert.match(textOf(card.of('editReply')[0]), /### RekAO · Member/);
});

const WEAPONS = [
  { weapon_key: HALLOWFALL, weapon_name: 'Hallowfall', proficiency: 'basic', locked: false, certified: false, updated_at: '' },
  { weapon_key: 'weapon:2H_POLEHAMMER', weapon_name: 'Polehammer', proficiency: 'main', locked: true, certified: false, updated_at: '' },
];

test('Weapons: pick a weapon, then certify it with a button', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/users/{id}/weapons', WEAPONS)
    .on('PUT', 'api/users/{id}/weapons/certification', [{ ...WEAPONS[0], certified: true, certified_by_name: 'Officer' }, WEAPONS[1]]);
  const { router } = testRouter({ api, caps: { permissions: ['users.weapons.certify'] } });

  const open = fakeButton(usersWeaponsOpen.encode(IDS)) as Fake;
  await router.dispatch(open);
  const list = textOf(open.of('editReply')[0]);
  assert.match(list, new RegExp(usersWeaponPick.encode(IDS)));
  assert.match(list, /📋 Hallowfall/);
  assert.match(list, /🔒 Polehammer/);
  assert.doesNotMatch(list, /member:weapon-set/, 'the certification comes after the weapon');

  const pick = fakeSelect(usersWeaponPick.encode(IDS), [HALLOWFALL]) as Fake;
  await router.dispatch(pick);
  const picked = textOf(pick.of('editReply')[0]);
  assert.match(picked, /\*\*Hallowfall\*\* · Base level · not certified/);
  const certify = usersWeaponSet.encode({ ...IDS, certified: true, weapon: HALLOWFALL });
  assert.match(picked, new RegExp(certify));

  const click = fakeButton(certify) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path, c.body]), [
    ['PUT', 'api/users/41/weapons/certification', { weapon_key: HALLOWFALL, certified: true }],
  ]);
  const done = textOf(click.of('editReply')[0]);
  assert.match(done, /You certified \*\*Hallowfall\*\*/);
  assert.match(done, /certified by Officer/);
});

test('a locked weapon shows the website link; certifying it or one\'s own weapons writes nothing', async () => {
  const api = new FakeActorApi().on('GET', 'api/users/{id}/weapons', WEAPONS);
  const { router } = testRouter({ api, caps: { permissions: ['users.weapons.certify'], userId: 7 } });

  const pick = fakeSelect(usersWeaponPick.encode(IDS), ['weapon:2H_POLEHAMMER']) as Fake;
  await router.dispatch(pick);
  assert.match(textOf(pick.of('editReply')[0]), /Certify on the website/);

  const locked = fakeButton(usersWeaponSet.encode({ ...IDS, certified: true, weapon: 'weapon:2H_POLEHAMMER' })) as Fake;
  await router.dispatch(locked);
  assert.match(textOf(locked.of('editReply')[0]), /Polehammer is locked/);

  const legacy = fakeSelect(usersWeaponCert.encode(IDS), [certValue(true, 'weapon:2H_POLEHAMMER')]) as Fake;
  await router.dispatch(legacy);
  assert.match(textOf(legacy.of('editReply')[0]), /Polehammer is locked/, 'the old certification select still works');

  const self = fakeButton(usersWeaponSet.encode({ user: 7, discord: ME_ID, certified: true, weapon: HALLOWFALL })) as Fake;
  await router.dispatch(self);
  assert.match(textOf(self.of('editReply')[0]), /cannot certify your own weapons/);
  assert.deepEqual(api.writes(), []);
});
