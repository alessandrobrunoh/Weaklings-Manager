import {
  TITLE_ONLY_METRIC,
  type AchievementDefinition,
  type CreateAchievementDefinitionRequest,
  type UpdateAchievementDefinitionRequest,
} from '../../shared/components/profile-achievements/achievement-format';

/**
 * Every metric the backend evaluator knows (`METRICS` in
 * `apps/backend/crates/progression/src/achievements.rs`). The API does not list them, so this copy
 * must follow the backend when a metric is added.
 */
export const ACHIEVEMENT_METRICS = [
  'season_kills',
  'season_fights',
  'season_vods',
  'season_peak_rank',
  'season_pass_complete',
  'season_final_rank',
  'lifetime_kills',
  'lifetime_kill_fame',
  'lifetime_battles',
  'lifetime_events_organized',
  'lifetime_splits_organized',
  'lifetime_certified_weapons',
  'lifetime_seasons',
  'membership_days',
  'lifetime_messages',
] as const;

export type AchievementMetric = (typeof ACHIEVEMENT_METRICS)[number];
export type AchievementScope = 'seasonal' | 'permanent';
export type AchievementKind = 'auto' | 'manual';

const KEY_PATTERN = /^[a-z0-9_]{1,48}$/;
export const NAME_MAX = 60;
export const CATEGORY_MAX = 24;
export const DESCRIPTION_MAX = 280;
export const ICON_MAX = 40;
export const XP_MAX = 10_000;

/**
 * Metrics allowed for a scope, as the backend validates them: `season_*` metrics need the
 * seasonal scope, lifetime ones the permanent scope, and `membership_days` fits both.
 */
export function metricsForScope(scope: AchievementScope): AchievementMetric[] {
  return ACHIEVEMENT_METRICS.filter(
    (metric) => metric === 'membership_days' || metric.startsWith('season_') === (scope === 'seasonal'),
  );
}

export function isKnownMetric(value: string | null | undefined): value is AchievementMetric {
  return ACHIEVEMENT_METRICS.includes(value as AchievementMetric);
}

/** Metrics that are reached or not (threshold 1), read as a sentence rather than "≥ 1". */
export function isYesNoMetric(value: string | null | undefined): boolean {
  return value === 'season_peak_rank' || value === 'season_pass_complete';
}

/** Catalog filters owned by the admin page. Empty strings mean "any". */
export interface CatalogFilters {
  readonly query: string;
  readonly scope: '' | AchievementScope;
  readonly kind: '' | AchievementKind;
  readonly category: string;
  readonly showArchived: boolean;
}

export const EMPTY_FILTERS: CatalogFilters = {
  query: '',
  scope: '',
  kind: '',
  category: '',
  showArchived: false,
};

/** Reads the catalog filters from the page URL (`search`, `scope`, `kind`, `category`, `archived`). */
export function filtersFromParams(params: { get(name: string): string | null }): CatalogFilters {
  const scope = params.get('scope');
  const kind = params.get('kind');
  return {
    query: params.get('search') ?? '',
    scope: scope === 'seasonal' || scope === 'permanent' ? scope : '',
    kind: kind === 'auto' || kind === 'manual' ? kind : '',
    category: params.get('category') ?? '',
    showArchived: params.get('archived') === 'true',
  };
}

/** The catalog filters as query params to merge into the URL; `null` drops a key that is unset. */
export function filtersToParams(filters: CatalogFilters): Record<string, string | null> {
  return {
    search: filters.query.trim() || null,
    scope: filters.scope || null,
    kind: filters.kind || null,
    category: filters.category || null,
    archived: filters.showArchived ? 'true' : null,
  };
}

/** Facets in force, for the filter bar badge and its clear button. */
export function activeFilterCount(filters: CatalogFilters): number {
  return (
    (filters.query.trim() ? 1 : 0) +
    (filters.scope ? 1 : 0) +
    (filters.kind ? 1 : 0) +
    (filters.category ? 1 : 0) +
    (filters.showArchived ? 1 : 0)
  );
}

