import { describe, expect, it } from 'vitest';

import {
  buildForecast,
  daysToReach,
  forecastRanks,
  type ForecastCurve,
  type ForecastMember,
  type ForecastRates,
  levelForXp,
  percentile,
  percentiles,
  projectRankDistribution,
  rankIndexForLevel,
  rankStatus,
  suggestBase,
  threshold,
  xpPerDay,
} from './progression-forecast';

const CURVE: ForecastCurve = { base: 100, exponent: 1.5, maxLevel: 50 };

const RATES: ForecastRates = {
  message: 1,
  event_create: 25,
  fight_attendance: 10,
  event_complete: 15,
  vod: 40,
};

const RANKS = [
  { name: 'Recruit', min_level: 1 },
  { name: 'Active', min_level: 3 },
  { name: 'Legend', min_level: 20 },
];

function member(overrides: Partial<ForecastMember> = {}): ForecastMember {
  return {
    current_xp: 0,
    actions: {},
    achievement_xp: 0,
    effective_multiplier: 1,
    ...overrides,
  };
}

/** A member whose only activity is `perDay` messages a day over a 14-day window. */
function messenger(perDay: number, currentXp = 0): ForecastMember {
  return member({ current_xp: currentXp, actions: { message: perDay * 14 } });
}

describe('threshold', () => {
  it('matches the backend curve, level 1 included', () => {
    expect(threshold(0, 100, 1.5)).toBe(0);
    expect(threshold(1, 100, 1.5)).toBe(0);
    expect(threshold(2, 100, 1.5)).toBe(100);
    expect(threshold(5, 100, 1.5)).toBe(800);
    expect(threshold(10, 100, 1.5)).toBe(2700);
    expect(threshold(20, 100, 1.5)).toBe(8282);
  });

  it('is linear in the base and grows with the exponent', () => {
    expect(threshold(10, 50, 1.5)).toBe(1350);
    expect(threshold(10, 100, 1)).toBe(900);
    expect(threshold(10, 100, 2)).toBe(8100);
  });
});

describe('levelForXp', () => {
  it('steps exactly at each threshold', () => {
    expect(levelForXp(0, CURVE)).toBe(1);
    expect(levelForXp(99, CURVE)).toBe(1);
    expect(levelForXp(100, CURVE)).toBe(2);
    expect(levelForXp(8281, CURVE)).toBe(19);
    expect(levelForXp(8282, CURVE)).toBe(20);
  });

  it('caps at the max level and never goes below 1', () => {
    expect(levelForXp(10_000_000, CURVE)).toBe(50);
    expect(levelForXp(10_000_000, { ...CURVE, maxLevel: 0 })).toBe(1);
    expect(levelForXp(-50, CURVE)).toBe(1);
  });
});

describe('xpPerDay', () => {
  it('prices action counts with the draft rates and the effective multiplier', () => {
    const m = member({ actions: { message: 70, event_create: 2, vod: 1 }, effective_multiplier: 1.5 });
    // (70·1 + 2·25 + 1·40) · 1.5 = 240 over 14 days
    expect(xpPerDay(m, RATES, 14)).toBeCloseTo(240 / 14);
  });

  it('adds achievement XP as its own source, not multiplied', () => {
    const m = member({ actions: { message: 70 }, achievement_xp: 50, effective_multiplier: 2 });
    expect(xpPerDay(m, RATES, 10)).toBe((70 * 2 + 50) / 10);
  });

  it('follows a draft rate change at once', () => {
    const m = member({ actions: { vod: 3 } });
    expect(xpPerDay(m, RATES, 3)).toBe(40);
    expect(xpPerDay(m, { ...RATES, vod: 100 }, 3)).toBe(100);
    expect(xpPerDay(m, { ...RATES, vod: 0 }, 3)).toBe(0);
  });

  it('ignores unknown sources and falls back to a neutral multiplier', () => {
    const m = member({ actions: { admin_adjust: 500, message: 10 }, effective_multiplier: Number.NaN });
    expect(xpPerDay(m, RATES, 10)).toBe(1);
  });

  it('never divides by less than one day and never goes negative', () => {
    expect(xpPerDay(member({ actions: { message: 5 } }), RATES, 0.25)).toBe(5);
    expect(xpPerDay(member({ achievement_xp: -100 }), RATES, 10)).toBe(0);
  });
});

