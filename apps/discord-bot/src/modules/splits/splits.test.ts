import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import type { AutocompleteCtx } from '../../framework/index.js';
import { translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import type { SplitDetail } from './api.js';
import { buffNote, cityName, forumIds, namesLine, splitForumPost } from './forum.js';
import { equalShare } from './money.js';
import {
  pickedSplitId,
  splitAdd,
  splitCommand,
  splitCreateForm,
  splitFilter,
  splitMembersPage,
  splitNew,
  splitOpen,
  splitParticipants,
  splitRemove,
  splitRoster,
  splitShow,
  splitStatus,
  splitStatusPick,
  splitWeightForm,
  splitWeightPick,
} from './index.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;
const AUTHOR = 7; // the fake member's user id
const FOXY = '222222222222222222';
const NYX = '222222222222222229';

const textOf = (payload: unknown): string => JSON.stringify(payload);
const flagsOf = (payload: unknown): number => (payload as { flags?: number }).flags ?? 0;
const confirmIdOf = (payload: unknown): string => textOf(payload).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];

function split(extra: Record<string, unknown> = {}) {
  return {
    id: 118,
    status: 'pending',
    created_by_id: 99,
    created_by_username: 'kaelthar',
    event_id: 7,
    event_title: 'ZvZ Wednesday',
    estimated_market_value: '48300000.00',
    market_tax: '6',
    fee: '15',
    repair_value: '0',
    bags_value: '0',
    net_value: null,
    note: null,
    origin_read_only: false,
    archived_at: null,
    participant_count: 2,
    island_name: 'Wolf Den',
    island_city: 'martlock',
    island_tab_name: 'Loot',
    created_at: '2026-12-03T20:00:00Z',
    updated_at: '2026-12-03T20:00:00Z',
    bags: [],
    participants: [
      { user_id: 99, username: 'kaelthar', discord_id: '333333333333333333', weight: '1', share_amount: null },
      { user_id: 41, username: 'foxy', discord_id: FOXY, weight: '1', share_amount: null },
    ],
    ...extra,
  };
}

function splitApi(extra: Record<string, unknown> = {}): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/splits/{id}', split(extra))
    .on('POST', 'api/splits/{id}/complete', split({ ...extra, status: 'completed' }))
    .on('POST', 'api/splits/{id}/lost', split({ ...extra, status: 'lost' }))
    .on('POST', 'api/splits/{id}/not-completed', split({ ...extra, status: 'not_completed' }));
}

const viewSplit = (options: Record<string, string> = { split: '118' }) => fakeCommand({ name: 'split', sub: 'view', options }) as Fake;

// ── Detail ──────────────────────────────────────────────────────────────────

test('/split view split: splits.edit gets the status select and the participant picker', async () => {
  const { router } = testRouter({ api: splitApi(), caps: { permissions: ['splits.view', 'splits.edit'] } });
  const interaction = viewSplit();
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, new RegExp(splitStatusPick.encode({ id: 118 })));
  assert.match(text, /"value":"completed"/);
  assert.match(text, /"value":"lost"/);
  assert.match(text, new RegExp(splitAdd.encode({ id: 118, view: 'detail' })));
  assert.match(text, /"type":5/, 'Discord user picker');
  assert.match(text, new RegExp(splitParticipants.encode({ id: 118 })));
  assert.match(text, /💰 Total \*\*48,300,000\*\* · 👥 \*\*2\*\*/);
  // (48.3m − 6% market tax) − 15% guild fee, between two.
  assert.match(text, /### 💰 Each \*\*19,295,850\*\*/);
  assert.match(text, /guild fee 15% · market tax 6%/);
});

test('/split view: a typed #118 opens the same detail', async () => {
  const { router, api } = testRouter({ api: splitApi(), caps: { permissions: ['splits.view'] } });
  const interaction = viewSplit({ split: '#118' });
  await router.dispatch(interaction);
  assert.deepEqual(api.calls.map((c) => c.path), ['api/splits/118']);
  assert.match(textOf(interaction.of('editReply')[0]), /🧾 ZvZ Wednesday/);
});

