import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { TONES } from '../../ui/tones.js';
import { bankApprove, bankHistory, bankReject, bankReview, bankWithdraw, bankWithdrawForm } from './index.js';

type Fake = Interaction & FakeRecord;

const FOXY = '222222222222222222';
const OFFICER_ID = '100000000000000001';
const EPHEMERAL = 1 << 6;
const STAFF = ['bank.withdraw.accept'];

const textOf = (payload: unknown): string => JSON.stringify(payload);
const flagsOf = (payload: unknown): number => (payload as { flags?: number }).flags ?? 0;
const accentOf = (payload: unknown): number | undefined =>
  (payload as { components: Array<{ accent_color?: number }> }).components[0]?.accent_color;

function tx(id: number, amount: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    amount,
    to_user_id: 41,
    to_username: 'foxy',
    to_label: 'foxy',
    to_guild_bank: false,
    status: 'requested',
    type: 'split_credit',
    split_id: 118,
    from_label: 'Guild Bank',
    created_at: '2026-12-01T20:00:00Z',
    requested_at: '2026-12-02T18:00:00Z',
    ...extra,
  };
}

function page<T>(items: T[], extra: Record<string, unknown> = {}) {
  return { items, total_items: items.length, total_pages: 1, current_page: 1, limit: 10, ...extra };
}

function decidingApi(): FakeActorApi {
  return new FakeActorApi()
    .on('POST', 'api/bank/transactions/withdraw/accept', [tx(482, '2000000.00', { status: 'withdrawn' })])
    .on('POST', 'api/bank/transactions/withdraw/reject', [tx(482, '2000000.00', { status: 'rejected' })])
    .on('GET', 'api/users/{id}/roles', { discord_id: FOXY, highest_role: 'Member', roles: [] });
}

// ── The staff card ──────────────────────────────────────────────────────────

test('the staff card buttons encode exactly v1:bank:approve|reject:{txId}', () => {
  assert.equal(bankApprove.encode({ txId: 482 }), 'v1:bank:approve:482');
  assert.equal(bankReject.encode({ txId: 482 }), 'v1:bank:reject:482');
});

test('Approve updates the card in place with who decided and when, then DMs the member', async () => {
  const api = decidingApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF }, publicLocale: 'it' });
  const click = fakeButton('v1:bank:approve:482', { locale: 'en-US' }) as Fake;
  assert.equal(await router.dispatch(click), true);

  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/bank/transactions/withdraw/accept', { transaction_ids: [482] }],
  ]);
  assert.deepEqual(click.responses.map((r) => r.kind), ['deferUpdate', 'editReply'], 'the card itself is edited, nothing else is posted');
  const card = click.of('editReply')[0] as { flags: number; embeds: unknown[] };
  assert.deepEqual(card.embeds, [], 'a card posted as an embed is converted');
  assert.equal(flagsOf(card) & EPHEMERAL, 0);
  assert.equal(accentOf(card), TONES.success.color);
  const text = textOf(card);
  assert.match(text, /⚔ Iron Wolves · Banca · Richiesta #482/, 'a channel card is in the server language');
  assert.match(text, new RegExp(`Prelievo di <@${FOXY}> · approvato`));
  assert.match(text, new RegExp(`approvato da <@${OFFICER_ID}> <t:\\d+:t>`));
  assert.doesNotMatch(text, /v1:bank:/, 'the decided card has no buttons left');
  assert.deepEqual((card as unknown as { allowedMentions: unknown }).allowedMentions, { parse: [], users: [], roles: [] });

  assert.equal(click.dms.length, 1);
  assert.equal(click.dms[0].userId, FOXY);
  assert.match(textOf(click.dms[0].payload), /Prelievo approvato/);
  assert.match(textOf(click.dms[0].payload), /2\.000\.000/);
});

