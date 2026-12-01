import { describe, expect, it } from 'vitest';

import {
  achievementIcon,
  displayName,
  earnedCount,
  formatRarity,
  grantableDefinitions,
  isTitleOnly,
  normalizeProfile,
  progressPercent,
  tierNumeral,
  tierToShow,
  xpOutcome,
  type AchievementDefinition,
} from './achievement-format';

function def(overrides: Partial<AchievementDefinition>): AchievementDefinition {
  return {
    id: 1,
    key: 'castle_taker',
    name: 'Castle Taker',
    category: 'conquest',
    scope: 'permanent',
    kind: 'manual',
    xp_reward: 100,
    hidden: false,
    repeatable: false,
    announce: false,
    holders: 0,
    rarity_percent: 0,
    ...overrides,
  };
}

describe('tiers and names', () => {
  it('maps tiers 1 to 10 to roman numerals and rejects the rest', () => {
    expect(tierNumeral(1)).toBe('I');
    expect(tierNumeral(4)).toBe('IV');
    expect(tierNumeral(10)).toBe('X');
    expect(tierNumeral(0)).toBeNull();
    expect(tierNumeral(11)).toBeNull();
    expect(tierNumeral(null)).toBeNull();
  });

  it('shows the tier only when the name does not already carry it', () => {
    expect(tierToShow('Slayer II', 2)).toBeNull();
    expect(tierToShow('Top 10', 1)).toBe('I');
    expect(tierToShow('Castle Taker', null)).toBeNull();
    expect(displayName('Slayer II', 2)).toBe('Slayer II');
    expect(displayName('Top 10', 1)).toBe('Top 10 · I');
  });
});

describe('achievementIcon', () => {
  it('maps catalog icon names to app glyphs, defaulting to the trophy', () => {
    expect(achievementIcon('swords')).toBe('swords');
    expect(achievementIcon('castle')).toBe('shield');
    expect(achievementIcon('calendar-check')).toBe('calendar');
    expect(achievementIcon('unknown-icon')).toBe('trophy');
    expect(achievementIcon(null)).toBe('trophy');
  });
});

describe('formatRarity', () => {
  it('uses one decimal under 10%, whole numbers above, and a floor for the rarest', () => {
    expect(formatRarity(3.24)).toBe('3.2%');
    expect(formatRarity(42.6)).toBe('43%');
    expect(formatRarity(0.04)).toBe('<0.1%');
    expect(formatRarity(0)).toBe('0%');
    expect(formatRarity(Number.NaN)).toBe('0%');
    expect(formatRarity(140)).toBe('100%');
  });

  it('follows the locale decimal separator', () => {
    expect(formatRarity(3.2, 'it-IT')).toBe('3,2%');
  });
});

describe('progressPercent', () => {
  it('clamps to 0-100 and survives a zero threshold', () => {
    expect(progressPercent(640, 1000)).toBe(64);
    expect(progressPercent(1500, 1000)).toBe(100);
    expect(progressPercent(-5, 1000)).toBe(0);
    expect(progressPercent(5, 0)).toBe(0);
  });
});

describe('xpOutcome', () => {
  it('reports retroactive unlocks as paying no XP even when the field is set', () => {
    expect(xpOutcome({ source: 'backfill', xp_awarded: 0 })).toEqual({ kind: 'retroactive' });
    expect(xpOutcome({ source: 'auto', xp_awarded: 50 })).toEqual({ kind: 'xp', amount: 50 });
    expect(xpOutcome({ source: 'auto', xp_awarded: 0 })).toEqual({ kind: 'none' });
  });
});

describe('earnedCount', () => {
  it('counts each definition once and never exceeds the visible catalog', () => {
    const earned = [{ definition_id: 1 }, { definition_id: 1 }, { definition_id: 2 }];
    expect(earnedCount({ earned: earned as never, catalog_size: 48 })).toBe(2);
    expect(earnedCount({ earned: earned as never, catalog_size: 1 })).toBe(1);
  });
});

describe('normalizeProfile', () => {
  it('fills missing arrays and caps the showcase at three', () => {
    expect(normalizeProfile({ items: [] }, 7)).toEqual({
      user_id: 7,
      earned: [],
      showcase: [],
      progress: [],
      catalog_size: 0,
    });
    const showcase = [1, 2, 3, 4].map((id) => ({ id }));
    expect(normalizeProfile({ showcase }, 7).showcase).toHaveLength(3);
  });
});

describe('grantableDefinitions', () => {
  it('keeps manual, active, non-title definitions and drops permanent ones already held', () => {
    const rows = [
      def({ id: 1, name: 'Castle Taker' }),
      def({ id: 2, name: 'MVP of the Week', scope: 'seasonal', repeatable: true }),
      def({ id: 3, name: 'Slayer I', kind: 'auto', metric: 'lifetime_kills' }),
      def({ id: 4, name: 'Champion', kind: 'auto', metric: 'season_final_rank' }),
      def({ id: 5, name: 'Founder', archived_at: '2026-11-01T00:00:00Z' }),
      def({ id: 6, name: 'Avalonian Delver' }),
    ];
    const ids = grantableDefinitions(rows, [{ definition_id: 1 }]).map((row) => row.id);
    expect(ids).toEqual([6, 2]);
  });

  it('recognises the final leaderboard titles', () => {
    expect(isTitleOnly({ metric: 'season_final_rank' })).toBe(true);
    expect(isTitleOnly({ metric: 'season_kills' })).toBe(false);
  });
});