/** Applies the filters; retired definitions are listed only with `showArchived`. */
export function filterCatalog(
  definitions: readonly AchievementDefinition[],
  filters: CatalogFilters,
): AchievementDefinition[] {
  const query = filters.query.trim().toLowerCase();
  return definitions.filter((def) => {
    if (!filters.showArchived && def.archived_at) return false;
    if (filters.scope && def.scope !== filters.scope) return false;
    if (filters.kind && def.kind !== filters.kind) return false;
    if (filters.category && def.category !== filters.category) return false;
    if (!query) return true;
    return (
      def.name.toLowerCase().includes(query) ||
      def.key.toLowerCase().includes(query) ||
      (def.description ?? '').toLowerCase().includes(query)
    );
  });
}

/** Distinct categories, sorted, for the category facet and the editor suggestions. */
export function categoriesOf(definitions: readonly AchievementDefinition[]): string[] {
  return [...new Set(definitions.map((def) => def.category).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
}

/** Colour family of a catalog card's badge. Decorative only: the name and tags carry the meaning. */
export type AchievementTone = 'warning' | 'error' | 'info' | 'success' | 'special';

const TONE_BY_ICON: Readonly<Record<string, AchievementTone>> = {
  trophy: 'warning',
  crown: 'warning',
  medal: 'warning',
  badge: 'warning',
  star: 'warning',
  gem: 'warning',
  diamond: 'warning',
  swords: 'error',
  sword: 'error',
  target: 'error',
  flame: 'error',
  droplet: 'error',
  mountain: 'error',
  calendar: 'info',
  'calendar-check': 'info',
  'calendar-plus': 'info',
  hourglass: 'info',
  shield: 'info',
  castle: 'info',
  landmark: 'info',
  flag: 'info',
  map: 'info',
  compass: 'info',
  'message-circle': 'info',
  video: 'info',
  coins: 'success',
  scale: 'success',
  heart: 'special',
  users: 'special',
};

/**
 * Badge tone from the catalog icon name; manual achievements without a known icon read as
 * "special" (violet), automatic ones as "warning" (gold).
 */
export function achievementTone(def: Pick<AchievementDefinition, 'icon' | 'kind'>): AchievementTone {
  const key = def.icon?.trim().toLowerCase() ?? '';
  return TONE_BY_ICON[key] ?? (def.kind === 'manual' ? 'special' : 'warning');
}

/** Form state of the definition editor. Numbers stay strings until they are validated. */
export interface DefinitionDraft {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly category: string;
  readonly tier: string;
  readonly scope: AchievementScope;
  readonly kind: AchievementKind;
  readonly metric: string;
  readonly threshold: string;
  readonly xpReward: string;
  readonly hidden: boolean;
  readonly repeatable: boolean;
  readonly announce: boolean;
}

export function emptyDraft(): DefinitionDraft {
  return {
    key: '',
    name: '',
    description: '',
    icon: '',
    category: '',
    tier: '',
    scope: 'permanent',
    kind: 'manual',
    metric: '',
    threshold: '',
    xpReward: '0',
    hidden: false,
    repeatable: false,
    announce: false,
  };
}

export function draftFromDefinition(def: AchievementDefinition): DefinitionDraft {
  return {
    key: def.key,
    name: def.name,
    description: def.description ?? '',
    icon: def.icon ?? '',
    category: def.category,
    tier: def.tier != null ? String(def.tier) : '',
    scope: def.scope === 'seasonal' ? 'seasonal' : 'permanent',
    kind: def.kind === 'auto' ? 'auto' : 'manual',
    metric: def.metric ?? '',
    threshold: def.threshold != null ? String(def.threshold) : '',
    xpReward: String(def.xp_reward),
    hidden: def.hidden,
    repeatable: def.repeatable,
    announce: def.announce,
  };
}

/**
 * Applies the rules that tie fields together: changing the scope drops a metric the new scope
 * does not allow, manual achievements have no metric or threshold, only manual ones repeat, and
 * final leaderboard titles pay no XP.
 */
export function normalizeDraft(draft: DefinitionDraft): DefinitionDraft {
  let next = draft;
  if (next.kind === 'manual') {
    next = { ...next, metric: '', threshold: '' };
  } else {
    next = { ...next, repeatable: false };
    if (next.metric && !metricsForScope(next.scope).includes(next.metric as AchievementMetric)) {
      next = { ...next, metric: '' };
    }
  }
  if (next.metric === TITLE_ONLY_METRIC) {
    next = { ...next, xpReward: '0' };
  }
  return next;
}

export type DraftField = 'key' | 'name' | 'category' | 'tier' | 'metric' | 'threshold' | 'xpReward';

function wholeNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

/**
 * Field errors, mirroring the backend checks so the form explains them before the request.
 * In edit mode the key, scope, kind and metric are fixed and not validated again.
 */
export function validateDraft(draft: DefinitionDraft, mode: 'create' | 'edit'): DraftField[] {
  const errors: DraftField[] = [];
  if (mode === 'create' && !KEY_PATTERN.test(draft.key.trim().toLowerCase())) errors.push('key');
  const name = draft.name.trim();
  if (!name || name.length > NAME_MAX) errors.push('name');
  const category = draft.category.trim();
  if (!category || category.length > CATEGORY_MAX) errors.push('category');
  if (draft.tier.trim()) {
    const tier = wholeNumber(draft.tier);
    if (tier === null || tier < 1 || tier > 10) errors.push('tier');
  }
  if (draft.kind === 'auto') {
    if (mode === 'create' && !metricsForScope(draft.scope).includes(draft.metric as AchievementMetric)) {
      errors.push('metric');
    }
    const threshold = wholeNumber(draft.threshold);
    if (threshold === null || threshold < 1) errors.push('threshold');
  }
  const xp = wholeNumber(draft.xpReward);
  if (xp === null || xp < 0 || xp > XP_MAX || (draft.metric === TITLE_ONLY_METRIC && xp !== 0)) {
    errors.push('xpReward');
  }
  return errors;
}

function optionalText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function optionalNumber(value: string): number | null {
  const parsed = wholeNumber(value);
  return parsed === null ? null : parsed;
}

/** Body for `POST /api/progression/achievements/definitions` from a valid draft. */
export function toCreateRequest(draft: DefinitionDraft): CreateAchievementDefinitionRequest {
  const auto = draft.kind === 'auto';
  return {
    key: draft.key.trim().toLowerCase(),
    name: draft.name.trim(),
    description: optionalText(draft.description),
    icon: optionalText(draft.icon),
    category: draft.category.trim(),
    tier: optionalNumber(draft.tier),
    scope: draft.scope,
    kind: draft.kind,
    metric: auto ? draft.metric : null,
    threshold: auto ? optionalNumber(draft.threshold) : null,
    xp_reward: draft.metric === TITLE_ONLY_METRIC ? 0 : (optionalNumber(draft.xpReward) ?? 0),
    hidden: draft.hidden,
    repeatable: !auto && draft.repeatable,
    announce: draft.announce,
  };
}

/**
 * Body for `PATCH /api/progression/achievements/definitions/{id}` with only the fields that
 * changed. A cleared tier is sent as 0 and cleared texts as "", which the backend stores as empty.
 */
export function toUpdateRequest(
  draft: DefinitionDraft,
  original: AchievementDefinition,
): UpdateAchievementDefinitionRequest {
  const body: UpdateAchievementDefinitionRequest = {};
  const name = draft.name.trim();
  if (name !== original.name) body.name = name;
  const description = draft.description.trim();
  if (description !== (original.description ?? '')) body.description = description;
  const icon = draft.icon.trim();
  if (icon !== (original.icon ?? '')) body.icon = icon;
  const category = draft.category.trim();
  if (category !== original.category) body.category = category;
  const tier = optionalNumber(draft.tier);
  if (tier !== (original.tier ?? null)) body.tier = tier ?? 0;
  if (original.kind === 'auto') {
    const threshold = optionalNumber(draft.threshold);
    if (threshold !== null && threshold !== original.threshold) body.threshold = threshold;
  }
  const xp = optionalNumber(draft.xpReward);
  if (xp !== null && xp !== original.xp_reward) body.xp_reward = xp;
  if (draft.hidden !== original.hidden) body.hidden = draft.hidden;
  if (original.kind === 'manual' && draft.repeatable !== original.repeatable) {
    body.repeatable = draft.repeatable;
  }
  if (draft.announce !== original.announce) body.announce = draft.announce;
  return body;
}
