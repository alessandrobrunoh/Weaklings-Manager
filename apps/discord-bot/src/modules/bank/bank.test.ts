import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { TONES } from '../../ui/tones.js';
import {
  bankApprove,
  bankDecide,
  bankHistory,
  bankMoves,
  bankMovesFilter,
  bankNext,
  bankOpen,
  bankPending,
  bankReject,
  bankReview,
  bankTxAdd,
  bankTxAddForm,
  bankTxDelete,
  bankTxEdit,
  bankTxEditForm,
  bankTxPick,
  bankWithdraw,
  bankWithdrawForm,
  bankWithdrawQuick,
} from './index.js';

type Fake = Interaction & FakeRecord;

const FOXY = '222222222222222222';
const OFFICER_ID = '100000000000000001';
const EPHEMERAL = 1 << 6;
const STAFF = ['bank.withdraw.accept'];
const ME = { user: 0, discord: OFFICER_ID };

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
  assert.match(text, /⚔ Iron Wolves · Banca · Richiesta #482 · Approvata/, 'a channel card is in the server language');
  assert.match(text, new RegExp(`## 💸 Prelievo di <@${FOXY}>`));
  assert.match(text, /### 💰 2\.000\.000 silver/);
  assert.match(text, new RegExp(`✅ <@${OFFICER_ID}> · <t:\\d+:t>`));
  assert.doesNotMatch(text, /v1:bank:/, 'the decided card has no buttons left');
  assert.deepEqual((card as unknown as { allowedMentions: unknown }).allowedMentions, { parse: [], users: [], roles: [] });

  assert.equal(click.dms.length, 1);
  assert.equal(click.dms[0].userId, FOXY);
  const dm = textOf(click.dms[0].payload);
  assert.match(dm, /Prelievo approvato/);
  assert.match(dm, /2\.000\.000/);
  assert.match(dm, /guild\.example\/bank/, 'the DM button opens the website: a DM has no server to check a click against');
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
  assert.match(textOf(card), /Request #482 · Rejected/);
  assert.match(textOf(card), new RegExp(`✖ <@${OFFICER_ID}>`));
  assert.match(textOf(click.dms[0].payload), /Withdrawal rejected/);
  assert.match(textOf(click.dms[0].payload), /goes back to your balance/);
  assert.match(textOf(click.dms[0].payload), /Request again/);
});

test('closed DMs never undo or hide the decision', async () => {
  const api = decidingApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(bankApprove.encode({ txId: 482 }), { closedDms: [FOXY] }) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 1);
  assert.equal(click.dms.length, 0);
  assert.match(textOf(click.of('editReply')[0]), /Request #482 · Approved/);
  assert.equal(click.of('followUp').length, 0, 'no error is shown for a closed inbox');
});

test('an unknown Discord id still decides the card, naming the member by username, without a DM', async () => {
  const api = decidingApi().fail('GET', 'api/users/{id}/roles', 403, 'permission_denied');
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const click = fakeButton(bankApprove.encode({ txId: 482 })) as Fake;
  await router.dispatch(click);
  assert.match(textOf(click.of('editReply')[0]), /Withdrawal by \*\*foxy\*\*/);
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
  assert.match(textOf(legacyAccept.of('editReply')[0]), /Approved/);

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

test('legacy bank:request_all opens the withdrawal form with "All" picked', async () => {
  const api = new FakeActorApi().on('GET', 'api/bank/balance', { user_id: 7, pending_total: '3010000.00', pending_count: 3, requested_total: '0', requested_count: 0 });
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const click = fakeButton('bank:request_all', { locale: 'it' }) as Fake;
  assert.equal(await router.dispatch(click), true);
  const [form] = click.of('showModal') as Array<{ custom_id: string; components: Array<{ component: { options?: Array<{ value: string; label: string; default?: boolean }> } }> }>;
  assert.equal(form.custom_id, bankWithdrawForm.encode({}));
  const options = form.components[0].component.options!;
  assert.deepEqual(options.map((o) => o.value), ['all', 'half', 'other']);
  assert.equal(options[0].default, true);
  assert.equal(options[0].label, 'Tutto · 3.010.000');
  assert.equal(options[1].label, 'Metà · 1.505.000');
  assert.equal(api.writes().length, 0, 'nothing is withdrawn until the member submits');
});

test('unrelated legacy ids are still left to the old handlers', async () => {
  const { router } = testRouter();
  assert.equal(await router.dispatch(fakeButton('bank:accept:abc') as Fake), false);
  assert.equal(await router.dispatch(fakeButton('unknown:join:42') as Fake), false);
});

// ── The panel ───────────────────────────────────────────────────────────────

function panelApi(): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/bank/balance', { user_id: 7, pending_total: '12450000.00', pending_count: 3, requested_total: '2000000.00', requested_count: 1 })
    .on('GET', 'api/bank/transactions', (call) =>
      call.params?.global ? page([tx(482, '2000000.00')], { total_items: 14, limit: 1 }) : page([tx(9, '1540000.00', { status: 'pending' })], { limit: 1 }),
    );
}

test('/bank is a private panel with Withdraw and Movements, and no staff buttons for a member', async () => {
  const api = panelApi();
  const { router } = testRouter({ api });
  const interaction = fakeCommand({ name: 'bank' }) as Fake;
  await router.dispatch(interaction);
  assert.ok(flagsOf(interaction.of('deferReply')[0]) & EPHEMERAL);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /## 💰 12,450,000 silver/);
  assert.match(text, /### available to withdraw/);
  assert.match(text, /⏳ Awaiting \*\*2,000,000\*\* · last movement <t:\d+:R>/);
  assert.match(text, new RegExp(bankWithdraw.encode({ all: false })));
  assert.match(text, new RegExp(bankMoves.encode({ ...ME, filter: 'all', page: 1 })));
  assert.doesNotMatch(text, /v1:bank:pending|v1:bank:tx-add/);
  assert.ok(!api.calls.some((c) => c.params?.global), 'the queue is not read for a member');
  assert.equal(api.writes().length, 0);
});

test('the staff see the queue with its size and a new movement, behind their permissions', async () => {
  const api = panelApi();
  const { router } = testRouter({ api, caps: { permissions: [...STAFF, 'bank.transactions.create'] } });
  const interaction = fakeCommand({ name: 'bank' }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /⏳ To approve · 14/);
  assert.match(text, new RegExp(bankPending.encode({ page: 1 })));
  assert.match(text, new RegExp(bankTxAdd.encode({ user: 7, discord: OFFICER_ID })));
});

test('"💰 Bank" on /me opens the same panel as /bank', async () => {
  const command = fakeCommand({ name: 'bank' }) as Fake;
  await testRouter({ api: panelApi() }).router.dispatch(command);
  const click = fakeButton(bankOpen.encode({})) as Fake;
  await testRouter({ api: panelApi() }).router.dispatch(click);
  assert.ok(flagsOf(click.of('deferReply')[0]) & EPHEMERAL);
  assert.equal(textOf(click.of('editReply')[0]), textOf(command.of('editReply')[0]));
});

test("/bank user: someone else's bank needs bank.view_others before any call", async () => {
  const { router, api } = testRouter({ caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'bank', options: { user: { id: FOXY, username: 'foxy' } }, members: [FOXY] }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(interaction.last()), /bank\.view_others/);
});

test("/bank user: with bank.view_others shows their balance, without Withdraw", async () => {
  const api = panelApi().on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true });
  const { router } = testRouter({ api, caps: { permissions: ['bank.view_others'] } });
  const interaction = fakeCommand({ name: 'bank', options: { user: { id: FOXY, username: 'foxy' } }, members: [FOXY] }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, new RegExp(`### balance of <@${FOXY}>`));
  assert.doesNotMatch(text, /v1:bank:withdraw/);
  assert.match(text, new RegExp(bankMoves.encode({ user: 41, discord: FOXY, filter: 'all', page: 1 })));
  assert.equal(api.calls.find((c) => c.path === 'api/bank/balance')?.params?.user_id, 41);
});

// ── Withdrawal ──────────────────────────────────────────────────────────────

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

const form = (choice: string, amount = '') => fakeModal(bankWithdrawForm.encode({}), { choice: [choice], amount }) as Fake;

test('a typed amount requests whole credits within it and says what was really requested', async () => {
  const api = withdrawApi();
  const { router } = testRouter({ api });
  const submit = form('all', '2m');
  await router.dispatch(submit);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/bank/transactions/withdraw', { transaction_ids: [2, 3] }]]);
  const text = textOf(submit.of('editReply')[0]);
  assert.match(text, /✅ Request sent · 1,470,000/);
  assert.match(text, /-# Credits are withdrawn whole: 1,470,000 is the closest total to 2,000,000/);
  assert.match(text, new RegExp(bankMoves.encode({ ...ME, filter: 'all', page: 1 })), 'Movements is the next step');
  assert.ok(flagsOf(submit.of('deferReply')[0]) & EPHEMERAL);
});

test('the quick choices: All requests everything, Half the credits within half the balance', async () => {
  for (const [choice, body] of [['all', { all: true }], ['half', { transaction_ids: [2, 3] }]] as const) {
    const api = withdrawApi();
    const { router } = testRouter({ api });
    await router.dispatch(form(choice));
    assert.deepEqual(api.writes().map((c) => c.body), [body], choice);
  }
  const api = withdrawApi();
  const { router } = testRouter({ api });
  const above = form('other', '5m');
  await router.dispatch(above);
  assert.deepEqual(api.writes().map((c) => c.body), [{ all: true }], 'an amount above the balance requests everything');
  assert.match(textOf(above.of('editReply')[0]), /Request sent · 3,010,000/);
});

test('an unreadable or missing amount, or one below the smallest credit, writes nothing', async () => {
  const api = withdrawApi();
  const { router } = testRouter({ api });
  const bad = form('other', 'lots');
  await router.dispatch(bad);
  assert.match(textOf(bad.of('editReply')[0]), /Invalid amount/);
  const missing = form('other');
  await router.dispatch(missing);
  assert.match(textOf(missing.of('editReply')[0]), /Invalid amount/);
  const small = form('other', '100k');
  await router.dispatch(small);
  const text = textOf(small.of('editReply')[0]);
  assert.match(text, /No credit fits in 100,000/);
  assert.match(text, /smallest credit is worth \*\*620,000\*\*/);
  assert.match(text, new RegExp(bankWithdrawQuick.encode({ amount: 620_000 })));
  assert.match(text, new RegExp(bankWithdrawQuick.encode({ amount: 0 })));
  assert.equal(api.writes().length, 0);
});

test('"Withdraw 620,000" and "Withdraw all" request at once', async () => {
  const api = withdrawApi();
  const { router } = testRouter({ api });
  await router.dispatch(fakeButton(bankWithdrawQuick.encode({ amount: 620_000 })) as Fake);
  await router.dispatch(fakeButton(bankWithdrawQuick.encode({ amount: 0 })) as Fake);
  assert.deepEqual(api.writes().map((c) => c.body), [{ transaction_ids: [3] }, { all: true }]);
});

// ── Movements ───────────────────────────────────────────────────────────────

test('Movements pages replace the message they are on, with the filter kept', async () => {
  const api = new FakeActorApi().on('GET', 'api/bank/transactions', page([tx(9, '-200000.00', { status: 'pending' })], { total_pages: 3, current_page: 2 }));
  const { router } = testRouter({ api });
  const click = fakeButton(bankMoves.encode({ ...ME, filter: 'pending', page: 2 })) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls[0].params, { page: 2, limit: 10, user_id: undefined, status: 'pending', sort: 'created_at', order: 'desc' });
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, /## 📜 Your movements/);
  assert.match(text, /↩ Clawback · \*\*−200,000\*\* · ✅ available/);
  assert.match(text, /Page 2 of 3/);
  assert.match(text, new RegExp(bankMoves.encode({ ...ME, filter: 'pending', page: 3 })));
  assert.match(text, /"value":"pending","default":true/);
  assert.doesNotMatch(text, /v1:bank:tx-pick/, 'no ledger tools for a member');
});

test('the filter select reads one status from the first page; "All" clears it', async () => {
  const api = new FakeActorApi().on('GET', 'api/bank/transactions', page([]));
  const { router } = testRouter({ api });
  const pick = fakeSelect(bankMovesFilter.encode(ME), ['withdrawn']) as Fake;
  await router.dispatch(pick);
  assert.equal(api.calls[0].params?.status, 'withdrawn');
  assert.equal(api.calls[0].params?.page, 1);
  assert.match(textOf(pick.of('editReply')[0]), /No movements with this status/);
  await router.dispatch(fakeSelect(bankMovesFilter.encode(ME), ['all']) as Fake);
  assert.equal(api.calls[1].params?.status, undefined);
});

test('the old Movements page buttons still work', async () => {
  const api = new FakeActorApi().on('GET', 'api/bank/transactions', page([tx(9, '620000.00', { status: 'withdrawn', type: 'regear_credit', split_id: null })]));
  const { router } = testRouter({ api });
  const click = fakeButton(bankHistory.encode({ ...ME, page: 1 })) as Fake;
  await router.dispatch(click);
  assert.match(textOf(click.of('editReply')[0]), /🛡️ Regear refund · \*\*\+620,000\*\* · 💸 paid/);
});

test("another member's movements need bank.view_others, even from a button", async () => {
  const { router, api } = testRouter({ caps: { permissions: [] } });
  for (const click of [
    fakeButton(bankMoves.encode({ user: 41, discord: FOXY, filter: 'all', page: 1 })) as Fake,
    fakeButton(bankHistory.encode({ user: 41, discord: FOXY, page: 1 })) as Fake,
    fakeSelect(bankMovesFilter.encode({ user: 41, discord: FOXY }), ['pending']) as Fake,
  ]) {
    await router.dispatch(click);
    assert.match(textOf(click.last()), /bank\.view_others/);
  }
  assert.equal(api.calls.length, 0);
});

// ── The queue ───────────────────────────────────────────────────────────────

function queueApi(items = [tx(482, '2000000.00'), tx(483, '500000.00', { to_username: 'ivy', to_user_id: 42 })]): FakeActorApi {
  return decidingApi().on('GET', 'api/bank/transactions', (call) =>
    page(items, { total_items: call.params?.limit === 5 ? 14 : items.length, total_pages: call.params?.limit === 5 ? 3 : 1 }),
  );
}

test('the queue is paginated in Discord, each request with Review', async () => {
  const api = queueApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const open = fakeButton(bankPending.encode({ page: 2 })) as Fake;
  await router.dispatch(open);
  assert.equal(open.of('deferUpdate').length, 1);
  assert.deepEqual(
    { global: api.calls[0].params?.global, status: api.calls[0].params?.status, page: api.calls[0].params?.page, limit: api.calls[0].params?.limit },
    { global: true, status: 'requested', page: 2, limit: 5 },
  );
  const text = textOf(open.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Bank · To approve/);
  assert.match(text, /## ⏳ Pending withdrawals · 14/);
  assert.match(text, /\*\*ivy\*\* · 💰 \*\*500,000\*\*/);
  assert.match(text, new RegExp(bankReview.encode({ txId: 483 })));
  assert.match(text, /Page 2 of 3/);
  assert.equal(api.writes().length, 0);
});

test('Review opens Approve, Reject and Next; a decision answers with "Next in queue"', async () => {
  const api = queueApi();
  const { router } = testRouter({ api, caps: { permissions: STAFF } });
  const review = fakeButton(bankReview.encode({ txId: 482 })) as Fake;
  await router.dispatch(review);
  const card = textOf(review.of('editReply')[0]);
  assert.match(card, new RegExp(bankDecide.encode({ txId: 482, approve: true })));
  assert.match(card, new RegExp(bankDecide.encode({ txId: 482, approve: false })));
  assert.match(card, new RegExp(bankNext.encode({ after: 482 })));
  assert.equal(api.writes().length, 0);

  const approve = fakeButton(bankDecide.encode({ txId: 482, approve: true }), { closedDms: [FOXY] }) as Fake;
  await router.dispatch(approve);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/bank/transactions/withdraw/accept', { transaction_ids: [482] }]]);
  const reply = textOf(approve.of('editReply')[0]);
  assert.equal(approve.of('deferUpdate').length, 1, 'the review is replaced by the outcome');
  assert.match(reply, /✅ Withdrawal #482 approved/);
  assert.match(reply, new RegExp(`💰 2,000,000 for <@${FOXY}>`));
  assert.match(reply, /-# ✉️ Their direct messages are closed/);
  assert.match(reply, new RegExp(bankNext.encode({ after: 0 })));
});

test('"Next" opens the following request, then wraps around; an empty queue says so', async () => {
  const { router } = testRouter({ api: queueApi(), caps: { permissions: STAFF } });
  const skip = fakeButton(bankNext.encode({ after: 482 })) as Fake;
  await router.dispatch(skip);
  assert.match(textOf(skip.of('editReply')[0]), /Request #483/);
  const wrap = fakeButton(bankNext.encode({ after: 483 })) as Fake;
  await router.dispatch(wrap);
  assert.match(textOf(wrap.of('editReply')[0]), /Request #482/);

  const empty = testRouter({ api: queueApi([]), caps: { permissions: STAFF } });
  const none = fakeButton(bankNext.encode({ after: 0 })) as Fake;
  await empty.router.dispatch(none);
  assert.match(textOf(none.of('editReply')[0]), /No withdrawals pending/);
});

// ── The ledger (staff) ──────────────────────────────────────────────────────

test('"➕ Movement" opens the amount form and credits the member of the panel', async () => {
  const api = new FakeActorApi().on('POST', 'api/bank/transactions', (call) => tx(90, (call.body as { amount: string }).amount, { status: 'pending' }));
  const { router } = testRouter({ api, caps: { permissions: ['bank.transactions.create'] } });
  const open = fakeButton(bankTxAdd.encode({ user: 41, discord: FOXY })) as Fake;
  await router.dispatch(open);
  const [modal] = open.of('showModal') as Array<{ custom_id: string }>;
  assert.equal(modal.custom_id, bankTxAddForm.encode({ user: 41, discord: FOXY }));
  assert.equal(api.calls.length, 0);

  const submit = fakeModal(bankTxAddForm.encode({ user: 41, discord: FOXY }), { amount: '-1,5m' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes().map((c) => c.body), [{ to_user_id: 41, amount: '-1500000' }]);
  const text = textOf(submit.of('editReply')[0]);
  assert.match(text, /Movement #90 recorded/);
  assert.match(text, new RegExp(`\\*\\*−1,500,000\\*\\* for <@${FOXY}>`));
});

test('a staff member manages a movement from the Movements: Edit and Delete as they may use them', async () => {
  const api = new FakeActorApi().on('GET', 'api/bank/transactions', page([tx(77, '1000000.00', { status: 'pending' })]));
  const { router } = testRouter({ api, caps: { permissions: ['bank.view_others', 'bank.transactions.edit'] } });
  const list = fakeButton(bankMoves.encode({ user: 41, discord: FOXY, filter: 'all', page: 1 })) as Fake;
  await router.dispatch(list);
  const pickId = bankTxPick.encode({ user: 41, discord: FOXY, filter: 'all', page: 1 });
  assert.match(textOf(list.of('editReply')[0]), new RegExp(pickId));

  const pick = fakeSelect(pickId, ['77']) as Fake;
  await router.dispatch(pick);
  const card = textOf(pick.of('editReply')[0]);
  assert.match(card, /🧾 Movement #77/);
  assert.match(card, new RegExp(bankTxEdit.encode({ id: 77 })));
  assert.doesNotMatch(card, /v1:bank:tx-delete/, 'no Delete without bank.transactions.delete');
  assert.equal(api.writes().length, 0);
});

test('the edit form changes the amount and the status; an empty form sends nothing', async () => {
  const api = new FakeActorApi().on('PATCH', 'api/bank/transactions/{id}', tx(77, '1500000.00', { status: 'pending' }));
  const { router } = testRouter({ api, caps: { permissions: ['bank.transactions.edit'] } });
  const nothing = fakeModal(bankTxEditForm.encode({ id: 77 }), { amount: '', status: [] }) as Fake;
  await router.dispatch(nothing);
  assert.match(textOf(nothing.of('editReply')[0]), /Nothing to change/);
  assert.equal(api.calls.length, 0);

  const submit = fakeModal(bankTxEditForm.encode({ id: 77 }), { amount: '1,5m', status: ['pending'] }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/bank/transactions/77', { amount: '1500000', status: 'pending' }]]);
  assert.match(textOf(submit.of('editReply')[0]), /Now \*\*\+1,500,000\*\* · ✅ available/);
});

test('Delete asks for confirmation before deleting', async () => {
  const api = new FakeActorApi().on('DELETE', 'api/bank/transactions/{id}', null);
  const { router } = testRouter({ api, caps: { permissions: ['bank.transactions.delete'] } });
  const click = fakeButton(bankTxDelete.encode({ id: 77 })) as Fake;
  await router.dispatch(click);
  assert.match(textOf(click.of('reply')[0]), /Delete movement #77\?/);
  assert.equal(api.calls.length, 0);
  const confirmId = textOf(click.of('reply')[0]).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];
  const confirm = fakeButton(confirmId) as Fake;
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['DELETE', 'api/bank/transactions/77']]);
  assert.match(textOf(confirm.of('editReply')[0]), /Movement #77 deleted/);
});
