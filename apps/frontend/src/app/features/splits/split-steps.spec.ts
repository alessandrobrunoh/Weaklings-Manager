import { describe, expect, it } from 'vitest';

import { tabState } from './split-tabs';
import { ageInDays, formatAge, nextSplitAction, splitSteps } from './split-steps';

const openSplit = {
  status: 'pending' as const,
  island_tab_id: 3,
  participant_count: 4,
  net_value: null,
  estimated_market_value: 1000,
  market_tax: 0,
  repair_value: 0,
  bags_value: 0,
  fee: 10,
};

describe('split steps', () => {
  it('marks each step from the split data', () => {
    expect(splitSteps(openSplit)).toEqual({ tab: true, value: true, people: true, event: true });
    expect(
      splitSteps({ ...openSplit, island_tab_id: null, estimated_market_value: 0, participant_count: 0, status: 'awaiting_event' }),
    ).toEqual({ tab: false, value: false, people: false, event: false });
  });

  it('picks one next action: wait for the event, then tab, value, people, then finish', () => {
    const all = { tab: true, value: true, people: true, event: true };
    expect(nextSplitAction({ ...all, event: false, tab: false }, true)).toBe('wait-event');
    expect(nextSplitAction({ ...all, tab: false, value: false }, true)).toBe('assign-tab');
    expect(nextSplitAction({ ...all, value: false }, true)).toBe('set-value');
    expect(nextSplitAction({ ...all, people: false }, true)).toBe('add-people');
    expect(nextSplitAction(all, true)).toBe('finish');
    expect(nextSplitAction(all, false)).toBe('open');
  });

  it('formats an age without "ago"', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(formatAge('2026-12-04T12:00:00Z', 'en', now)).toBe('6 days');
    expect(formatAge('2026-12-10T08:00:00Z', 'en', now)).toBe('4 hours');
    expect(ageInDays('2026-12-04T12:00:00Z', now)).toBe(6);
  });
});

describe('tab state', () => {
  it('flags a tab marked occupied with no open split as stale', () => {
    expect(tabState({ occupied: false, open_splits: [] })).toBe('free');
    expect(tabState({ occupied: true, open_splits: [] })).toBe('stale');
    expect(
      tabState({ occupied: true, open_splits: [{ id: 1, note: 'x', event_title: null, estimated_market_value: 1 }] }),
    ).toBe('busy');
    expect(tabState({ occupied: true })).toBe('busy');
  });
});