test('/split view: someone else sees no controls, splits.edit does', async () => {
  const viewer = testRouter({ api: splitApi(), caps: { permissions: ['splits.view'] } });
  const plain = viewSplit();
  await viewer.router.dispatch(plain);
  assert.doesNotMatch(textOf(plain.of('editReply')[0]), /v1:split:status-pick|v1:split:add/);

  const editor = testRouter({ api: splitApi(), caps: { permissions: ['splits.view', 'splits.edit'] } });
  const officer = viewSplit();
  await editor.router.dispatch(officer);
  assert.match(textOf(officer.of('editReply')[0]), /v1:split:status-pick:118/);
});

test('the author of a split (by hand or through an event) sees no controls without splits.edit', async () => {
  const { router } = testRouter({ api: splitApi({ created_by_id: AUTHOR }), caps: { permissions: ['splits.view', 'splits.create'] } });
  const interaction = viewSplit();
  await router.dispatch(interaction);
  assert.doesNotMatch(textOf(interaction.of('editReply')[0]), /v1:split:status-pick|v1:split:add/);
});

test('a closed split offers no status select and no picker, even to splits.edit', async () => {
  const { router } = testRouter({ api: splitApi({ status: 'completed' }), caps: { permissions: ['splits.view', 'splits.edit'] } });
  const interaction = viewSplit();
  await router.dispatch(interaction);
  assert.doesNotMatch(textOf(interaction.of('editReply')[0]), /v1:split:status-pick|v1:split:add/);
});

// ── Status ──────────────────────────────────────────────────────────────────

test('the status select without splits.edit is refused, even for the author, before any backend call', async () => {
  const api = splitApi({ created_by_id: AUTHOR });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view', 'splits.create'] } });
  const pick = fakeSelect(splitStatusPick.encode({ id: 118 }), ['completed']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.calls, []);
  const reply = pick.of('reply')[0];
  assert.ok(flagsOf(reply) & EPHEMERAL);
  assert.match(textOf(reply), /splits\.edit/);
});

