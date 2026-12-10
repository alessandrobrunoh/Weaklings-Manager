import type { components } from '../../../core/models/api.gen';
import type { IconName } from '../icon/icon';

/** Achievement payloads, straight from the generated OpenAPI schema. */
export type AchievementDefinition = components['schemas']['AchievementDefinitionView'];
export type UserAchievement = components['schemas']['UserAchievementView'];
export type AchievementProgress = components['schemas']['AchievementProgressView'];
export type ProfileAchievements = components['schemas']['ProfileAchievementsView'];
export type EvaluationSummary = components['schemas']['EvaluationSummary'];
export type CreateAchievementDefinitionRequest =
  components['schemas']['CreateAchievementDefinitionRequest'];
export type UpdateAchievementDefinitionRequest =
  components['schemas']['UpdateAchievementDefinitionRequest'];
export type GrantAchievementRequest = components['schemas']['GrantAchievementRequest'];
export type RevokeAchievementRequest = components['schemas']['RevokeAchievementRequest'];

/** The metric of the final leaderboard titles (Top 10, Podium, Champion): no XP, never granted by hand. */
export const TITLE_ONLY_METRIC = 'season_final_rank';

const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** Roman numeral of a tier (1 to 10), or `null` when there is no tier or it is out of range. */
export function tierNumeral(tier: number | null | undefined): string | null {
  if (tier == null || !Number.isInteger(tier) || tier < 1 || tier > NUMERALS.length) {
    return null;
  }
  return NUMERALS[tier - 1];
}

/**
 * The tier numeral to show next to a name, or `null` when the name already says it. Catalog
 * names usually carry the numeral ("Slayer II"); others ("Top 10", tier I of the leaderboard
 * family) do not, and the tier is then shown beside the name rather than glued onto it.
 */
export function tierToShow(name: string, tier: number | null | undefined): string | null {
  const numeral = tierNumeral(tier);
  if (!numeral) return null;
  return name.trim().endsWith(` ${numeral}`) ? null : numeral;
}

/** The name with its tier for single-line contexts such as option lists ("Top 10 · I"). */
export function displayName(name: string, tier: number | null | undefined): string {
  const numeral = tierToShow(name, tier);
  return numeral ? `${name.trim()} · ${numeral}` : name.trim();
}

/**
 * Catalog icon names follow a larger icon set than the app ships. Each maps to the nearest app
 * glyph; the icon is decorative, the name next to it carries the meaning.
 */
const ICON_MAP: Readonly<Record<string, IconName>> = {
  swords: 'swords',
  sword: 'swords',
  target: 'circle-dot',
  shield: 'shield',
  castle: 'shield',
  landmark: 'shield',
  flag: 'shield-check',
  trophy: 'trophy',
  crown: 'trophy',
  medal: 'trophy',
  badge: 'trophy',
  star: 'sparkles',
  gem: 'sparkles',
  diamond: 'sparkles',
  flame: 'zap',
  droplet: 'zap',
  'calendar-check': 'calendar',
  calendar: 'calendar',
  hourglass: 'calendar',
  heart: 'users',
  users: 'users',
  'message-circle': 'bell',
  video: 'activity',
  map: 'link',
  compass: 'link',
  scale: 'coins',
  coins: 'coins',
};

/** The app glyph for a catalog icon name; `trophy` when unknown or empty. */
export function achievementIcon(icon: string | null | undefined): IconName {
  const key = icon?.trim().toLowerCase() ?? '';
  return ICON_MAP[key] ?? 'trophy';
}

/** Rarity as a short percentage: one decimal under 10%, whole numbers above, "<0.1%" for the rarest. */
export function formatRarity(percent: number, locale = 'en-US'): string {
  if (!Number.isFinite(percent) || percent <= 0) {
    return `${new Intl.NumberFormat(locale).format(0)}%`;
  }
  if (percent < 0.1) {
    return `<${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(0.1)}%`;
  }
  const digits = percent < 10 ? 1 : 0;
  const value = new Intl.NumberFormat(locale, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  }).format(Math.min(percent, 100));
  return `${value}%`;
}

/** Progress toward a threshold, as a whole percentage clamped to 0-100. */
export function progressPercent(current: number, threshold: number): number {
  if (!Number.isFinite(threshold) || threshold <= 0) return 0;
  const ratio = Math.max(0, current) / threshold;
  return Math.min(100, Math.floor(ratio * 100));
}

/** What an unlock paid: its XP, nothing because it was retroactive, or nothing at all (titles). */
export type XpOutcome =
  | { readonly kind: 'xp'; readonly amount: number }
  | { readonly kind: 'retroactive' }
  | { readonly kind: 'none' };

export function xpOutcome(unlock: Pick<UserAchievement, 'source' | 'xp_awarded'>): XpOutcome {
  if (unlock.source === 'backfill') return { kind: 'retroactive' };
  if (unlock.xp_awarded > 0) return { kind: 'xp', amount: unlock.xp_awarded };
  return { kind: 'none' };
}

/**
 * Distinct achievements held, for "N / catalog". Repeatable and seasonal unlocks count once per
 * definition, and the figure never exceeds the visible catalog (hidden unlocks are not in it).
 */
export function earnedCount(profile: Pick<ProfileAchievements, 'earned' | 'catalog_size'>): number {
  const distinct = new Set(profile.earned.map((unlock) => unlock.definition_id)).size;
  return profile.catalog_size > 0 ? Math.min(distinct, profile.catalog_size) : distinct;
}

/** Guards against a partial payload so the template can iterate without checks. */
export function normalizeProfile(raw: unknown, userId: number): ProfileAchievements {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProfileAchievements>;
  return {
    user_id: typeof value.user_id === 'number' ? value.user_id : userId,
    earned: Array.isArray(value.earned) ? value.earned : [],
    showcase: Array.isArray(value.showcase) ? value.showcase.slice(0, 3) : [],
    progress: Array.isArray(value.progress) ? value.progress : [],
    catalog_size: typeof value.catalog_size === 'number' ? value.catalog_size : 0,
  };
}

/** True for the final leaderboard titles, which give no XP and cannot be granted by hand. */
export function isTitleOnly(definition: Pick<AchievementDefinition, 'metric'>): boolean {
  return definition.metric === TITLE_ONLY_METRIC;
}

/**
 * Definitions an officer may grant to this member: manual, not retired, not a leaderboard title.
 * A permanent, non-repeatable achievement the member already holds is left out; a seasonal one
 * stays (it may be from an earlier season) and the server answers 409 when it is a duplicate.
 */
export function grantableDefinitions(
  definitions: readonly AchievementDefinition[],
  earned: readonly Pick<UserAchievement, 'definition_id'>[] = [],
): AchievementDefinition[] {
  const held = new Set(earned.map((unlock) => unlock.definition_id));
  return definitions
    .filter(
      (def) =>
        def.kind === 'manual' &&
        !def.archived_at &&
        !isTitleOnly(def) &&
        !(def.scope === 'permanent' && !def.repeatable && held.has(def.id)),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}
