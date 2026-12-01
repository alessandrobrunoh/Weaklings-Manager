import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import { buffNote, cityName, namesLine } from './forum.js';
import { equalShare } from './money.js';
import { splitCreateForm, splitOpen, splitParticipants, splitStatus } from './index.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;
const AUTHOR = 7; // the fake member's user id
const FOXY = '222222222222222222';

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

// ── Owner-or ────────────────────────────────────────────────────────────────

test('/split view: the author sees the status buttons without splits.edit', async () => {
  const { router } = testRouter({ api: splitApi({ created_by_id: AUTHOR }), caps: { permissions: ['splits.view'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'view', options: { id: 118 } }) as Fake;
  await router.dispatch(interaction);
  const text = textOf(interaction.of('editReply')[0]);
  assert.match(text, /v1:split:status:118:completed/);
  assert.match(text, /v1:split:status:118:lost/);
  assert.match(text, new RegExp(splitParticipants.encode({ id: 118 })));
  assert.match(text, /Total \*\*48,300,000\*\* · guild fee 15% · market tax 6%/);
  // (48.3m − 6% market tax) − 15% guild fee, between two.
  assert.match(text, /Each \*\*19,295,850\*\* · 2 participants/);
});

test('/split view: someone else sees no status buttons, splits.edit does', async () => {
  const viewer = testRouter({ api: splitApi(), caps: { permissions: ['splits.view'] } });
  const plain = fakeCommand({ name: 'split', sub: 'view', options: { id: 118 } }) as Fake;
  await viewer.router.dispatch(plain);
  assert.doesNotMatch(textOf(plain.of('editReply')[0]), /v1:split:status/);

  const editor = testRouter({ api: splitApi(), caps: { permissions: ['splits.view', 'splits.edit'] } });
  const officer = fakeCommand({ name: 'split', sub: 'view', options: { id: 118 } }) as Fake;
  await editor.router.dispatch(officer);
  assert.match(textOf(officer.of('editReply')[0]), /v1:split:status:118:completed/);
});

test('a closed split offers no status buttons, even to its author', async () => {
  const { router } = testRouter({ api: splitApi({ created_by_id: AUTHOR, status: 'completed' }), caps: { permissions: ['splits.view'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'view', options: { id: 118 } }) as Fake;
  await router.dispatch(interaction);
  assert.doesNotMatch(textOf(interaction.of('editReply')[0]), /v1:split:status/);
});

test('/split status: neither author nor splits.edit is refused after reading only the author', async () => {
  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.view', 'splits.create'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'status', options: { id: 118, status: 'completed' } }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls.map((c) => [c.method, c.path]), [['GET', 'api/splits/118']]);
  const reply = interaction.of('reply')[0];
  assert.ok(flagsOf(reply) & EPHEMERAL);
  assert.match(textOf(reply), /You can't change this split/);
  assert.match(textOf(reply), /splits\.edit/);
  assert.match(textOf(reply), /kaelthar/, 'names the author');
});

test('/split status: the author confirms, then the split is completed', async () => {
  const api = splitApi({ created_by_id: AUTHOR });
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'status', options: { id: 118, status: 'completed' } }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.writes().length, 0, 'nothing before the confirmation');
  const prompt = interaction.of('reply')[0];
  assert.match(textOf(prompt), /Mark split #118 as completed\?/);
  assert.match(textOf(prompt), /credited their share/);

  const click = fakeButton(confirmIdOf(prompt)) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/splits/118/complete']);
  assert.match(textOf(click.of('editReply')[0]), /Loot split #118: Completed/);
});

test('splits.edit closes someone else\'s split', async () => {
  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.edit'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'status', options: { id: 118, status: 'not_completed' } }) as Fake;
  await router.dispatch(interaction);
  await router.dispatch(fakeButton(confirmIdOf(interaction.of('reply')[0])) as Fake);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/splits/118/not-completed']);
});

test('the status button checks the author again for whoever clicks it', async () => {
  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.view'] } });
  const click = fakeButton(splitStatus.encode({ id: 118, status: 'lost' })) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 0);
  assert.deepEqual(click.responses.map((r) => r.kind), ['reply']);
  assert.match(textOf(click.of('reply')[0]), /🔒/);
});

test('the author marks the split lost from the button, after confirming', async () => {
  const api = splitApi({ created_by_id: AUTHOR });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view'] } });
  const click = fakeButton(splitStatus.encode({ id: 118, status: 'lost' })) as Fake;
  await router.dispatch(click);
  assert.match(textOf(click.of('reply')[0]), /Mark split #118 as lost\?/);
  const confirm = fakeButton(confirmIdOf(click.of('reply')[0])) as Fake;
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/splits/118/lost']);
});

test('a split that is already closed is not sent to the backend again', async () => {
  const api = splitApi({ created_by_id: AUTHOR, status: 'lost' });
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'split', sub: 'status', options: { id: 118, status: 'completed' } }) as Fake;
  await router.dispatch(interaction);
  const click = fakeButton(confirmIdOf(interaction.of('reply')[0])) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(click.of('editReply')[0]), /Split #118 is already closed/);
});

// ── Participants ────────────────────────────────────────────────────────────

test('/split participant: the author adds a member with a weight, or removes them', async () => {
  const api = splitApi({ created_by_id: AUTHOR })
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('POST', 'api/splits/{id}/participants', split({ created_by_id: AUTHOR }))
    .on('DELETE', 'api/splits/{id}/participants/{user_id}', split({ created_by_id: AUTHOR, participants: [] }));
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const add = fakeCommand({
    name: 'split', sub: 'participant', options: { id: 118, user: { id: FOXY, username: 'foxy' }, weight: 1.5 }, members: [FOXY],
  }) as Fake;
  await router.dispatch(add);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path, c.body]).slice(1), [
    ['POST', 'api/splits/118/participants', { user_id: 41, weight: '1.5' }],
  ]);
  assert.match(textOf(add.of('editReply')[0]), new RegExp(`<@${FOXY}> added to split #118`));

  const remove = fakeCommand({
    name: 'split', sub: 'participant', options: { id: 118, user: { id: FOXY, username: 'foxy' }, action: 'remove' }, members: [FOXY],
  }) as Fake;
  await router.dispatch(remove);
  assert.deepEqual(api.writes().at(-1)?.path, 'api/splits/118/participants/41');
  assert.match(textOf(remove.of('editReply')[0]), /removed from split #118[\s\S]*0 participants/);
});

test('/split participant: someone else\'s split needs splits.edit', async () => {
  const api = splitApi();
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const interaction = fakeCommand({
    name: 'split', sub: 'participant', options: { id: 118, user: { id: FOXY, username: 'foxy' } }, members: [FOXY],
  }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(interaction.of('reply')[0]), /splits\.edit/);
});

test('Participants lists weights and shares privately', async () => {
  const api = splitApi({ participants: [{ user_id: 41, username: 'foxy', discord_id: FOXY, weight: '2', share_amount: '1540000.00' }] });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view'] } });
  const click = fakeButton(splitParticipants.encode({ id: 118 })) as Fake;
  await router.dispatch(click);
  assert.ok(flagsOf(click.of('deferReply')[0]) & EPHEMERAL);
  assert.match(textOf(click.of('editReply')[0]), new RegExp(`<@${FOXY}> · weight 2 · 1,540,000`));
});

// ── List ────────────────────────────────────────────────────────────────────

test('/split list pages the splits and opens one from the select', async () => {
  const api = splitApi().on('GET', 'api/splits', {
    items: [split(), split({ id: 117, event_title: null, status: 'completed', net_value: '1000000.00' })],
    total_items: 12,
    total_pages: 2,
    current_page: 1,
    limit: 10,
  });
  const { router } = testRouter({ api, caps: { permissions: ['splits.view'] } });
  const list = fakeCommand({ name: 'split', sub: 'list', options: { status: 'pending' } }) as Fake;
  await router.dispatch(list);
  assert.deepEqual(api.calls[0].params, { page: 1, limit: 10, status: 'pending', archived: false, sort: 'created_at', order: 'desc' });
  const text = textOf(list.of('editReply')[0]);
  assert.match(text, /Loot splits · 12/);
  assert.match(text, /\*\*#117\*\* No event · Completed · 1,000,000/);
  assert.match(text, /v1:split:page:pending:2/);

  const open = fakeSelect(splitOpen.encode({}), ['118']) as Fake;
  await router.dispatch(open);
  assert.match(textOf(open.of('editReply')[0]), /Loot split #118 · ZvZ Wednesday/);
});

// ── Create ──────────────────────────────────────────────────────────────────

const ISLANDS = [{ id: 1, name: 'Wolf Den', city: 'martlock', tabs: [{ id: 5, name: 'Loot', sort_order: 0 }] }];

test('/split create opens the minimal form with the island tabs', async () => {
  const api = new FakeActorApi().on('GET', 'api/splits/islands', ISLANDS);
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'create' }) as Fake;
  await router.dispatch(interaction);
  const [form] = interaction.of('showModal');
  assert.equal((form as { custom_id: string }).custom_id, splitCreateForm.encode({}));
  assert.match(textOf(form), /Wolf Den · Loot/);
});

test('/split create without islands points to the admin page', async () => {
  const api = new FakeActorApi().on('GET', 'api/splits/islands', []);
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const interaction = fakeCommand({ name: 'split', sub: 'create' }) as Fake;
  await router.dispatch(interaction);
  assert.equal(interaction.of('showModal').length, 0);
  assert.match(textOf(interaction.last()), /\/admin\/islands/);
});

test('the creation form creates the split, the author alone or the event roster', async () => {
  const api = new FakeActorApi().on('POST', 'api/splits', split({ id: 120 }));
  const { router } = testRouter({ api, caps: { permissions: ['splits.create'] } });
  const solo = fakeModal(splitCreateForm.encode({}), { tab: ['5'], value: '48m', repairs: '1,2m', event: '', note: 'Boss' }) as Fake;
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
  assert.match(textOf(solo.of('editReply')[0]), /Split #120 created/);

  const fromEvent = fakeModal(splitCreateForm.encode({}), { tab: ['5'], value: '2m', repairs: '', event: '#7', note: '' }) as Fake;
  await router.dispatch(fromEvent);
  assert.deepEqual((api.writes()[1].body as { participants: unknown[]; event_id: number }).participants, []);
  assert.equal((api.writes()[1].body as { event_id: number }).event_id, 7);

  const bad = fakeModal(splitCreateForm.encode({}), { tab: ['5'], value: 'lots', repairs: '', event: '', note: '' }) as Fake;
  await router.dispatch(bad);
  assert.equal(api.writes().length, 2);
  assert.match(textOf(bad.of('editReply')[0]), /Some values are not valid/);
});

// ── Forum post: participants cut at a whole name ────────────────────────────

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

test('a buff note names the buffs with their percent and the silver delta when not zero', () => {
  const ui = createKit({ brand: 'Iron Wolves', t: translator('en'), frontendUrl: 'https://guild.example' });
  const base = { username: 'foxy', weight: '1' };
  assert.equal(buffNote(ui, base), '', 'nothing on payloads older than buffs');
  assert.equal(buffNote(ui, { ...base, buffs: [], buff_delta: '0.00' }), '');
  assert.equal(buffNote(ui, { ...base, buffs: [], buff_delta: '-7880.40' }), '−7,880 from buffs');
  assert.equal(
    buffNote(ui, { ...base, buffs: [{ name: "Caller's Cut", percent: '3' }, { name: 'Late *arrival*', percent: '-5' }], buff_delta: '14229.00' }),
    "Caller's Cut +3%, Late \\*arrival\\* −5% · +14,229 from buffs",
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