describe('daysToReach', () => {
  it('rounds up to whole days', () => {
    expect(daysToReach(800, 0, 31)).toBe(26);
    expect(daysToReach(800, 400, 100)).toBe(4);
  });

  it('is 0 once reached and null with no pace', () => {
    expect(daysToReach(800, 800, 0)).toBe(0);
    expect(daysToReach(0, 0, 0)).toBe(0);
    expect(daysToReach(800, 0, 0)).toBeNull();
    expect(daysToReach(800, 0, -1)).toBeNull();
  });
});

describe('percentiles', () => {
  it('interpolates between ranks', () => {
    const values = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
    const result = percentiles(values);
    expect(result.p25).toBeCloseTo(3.25);
    expect(result.p50).toBeCloseTo(5.5);
    expect(result.p75).toBeCloseTo(7.75);
    expect(result.p90).toBeCloseTo(9.1);
  });

  it('handles empty, single and non-finite input', () => {
    expect(percentiles([])).toEqual({ p25: 0, p50: 0, p75: 0, p90: 0 });
    expect(percentiles([42])).toEqual({ p25: 42, p50: 42, p75: 42, p90: 42 });
    expect(percentiles([Number.NaN, 4, Number.POSITIVE_INFINITY]).p50).toBe(4);
    expect(percentile([1, 3], 2)).toBe(3);
  });
});

describe('suggestBase', () => {
  it('solves the base that brings the pace to the level in the given days', () => {
    const base = suggestBase(20, 1.5, 31, 81);
    expect(base).toBe(30);
    // The suggested curve puts level 20 within the target.
    expect(daysToReach(threshold(20, base ?? 0, 1.5), 0, 31)).toBeLessThanOrEqual(81);
  });

  it('returns null when there is nothing to solve and never suggests below 1', () => {
    expect(suggestBase(1, 1.5, 31, 81)).toBeNull();
    expect(suggestBase(20, 1.5, 0, 81)).toBeNull();
    expect(suggestBase(20, 1.5, 31, 0)).toBeNull();
    expect(suggestBase(50, 3, 0.01, 1)).toBe(1);
  });
});

describe('rankStatus', () => {
  it('is ok up to 67% of the season, late up to the end, then unreachable', () => {
    expect(rankStatus(0, 90)).toBe('ok');
    expect(rankStatus(60, 90)).toBe('ok');
    expect(rankStatus(61, 90)).toBe('late');
    expect(rankStatus(90, 90)).toBe('late');
    expect(rankStatus(91, 90)).toBe('unreachable');
    expect(rankStatus(null, 90)).toBe('unreachable');
  });
});

describe('rankIndexForLevel', () => {
  it('picks the highest rank reached, whatever the list order', () => {
    expect(rankIndexForLevel(RANKS, 1)).toBe(0);
    expect(rankIndexForLevel(RANKS, 19)).toBe(1);
    expect(rankIndexForLevel(RANKS, 50)).toBe(2);
    expect(rankIndexForLevel([RANKS[2], RANKS[0], RANKS[1]], 5)).toBe(2);
    expect(rankIndexForLevel([{ name: 'Late', min_level: 3 }], 1)).toBe(-1);
  });
});

