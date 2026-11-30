import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeSelect, fakeUserMenu, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { usersBlock, usersRolesOpen, usersRolesPick, usersUnblock, usersWeaponCert, usersWeaponPick } from './index.js';
import { certValue } from './view.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;
const REK = { id: '222222222222222222', username: 'rek', globalName: 'Rek' };
const IDS = { user: 41, discord: REK.id };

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

for (const sub of ['profile', 'balance', 'rank', 'events', 'vod']) {
  test(`/me ${sub} is always private`, async () => {
    const api = meApi();
    const { router } = testRouter({ api, caps: { permissions: ['progression.view', 'vod.submit', 'events.view'] } });
    const interaction = fakeCommand({ name: 'me', sub }) as Fake;
    await router.dispatch(interaction);
    assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }], 'deferred privately');
    assert.equal(interaction.of('reply').length, 0);
    assert.equal(interaction.of('followUp').length, 0, 'nothing posted to the channel');
    assert.equal(interaction.of('editReply').length, 1);
    assert.doesNotMatch(textOf(interaction.of('editReply')[0]), /Something went wrong/);
    assert.deepEqual(api.writes(), [], '/me only reads');
  });
}

test('/me profile sums up bank, season, next event and warns, with quick actions', async () => {
  const api = meApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.view', 'warns.view'] } });
  const interaction = fakeCommand({ name: 'me', sub: 'profile' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Profile/);
  assert.match(text, /Character \*\*NyxAO\*\* · role \*\*Officer\*\*/);
  assert.match(text, /\*\*Bank\*\* 12,450,000 silver/);
  assert.match(text, /\*\*Season\*\* level 14 · #6/);
  assert.match(text, /\*\*Next event\*\* ZvZ Wednesday <t:\d+:R>/);
  assert.match(text, /\*\*Active warns\*\* none/);
  assert.match(text, /`\/bank withdraw`/);
  assert.match(text, /guild\.example\/profile/);
  assert.deepEqual(
    api.calls.find((c) => c.path === 'api/warns')?.params,
    { user_id: 7, revoked: false, page: 1, limit: 1 },
  );
});

test('/me profile leaves out warns for a member who cannot read them', async () => {
  const api = meApi();
  const { router } = testRouter({ api, caps: { permissions: ['progression.view'] } });
  const interaction = fakeCommand({ name: 'me', sub: 'profile', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.doesNotMatch(text, /Warn attivi/);
  assert.match(text, /\*\*Banca\*\* 12\.450\.000 silver/);
  assert.ok(!api.calls.some((c) => c.path === 'api/warns'), 'no warns request without warns.view');
});

test('/member view shows the card with the actions the officer may take', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/users/{id}', { id: 41, username: 'rek', role: 'Member', blocked: false })
    .on('GET', 'api/albion/link/users/{id}', { linked: true, albion_player_name: 'RekAO' });
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });
  const interaction = fakeCommand({ name: 'member', sub: 'view', options: { user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /Character \*\*RekAO\*\* · role \*\*Member\*\*/);
  assert.match(text, new RegExp(usersRolesOpen.encode(IDS)));
  assert.match(text, new RegExp(usersBlock.encode(IDS)));
  assert.doesNotMatch(text, /member:weapons/, 'no weapons button without users.weapons.certify');
  assert.ok(!api.calls.some((c) => ['api/warns', 'api/bank/balance'].includes(c.path) || c.path.startsWith('api/progression')), 'reads only what the officer may see');
});

test('Apps → Profile is the same card, and refuses someone outside the server without a call', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/users/{id}', { id: 41, username: 'rek', role: 'Member', blocked: true, blocked_by: 'Kaelthar', blocked_at: '2026-11-01T00:00:00Z' })
    .on('GET', 'api/albion/link/users/{id}', { linked: false });
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage', 'users.weapons.certify'] } });
  const menu = fakeUserMenu({ name: 'Profile', target: REK }) as Fake;
  await router.dispatch(menu);
  assert.deepEqual(menu.of('deferReply'), [{ flags: EPHEMERAL }]);
  const text = textOf(menu.of('editReply')[0]);
  assert.match(text, /Blocked by Kaelthar/);
  assert.match(text, new RegExp(usersUnblock.encode(IDS)));
  assert.match(text, /v1:member:weapons:41:/);

  const outsideApi = new FakeActorApi();
  const outside = testRouter({ api: outsideApi, caps: { permissions: ['roles.manage'] } });
  const away = fakeUserMenu({ name: 'Profile', target: REK, targetIsMember: false }) as Fake;
  await outside.router.dispatch(away);
  assert.match(textOf(away.of('editReply')[0]), /is not in this server/);
  assert.equal(outsideApi.calls.length, 0);
});

test('/member roles add offers only the roles the member lacks, and the pick adds one', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/users/{id}/roles', rolesDoc(['member']))
    .on('POST', 'api/users/{id}/roles', rolesDoc(['member', 'officer']));
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });
  const command = fakeCommand({ name: 'member', group: 'roles', sub: 'add', options: { user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(command);
  const shown = textOf(command.of('editReply')[0]);
  const pickId = usersRolesPick.encode({ ...IDS, mode: 'add' });
  assert.match(shown, new RegExp(pickId));
  assert.match(shown, /"value":"officer"/);
  assert.match(shown, /"value":"bank"/);
  assert.doesNotMatch(shown, /"value":"member"/, 'held roles are not offered');
  assert.doesNotMatch(shown, /"value":"staff"/, 'the automatic staff role is not offered');

  const pick = fakeSelect(pickId, ['officer']) as Fake;
  await router.dispatch(pick);
  assert.equal(pick.of('deferUpdate').length, 1, 'the select updates the message in place');
  assert.deepEqual(api.writes().slice(1).map((c) => [c.method, c.path, c.body]), [['POST', 'api/users/41/roles', { role_id: 'officer' }]]);
  assert.match(textOf(pick.of('editReply')[0]), /Added: \*\*Officer\*\*/);
});

test('the "Roles" multi-select adds and removes to match the pick', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/users/{id}/roles', rolesDoc(['member', 'bank']))
    .on('POST', 'api/users/{id}/roles', rolesDoc(['member', 'bank', 'officer']))
    .on('DELETE', 'api/users/{id}/roles/{role}', rolesDoc(['member', 'officer']));
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });

  const open = fakeButton(usersRolesOpen.encode(IDS)) as Fake;
  await router.dispatch(open);
  const view = textOf(open.of('editReply')[0]);
  assert.match(view, /"min_values":0/);
  assert.match(view, /"value":"member","description":"[^"]+","default":true/);
  assert.match(view, /"value":"bank","description":"[^"]+","default":true/);
  assert.match(view, /"value":"officer","description":"[^"]+"\}/);

  const pick = fakeSelect(usersRolesPick.encode({ ...IDS, mode: 'set' }), ['member', 'officer']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [
    ['POST', 'api/users/41/roles'],
    ['DELETE', 'api/users/41/roles/bank'],
  ]);
  const text = textOf(pick.of('editReply')[0]);
  assert.match(text, /Added: \*\*Officer\*\*/);
  assert.match(text, /Removed: \*\*Bank\*\*/);
});

