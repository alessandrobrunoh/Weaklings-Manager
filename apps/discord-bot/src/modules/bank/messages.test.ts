import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import type { TransactionView } from './api.js';
import {
  balanceView,
  decidedCardView,
  decidedReplyView,
  historyView,
  pendingView,
  reviewView,
  txUpdatedView,
  withdrawDmView,
  withdrawFormView,
  withdrawNoFitView,
  withdrawSentView,
} from './view.js';

/** Golden snapshots of the bank messages, in both languages (`UPDATE_GOLDEN=1 npm test` accepts a change). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const FOXY = '222222222222222222';
const OFFICER = '100000000000000001';

const TX = {
  id: 482,
  amount: '2000000.00',
  to_user_id: 41,
  to_username: 'foxy',
  status: 'requested',
  type: 'split_credit',
  split_id: 118,
  created_at: '2026-12-01T20:00:00Z',
  requested_at: '2026-12-02T18:00:00Z',
} as unknown as TransactionView;

for (const locale of LOCALES) {
  test(`golden: bank messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `bank-${n}.${locale}`;
    assertGolden(import.meta.url, name('balance'), balanceView(ui, {
      balance: { user_id: 7, pending_total: '12450000.00', pending_count: 3, requested_total: '2000000.00', requested_count: 1 } as never,
      lastMovementAt: '2026-12-01T20:00:00Z',
      otherDiscordId: null,
      withdrawId: 'v1:bank:withdraw:0',
      historyId: `v1:bank:moves:0:${OFFICER}:all:1`,
      queue: { count: 14, id: 'v1:bank:pending:1' },
      addId: null,
    }));
    assertGolden(import.meta.url, name('form'), withdrawFormView(ui, { customId: 'v1:bank:withdraw-form', available: 12_450_000 }));
    assertGolden(import.meta.url, name('sent'), withdrawSentView(ui, { total: 1_470_000, asked: 2_000_000, historyId: `v1:bank:moves:0:${OFFICER}:all:1` }));
    assertGolden(import.meta.url, name('no-fit'), withdrawNoFitView(ui, {
      asked: 100_000, smallest: 620_000, exactId: 'v1:bank:withdraw-quick:620000', allId: 'v1:bank:withdraw-quick:0',
    }));
    assertGolden(import.meta.url, name('history'), historyView(ui, {
      otherDiscordId: null,
      items: [
        TX,
        { ...TX, id: 9, amount: '-200000.00', status: 'pending', type: 'split_clawback' },
        { ...TX, id: 3, amount: '620000.00', status: 'withdrawn', type: 'regear_credit', split_id: null },
      ] as TransactionView[],
      page: 1,
      pages: 3,
      filter: 'all',
      pageId: (p) => `v1:bank:moves:0:${OFFICER}:all:${p}`,
      filterId: `v1:bank:moves-filter:0:${OFFICER}`,
      manageId: null,
    }));
    assertGolden(import.meta.url, name('pending'), pendingView(ui, {
      items: [TX, { ...TX, id: 483, amount: '500000.00', to_username: 'ivy' }] as TransactionView[],
      total: 14,
      page: 1,
      pages: 3,
      reviewId: (id) => `v1:bank:review:${id}`,
      pageId: (p) => `v1:bank:pending:${p}`,
    }));
    assertGolden(import.meta.url, name('review'), reviewView(ui, {
      tx: TX, member: `<@${FOXY}>`, approveId: 'v1:bank:approve:482', rejectId: 'v1:bank:reject:482', skipId: null,
    }));
    const decided = { transactionId: 482, member: `<@${FOXY}>`, amount: 2_000_000, officerDiscordId: OFFICER, at: '2026-12-02T18:30:00Z' };
    assertGolden(import.meta.url, name('approved-card'), decidedCardView(ui, { ...decided, decision: 'approved' }));
    assertGolden(import.meta.url, name('rejected-card'), decidedCardView(ui, { ...decided, decision: 'rejected' }));
    assertGolden(import.meta.url, name('approved-reply'), decidedReplyView(ui, { ...decided, decision: 'approved', dmSent: false, nextId: 'v1:bank:next:0' }));
    assertGolden(import.meta.url, name('dm-approved'), withdrawDmView(ui, { decision: 'approved', amount: 2_000_000, officerDiscordId: OFFICER }));
    assertGolden(import.meta.url, name('dm-rejected'), withdrawDmView(ui, { decision: 'rejected', amount: 2_000_000, officerDiscordId: OFFICER }));
    assertGolden(import.meta.url, name('tx-updated'), txUpdatedView(ui, { id: 77, amount: 1_500_000, status: 'pending' }));
  });
}