test('the status select: splits.edit confirms, then the split is completed', async () => {
  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const pick = fakeSelect(splitStatusPick.encode({ id: 118 }), ['completed']) as Fake;
  await router.dispatch(pick);
  assert.equal(api.writes().length, 0, 'nothing before the confirmation');
  const prompt = pick.of('reply')[0];
  assert.match(textOf(prompt), /Mark split #118 as completed\?/);
  assert.match(textOf(prompt), /credited their share/);

  const click = fakeButton(confirmIdOf(prompt)) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/splits/118/complete']);
  assert.match(textOf(click.of('editReply')[0]), /✅ Split #118 completed/);
});

test('splits.edit closes someone else\'s split from the select', async () => {
  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const pick = fakeSelect(splitStatusPick.encode({ id: 118 }), ['not_completed']) as Fake;
  await router.dispatch(pick);
  await router.dispatch(fakeButton(confirmIdOf(pick.of('reply')[0])) as Fake);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/splits/118/not-completed']);
});

test('picking the current status changes nothing', async () => {
  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.view', 'splits.edit'] } });
  const pick = fakeSelect(splitStatusPick.encode({ id: 118 }), ['current']) as Fake;
  await router.dispatch(pick);
  assert.match(textOf(pick.of('reply')[0]), /Split #118 keeps its status/);
  const click = fakeButton(confirmIdOf(pick.of('reply')[0])) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(click.of('editReply')[0]), /🧾 ZvZ Wednesday/);
});

test('the status buttons of older detail cards still check splits.edit and confirm', async () => {
  const denied = splitApi({ created_by_id: AUTHOR });
  const viewer = testRouter({ api: denied, caps: { permissions: ['splits.view'] } });
  const click = fakeButton(splitStatus.encode({ id: 118, status: 'lost' })) as Fake;
  await viewer.router.dispatch(click);
  assert.equal(denied.writes().length, 0);
  assert.match(textOf(click.of('reply')[0]), /🔒/);

  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.view', 'splits.edit'] } });
  const own = fakeButton(splitStatus.encode({ id: 118, status: 'lost' })) as Fake;
  await router.dispatch(own);
  assert.match(textOf(own.of('reply')[0]), /Mark split #118 as lost\?/);
  await router.dispatch(fakeButton(confirmIdOf(own.of('reply')[0])) as Fake);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/splits/118/lost']);
});

test('a split that is already closed is not sent to the backend again', async () => {
  const api = splitApi({ status: 'lost' });
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const pick = fakeSelect(splitStatusPick.encode({ id: 118 }), ['completed']) as Fake;
  await router.dispatch(pick);
  const click = fakeButton(confirmIdOf(pick.of('reply')[0])) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(click.of('editReply')[0]), /Split #118 is already closed/);
});

// ── Participants ────────────────────────────────────────────────────────────

test('the participant picker adds new members at weight 1, skips those already in, and redraws in place', async () => {
  const api = splitApi()
    .on('POST', 'api/members/ensure', { user_id: 52, created: true, active: true })
    .on('POST', 'api/splits/{id}/participants', split({
      participants: [...split().participants, { user_id: 52, username: 'nyx', discord_id: NYX, weight: '1', share_amount: null }],
    }));
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const pick = fakeSelect(splitAdd.encode({ id: 118, view: 'detail' }), [FOXY, NYX]) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/members/ensure', { discord_id: NYX }],
    ['api/splits/118/participants', { user_id: 52, weight: '1' }],
  ]);
  assert.deepEqual(pick.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  const text = textOf(pick.of('editReply')[0]);
  assert.match(text, /🧾 ZvZ Wednesday/, 'the detail again');
  assert.match(text, new RegExp(`✅ Added <@${NYX}> · already in: <@${FOXY}>`));
  assert.match(text, /👥 \*\*3\*\*/);
});

test('from the participants card the picker redraws the card', async () => {
  const api = splitApi()
    .on('POST', 'api/members/ensure', { user_id: 52, created: false, active: true })
    .on('POST', 'api/splits/{id}/participants', split());
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const pick = fakeSelect(splitAdd.encode({ id: 118, view: 'members' }), [NYX]) as Fake;
  await router.dispatch(pick);
  assert.match(textOf(pick.of('editReply')[0]), /👥 Participants · 2/);
});

test('changing the roster needs splits.edit, even on a split the member created', async () => {
  const api = splitApi({ created_by_id: AUTHOR });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view', 'splits.create'] } });
  for (const interaction of [
    fakeSelect(splitAdd.encode({ id: 118, view: 'detail' }), [NYX]),
    fakeSelect(splitRemove.encode({ id: 118, page: 1 }), ['41']),
    fakeSelect(splitWeightPick.encode({ id: 118 }), ['41:1']),
    fakeButton(splitRoster.encode({ id: 118 })),
  ] as Fake[]) {
    await router.dispatch(interaction);
    assert.match(textOf(interaction.of('reply')[0]), /splits\.edit/);
  }
  assert.equal(api.writes().length, 0);
});

test('the remove select takes the picked participants out and redraws the card', async () => {
  const api = splitApi().on('DELETE', 'api/splits/{id}/participants/{user_id}', null);
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const pick = fakeSelect(splitRemove.encode({ id: 118, page: 1 }), ['41', '99']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [
    ['DELETE', 'api/splits/118/participants/41'],
    ['DELETE', 'api/splits/118/participants/99'],
  ]);
  assert.match(textOf(pick.of('editReply')[0]), new RegExp(`✅ Removed <@${FOXY}> <@333333333333333333>`));
});

test('a weight is changed from the select and its form', async () => {
  const api = splitApi().on(
    'POST',
    'api/splits/{id}/participants',
    split({ participants: [{ user_id: 41, username: 'foxy', discord_id: FOXY, weight: '1.5', share_amount: null }] }),
  );
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const pick = fakeSelect(splitWeightPick.encode({ id: 118 }), ['41:1']) as Fake;
  await router.dispatch(pick);
  const [form] = pick.of('showModal') as Array<{ custom_id: string }>;
  assert.equal(form.custom_id, splitWeightForm.encode({ id: 118, user: 41 }));
  assert.match(textOf(form), /"value":"1"/);

  const bad = fakeModal(form.custom_id, { weight: 'lots' }) as Fake;
  await router.dispatch(bad);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(bad.of('editReply')[0]), /That weight is not valid/);

  const submit = fakeModal(form.custom_id, { weight: '1,5' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/splits/118/participants', { user_id: 41, weight: '1.5' }]]);
  assert.match(textOf(submit.of('editReply')[0]), new RegExp(`<@${FOXY}> now has weight 1.5 in split #118`));
});

test('Participants lists weights, shares and buffs privately, without controls for a reader', async () => {
  const api = splitApi({
    participants: [
      {
        user_id: 41, username: 'foxy', discord_id: FOXY, weight: '2', share_amount: '1540000.00', buff_delta: '289437.75',
        buffs: [{ name: "Caller's Cut", percent: '3' }],
      },
    ],
  });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view'] } });
  const click = fakeButton(splitParticipants.encode({ id: 118 })) as Fake;
  await router.dispatch(click);
  assert.ok(flagsOf(click.of('deferReply')[0]) & EPHEMERAL);
  const text = textOf(click.of('editReply')[0]);
  assert.match(text, new RegExp(`<@${FOXY}> · ⚖️ 2 · 💰 1,540,000\\\\n-# ✨ Caller's Cut \\+3% · \\+289,438`));
  assert.doesNotMatch(text, /v1:split:add|v1:split:remove|v1:split:weight-pick/);
});

test('the participants card pages through Discord instead of the website', async () => {
  const many = Array.from({ length: 23 }, (_, i) => ({ user_id: 100 + i, username: `m${i}`, discord_id: null, weight: '1', share_amount: null }));
  const api = splitApi({ participants: many });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view', 'splits.edit'] } });
  const first = fakeButton(splitParticipants.encode({ id: 118 })) as Fake;
  await router.dispatch(first);
  const page1 = textOf(first.of('editReply')[0]);
  assert.match(page1, /\*\*m19\*\*/);
  assert.doesNotMatch(page1, /\*\*m20\*\*/);
  assert.match(page1, new RegExp(splitMembersPage.encode({ id: 118, page: 2 })));

  const next = fakeButton(splitMembersPage.encode({ id: 118, page: 2 })) as Fake;
  await router.dispatch(next);
  assert.deepEqual(next.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  const page2 = textOf(next.of('editReply')[0]);
  assert.match(page2, /\*\*m22\*\*/);
  assert.match(page2, new RegExp(splitRemove.encode({ id: 118, page: 2 })));
});

test('"Add participants" on an empty forum post opens the roster privately for splits.edit', async () => {
  const api = splitApi({ participants: [] });
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const click = fakeButton(splitRoster.encode({ id: 118 })) as Fake;
  await router.dispatch(click);
  assert.ok(flagsOf(click.of('deferReply')[0]) & EPHEMERAL);
  assert.match(textOf(click.of('editReply')[0]), new RegExp(splitAdd.encode({ id: 118, view: 'members' })));
});

// ── List ────────────────────────────────────────────────────────────────────

function listApi(): FakeActorApi {
  return splitApi().on('GET', 'api/splits', {
    items: [split(), split({ id: 117, event_title: null, status: 'completed', net_value: '1000000.00' })],
    total_items: 12,
    total_pages: 2,
    current_page: 1,
    limit: 10,
  });
}

test('/split view without a split pages the list, filters it and opens one from the select', async () => {
  const api = listApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.view'] } });
  const list = viewSplit({});
  await router.dispatch(list);
  assert.deepEqual(api.calls[0].params, { page: 1, limit: 10, status: undefined, archived: false, sort: 'created_at', order: 'desc' });
  const text = textOf(list.of('editReply')[0]);
  assert.match(text, /🧾 Loot splits · 12/);
  assert.match(text, /`#117` \*\*No event\*\* · ✅ · 💰 1,000,000 · 👥 2/);
  assert.match(text, /v1:split:page:all:2/);
  assert.match(text, new RegExp(splitFilter.encode({})));
  assert.doesNotMatch(text, /v1:split:new/, 'no "New split" without splits.create');

  const filter = fakeSelect(splitFilter.encode({}), ['lost']) as Fake;
  await router.dispatch(filter);
  assert.deepEqual(filter.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  assert.equal(api.calls.at(-1)?.params?.status, 'lost');
  assert.match(textOf(filter.of('editReply')[0]), /v1:split:page:lost:2/);

  const open = fakeSelect(splitOpen.encode({}), ['118']) as Fake;
  await router.dispatch(open);
  assert.match(textOf(open.of('editReply')[0]), /🧾 ZvZ Wednesday/);
});

test('the list offers "New split" to splits.create, which opens the form', async () => {
  const api = listApi().on('GET', 'api/splits/islands', ISLANDS).on('GET', 'api/events', { items: [], total_items: 0, total_pages: 1, current_page: 1, limit: 24 });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view', 'splits.create'] } });
  const list = viewSplit({});
  await router.dispatch(list);
  assert.match(textOf(list.of('editReply')[0]), new RegExp(splitNew.encode({})));

  const click = fakeButton(splitNew.encode({})) as Fake;
  await router.dispatch(click);
  assert.equal((click.of('showModal')[0] as { custom_id: string }).custom_id, splitCreateForm.encode({}));
});

test('the split option autocompletes by id, event and the backend search', async () => {
  const api = new FakeActorApi().on('GET', 'api/splits', (call: { params?: Record<string, unknown> }) => ({
    items: call.params?.search
      ? [split({ id: 90, event_title: 'Boss run' })]
      : [split(), split({ id: 117, event_title: 'Castle' })],
    total_items: 2, total_pages: 1, current_page: 1, limit: 25,
  }));
  const entry = splitCommand.entries.get('view')!;
  const ctx = (value: string) =>
    ({ api, caps: {} as never, t: translator('en'), locale: 'en', focused: { name: 'split', value } }) as unknown as AutocompleteCtx;
  const castle = await entry.autocomplete!(ctx('castle'));
  assert.deepEqual(castle.map((c) => c.value), ['117', '90']);
  assert.equal(castle[0].name, '#117 · Castle · Pending');
  const all = await entry.autocomplete!(ctx(''));
  assert.deepEqual(all.map((c) => c.value), ['118', '117']);
});

test('a picked or typed split id is read, anything else opens the list', () => {
  assert.equal(pickedSplitId('118'), 118);
  assert.equal(pickedSplitId('#118'), 118);
  assert.equal(pickedSplitId('ZvZ'), null);
  assert.equal(pickedSplitId(null), null);
});

// ── Create ──────────────────────────────────────────────────────────────────

const ISLANDS = [{ id: 1, name: 'Wolf Den', city: 'martlock', tabs: [{ id: 5, name: 'Loot', sort_order: 0 }] }];

test('/split create opens the form with the island tabs and the recent events', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/splits/islands', ISLANDS)
    .on('GET', 'api/events', { items: [{ id: 7, title: 'ZvZ Wednesday', start_time_utc: new Date().toISOString() }], total_items: 1, total_pages: 1, current_page: 1, limit: 24 });
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'create' }) as Fake;
  await router.dispatch(interaction);
  const [form] = interaction.of('showModal');
  assert.equal((form as { custom_id: string }).custom_id, splitCreateForm.encode({}));
  const text = textOf(form);
  assert.match(text, /Wolf Den · Loot/);
  assert.match(text, /⚔️ ZvZ Wednesday · today/);
  assert.match(text, /"value":"none"/);
  const events = api.calls.find((c) => c.path === 'api/events')!;
  assert.equal(events.params?.order, 'desc');
});

test('without access to events the form has no event field', async () => {
  const api = new FakeActorApi().on('GET', 'api/splits/islands', ISLANDS).fail('GET', 'api/events', 403, 'permission_denied');
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'create' }) as Fake;
  await router.dispatch(interaction);
  const [form] = interaction.of('showModal');
  assert.doesNotMatch(textOf(form), /"custom_id":"event"/);
});

