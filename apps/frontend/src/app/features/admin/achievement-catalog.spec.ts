import { describe, expect, it } from 'vitest';

import type { AchievementDefinition } from '../../shared/components/profile-achievements/achievement-format';
import {
  ACHIEVEMENT_METRICS,
  achievementTone,
  activeFilterCount,
  categoriesOf,
  draftFromDefinition,
  EMPTY_FILTERS,
  emptyDraft,
  filterCatalog,
  filtersFromParams,
  filtersToParams,
  metricsForScope,
  normalizeDraft,
  toCreateRequest,
  toUpdateRequest,
  validateDraft,
} from './achievement-catalog';

function def(overrides: Partial<AchievementDefinition>): AchievementDefinition {
  return {
    id: 1,
    key: 'slayer_1',
    name: 'Slayer I',
    description: '100 kills.',
    icon: 'swords',
    category: 'combat',
    tier: 1,
    scope: 'permanent',
    kind: 'auto',
    metric: 'lifetime_kills',
    threshold: 100,
    xp_reward: 25,
    hidden: false,
    repeatable: false,
    announce: false,
    holders: 3,
    rarity_percent: 12.5,
    ...overrides,
  };
}

describe('metricsForScope', () => {
  it('splits season and lifetime metrics, with membership days in both', () => {
    const seasonal = metricsForScope('seasonal');
    const permanent = metricsForScope('permanent');
    expect(seasonal.every((m) => m.startsWith('season_') || m === 'membership_days')).toBe(true);
    expect(permanent.some((m) => m.startsWith('season_'))).toBe(false);
    expect(seasonal).toContain('membership_days');
    expect(permanent).toContain('membership_days');
    expect(new Set([...seasonal, ...permanent]).size).toBe(ACHIEVEMENT_METRICS.length);
  });
});

describe('achievementTone', () => {
  it('colours by catalog icon and falls back by kind', () => {
    expect(achievementTone({ icon: 'Crown', kind: 'auto' })).toBe('warning');
    expect(achievementTone({ icon: 'coins', kind: 'auto' })).toBe('success');
    expect(achievementTone({ icon: 'calendar-check', kind: 'manual' })).toBe('info');
    expect(achievementTone({ icon: null, kind: 'manual' })).toBe('special');
    expect(achievementTone({ icon: 'unknown', kind: 'auto' })).toBe('warning');
  });
});

describe('filterCatalog', () => {
  const rows = [
    def({ id: 1 }),
    def({ id: 2, key: 'mvp_week', name: 'MVP of the Week', description: 'Best player of the week.', kind: 'manual', scope: 'seasonal', category: 'recognition', metric: null }),
    def({ id: 3, key: 'old', name: 'Old one', archived_at: '2026-10-01T00:00:00Z' }),
  ];

  it('hides retired definitions unless asked', () => {
    expect(filterCatalog(rows, EMPTY_FILTERS).map((r) => r.id)).toEqual([1, 2]);
    expect(filterCatalog(rows, { ...EMPTY_FILTERS, showArchived: true })).toHaveLength(3);
  });

  it('filters by scope, kind, category and text', () => {
    expect(filterCatalog(rows, { ...EMPTY_FILTERS, scope: 'seasonal' }).map((r) => r.id)).toEqual([2]);
    expect(filterCatalog(rows, { ...EMPTY_FILTERS, kind: 'auto' }).map((r) => r.id)).toEqual([1]);
    expect(filterCatalog(rows, { ...EMPTY_FILTERS, category: 'recognition' }).map((r) => r.id)).toEqual([2]);
    expect(filterCatalog(rows, { ...EMPTY_FILTERS, query: 'MVP' }).map((r) => r.id)).toEqual([2]);
    expect(filterCatalog(rows, { ...EMPTY_FILTERS, query: '100 kills' }).map((r) => r.id)).toEqual([1]);
  });

  it('counts active facets and lists categories', () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...EMPTY_FILTERS, query: ' x ', kind: 'auto', showArchived: true })).toBe(3);
    expect(categoriesOf(rows)).toEqual(['combat', 'recognition']);
  });

  it('round-trips the filters through the URL and ignores unknown facet values', () => {
    const filters = { query: 'slay', scope: 'seasonal', kind: 'manual', category: 'combat', showArchived: true } as const;
    const params = filtersToParams(filters);
    expect(params).toEqual({ search: 'slay', scope: 'seasonal', kind: 'manual', category: 'combat', archived: 'true' });
    expect(filtersFromParams(new Map(Object.entries(params)) as unknown as { get(name: string): string | null })).toEqual(filters);
    expect(filtersToParams(EMPTY_FILTERS)).toEqual({ search: null, scope: null, kind: null, category: null, archived: null });
    expect(filtersFromParams({ get: (name) => (name === 'scope' ? 'bogus' : name === 'kind' ? 'other' : null) })).toEqual(EMPTY_FILTERS);
  });
});

