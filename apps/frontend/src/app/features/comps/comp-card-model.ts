import type { BuildRole, CompBuildEntry } from '../../core/models/api.models';
import type { IconName } from '../../shared/components/icon/icon';
import { BUILD_ROLES } from '../../shared/components/role-tag/role-tag';

/**
 * Colour family of a composition category ("style") pill.
 *
 * Categories are free text created by officers, so the tone comes from the well-known Albion
 * styles first (kite, brawl, bomb, open world) and otherwise from the category id, which keeps one
 * category on one colour everywhere it appears.
 */
export type CategoryTone = 'info' | 'danger' | 'warning' | 'success' | 'special';

const FALLBACK_TONES: readonly CategoryTone[] = ['special', 'info', 'warning', 'success', 'danger'];

interface CategoryLike {
  readonly id: number;
  readonly name: string | null | undefined;
}

/** Well-known styles, matched on the lowercased category name. */
const STYLE_KEYWORDS: readonly { readonly match: RegExp; readonly tone: CategoryTone; readonly icon: IconName }[] = [
  { match: /kite|kiting/, tone: 'info', icon: 'zap' },
  { match: /brawl|clap|melee/, tone: 'danger', icon: 'swords' },
  { match: /bomb/, tone: 'warning', icon: 'circle-dot' },
  { match: /open ?world|\bow\b|roam/, tone: 'success', icon: 'users' },
];

export function categoryTone(category: CategoryLike): CategoryTone {
  const name = (category.name ?? '').toLowerCase();
  const known = STYLE_KEYWORDS.find((entry) => entry.match.test(name));
  if (known) {
    return known.tone;
  }
  const index = Math.abs(category.id) % FALLBACK_TONES.length;
  return FALLBACK_TONES[index];
}

/** A small icon for a category tile; unknown styles get a neutral shield. */
export function categoryIcon(category: CategoryLike): IconName {
  const name = (category.name ?? '').toLowerCase();
  return STYLE_KEYWORDS.find((entry) => entry.match.test(name))?.icon ?? 'shield';
}

/** One build shown as a weapon icon on a composition card. */
export interface WeaponPreviewItem {
  readonly buildId: number;
  readonly name: string;
  readonly weaponKey: string | null;
  readonly role: BuildRole;
}

export interface WeaponPreview {
  readonly shown: readonly WeaponPreviewItem[];
  /** Builds left out of {@link shown}. */
  readonly more: number;
}

/**
 * The builds a card shows as icons: front line first (role order), most-used first within a role,
 * at most `max`, with how many more builds the composition holds.
 */
export function weaponPreview(
  builds: readonly Pick<CompBuildEntry, 'build_id' | 'build' | 'quantity'>[],
  max = 6,
): WeaponPreview {
  const sorted = [...builds].sort(
    (left, right) =>
      BUILD_ROLES.indexOf(left.build.role) - BUILD_ROLES.indexOf(right.build.role) ||
      right.quantity - left.quantity ||
      left.build.name.localeCompare(right.build.name),
  );
  return {
    shown: sorted.slice(0, max).map((entry) => ({
      buildId: entry.build_id,
      name: entry.build.name,
      weaponKey: entry.build.weapon_key,
      role: entry.build.role,
    })),
    more: Math.max(0, sorted.length - max),
  };
}

const RELATIVE_STEPS: readonly { readonly unit: Intl.RelativeTimeFormatUnit; readonly seconds: number }[] = [
  { unit: 'year', seconds: 365 * 24 * 3600 },
  { unit: 'month', seconds: 30 * 24 * 3600 },
  { unit: 'week', seconds: 7 * 24 * 3600 },
  { unit: 'day', seconds: 24 * 3600 },
  { unit: 'hour', seconds: 3600 },
  { unit: 'minute', seconds: 60 },
];

/**
 * "2 days ago" in the reader's language; an unparseable date reads as an em dash.
 *
 * `now` is passed in (epoch milliseconds) so the result is deterministic in tests.
 */
export function relativeAge(value: string | null | undefined, now: number, locale: string): string {
  const time = value ? new Date(value).getTime() : Number.NaN;
  if (Number.isNaN(time)) {
    return '—';
  }
  const elapsed = Math.round((now - time) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  for (const step of RELATIVE_STEPS) {
    if (Math.abs(elapsed) >= step.seconds) {
      return format.format(-Math.trunc(elapsed / step.seconds), step.unit);
    }
  }
  return format.format(0, 'minute');
}