test('/member block asks for confirmation before anything is read or written', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('POST', 'api/users/{id}/block', null);
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });
  const command = fakeCommand({ name: 'member', sub: 'block', options: { user: REK, reason: 'spam' }, members: [REK.id] }) as Fake;
  await router.dispatch(command);
  const prompt = command.of('reply')[0];
  assert.ok((prompt as { flags: number }).flags & EPHEMERAL);
  assert.match(textOf(prompt), /Block <@222222222222222222>\?/);
  assert.match(textOf(prompt), /no kick, no ban/);
  assert.equal(api.calls.length, 0, 'the prompt sends nothing');

  const click = fakeButton(confirmIdOf(prompt)) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/members/ensure', { discord_id: REK.id, username: 'rek' }],
    ['api/users/41/block', { reason: 'spam' }],
  ]);
  assert.match(textOf(click.of('editReply')[0]), /is blocked/);
});

test('the card buttons block and unblock only after the confirmation', async () => {
  const api = new FakeActorApi().on('POST', 'api/users/{id}/block', null).on('DELETE', 'api/users/{id}/block', null);
  const { router } = testRouter({ api, caps: { permissions: ['roles.manage'] } });

  const block = fakeButton(usersBlock.encode(IDS)) as Fake;
  await router.dispatch(block);
  assert.equal(api.calls.length, 0);
  await router.dispatch(fakeButton(confirmIdOf(block.of('reply')[0])) as Fake);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['POST', 'api/users/41/block']]);

  const unblock = fakeButton(usersUnblock.encode(IDS)) as Fake;
  await router.dispatch(unblock);
  assert.match(textOf(unblock.of('reply')[0]), /Unblock <@222222222222222222>\?/);
  assert.equal(api.writes().length, 1);
  const cancel = textOf(unblock.of('reply')[0]).match(/v1:fw:cancel:[0-9a-f]{16}/)![0];
  await router.dispatch(fakeButton(cancel) as Fake);
  assert.equal(api.writes().length, 1, '"Back" changes nothing');
});