describe('draft rules', () => {
  it('clears metric and threshold for manual achievements and repeatable for automatic ones', () => {
    const manual = normalizeDraft({ ...emptyDraft(), kind: 'manual', metric: 'lifetime_kills', threshold: '5' });
    expect(manual.metric).toBe('');
    expect(manual.threshold).toBe('');
    const auto = normalizeDraft({ ...emptyDraft(), kind: 'auto', repeatable: true });
    expect(auto.repeatable).toBe(false);
  });

  it('drops a metric the new scope does not allow and zeroes XP for leaderboard titles', () => {
    const moved = normalizeDraft({ ...emptyDraft(), kind: 'auto', scope: 'seasonal', metric: 'lifetime_kills' });
    expect(moved.metric).toBe('');
    const title = normalizeDraft({ ...emptyDraft(), kind: 'auto', scope: 'seasonal', metric: 'season_final_rank', xpReward: '50' });
    expect(title.xpReward).toBe('0');
  });
});

describe('validateDraft', () => {
  const valid = {
    ...emptyDraft(),
    key: 'castle_taker',
    name: 'Castle Taker',
    category: 'conquest',
    xpReward: '100',
  };

  it('accepts a complete manual draft', () => {
    expect(validateDraft(valid, 'create')).toEqual([]);
  });

  it('mirrors the backend checks', () => {
    expect(validateDraft({ ...valid, key: 'Bad Key!' }, 'create')).toContain('key');
    expect(validateDraft({ ...valid, name: ' ' }, 'create')).toContain('name');
    expect(validateDraft({ ...valid, category: 'x'.repeat(25) }, 'create')).toContain('category');
    expect(validateDraft({ ...valid, tier: '0' }, 'create')).toContain('tier');
    expect(validateDraft({ ...valid, xpReward: '10001' }, 'create')).toContain('xpReward');
    expect(validateDraft({ ...valid, xpReward: '1.5' }, 'create')).toContain('xpReward');
    const auto = { ...valid, kind: 'auto' as const, metric: '', threshold: '0' };
    expect(validateDraft(auto, 'create')).toEqual(expect.arrayContaining(['metric', 'threshold']));
  });

  it('does not re-check the fixed key or metric when editing', () => {
    const draft = draftFromDefinition(def({ key: 'legacy-key' }));
    expect(validateDraft(draft, 'edit')).toEqual([]);
  });
});

describe('request bodies', () => {
  it('builds a create body with trimmed text, nulls for blanks and no metric on manual ones', () => {
    const body = toCreateRequest({
      ...emptyDraft(),
      key: ' Castle_Taker ',
      name: ' Castle Taker ',
      category: 'conquest',
      description: '  ',
      xpReward: '100',
      repeatable: true,
      announce: true,
    });
    expect(body).toEqual({
      key: 'castle_taker',
      name: 'Castle Taker',
      description: null,
      icon: null,
      category: 'conquest',
      tier: null,
      scope: 'permanent',
      kind: 'manual',
      metric: null,
      threshold: null,
      xp_reward: 100,
      hidden: false,
      repeatable: true,
      announce: true,
    });
  });

  it('sends only changed fields on update, clearing tier with 0', () => {
    const original = def({});
    const draft = { ...draftFromDefinition(original), threshold: '200', tier: '', hidden: true };
    expect(toUpdateRequest(draft, original)).toEqual({ tier: 0, threshold: 200, hidden: true });
    expect(toUpdateRequest(draftFromDefinition(original), original)).toEqual({});
  });
});