test('Reject uses the denied tone, not the error tone', async () => {
  const api = decidingApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(bankReject.encode({ txId: 482 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/bank/transactions/withdraw/reject']);
  const card = click.of('editReply')[0];
  assert.equal(accentOf(card), TONES.denied.color);
  assert.notEqual(accentOf(card), TONES.error.color);
  assert.match(textOf(card), /Withdrawal by <@222222222222222222> · rejected/);
  assert.match(textOf(click.dms[0].payload), /Withdrawal rejected/);
  assert.match(textOf(click.dms[0].payload), /back in your balance/);
});

test('closed DMs never undo or hide the decision', async () => {
  const api = decidingApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(bankApprove.encode({ txId: 482 }), { closedDms: [FOXY] }) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 1);
  assert.equal(click.dms.length, 0);
  assert.match(textOf(click.of('editReply')[0]), /approved by/);
  assert.equal(click.of('followUp').length, 0, 'no error is shown for a closed inbox');
});

test('an unknown Discord id still decides the card, naming the member by username, without a DM', async () => {
  const api = decidingApi().fail('GET', 'api/users/{id}/roles', 403, 'permission_denied');
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(bankApprove.encode({ txId: 482 })) as Fake;
  await router.dispatch(click);
  assert.match(textOf(click.of('editReply')[0]), /Withdrawal by \*\*foxy\*\* · approved/);
  assert.equal(click.dms.length, 0);
});

test('without bank.withdraw.accept the card is untouched: a private refusal, no request', async () => {
  const api = decidingApi();
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const click = fakeButton(bankApprove.encode({ txId: 482 })) as Fake;
  await router.dispatch(click);
  assert.equal(api.calls.length, 0);
  assert.deepEqual(click.responses.map((r) => r.kind), ['reply']);
  assert.ok(flagsOf(click.of('reply')[0]) & EPHEMERAL);
  assert.match(textOf(click.of('reply')[0]), /bank\.withdraw\.accept/);
});

test('a failed decision keeps the card and answers privately', async () => {
  const api = decidingApi().fail('POST', 'api/bank/transactions/withdraw/accept', 409);
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(bankApprove.encode({ txId: 482 })) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('editReply').length, 0);
  assert.ok(flagsOf(click.of('followUp')[0]) & EPHEMERAL);
  assert.match(textOf(click.of('followUp')[0]), /It changed in the meantime/);
});

// ── Legacy ids ──────────────────────────────────────────────────────────────

test('legacy bank:accept and bank:reject run the new handlers, behind the same gate', async () => {
  const accept = decidingApi();
  const staff = testRouter({ api: accept, caps: { permissions: STAFF } });
  const legacyAccept = fakeButton('bank:accept:482') as Fake;
  assert.equal(await staff.router.dispatch(legacyAccept), true);
  assert.deepEqual(accept.writes().map((c) => [c.path, c.body]), [['api/bank/transactions/withdraw/accept', { transaction_ids: [482] }]]);
  assert.match(textOf(legacyAccept.of('editReply')[0]), /approved by/);

  const reject = decidingApi();
  const other = testRouter({ api: reject, caps: { permissions: STAFF } });
  const legacyReject = fakeButton('bank:reject:482') as Fake;
  await other.router.dispatch(legacyReject);
  assert.deepEqual(reject.writes().map((c) => c.path), ['api/bank/transactions/withdraw/reject']);

  const denied = testRouter({ api: decidingApi(), caps: { permissions: [] } });
  const refused = fakeButton('bank:accept:482') as Fake;
  await denied.router.dispatch(refused);
  assert.equal(denied.api.calls.length, 0);
  assert.match(textOf(refused.of('reply')[0]), /🔒/);
});

test('legacy bank:request_all opens the withdrawal form with "all" filled in', async () => {
  const { router, api } = testRouter({ caps: { permissions: [] } });
  const click = fakeButton('bank:request_all', { locale: 'it' }) as Fake;
  assert.equal(await router.dispatch(click), true);
  const [form] = click.of('showModal') as Array<{ custom_id: string; components: Array<{ component: { value?: string } }> }>;
  assert.equal(form.custom_id, bankWithdrawForm.encode({}));
  assert.equal(form.components[0].component.value, 'tutto');
  assert.equal(api.calls.length, 0, 'nothing is withdrawn until the member submits');
});

test('unrelated legacy ids are still left to the old handlers', async () => {
  const { router } = testRouter();
  assert.equal(await router.dispatch(fakeButton('bank:accept:abc') as Fake), false);
  assert.equal(await router.dispatch(fakeButton('unknown:join:42') as Fake), false);
});

// ── Balance and withdrawal ──────────────────────────────────────────────────

test('/bank balance is private and offers Withdraw and Movements', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/bank/balance', { user_id: 7, pending_total: '12450000.00', pending_count: 3, requested_total: '2000000.00', requested_count: 1 })
    .on('GET', 'api/bank/transactions', page([tx(9, '1540000.00', { status: 'pending' })], { limit: 1 }));
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'bank', sub: 'balance' }) as Fake;
  await router.dispatch(interaction);
  assert.ok(flagsOf(interaction.of('deferReply')[0]) & EPHEMERAL);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /## 12,450,000 silver available/);
  assert.match(text, /Awaiting approval \*\*2,000,000\*\*/);
  assert.match(text, new RegExp(bankWithdraw.encode({ all: false })));
  assert.match(text, new RegExp(bankHistory.encode({ user: 0, discord: OFFICER_ID, page: 1 })));
  assert.equal(api.writes().length, 0);
});

