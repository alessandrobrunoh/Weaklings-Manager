import { describe, expect, it } from 'vitest';

import type { SplitParticipant } from '../../core/models/api.models';
import {
  buffFactors,
  estimateBuffDelta,
  proportionalShare,
  redistributedTotal,
  splitHasBuffs,
} from './split-buffs';

const plain: SplitParticipant = { user_id: 1, username: 'A', weight: '100', share_amount: null };
const caller: SplitParticipant = {
  user_id: 2,
  username: 'Caller',
  weight: '100',
  share_amount: null,
  effective_weight: '103',
  buffs: [{ name: "Caller's Cut", percent: '3', source: 'rule' }],
};

describe('split buffs', () => {
  it('reads the buff factor from effective / base weight, 1 when missing', () => {
    const factors = buffFactors([plain, caller, { ...plain, user_id: 3, weight: 0, effective_weight: 0 }]);
    expect(factors.get(1)).toBe(1);
    expect(factors.get(2)).toBeCloseTo(1.03);
    expect(factors.get(3)).toBe(1);
  });

  it('detects buffs from the chips or a differing effective weight', () => {
    expect(splitHasBuffs([plain])).toBe(false);
    expect(splitHasBuffs([plain, { ...plain, effective_weight: '100.00' }])).toBe(false);
    expect(splitHasBuffs([plain, caller])).toBe(true);
    expect(splitHasBuffs([{ ...plain, effective_weight: '95' }])).toBe(true);
  });

  it('matches the plan example: 20 members, net 10M, caller +3%', () => {
    const net = 10_000_000;
    const totalWeight = 20 * 100;
    const totalEffective = 19 * 100 + 103;
    const callerDelta = estimateBuffDelta(net, 100, totalWeight, 103, totalEffective);
    const otherDelta = estimateBuffDelta(net, 100, totalWeight, 100, totalEffective);
    expect(proportionalShare(net, 103, totalEffective)).toBeCloseTo(514_228.66, 1);
    expect(callerDelta).toBeCloseTo(14_228.66, 1);
    expect(otherDelta).toBeCloseTo(-748.88, 1);
    // Zero-sum: what the caller gains, the other 19 give up.
    expect(callerDelta + 19 * otherDelta).toBeCloseTo(0, 0);
    expect(redistributedTotal([callerDelta, ...Array(19).fill(otherDelta), null])).toBeCloseTo(callerDelta);
  });

  it('gives nothing without a net or weights', () => {
    expect(proportionalShare(0, 1, 1)).toBe(0);
    expect(proportionalShare(100, 1, 0)).toBe(0);
    expect(estimateBuffDelta(0, 100, 200, 103, 203)).toBe(0);
  });
});