test('/split create without islands points to the admin page', async () => {
  const api = new FakeActorApi().on('GET', 'api/splits/islands', []).on('GET', 'api/events', []);
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'create' }) as Fake;
  await router.dispatch(interaction);
  assert.equal(interaction.of('showModal').length, 0);
  assert.match(textOf(interaction.last()), /\/admin\/islands/);
});

test('the creation form creates the split, the author alone or the picked event\'s roster', async () => {
  const api = new FakeActorApi().on('POST', 'api/splits', split({ id: 120 }));
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const solo = fakeModal(splitCreateForm.encode({}), { tab: ['5'], value: '48m', repairs: '1,2m', event: ['none'], note: 'Boss' }) as Fake;
  await router.dispatch(solo);
  assert.deepEqual(api.writes()[0].body, {
    island_tab_id: 5,
    estimated_market_value: '48000000',
    repair_value: '1200000',
    bags_value: '0',
    event_id: null,
    note: 'Boss',
    participants: [{ user_id: AUTHOR, weight: '1' }],
  });
  const created = textOf(solo.of('editReply')[0]);
  assert.match(created, /✅ Split #120 created/);
  assert.match(created, new RegExp(splitAdd.encode({ id: 120, view: 'members' })));
  assert.match(created, new RegExp(splitShow.encode({ id: 120 })));

  const fromEvent = fakeModal(splitCreateForm.encode({}), { tab: ['5'], value: '2m', repairs: '', event: ['7'], note: '' }) as Fake;
  await router.dispatch(fromEvent);
  assert.deepEqual((api.writes()[1].body as { participants: unknown[] }).participants, []);
  assert.equal((api.writes()[1].body as { event_id: number }).event_id, 7);

  const bad = fakeModal(splitCreateForm.encode({}), { tab: ['5'], value: 'lots', repairs: '', note: '' }) as Fake;
  await router.dispatch(bad);
  assert.equal(api.writes().length, 2);
  assert.match(textOf(bad.of('editReply')[0]), /Some values are not valid/);
});

test('"Open the split" after the creation shows the detail in place', async () => {
  const { router } = testRouter({ api: splitApi(), caps: { permissions: ['splits.view'] } });
  const click = fakeButton(splitShow.encode({ id: 118 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(click.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  assert.match(textOf(click.of('editReply')[0]), /🧾 ZvZ Wednesday/);
});

// ── Forum post ──────────────────────────────────────────────────────────────

const ui = createKit({ brand: 'Iron Wolves', t: translator('en'), frontendUrl: 'https://guild.example' });

test('the forum post buttons use the components\' own ids', () => {
  assert.equal(forumIds.shares(118), splitParticipants.encode({ id: 118 }));
  assert.equal(forumIds.roster(118), splitRoster.encode({ id: 118 }));
});

test('a forum post without participants offers to add some; a lost one offers no shares', () => {
  const empty = textOf(splitForumPost(ui, split({ participants: [] }) as unknown as SplitDetail));
  assert.match(empty, /No participants yet/);
  assert.match(empty, new RegExp(forumIds.roster(118)));
  assert.doesNotMatch(empty, /v1:split:participants/);

  const lost = textOf(splitForumPost(ui, split({ status: 'lost' }) as unknown as SplitDetail));
  assert.match(lost, /### 💰 Total \*\*48,300,000\*\*/);
  assert.doesNotMatch(lost, /v1:split:/);
});

test('the participant line is cut at a whole name, ending with "and N more"', () => {
  const t = translator('en');
  const names = Array.from({ length: 30 }, (_, i) => `**member${String(i).padStart(2, '0')}**`);
  const { line, shown } = namesLine(t, names, 120);
  assert.ok(line.length <= 120, `${line.length} characters`);
  assert.match(line, new RegExp(`and ${30 - shown} more$`));
  const kept = line.replace(/ and \d+ more$/, '').split(' ');
  assert.deepEqual(kept, names.slice(0, shown), 'only whole names, in order');

  assert.match(namesLine(translator('it'), names, 120).line, /e altri \d+$/);
  assert.deepEqual(namesLine(t, names.slice(0, 3), 120), { line: names.slice(0, 3).join(' '), shown: 3 });
});

test('a buff note names the buffs with their percent and the silver they move when not zero', () => {
  const base = { username: 'foxy', weight: '1' };
  assert.equal(buffNote(ui, base), '', 'nothing on payloads older than buffs');
  assert.equal(buffNote(ui, { ...base, buffs: [], buff_delta: '0.00' }), '');
  assert.equal(buffNote(ui, { ...base, buffs: [], buff_delta: '-7880.40' }), '−7,880');
  assert.equal(
    buffNote(ui, { ...base, buffs: [{ name: "Caller's Cut", percent: '3' }, { name: 'Late *arrival*', percent: '-5' }], buff_delta: '14229.00' }, true),
    "Caller's Cut +3%, Late \\*arrival\\* −5% · **+14,229**",
  );
  const many = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, percent: '1' }));
  assert.equal(buffNote(ui, { ...base, buffs: many }), 'A +1%, B +1%, C +1%, +2 more');
});

test('equal weights with different buffs have no single share before the net is split', () => {
  const rows = [
    { weight: '1', effective_weight: '1.03', share_amount: null },
    { weight: '1', effective_weight: '1', share_amount: null },
  ];
  assert.equal(equalShare(rows, 1000), null);
  assert.equal(equalShare(rows.map((r) => ({ ...r, effective_weight: '1' })), 1000), 500);
  assert.equal(equalShare([{ weight: '2' }, { weight: '2' }], 1000), 500, 'older payloads use the weight');
});

test('the forum post names the city as the game does', () => {
  assert.equal(cityName('fort_sterling'), 'Fort Sterling');
  assert.equal(cityName('martlock'), 'Martlock');
});
