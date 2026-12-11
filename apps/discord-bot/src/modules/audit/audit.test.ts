import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { LOCALES, translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { assertGolden } from '../../testing/golden.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import { auditArea, auditFind, auditPager, auditSearch } from './index.js';
import { SEARCH_FIELD, auditListView, auditSearchForm, type AuditIds } from './view.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;
const VIEWER = { permissions: ['audit.view'] };

const ENTRIES = [
  { id: 3, action: 'bank.withdraw.accept', created_at: '2026-12-02T18:52:00Z', entity_type: 'withdrawal', entity_id: 482, user_id: 12 },
  { id: 2, action: 'settings.update', created_at: '2026-12-02T18:40:00Z', entity_type: 'settings', entity_id: null, user_id: null },
  { id: 1, action: 'bot`sync`', created_at: '2026-12-02T18:30:00Z' },
];

function page(items: unknown[], current = 1, pages = 1) {
  return { items, total_items: items.length, total_pages: pages, current_page: current, per_page: 10 };
}

const QUERY = { page: 1, limit: 10, entity_type: undefined, search: undefined, sort: 'created_at', order: 'desc' };

test('/audit opens the first page of every area privately, with the area select and the pager', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page(ENTRIES, 1, 4));
  const { router } = testRouter({ api, caps: VIEWER });
  const interaction = fakeCommand({ name: 'audit' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => c.params), [QUERY]);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  const reply = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(reply, /## 📜 Latest actions/);
  assert.match(reply, /`bank\.withdraw\.accept` · withdrawal #482 · user #12 · <t:\d+:R>/);
  assert.match(reply, /"custom_id":"v1:audit:area"/);
  assert.match(reply, /"value":"all","emoji":\{"name":"📜"\},"default":true/);
  assert.match(reply, /"custom_id":"v1:audit:page:all:2:"/);
  assert.match(reply, /"label":"Page 1 of 4"/);
  assert.match(reply, /"custom_id":"v1:audit:search:all"/);
  assert.match(reply, /guild\.example\/audit"/);
});

test('choosing an area shows its first page in place and clears the search', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page(ENTRIES.slice(0, 1)));
  const { router } = testRouter({ api, caps: VIEWER });
  const interaction = fakeSelect(auditArea.encode({}), ['bank']) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => c.params), [{ ...QUERY, entity_type: 'TRANSACTION' }]);
  assert.deepEqual(interaction.responses.map((r) => r.kind), ['deferUpdate', 'editReply']);
  const reply = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(reply, /"value":"bank","emoji":\{"name":"💰"\},"default":true/);
  assert.match(reply, /v1:audit:search:bank/);
});

test('an unknown area value falls back to every area', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page([]));
  const { router } = testRouter({ api, caps: VIEWER });
  await router.dispatch(fakeSelect(auditArea.encode({}), ['nope']) as Fake);
  assert.equal(api.calls[0].params?.entity_type, undefined);
});

test('the pager keeps the area and the search', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page(ENTRIES, 2, 3));
  const { router } = testRouter({ api, caps: VIEWER });
  const interaction = fakeButton(auditPager.encode({ area: 'events', page: 2, search: 'CREATED' })) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => c.params), [{ ...QUERY, page: 2, entity_type: 'EVENT', search: 'CREATED' }]);
  const reply = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(reply, /Actions containing “CREATED”/);
  assert.match(reply, /v1:audit:page:events:1:CREATED/);
  assert.match(reply, /v1:audit:page:events:3:CREATED/);
});

test('Search opens the text form for the area on screen', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: VIEWER });
  const interaction = fakeButton(auditSearch.encode({ area: 'warns' }), { locale: 'it' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls, []);
  const modal = interaction.of('showModal')[0] as { custom_id: string; title: string };
  assert.equal(modal.custom_id, auditFind.encode({ area: 'warns' }));
  assert.equal(modal.title, 'Cerca nel registro');
});

test('the search form answers with a new private panel of the matches', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page([]));
  const { router } = testRouter({ api, caps: VIEWER });
  const submit = fakeModal(auditFind.encode({ area: 'all' }), { [SEARCH_FIELD]: '  bank:x%  ' }) as Fake;
  await router.dispatch(submit);

  assert.deepEqual(api.calls.map((c) => c.params?.search), ['bank x']);
  assert.deepEqual(submit.of('deferReply'), [{ flags: EPHEMERAL }]);
  const reply = JSON.stringify(submit.of('editReply')[0]);
  assert.match(reply, /🔎 No action with “bank x”/);
  assert.match(reply, /v1:audit:area/);
});

test('a member without audit.view cannot turn pages', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page(ENTRIES));
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const interaction = fakeButton(auditPager.encode({ area: 'all', page: 2, search: '' })) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(api.calls, []);
  assert.match(JSON.stringify(interaction.last()), /audit\.view/);
});

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const IDS = (area: string, search: string): AuditIds => ({
  area: 'v1:audit:area',
  page: (p) => `v1:audit:page:${area}:${p}:${search}`,
  search: `v1:audit:search:${area}`,
});

for (const locale of LOCALES) {
  test(`golden: audit messages (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, `audit-recent.${locale}`, auditListView(ui, { entries: ENTRIES, area: 'all', search: '', page: 1, pages: 4, ids: IDS('all', '') }));
    assertGolden(import.meta.url, `audit-empty.${locale}`, auditListView(ui, { entries: [], area: 'all', search: 'nothing', page: 1, pages: 1, ids: IDS('all', 'nothing') }));
    assertGolden(import.meta.url, `audit-search.${locale}`, auditSearchForm(ui, 'v1:audit:find:all'));
  });
}