test("/bank balance user: someone else's balance needs bank.view_others before any call", async () => {
  const { router, api } = testRouter({ caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'bank', sub: 'balance', options: { user: { id: FOXY, username: 'foxy' } }, members: [FOXY] }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(interaction.last()), /bank\.view_others/);
});

test('/bank withdraw amount: opens the form with the amount, writing nothing', async () => {
  const { router, api } = testRouter();
  const interaction = fakeCommand({ name: 'bank', sub: 'withdraw', options: { amount: '2m' } }) as Fake;
  await router.dispatch(interaction);
  const [form] = interaction.of('showModal') as Array<{ custom_id: string; components: Array<{ component: { value?: string } }> }>;
  assert.equal(form.custom_id, 'v1:bank:withdraw-form');
  assert.equal(form.components[0].component.value, '2m');
  assert.equal(api.calls.length, 0);
});

function withdrawApi(): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/bank/balance', { user_id: 7, pending_total: '3010000.00', pending_count: 3, requested_total: '0', requested_count: 0 })
    .on('GET', 'api/bank/transactions', (call) =>
      call.params?.status === 'pending'
        ? page([
            tx(1, '1540000.00', { status: 'pending', split_id: 118, created_at: '2026-11-02T20:00:00Z' }),
            tx(2, '850000.00', { status: 'pending', split_id: 119, created_at: '2026-11-01T20:00:00Z' }),
          ])
        : page([tx(3, '620000.00', { status: 'rejected', split_id: null, type: 'regear_credit', created_at: '2026-11-03T20:00:00Z' })]),
    )
    .on('POST', 'api/bank/transactions/withdraw', (call) => {
      const body = call.body as { transaction_ids?: number[]; all?: boolean };
      const all = [tx(1, '1540000.00'), tx(2, '850000.00'), tx(3, '620000.00')];
      return body.all ? all : all.filter((row) => body.transaction_ids!.includes(row.id));
    });
}

test('the form requests whole credits within the amount and says what was really requested', async () => {
  const api = withdrawApi();
  const { router } = testRouter({ api });
  const submit = fakeModal(bankWithdrawForm.encode({}), { amount: '2m' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/bank/transactions/withdraw', { transaction_ids: [2, 3] }]]);
  const text = textOf(submit.of('editReply')[0]);
  assert.match(text, /Request sent/);
  assert.match(text, /\*\*1,470,000\*\* silver/);
  assert.match(text, /closest total within 2,000,000 is 1,470,000/);
  assert.ok(flagsOf(submit.of('deferReply')[0]) & EPHEMERAL);
});

test('"tutto" and amounts above the balance request everything', async () => {
  for (const amount of ['tutto', '5m']) {
    const api = withdrawApi();
    const { router } = testRouter({ api });
    const submit = fakeModal(bankWithdrawForm.encode({}), { amount }) as Fake;
    await router.dispatch(submit);
    assert.deepEqual(api.writes().map((c) => c.body), [{ all: true }], amount);
    assert.match(textOf(submit.of('editReply')[0]), /\*\*3,010,000\*\* silver/);
  }
});

test('an unreadable amount, or one below the smallest credit, writes nothing', async () => {
  const api = withdrawApi();
  const { router } = testRouter({ api });
  const bad = fakeModal(bankWithdrawForm.encode({}), { amount: 'lots' }) as Fake;
  await router.dispatch(bad);
  assert.match(textOf(bad.of('editReply')[0]), /That amount is not valid/);
  const small = fakeModal(bankWithdrawForm.encode({}), { amount: '100k' }) as Fake;
  await router.dispatch(small);
  assert.match(textOf(small.of('editReply')[0]), /smallest one is 620,000/);
  assert.equal(api.writes().length, 0);
});

test('Movements pages replace the message they are on', async () => {
  const api = new FakeActorApi().on('GET', 'api/bank/transactions', page([tx(9, '-200000.00', { status: 'pending' })], { total_pages: 3, current_page: 2 }));
  const { router } = testRouter({ api });
  const click = fakeButton(bankHistory.encode({ user: 0, discord: OFFICER_ID, page: 2 })) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls[0].params, { page: 2, limit: 10, user_id: undefined, sort: 'created_at', order: 'desc' });
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /Clawback \*\*−200,000\*\* · available/);
  assert.match(text, /Page 2 of 3/);
});

