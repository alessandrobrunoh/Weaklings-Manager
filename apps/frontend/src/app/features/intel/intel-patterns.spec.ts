import { describe, expect, it } from 'vitest';

import type { IntelRhythmCell } from '../../core/models/api.models';
import { bestSlot, busiestSlot, MIN_DECIDED_FOR_SLOT, weekdayNames } from './intel-patterns';

function cell(over: Partial<IntelRhythmCell>): IntelRhythmCell {
  return { weekday: 0, hour: 20, fights: 1, wins: 0, decided: 1, win_rate: 0, ...over };
}

describe('bestSlot', () => {
  it('ignores slots with too few decided fights to trust', () => {
    const cells = [
      cell({ weekday: 0, decided: MIN_DECIDED_FOR_SLOT - 1, fights: 2, win_rate: 100 }),
      cell({ weekday: 1, decided: MIN_DECIDED_FOR_SLOT, fights: 3, win_rate: 66.7 }),
    ];
    expect(bestSlot(cells)?.weekday).toBe(1);
  });

  it('breaks win rate ties by the busier slot', () => {
    const cells = [
      cell({ weekday: 2, decided: 4, fights: 4, win_rate: 75 }),
      cell({ weekday: 3, decided: 8, fights: 8, win_rate: 75 }),
    ];
    expect(bestSlot(cells)?.weekday).toBe(3);
  });

  it('is null when no slot has a usable win rate', () => {
    expect(bestSlot([cell({ decided: 5, win_rate: null })])).toBeNull();
    expect(bestSlot([])).toBeNull();
  });
});

describe('busiestSlot', () => {
  it('picks the slot with the most fights, earliest first on ties', () => {
    const cells = [cell({ weekday: 4, hour: 21, fights: 6 }), cell({ weekday: 2, hour: 19, fights: 6 }), cell({ fights: 2 })];
    const busiest = busiestSlot(cells);
    expect(busiest).toMatchObject({ weekday: 2, hour: 19 });
  });

  it('does not reorder the input', () => {
    const cells = [cell({ fights: 1 }), cell({ fights: 9 })];
    busiestSlot(cells);
    expect(cells[0].fights).toBe(1);
  });
});

describe('weekdayNames', () => {
  it('starts on Monday', () => {
    const names = weekdayNames('en');
    expect(names).toHaveLength(7);
    expect(names[0]).toBe('Mon');
    expect(names[6]).toBe('Sun');
  });
});
