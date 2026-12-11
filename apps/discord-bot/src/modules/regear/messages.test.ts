import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import type { DeathView } from './api.js';
import { decidedView, decisionDmView, queueView, rejectFormView, requestView, requestedView } from './view.js';

/** Golden snapshots of the regear messages, in both languages (`UPDATE_GOLDEN=1 npm test` accepts a change). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const FOXY = '222222222222222222';

const DEATH = {
  id: 31,
  event_id: 9,
  event_title: 'ZvZ Wednesday',
  source: 'extracted',
  killed_at: '2026-12-03T20:15:00Z',
  user_id: 41,
  player_name: 'Foxy',
  primary_build_name: 'Fallen Keeper',
  auto_estimate_total: '1410000',
  auto_estimate_breakdown: [],
  status: 'available',
  created_at: '2026-12-03T21:00:00Z',
  updated_at: '2026-12-03T21:00:00Z',
} as unknown as DeathView;

const BUDGET = { weekly_balance: 2, weekly_cap: 3, bonus_balance: 1, bonus_cap: 5 };

for (const locale of LOCALES) {
  test(`golden: regear messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `regear-${n}.${locale}`;
    assertGolden(import.meta.url, name('request'), requestView(ui, {
      requestable: [DEATH, { ...DEATH, id: 30, event_title: 'Castle', primary_build_name: null, killed_at: '2026-12-02T19:00:00Z' }],
      unavailable: [
        { death: { ...DEATH, id: 28, status: 'pending', event_title: 'Outpost' }, reason: 'pending' },
        { death: { ...DEATH, id: 27, status: 'rejected', event_title: 'Ganking' }, reason: 'rejected' },
      ],
      budget: BUDGET,
      selectId: 'v1:regear:request',
      queue: { count: 8, id: 'v1:regear:queue:1' },
    }));
    assertGolden(import.meta.url, name('request-empty'), requestView(ui, { requestable: [], unavailable: [], budget: BUDGET, selectId: 'v1:regear:request' }));
    assertGolden(import.meta.url, name('requested'), requestedView(ui, { ...DEATH, status: 'pending' }));
    assertGolden(import.meta.url, name('list'), queueView(ui, {
      items: [{ ...DEATH, status: 'pending' }, { ...DEATH, id: 32, player_name: 'Ivy', primary_build_name: null }],
      total: 8,
      page: 1,
      pages: 2,
      approveId: (id) => `v1:regear:approve:${id}`,
      rejectId: (id) => `v1:regear:reject:${id}`,
      pageId: (p) => `v1:regear:queue:${p}`,
    }));
    assertGolden(import.meta.url, name('reject-form'), rejectFormView(ui, { customId: 'v1:regear:reject-form:31', id: 31 }));
    const approved = { ...DEATH, status: 'approved', final_amount: '1410000' } as DeathView;
    const rejected = { ...DEATH, status: 'rejected', officer_note: 'Not in the comp' } as DeathView;
    const nextId = 'v1:regear:queue:1';
    assertGolden(import.meta.url, name('approved-reply'), decidedView(ui, { death: approved, decision: 'approved', member: `<@${FOXY}>`, dmSent: true, nextId }));
    assertGolden(import.meta.url, name('rejected-reply'), decidedView(ui, { death: rejected, decision: 'rejected', member: '**Foxy**', dmSent: true, nextId }));
    assertGolden(import.meta.url, name('dm-approved'), decisionDmView(ui, { death: approved, decision: 'approved', withdrawUrl: 'https://guild.example/bank' }));
    assertGolden(import.meta.url, name('dm-rejected'), decisionDmView(ui, {
      death: rejected,
      decision: 'rejected',
      ticketUrl: 'https://discord.com/channels/300000000000000001/500000000000000002/400000000000000003',
    }));
  });
}
