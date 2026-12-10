import { describe, expect, it } from 'vitest';

import type { IntelOutcome } from '../../core/models/api.models';
import {
  advantageBucket,
  bucketRecords,
  compareBy,
  durationBucket,
  fameBucket,
  ipGapBucket,
  lossBucket,
  mean,
  recordOf,
  segmentBucket,
  sizeBucket,
  sumOf,
  topBy,
  weekKey,
  weeklyRecords,
} from './intel-insights';
import { regularityOf } from './intel-mass';

describe('recordOf', () => {
  it('counts outcomes and leaves unknown fights out of the win rate', () => {
    const record = recordOf(['victory', 'victory', 'defeat', 'draw', 'unknown']);
    expect(record).toMatchObject({ fights: 5, wins: 2, losses: 1, draws: 1, decided: 4, winRate: 50 });
  });

  it('has no win rate when nothing was decided', () => {
    expect(recordOf(['unknown']).winRate).toBeNull();
    expect(recordOf([]).winRate).toBeNull();
  });
});

describe('bucketRecords', () => {
  it('keeps every bucket in order, empty ones included, and skips unbucketed items', () => {
    const items: { players: number | null; outcome: IntelOutcome }[] = [
      { players: 5, outcome: 'victory' },
      { players: 25, outcome: 'defeat' },
      { players: null, outcome: 'victory' },
    ];
    const rows = bucketRecords(items, ['1-10', '11-20', '21-30'], (i) => sizeBucket(i.players), (i) => i.outcome);
    expect(rows.map((r) => [r.bucket, r.fights, r.wins])).toEqual([
      ['1-10', 1, 1],
      ['11-20', 0, 0],
      ['21-30', 1, 0],
    ]);
  });
});

describe('bucket functions', () => {
  it('sizes fights by our players', () => {
    expect(sizeBucket(0)).toBeNull();
    expect(sizeBucket(10)).toBe('1-10');
    expect(sizeBucket(11)).toBe('11-20');
    expect(sizeBucket(50)).toBe('31-50');
    expect(sizeBucket(51)).toBe('51+');
  });

  it('compares headcounts as a ratio', () => {
    expect(advantageBucket(10, 20)).toBe('much_fewer');
    expect(advantageBucket(17, 20)).toBe('fewer');
    expect(advantageBucket(20, 20)).toBe('even');
    expect(advantageBucket(28, 20)).toBe('more');
    expect(advantageBucket(40, 20)).toBe('much_more');
    expect(advantageBucket(null, 20)).toBeNull();
  });

  it('buckets the gear gap, ours minus theirs', () => {
    expect(ipGapBucket(1300, 1400)).toBe('<-50');
    expect(ipGapBucket(1370, 1400)).toBe('-50..-20');
    expect(ipGapBucket(1400, 1400)).toBe('-20..20');
    expect(ipGapBucket(1440, 1400)).toBe('20..50');
    expect(ipGapBucket(1500, 1400)).toBe('>50');
    expect(ipGapBucket(null, 1400)).toBeNull();
  });

  it('buckets the fame balance', () => {
    expect(fameBucket(0, 6_000_000)).toBe('<-5M');
    expect(fameBucket(0, 2_000_000)).toBe('-5M..-1M');
    expect(fameBucket(0, 1)).toBe('-1M..0');
    expect(fameBucket(1_000_000, 0)).toBe('0..1M');
    expect(fameBucket(5_000_000, 0)).toBe('1M..5M');
    expect(fameBucket(9_000_000, 0)).toBe('>5M');
    expect(fameBucket(null, 0)).toBeNull();
  });

  it('buckets boards, losses and durations', () => {
    expect(segmentBucket(0)).toBeNull();
    expect(segmentBucket(2)).toBe('2');
    expect(segmentBucket(7)).toBe('4+');
    expect(lossBucket(0)).toBe('0');
    expect(lossBucket(5)).toBe('3+');
    expect(durationBucket(null)).toBeNull();
    expect(durationBucket(4.9)).toBe('<5');
    expect(durationBucket(20)).toBe('20-40');
    expect(durationBucket(120)).toBe('90+');
  });
});

describe('weekKey / weeklyRecords', () => {
  it('starts weeks on Monday, UTC', () => {
    expect(weekKey('2026-12-06T23:00:00Z')).toBe('2026-11-30');
    expect(weekKey('2026-12-07T00:00:00Z')).toBe('2026-12-07');
  });

  it('lists only weeks that saw a fight, oldest first', () => {
    const rows = weeklyRecords(
      [
        { at: '2026-12-08T20:00:00Z', outcome: 'victory' as IntelOutcome },
        { at: '2026-11-24T20:00:00Z', outcome: 'defeat' as IntelOutcome },
      ],
      (i) => i.at,
      (i) => i.outcome,
    );
    expect(rows.map((r) => r.bucket)).toEqual(['2026-11-23', '2026-12-07']);
  });
});

describe('mean / sumOf / topBy', () => {
  it('ignores missing values', () => {
    expect(mean([2, null, 4, undefined])).toBe(3);
    expect(mean([null])).toBeNull();
    expect(sumOf([{ v: 1 }, { v: null }, { v: 2 }], (i) => i.v)).toBe(3);
  });

  it('keeps the top scores above zero, ties in input order', () => {
    const items = [{ id: 'a', v: 3 }, { id: 'b', v: 0 }, { id: 'c', v: 5 }, { id: 'd', v: 3 }];
    expect(topBy(items, (i) => i.v, 3).map((i) => i.id)).toEqual(['c', 'a', 'd']);
  });
});

describe('compareBy', () => {
  it('sorts numbers numerically and puts missing values first', () => {
    const rows = [{ v: 10 }, { v: null }, { v: 9 }, { v: 100 }];
    expect([...rows].sort(compareBy((r) => r.v)).map((r) => r.v)).toEqual([null, 9, 10, 100]);
  });

  it('sorts strings by locale', () => {
    const rows = [{ v: 'beta' }, { v: 'Alpha' }];
    expect([...rows].sort(compareBy((r) => r.v)).map((r) => r.v)).toEqual(['Alpha', 'beta']);
  });
});

describe('regularityOf', () => {
  it('names a member by the share of sessions they joined', () => {
    expect(regularityOf(80)).toBe('core');
    expect(regularityOf(75)).toBe('core');
    expect(regularityOf(50)).toBe('regular');
    expect(regularityOf(20)).toBe('occasional');
    expect(regularityOf(5)).toBe('rare');
  });
});
