import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { TONES } from '../../ui/tones.js';
import { includedTotal } from './api.js';
import { regearApprove, regearQueue, regearReject, regearRejectForm, regearRequest } from './index.js';
import { rejectNote } from './view.js';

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

const panel = (extra: Record<string, unknown> = {}) => fakeCommand({ name: 'regear', ...extra }) as Fake;

// ── Request ─────────────────────────────────────────────────────────────────

test('/regear offers recent requestable deaths and names the others with their reason', async () => {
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
  const interaction = panel();
  await router.dispatch(interaction);

  assert.ok(flagsOf(interaction.of('deferReply')[0]) & EPHEMERAL);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /### 🎟️ 3 requests left/);
  assert.match(text, /2 weekly · 1 bonus/);
  assert.match(text, new RegExp(regearRequest.encode({})));
  const select = text.match(/"options":\[(.*?)\]/)![1];
  assert.match(select, /"value":"31"/);
  assert.doesNotMatch(select, /"value":"30"/, 'a pending death is not an option');
  assert.match(select, /ZvZ Wednesday · Fallen Keeper/);
  assert.match(select, /estimated 1,410,000/);
  assert.match(text, /Castle \(already requested\)/);
  assert.match(text, /Outpost \(rejected\)/);
  assert.match(text, /Ganking \(already refunded\)/);
  assert.doesNotMatch(text, /Too old/, `deaths older than 7 days are left to the website`);
  assert.doesNotMatch(text, /v1:regear:queue/, 'no queue for a member');
  assert.equal(api.calls.some((c) => c.path === 'api/regear/requests'), false);
  assert.equal(api.writes().length, 0);
});

test('the staff see the queue button with its size on the same panel', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/regear/deaths', page([death(31)]))
    .on('GET', 'api/regear/me/summary', BUDGET)
    .on('GET', 'api/regear/requests', page([death(40, { status: 'pending' })], { total_items: 8 }));
  const { router } = testRouter({ api, caps: { permissions: ['regear.request', ...STAFF] } });
  const interaction = panel();
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⏳ To approve · 8/);
  assert.match(text, new RegExp(regearQueue.encode({ page: 1 })));
});

test('staff without regear.request get the queue straight away', async () => {
  const api = new FakeActorApi().on('GET', 'api/regear/requests', page([death(31, { status: 'pending' })], { total_items: 1 }));
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const interaction = panel();
  await router.dispatch(interaction);
  assert.deepEqual(api.calls.map((c) => c.path), ['api/regear/requests']);
  assert.match(textOf(interaction.of('editReply')[0]), /Regears awaiting a decision · 1/);
});

test('with no request left the available deaths are named, not offered', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/regear/deaths', page([death(31)]))
    .on('GET', 'api/regear/me/summary', { ...BUDGET, weekly_balance: 0, bonus_balance: 0 });
  const { router } = testRouter({ api, caps: { permissions: ['regear.request'] } });
  const interaction = panel();
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.doesNotMatch(text, /v1:regear:request/);
  assert.match(text, /ZvZ Wednesday \(no requests left\)/);
});

test('no recent death: the same panel points to the website form', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/regear/deaths', page([]))
    .on('GET', 'api/regear/me/summary', BUDGET);
  const { router } = testRouter({ api, caps: { permissions: ['regear.request'] } });
  const interaction = panel({ locale: 'it' });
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
  assert.match(textOf(pick.of('editReply')[0]), /✅ Regear requested/);
  assert.match(textOf(pick.of('editReply')[0]), /💀 Fallen Keeper · <t:\d+:d>/);
});

test('without regear.request or regear.adjudicate nothing is read', async () => {
  const { router, api } = testRouter({ caps: { permissions: [] } });
  const interaction = panel();
  await router.dispatch(interaction);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(interaction.last()), /regear\.request/);
  const pick = fakeSelect(regearRequest.encode({}), ['31']) as Fake;
  await router.dispatch(pick);
  assert.equal(api.calls.length, 0);
});

// ── Staff ───────────────────────────────────────────────────────────────────

function staffApi(status = 'pending'): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/regear/deaths/{id}', death(31, { status }))
    .on('POST', 'api/regear/requests/{id}/accept', death(31, { status: 'approved', final_amount: '1410000' }))
    .on('POST', 'api/regear/requests/{id}/reject', (call: { body?: unknown }) =>
      death(31, { status: 'rejected', officer_note: (call.body as { note: string }).note }))
    .on('GET', 'api/users/{id}/roles', { discord_id: FOXY, highest_role: 'Member', roles: [] })
    .on('GET', 'api/regear/requests', page([death(32, { status: 'pending', player_name: 'Ivy' })], { total_items: 1 }));
}

test('the staff buttons keep their v1:regear:approve|reject:{deathId} ids', () => {
  assert.equal(regearApprove.encode({ id: 31 }), 'v1:regear:approve:31');
  assert.equal(regearReject.encode({ id: 31 }), 'v1:regear:reject:31');
});

test('the estimate sent on approval is the sum of the included slots', () => {
  assert.equal(includedTotal(BREAKDOWN as never), 1_410_000);
});

test('the queue is for regear.adjudicate only, checked before any call', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['regear.request'] } });
  const click = fakeButton(regearQueue.encode({ page: 1 })) as Fake;
  await router.dispatch(click);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(click.of('reply')[0]), /regear\.adjudicate/);
});