describe('forecastRanks', () => {
  it('prices every rank with the draft curve and grades it on p50', () => {
    const rows = forecastRanks(RANKS, CURVE, { p25: 10, p50: 30, p75: 60, p90: 100 }, 90);
    expect(rows.map((row) => row.xp)).toEqual([0, 283, 8282]);
    expect(rows[1].days).toEqual({ p50: 10, p75: 5, p90: 3 });
    expect(rows[2].days).toEqual({ p50: 277, p75: 139, p90: 83 });
    expect(rows.map((row) => row.status)).toEqual(['ok', 'ok', 'unreachable']);
  });

  it('moves with an unsaved curve change', () => {
    const rows = forecastRanks(RANKS, { ...CURVE, base: 10 }, { p25: 10, p50: 30, p75: 60, p90: 100 }, 90);
    expect(rows[2].xp).toBe(828);
    expect(rows[2].days.p50).toBe(28);
    expect(rows[2].status).toBe('ok');
  });
});

describe('projectRankDistribution', () => {
  it('adds the pace over the remaining days to the current XP', () => {
    const members = [messenger(10), messenger(0), messenger(0, 9000)];
    const counts = projectRankDistribution(members, {
      rates: RATES,
      windowDays: 14,
      curve: CURVE,
      ranks: RANKS,
      remainingDays: 60,
    });
    // 10/day · 60 = 600 XP → level 4 → Active; 0 XP → Recruit; 9000 XP → Legend.
    expect(counts).toEqual([
      { name: 'Recruit', count: 1 },
      { name: 'Active', count: 1 },
      { name: 'Legend', count: 1 },
    ]);
  });

  it('starts from zero when asked to', () => {
    const counts = projectRankDistribution([messenger(0, 9000)], {
      rates: RATES,
      windowDays: 14,
      curve: CURVE,
      ranks: RANKS,
      remainingDays: 90,
      fromZero: true,
    });
    expect(counts.map((row) => row.count)).toEqual([1, 0, 0]);
  });
});

describe('buildForecast', () => {
  const members = [messenger(10), messenger(20), messenger(30), messenger(40), messenger(50), messenger(0)];
  const input = {
    members,
    windowDays: 14,
    seasonDays: 90,
    elapsedDays: 30,
    rates: RATES,
    curve: CURVE,
    ranks: RANKS,
  };

  it('summarises pace over active members only', () => {
    const result = buildForecast(input);
    expect(result.activeMembers).toBe(5);
    expect(result.pace.p50).toBe(30);
    expect(result.pace.p25).toBe(20);
    expect(result.pace.p90).toBeCloseTo(46);
    expect(result.lowData).toBe(false);
    expect(result.seasonEnded).toBe(false);
  });

  it('grades ranks, projects the season end and suggests a base for the top rank', () => {
    const result = buildForecast(input);
    expect(result.ranks.map((row) => row.status)).toEqual(['ok', 'ok', 'unreachable']);
    expect(result.distribution.map((row) => row.count)).toEqual([1, 5, 0]);
    expect(result.suggestionRank).toBe('Legend');
    expect(result.suggestedBase).toBe(29);
  });

  it('re-forecasts from draft rates without new data', () => {
    const result = buildForecast({ ...input, rates: { ...RATES, message: 2 } });
    expect(result.pace.p50).toBe(60);
    expect(result.suggestedBase).toBe(59);
  });

  it('runs a whole season from zero once the measured season is over', () => {
    const ended = buildForecast({
      ...input,
      elapsedDays: 90,
      members: [messenger(50, 100_000), ...members.slice(0, 4)],
    });
    expect(ended.seasonEnded).toBe(true);
    // 50/day · 90 days = 4500 XP → level 13 → Active, not the Legend its old XP would say.
    expect(ended.distribution.map((row) => row.count)).toEqual([0, 5, 0]);
  });

  it('flags thin data', () => {
    expect(buildForecast({ ...input, windowDays: 5 }).lowData).toBe(true);
    expect(buildForecast({ ...input, members: members.slice(0, 4) }).lowData).toBe(true);
  });

  it('has no suggestion without activity or ranks', () => {
    expect(buildForecast({ ...input, members: [] }).suggestedBase).toBeNull();
    const noRanks = buildForecast({ ...input, ranks: [] });
    expect(noRanks.suggestedBase).toBeNull();
    expect(noRanks.suggestionRank).toBeNull();
    expect(noRanks.distribution).toEqual([]);
  });
});
