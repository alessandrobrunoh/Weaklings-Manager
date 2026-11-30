import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { LOCALES, translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeCommand, type FakeRecord } from '../../testing/fake-interaction.js';
import { assertGolden } from '../../testing/golden.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import { auditRecentView } from './view.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;

const ENTRIES = [
  { id: 3, action: 'bank.withdraw.accept', created_at: '2026-12-02T18:52:00Z', entity_type: 'withdrawal', entity_id: 482, user_id: 12 },
  { id: 2, action: 'settings.update', created_at: '2026-12-02T18:40:00Z', entity_type: 'settings', entity_id: null, user_id: null },
  { id: 1, action: 'bot`sync`', created_at: '2026-12-02T18:30:00Z' },
];

function page(items: unknown[]) {
  return { items, total_items: items.length, total_pages: 1, current_page: 1, per_page: 15 };
}

test('/audit recent lists the newest entries privately, filtered by action when asked', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page(ENTRIES.slice(0, 1)));
  const { router } = testRouter({ api, caps: { permissions: ['audit.view'] } });
  const interaction = fakeCommand({ name: 'audit', sub: 'recent', options: { action: ' bank ' } }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls.map((c) => c.params), [{ page: 1, limit: 15, search: 'bank', sort: 'created_at', order: 'desc' }]);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: EPHEMERAL }]);
  const reply = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(reply, /Latest actions matching “bank”/);
  assert.match(reply, /`bank\.withdraw\.accept` · withdrawal #482 · by user #12/);
  assert.match(reply, /guild\.example\/audit"/);
});

test('/audit recent without a filter sends no search', async () => {
  const api = new FakeActorApi().on('GET', 'api/audit', page([]));
  const { router } = testRouter({ api, caps: { permissions: ['audit.view'] } });
  const interaction = fakeCommand({ name: 'audit', sub: 'recent', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.calls[0].params?.search, undefined);
  assert.match(JSON.stringify(interaction.of('editReply')[0]), /Ancora nessuna azione registrata/);
});

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

for (const locale of LOCALES) {
  test(`golden: audit messages (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, `audit-recent.${locale}`, auditRecentView(ui, { entries: ENTRIES, action: null }));
    assertGolden(import.meta.url, `audit-filtered.${locale}`, auditRecentView(ui, { entries: ENTRIES.slice(0, 1), action: 'bank' }));
    assertGolden(import.meta.url, `audit-empty.${locale}`, auditRecentView(ui, { entries: [], action: 'nothing' }));
  });
}