test('the queue shows each request with Details, Approve and Reject, in pages', async () => {
  const api = new FakeActorApi().on('GET', 'api/regear/requests', page([death(31, { status: 'pending' })], { total_items: 8, total_pages: 2 }));
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(regearQueue.encode({ page: 2 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.calls.map((c) => [c.path, c.params]), [['api/regear/requests', { page: 2, limit: 4 }]]);
  assert.deepEqual(click.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /🛡️ Regears awaiting a decision · 8/);
  assert.match(text, /v1:regear:approve:31/);
  assert.match(text, /v1:regear:reject:31/);
  assert.match(text, /\/regears\/31/);
  assert.match(text, /v1:regear:queue:1/, 'page back');
  assert.doesNotMatch(text, /on the website/);
});

test('Approve credits the estimate, DMs the member with a Withdraw link and offers Next', async () => {
  const api = staffApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF }, publicLocale: 'it' });
  const click = fakeButton(regearApprove.encode({ id: 31 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/regear/requests/31/accept', { final_amount: '1410000', breakdown: BREAKDOWN }],
  ]);
  assert.ok(flagsOf(click.of('deferReply')[0]) & EPHEMERAL);
  const reply = textOf(click.of('editReply')[0]);
  assert.match(reply, /✅ Regear approved/);
  assert.match(reply, new RegExp(`💰 1,410,000 to <@${FOXY}>, in the bank`));
  assert.match(reply, /✉️ Told privately/);
  assert.match(reply, new RegExp(`⏭️ Next.*${regearQueue.encode({ page: 1 })}`));
  assert.equal(click.dms.length, 1);
  assert.equal(click.dms[0].userId, FOXY);
  const dm = textOf(click.dms[0].payload);
  assert.match(dm, /Regear approvato/);
  assert.match(dm, /1\.410\.000 nel tuo saldo/);
  assert.match(dm, /💸 Preleva/);
  assert.match(dm, /\/bank"/);
});

test('"Next" opens the queue again in place', async () => {
  const api = staffApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const next = fakeButton(regearQueue.encode({ page: 1 })) as Fake;
  await router.dispatch(next);
  assert.deepEqual(next.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  assert.match(textOf(next.of('editReply')[0]), /\*\*Ivy\*\*/);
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

test('Reject offers the usual reasons, confirms, then rejects and DMs the reason in the server language', async () => {
  const api = staffApi();
  const settings = { discord_applications_channel_id: '500000000000000002', discord_applications_panel_message_id: '400000000000000003' };
  const { router } = testRouter({ api, caps: { permissions: STAFF }, publicLocale: 'it', settings });
  const click = fakeButton(regearReject.encode({ id: 31 })) as Fake;
  await router.dispatch(click);
  const [form] = click.of('showModal') as Array<{ custom_id: string }>;
  assert.equal(form.custom_id, regearRejectForm.encode({ id: 31 }));
  assert.match(textOf(form), /Not in the comp/);
  assert.match(textOf(form), /"value":"other"/);
  assert.equal(api.calls.length, 0);

  const submit = fakeModal(form.custom_id, { reason: ['build'], details: '  No healer ' }) as Fake;
  await router.dispatch(submit);
  assert.equal(api.writes().length, 0, 'nothing before the confirmation');
  const prompt = submit.of('reply')[0];
  assert.match(textOf(prompt), /Reject regear request #31\?/);
  assert.match(textOf(prompt), /Build sbagliata: No healer/);

  const confirm = fakeButton(confirmIdOf(prompt)) as Fake;
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/regear/requests/31/reject', { note: 'Build sbagliata: No healer' }]]);
  const reply = textOf(confirm.of('editReply')[0]);
  assert.match(reply, /✅ Regear #31 rejected/);
  assert.match(reply, /<@222222222222222222> gets the reason privately/);
  assert.match(reply, /⏭️ Next/);
  const dm = confirm.dms[0].payload;
  assert.equal(accentOf(dm), TONES.denied.color, 'a rejection is a decision, not an error');
  assert.match(textOf(dm), /📝 «Build sbagliata: No healer»/);
  assert.match(textOf(dm), /https:\/\/discord\.com\/channels\/300000000000000001\/500000000000000002\/400000000000000003/);
});

test('"Other" without details is refused after the prompt, with nothing written', async () => {
  const api = staffApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const submit = fakeModal(regearRejectForm.encode({ id: 31 }), { reason: ['other'], details: '' }) as Fake;
  await router.dispatch(submit);
  const confirm = fakeButton(confirmIdOf(submit.of('reply')[0])) as Fake;
  await router.dispatch(confirm);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(confirm.of('editReply')[0]), /The reason is missing/);
});

test('the note the member reads: the reason, then the details', () => {
  const t = translator('en');
  assert.equal(rejectNote(t, 'comp', ''), 'Not in the comp');
  assert.equal(rejectNote(t, 'outside', ' late '), 'Death outside the event: late');
  assert.equal(rejectNote(t, 'other', 'Wrong weapon tier'), 'Wrong weapon tier');
  assert.equal(rejectNote(t, 'other', ' '), null);
  assert.equal(rejectNote(t, undefined, ''), null);
});
