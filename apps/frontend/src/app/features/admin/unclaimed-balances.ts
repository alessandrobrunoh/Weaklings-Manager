import type { UnclaimedAge, UnclaimedBalance } from '../../core/models/api.models';

/** Members and silver in one age bracket of the unclaimed-balances report. */
export interface UnclaimedBracket {
  readonly members: number;
  readonly amount: number;
}

/** Totals of the report per age bracket. `amount` is what expiring every member would take. */
export type UnclaimedTotals = Readonly<Record<UnclaimedAge, UnclaimedBracket>>;

/** Rounds to cents so sums of decimal amounts do not drift. */
function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Sums the report per bracket (two weeks, four weeks). */
export function unclaimedTotals(members: readonly UnclaimedBalance[]): UnclaimedTotals {
  const totals: Record<UnclaimedAge, { members: number; amount: number }> = {
    two_weeks: { members: 0, amount: 0 },
    four_weeks: { members: 0, amount: 0 },
  };
  for (const member of members) {
    const bracket = totals[member.age];
    bracket.members += 1;
    bracket.amount = roundCents(bracket.amount + (Number(member.unclaimed_total) || 0));
  }
  return totals;
}

/** Chip tone of a bracket: amber from two weeks, red from four. Never the only signal: the chip carries text. */
export function unclaimedTone(age: UnclaimedAge): 'warning' | 'error' {
  return age === 'four_weeks' ? 'error' : 'warning';
}
