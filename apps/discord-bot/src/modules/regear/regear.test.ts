import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { TONES } from '../../ui/tones.js';
import { includedTotal } from './api.js';
import { regearApprove, regearReject, regearRejectForm, regearRequest } from './index.js';

type Fake = Interaction & FakeRecord;

const FOXY = '222222222222222222';
const EPHEMERAL = 1 << 6;
const STAFF = ['regear.adjudicate'];
const DAY = 24 * 60 * 60 * 1000;

const textOf = (payload: unknown): string => JSON.stringify(payload);
const flagsOf = (payload: unknown): number => (payload as { flags?: number }).flags ?? 0;
const accentOf = (payload: unknown): number | undefined =>
  (payload as { components: Array<{ accent_color?: number }> }).components[0]?.accent_color;
const confirmIdOf = (payload: unknown): string => textOf(payload).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];

const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();

const BREAKDOWN = [
  { slot: 'weapon', item_id: 'T8_MAIN_NATURESTAFF_KEEPER', quality: 1, unit_price: '980000', quantity: 1, included: true },
  { slot: 'head', item_id: 'T8_HEAD_CLOTH_SET1', quality: 2, unit_price: '430000', quantity: 1, included: true },
  { slot: 'potion', item_id: 'T6_POTION_HEAL', quality: 1, unit_price: '12000', quantity: 3, included: false },
];

function death(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    event_id: 9,
    event_title: 'ZvZ Wednesday',
    source: 'extracted',
    killed_at: ago(1),
    user_id: 41,
    player_name: 'Foxy',
    primary_build_name: 'Fallen Keeper',
    loadout_json: {},
    auto_estimate_total: '1410000',
    auto_estimate_breakdown: BREAKDOWN,
    status: 'available',
    created_at: ago(1),
    updated_at: ago(1),
    ...extra,
  };
}

function page<T>(items: T[], extra: Record<string, unknown> = {}) {
  return { items, total_items: items.length, total_pages: 1, current_page: 1, limit: 25, ...extra };
}

const BUDGET = { weekly_balance: 2, weekly_cap: 3, bonus_balance: 1, bonus_cap: 5 };

// ── Request ─────────────────────────────────────────────────────────────────

test('/regear request offers recent requestable deaths and lists the others with their reason', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/regear/deaths', page([
      death(31),
      death(30, { status: 'pending', event_title: 'Castle' }),
      death(29, { status: 'rejected', event_title: 'Outpost' }),
      death(28, { status: 'approved', event_title: 'Ganking' }),
      death(12, { killed_at: ago(9), event_title: 'Too old' }),
    ]))
    .on('GET', 'api/regear/me/summary', BUDGET);
  const { router } = testRouter({ api, caps: { permissions: ['regear.request'] } });
  const interaction = fakeCommand({ name: 'regear', sub: 'request' }) as Fake;
  await router.dispatch(interaction);

  assert.ok(flagsOf(interaction.of('deferReply')[0]) & EPHEMERAL);
  const reply = interaction.of('editReply')[0];
  const text = textOf(reply);
  assert.match(text, /Requests left \*\*3\*\* \(weekly 2 · bonus 1\)/);
  assert.match(text, new RegExp(regearRequest.encode({})));
  const select = text.match(/"options":\[(.*?)\]/)![1];
  assert.match(select, /"value":"31"/);
  assert.doesNotMatch(select, /"value":"30"/, 'a pending death is not an option');
  assert.match(select, /Fallen Keeper · estimated 1,410,000/);
  assert.match(text, /Castle: already requested/);
  assert.match(text, /Outpost: rejected, it cannot be requested again/);
  assert.match(text, /Ganking: already refunded/);
  assert.doesNotMatch(text, /Too old/, `deaths older than 7 days are left to the website`);
  assert.equal(api.writes().length, 0);
});

test('with no request left the available deaths are listed, not offered', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/regear/deaths', page([death(31)]))
    .on('GET', 'api/regear/me/summary', { ...BUDGET, weekly_balance: 0, bonus_balance: 0 });
  const { router } = testRouter({ api, caps: { permissions: ['regear.request'] } });
  const interaction = fakeCommand({ name: 'regear', sub: 'request' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.doesNotMatch(text, /v1:regear:request/);
  assert.match(text, /ZvZ Wednesday: no requests left/);
});

test('no recent death: a notice pointing to the website form', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/regear/deaths', page([]))
    .on('GET', 'api/regear/me/summary', BUDGET);
  const { router } = testRouter({ api, caps: { permissions: ['regear.request'] } });
  const interaction = fakeCommand({ name: 'regear', sub: 'request', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /Nessuna morte negli ultimi 7 giorni/);
  assert.match(text, /\/regears\/new/);
});

test('picking a death requests it and replaces the picker with the outcome', async () => {
  const api = new FakeActorApi().on('POST', 'api/regear/deaths/{id}/request', death(31, { status: 'pending' }));
  const { router } = testRouter({ api, caps: { permissions: ['regear.request'] } });
  const pick = fakeSelect(regearRequest.encode({}), ['31']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/regear/deaths/31/request']);
  assert.deepEqual(pick.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  assert.match(textOf(pick.of('editReply')[0]), /Regear requested/);
  assert.match(textOf(pick.of('editReply')[0]), /Fallen Keeper of <t:\d+:d>/);
});

test('without regear.request nothing is read', async () => {
  const { router, api } = testRouter({ caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'regear', sub: 'request' }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(interaction.of('reply')[0]), /regear\.request/);
  const pick = fakeSelect(regearRequest.encode({}), ['31']) as Fake;
  await router.dispatch(pick);
  assert.equal(api.calls.length, 0);
});

// ── Staff ───────────────────────────────────────────────────────────────────

function staffApi(status = 'pending'): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/regear/deaths/{id}', death(31, { status }))
    .on('POST', 'api/regear/requests/{id}/accept', death(31, { status: 'approved', final_amount: '1410000' }))
    .on('POST', 'api/regear/requests/{id}/reject', death(31, { status: 'rejected', officer_note: 'Not in the comp' }))
    .on('GET', 'api/users/{id}/roles', { discord_id: FOXY, highest_role: 'Member', roles: [] });
}

test('the staff buttons encode v1:regear:approve|reject:{deathId}', () => {
  assert.equal(regearApprove.encode({ id: 31 }), 'v1:regear:approve:31');
  assert.equal(regearReject.encode({ id: 31 }), 'v1:regear:reject:31');
});

test('the estimate sent on approval is the sum of the included slots', () => {
  assert.equal(includedTotal(BREAKDOWN as never), 1_410_000);
});

test('/regear list is for regear.adjudicate only, checked before any call', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['regear.request'] } });
  const interaction = fakeCommand({ name: 'regear', sub: 'list' }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(interaction.of('reply')[0]), /regear\.adjudicate/);
});

