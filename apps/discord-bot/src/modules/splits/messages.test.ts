import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import type { SplitDetail, SplitIsland, SplitSummary } from './api.js';
import { splitForumPost } from './forum.js';
import { createFormView, createdView, detailView, listView, participantsView, statusDoneView } from './view.js';

/** Golden snapshots of the split messages, in both languages (`UPDATE_GOLDEN=1 npm test` accepts a change). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const NAMES = ['kaelthar', 'nyx', 'foxy', 'rek', 'ivy', 'garro', 'pim', 'lyra', 'thorn', 'mox', 'quill', 'sable', 'vex', 'wren', 'zed', 'brick', 'cinder', 'dusk', 'ember', 'fang', 'gale', 'hex', 'iris'];

const SPLIT = {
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
  net_value: '38591700.00',
  note: 'Boss chest, T8 bags',
  origin_read_only: false,
  archived_at: null,
  participant_count: NAMES.length,
  island_name: 'Wolf Den',
  island_city: 'martlock',
  island_tab_name: 'Loot',
  created_at: '2026-12-03T20:00:00Z',
  updated_at: '2026-12-03T20:00:00Z',
  bags: [],
  participants: NAMES.map((username, i) => ({
    user_id: 100 + i,
    username,
    // Half have a linked Discord account (a mention), half only a name.
    discord_id: i % 2 === 0 ? String(222222222222222222n + BigInt(i)) : null,
    weight: '1',
    share_amount: '1677900.00',
  })),
} as unknown as SplitDetail;

/** Four participants: the caller with Caller's Cut, one with a buff and a debuff, two without. */
const BUFFS: Array<{ effective: string; share: string; delta: string | null; buffs: Array<{ name: string; percent: string; source: string }> }> = [
  { effective: '1.03', share: '9937362.75', delta: '289437.75', buffs: [{ name: "Caller's Cut", percent: '3', source: 'rule' }] },
  {
    effective: '0.97',
    share: '9358487.25',
    delta: '-289437.75',
    buffs: [{ name: 'Veteran', percent: '2', source: 'guild_rank' }, { name: 'Late arrival', percent: '-5', source: 'manual' }],
  },
  { effective: '1', share: '9647925.00', delta: '0.00', buffs: [] },
  { effective: '1', share: '9647925.00', delta: '0.00', buffs: [] },
];
const BUFFED = {
  ...SPLIT,
  participant_count: BUFFS.length,
  participants: SPLIT.participants.slice(0, BUFFS.length).map((p, i) => ({
    ...p,
    effective_weight: BUFFS[i].effective,
    share_amount: BUFFS[i].share,
    buff_delta: BUFFS[i].delta,
    buffs: BUFFS[i].buffs.map((buff) => ({ ...buff, icon: null })),
  })),
} as unknown as SplitDetail;

const ISLANDS: SplitIsland[] = [
  {
    id: 1,
    name: 'Wolf Den',
    kind: 'city',
    city: 'martlock',
    tabs: [
      { id: 5, name: 'Loot', sort_order: 0, occupied: true, open_splits: [] },
      { id: 6, name: 'Bags', sort_order: 1, occupied: false, open_splits: [] },
    ],
  },
];

for (const locale of LOCALES) {
  test(`golden: split messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `split-${n}.${locale}`;
    assertGolden(import.meta.url, name('forum'), splitForumPost(ui, SPLIT));
    assertGolden(import.meta.url, name('forum-lost'), splitForumPost(ui, {
      ...SPLIT, status: 'lost', event_title: null, note: null, net_value: null, participants: SPLIT.participants.slice(0, 2).map((p, i) => ({ ...p, weight: String(i + 1), share_amount: null })),
    }));
    assertGolden(import.meta.url, name('detail'), detailView(ui, {
      split: SPLIT,
      statuses: ['completed', 'lost', 'not_completed'],
      statusPickId: 'v1:split:status-pick:118',
      addId: 'v1:split:add:118:detail',
      participantsId: 'v1:split:participants:118',
    }));
    assertGolden(import.meta.url, name('participants'), participantsView(ui, {
      split: SPLIT,
      page: 1,
      pageId: (p) => `v1:split:members:118:${p}`,
      addId: 'v1:split:add:118:members',
      removeId: 'v1:split:remove:118:1',
      weightId: 'v1:split:weight-pick:118',
    }));
    assertGolden(import.meta.url, name('forum-buffs'), splitForumPost(ui, BUFFED));
    assertGolden(import.meta.url, name('list'), listView(ui, {
      items: [SPLIT as unknown as SplitSummary, { ...SPLIT, id: 117, status: 'completed', event_title: null, participant_count: 4 } as unknown as SplitSummary],
      total: 12,
      page: 1,
      pages: 2,
      filter: 'all',
      pageId: (p) => `v1:split:page:all:${p}`,
      openId: 'v1:split:open',
      filterId: 'v1:split:filter',
      newId: 'v1:split:new',
    }));
    assertGolden(import.meta.url, name('status-done'), statusDoneView(ui, { id: 118, status: 'completed' }));
    assertGolden(import.meta.url, name('create-form'), createFormView(ui, {
      customId: 'v1:split:create-form',
      islands: ISLANDS,
      events: [
        { id: 7, title: 'ZvZ Wednesday', start_time_utc: '2026-12-03T20:00:00Z' },
        { id: 6, title: 'Castle Fight', start_time_utc: '2026-12-02T19:00:00Z' },
      ],
      now: new Date('2026-12-03T22:00:00Z'),
    }));
    assertGolden(import.meta.url, name('created'), createdView(ui, { id: 120, fromEvent: false, addId: 'v1:split:add:120:members', openId: 'v1:split:show:120' }));
  });
}