test("another member's movements need bank.view_others, even from a button", async () => {
  const { router, api } = testRouter({ caps: { permissions: [] } });
  const click = fakeButton(bankHistory.encode({ user: 41, discord: FOXY, page: 1 })) as Fake;
  await router.dispatch(click);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(click.last()), /bank\.view_others/);
});

// ── Staff commands ──────────────────────────────────────────────────────────

test('/bank pending lists the queue with a Review button each; Review opens Approve and Reject', async () => {
  const api = decidingApi().on('GET', 'api/bank/transactions', page([tx(482, '2000000.00'), tx(483, '500000.00', { to_username: 'ivy' })]));
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const list = fakeCommand({ name: 'bank', sub: 'pending' }) as Fake;
  await router.dispatch(list);
  assert.equal(api.calls[0].params?.global, true);
  assert.equal(api.calls[0].params?.status, 'requested');
  const text = textOf(list.of('editReply')[0]);
  assert.match(text, /Withdrawals awaiting approval · 2/);
  assert.match(text, new RegExp(bankReview.encode({ txId: 483 })));

  const review = fakeButton(bankReview.encode({ txId: 482 })) as Fake;
  await router.dispatch(review);
  const card = textOf(review.of('editReply')[0]);
  assert.match(card, /v1:bank:approve:482/);
  assert.match(card, /v1:bank:reject:482/);
  assert.equal(api.writes().length, 0);
});

test('/bank approve id: decides, and says whether the member was told', async () => {
  const api = decidingApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const interaction = fakeCommand({ name: 'bank', sub: 'approve', options: { id: 482 }, closedDms: [FOXY] }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/bank/transactions/withdraw/accept']);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /Withdrawal #482 approved/);
  assert.match(text, /direct messages are closed/);
});

test('/bank tx delete asks for confirmation before deleting', async () => {
  const api = new FakeActorApi().on('DELETE', 'api/bank/transactions/{id}', null);
  const { router } = testRouter({ api, caps: { permissions: ['bank.transactions.delete'] } });
  const interaction = fakeCommand({ name: 'bank', group: 'tx', sub: 'delete', options: { id: 77 } }) as Fake;
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('reply')[0]), /Delete movement #77\?/);
  assert.equal(api.calls.length, 0);
  const confirmId = textOf(interaction.of('reply')[0]).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];
  const click = fakeButton(confirmId) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['DELETE', 'api/bank/transactions/77']]);
  assert.match(textOf(click.of('editReply')[0]), /Movement #77 deleted/);
});

test('/bank tx add parses a signed amount and credits the member', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('POST', 'api/bank/transactions', (call) => ({ ...tx(90, (call.body as { amount: string }).amount, { status: 'pending' }) }));
  const { router } = testRouter({ api, caps: { permissions: ['bank.transactions.create'] } });
  const interaction = fakeCommand({
    name: 'bank', group: 'tx', sub: 'add', options: { user: { id: FOXY, username: 'foxy' }, amount: '-1,5m' }, members: [FOXY],
  }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.writes()[1].body, { to_user_id: 41, amount: '-1500000' });
  assert.match(textOf(interaction.of('editReply')[0]), /−1,500,000/);
});

test('/bank tx edit with nothing to change sends nothing', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['bank.transactions.edit'] } });
  const interaction = fakeCommand({ name: 'bank', group: 'tx', sub: 'edit', options: { id: 77 } }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(interaction.of('editReply')[0]), /Nothing to change/);
});