const WEAPONS = [
  { weapon_key: 'weapon:2H_HOLYSTAFF_HELL', weapon_name: 'Hallowfall', proficiency: 'basic', locked: false, certified: false, updated_at: '' },
  { weapon_key: 'weapon:2H_POLEHAMMER', weapon_name: 'Polehammer', proficiency: 'main', locked: true, certified: false, updated_at: '' },
];

test('weapons certify: pick a weapon, then certify it', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/users/{id}/weapons', WEAPONS)
    .on('PUT', 'api/users/{id}/weapons/certification', [{ ...WEAPONS[0], certified: true, certified_by_name: 'Officer' }, WEAPONS[1]]);
  const { router } = testRouter({ api, caps: { permissions: ['users.weapons.certify'] } });

  const command = fakeCommand({ name: 'member', group: 'weapons', sub: 'certify', options: { user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(command);
  const list = textOf(command.of('editReply')[0]);
  assert.match(list, new RegExp(usersWeaponPick.encode(IDS)));
  assert.match(list, /Level Base/);
  assert.doesNotMatch(list, /member:weapon-cert/, 'the certification comes after the weapon');

  const pick = fakeSelect(usersWeaponPick.encode(IDS), ['weapon:2H_HOLYSTAFF_HELL']) as Fake;
  await router.dispatch(pick);
  const picked = textOf(pick.of('editReply')[0]);
  assert.match(picked, /\*\*Hallowfall\*\* · Level Base · not certified/);
  assert.match(picked, new RegExp(usersWeaponCert.encode(IDS)));

  const cert = fakeSelect(usersWeaponCert.encode(IDS), [certValue(true, 'weapon:2H_HOLYSTAFF_HELL')]) as Fake;
  await router.dispatch(cert);
  assert.deepEqual(api.writes().slice(1).map((c) => [c.method, c.path, c.body]), [
    ['PUT', 'api/users/41/weapons/certification', { weapon_key: 'weapon:2H_HOLYSTAFF_HELL', certified: true }],
  ]);
  assert.match(textOf(cert.of('editReply')[0]), /Certified \*\*Hallowfall\*\*/);
  assert.match(textOf(cert.of('editReply')[0]), /certified by Officer/);
});

test('weapons certify refuses a locked weapon and the officer\'s own weapons without writing', async () => {
  const api = new FakeActorApi().on('GET', 'api/users/{id}/weapons', WEAPONS);
  const { router } = testRouter({ api, caps: { permissions: ['users.weapons.certify'], userId: 7 } });

  const locked = fakeSelect(usersWeaponCert.encode(IDS), [certValue(true, 'weapon:2H_POLEHAMMER')]) as Fake;
  await router.dispatch(locked);
  assert.match(textOf(locked.of('editReply')[0]), /Polehammer is locked/);

  const self = fakeSelect(usersWeaponCert.encode({ user: 7, discord: '100000000000000001' }), [certValue(true, 'weapon:2H_HOLYSTAFF_HELL')]) as Fake;
  await router.dispatch(self);
  assert.match(textOf(self.of('editReply')[0]), /can't certify your own weapons/);
  assert.deepEqual(api.writes(), []);
});