test('/regear list shows the queue with Approve, Reject and Details', async () => {
  const api = new FakeActorApi().on('GET', 'api/regear/requests', page([death(31, { status: 'pending' })], { total_items: 8 }));
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const interaction = fakeCommand({ name: 'regear', sub: 'list' }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls.map((c) => [c.path, c.params]), [['api/regear/requests', { page: 1, limit: 5 }]]);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /Regears awaiting a decision · 8/);
  assert.match(text, /v1:regear:approve:31/);
  assert.match(text, /v1:regear:reject:31/);
  assert.match(text, /\/regears\/31/);
  assert.match(text, /7 more on the website/);
});

test('Approve credits the estimate, answers privately and DMs the member in the server language', async () => {
  const api = staffApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF }, publicLocale: 'it' });
  const click = fakeButton(regearApprove.encode({ id: 31 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/regear/requests/31/accept', { final_amount: '1410000', breakdown: BREAKDOWN }],
  ]);
  assert.ok(flagsOf(click.of('deferReply')[0]) & EPHEMERAL);
  const reply = textOf(click.of('editReply')[0]);
  assert.match(reply, /Regear approved/);
  assert.match(reply, new RegExp(`\\*\\*1,410,000\\*\\* for <@${FOXY}>`));
  assert.match(reply, /We told them privately/);
  assert.equal(click.dms.length, 1);
  assert.equal(click.dms[0].userId, FOXY);
  assert.match(textOf(click.dms[0].payload), /Regear approvato/);
  assert.match(textOf(click.dms[0].payload), /1\.410\.000/);
});

test('closed DMs never undo the decision', async () => {
  const api = staffApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(regearApprove.encode({ id: 31 }), { closedDms: [FOXY] }) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 1);
  assert.match(textOf(click.of('editReply')[0]), /direct messages are closed/);
});

test('a request someone already decided changes nothing', async () => {
  const api = staffApi('approved');
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(regearApprove.encode({ id: 31 })) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(click.of('editReply')[0]), /no longer waiting/);
});

test('Reject asks for the reason, confirms, then rejects and DMs the reason', async () => {
  const api = staffApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(regearReject.encode({ id: 31 })) as Fake;
  await router.dispatch(click);
  const [form] = click.of('showModal') as Array<{ custom_id: string }>;
  assert.equal(form.custom_id, regearRejectForm.encode({ id: 31 }));
  assert.equal(api.calls.length, 0);

  const submit = fakeModal(form.custom_id, { reason: '  Not in the comp ' }) as Fake;
  await router.dispatch(submit);
  assert.equal(api.writes().length, 0, 'nothing before the confirmation');
  const prompt = submit.of('reply')[0];
  assert.match(textOf(prompt), /Reject regear request #31\?/);

  const confirm = fakeButton(confirmIdOf(prompt)) as Fake;
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/regear/requests/31/reject', { note: 'Not in the comp' }]]);
  assert.match(textOf(confirm.of('editReply')[0]), /Request #31 of <@222222222222222222> is closed/);
  const dm = confirm.dms[0].payload;
  assert.equal(accentOf(dm), TONES.denied.color, 'a rejection is a decision, not an error');
  assert.match(textOf(dm), /Not in the comp/);
});

test('/regear reject confirms before rejecting', async () => {
  const api = staffApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const interaction = fakeCommand({ name: 'regear', sub: 'reject', options: { id: 31, reason: 'Wrong build' } }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.writes().length, 0);
  await router.dispatch(fakeButton(confirmIdOf(interaction.of('reply')[0])) as Fake);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/regear/requests/31/reject', { note: 'Wrong build' }]]);
});

test('/regear approve without regear.adjudicate is refused before any call', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['regear.request'] } });
  const interaction = fakeCommand({ name: 'regear', sub: 'approve', options: { id: 31 } }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(interaction.of('reply')[0]), /regear\.adjudicate/);
});
