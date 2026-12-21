import { describe, expect, it } from 'vitest';

import type { UnclaimedBalance } from '../../core/models/api.models';
import { unclaimedTone, unclaimedTotals } from './unclaimed-balances';

function member(overrides: Partial<UnclaimedBalance>): UnclaimedBalance {
  return {
    user_id: 1,
    username: 'Mira',
    balance: '100.00',
    unclaimed_total: '100.00',
    unclaimed_count: 1,
    oldest_unclaimed_at: '2026-11-01T00:00:00Z',
    days_unclaimed: 20,
    age: 'two_weeks',
    ...overrides,
  };
}

describe('unclaimedTotals', () => {
  it('sums members and silver per age bracket', () => {
    const totals = unclaimedTotals([
      member({ user_id: 1, unclaimed_total: '100.10' }),
      member({ user_id: 2, unclaimed_total: '50.20' }),
      member({ user_id: 3, unclaimed_total: '900', age: 'four_weeks', days_unclaimed: 40 }),
    ]);
    expect(totals.two_weeks).toEqual({ members: 2, amount: 150.3 });
    expect(totals.four_weeks).toEqual({ members: 1, amount: 900 });
  });

  it('is empty for an empty report', () => {
    expect(unclaimedTotals([])).toEqual({
      two_weeks: { members: 0, amount: 0 },
      four_weeks: { members: 0, amount: 0 },
    });
  });
});

describe('unclaimedTone', () => {
  it('is amber from two weeks and red from four', () => {
    expect(unclaimedTone('two_weeks')).toBe('warning');
    expect(unclaimedTone('four_weeks')).toBe('error');
  });
});
