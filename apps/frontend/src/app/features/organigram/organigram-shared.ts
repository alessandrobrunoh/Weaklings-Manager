import type { IconName } from '../../shared/components/icon/icon';
import type { LogisticsMemberView, LogisticsView } from '../../core/models/api.models';

/** Icons a logistics unit can wear, in picker order. The backend stores the name as is. */
export const LOGISTICS_ICONS: readonly IconName[] = [
  'house',
  'hammer',
  'shield',
  'swords',
  'coins',
  'user-search',
  'handshake',
  'warehouse',
  'backpack',
  'package',
  'map',
  'scroll-text',
  'megaphone',
  'heart-pulse',
  'landmark',
  'trophy',
  'users',
  'building',
];

/** Shown when a unit has no icon (or one this build does not know). */
export const DEFAULT_LOGISTICS_ICON: IconName = 'building';

/** Keywords that suggest an icon from a unit's name, checked in order. */
const ICON_HINTS: readonly (readonly [RegExp, IconName])[] = [
  [/hideout|rifugio|base|home|casa/i, 'house'],
  [/craft|forg|refin/i, 'hammer'],
  [/pvp|gank|zvz|war|guerra/i, 'swords'],
  [/pve|dungeon|avalon|mob/i, 'shield'],
  [/econom|bank|silver|market|mercat|trade/i, 'coins'],
  [/recruit|recluta|reclut/i, 'user-search'],
  [/politic|diploma|alliance|allean/i, 'handshake'],
  [/storage|deposit|magazz/i, 'warehouse'],
  [/regear|gear/i, 'backpack'],
  [/transport|haul|trasport/i, 'package'],
  [/scout|map|mappa/i, 'map'],
  [/event|comm|social/i, 'megaphone'],
  [/heal|support|cura/i, 'heart-pulse'],
];

/** The icon a unit shows. */
export function logisticsIcon(unit: Pick<LogisticsView, 'icon'>): IconName {
  const icon = unit.icon as IconName | null;
  return icon && LOGISTICS_ICONS.includes(icon) ? icon : DEFAULT_LOGISTICS_ICON;
}

/** An icon that fits a unit name, or `null` when nothing matches. */
export function suggestLogisticsIcon(name: string): IconName | null {
  const hit = ICON_HINTS.find(([pattern]) => pattern.test(name));
  return hit ? hit[1] : null;
}

/**
 * Accent tones cycled across the units, so neighbouring cards read apart. Colour only separates
 * the cards; the name and icon identify them.
 */
const UNIT_TONES = [
  'var(--color-primary)',
  'var(--color-warning)',
  'var(--color-info, var(--color-primary))',
  'var(--color-success)',
  'var(--color-tertiary, var(--color-warning))',
  'var(--color-secondary, var(--color-primary))',
] as const;

export function unitTone(index: number): string {
  return UNIT_TONES[((index % UNIT_TONES.length) + UNIT_TONES.length) % UNIT_TONES.length];
}

/** The members to ask first: the leads, else everyone. */
export function contactsOf(unit: Pick<LogisticsView, 'members'>): LogisticsMemberView[] {
  const leads = unit.members.filter((member) => member.is_lead);
  return leads.length > 0 ? leads : unit.members;
}

/** Case- and accent-insensitive "contains". */
export function matchesQuery(text: string, query: string): boolean {
  const fold = (value: string) =>
    value
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase();
  return fold(text).includes(fold(query.trim()));
}
