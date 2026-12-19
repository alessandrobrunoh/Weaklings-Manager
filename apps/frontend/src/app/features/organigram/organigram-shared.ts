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

/** Someone to ask about a topic: a member of a unit whose duty it is. */
export interface HelpTarget {
  readonly unitId: number;
  readonly unitName: string;
  readonly userId: number;
  readonly name: string;
}

/** A question members can pick ("Silver withdrawals") and who handles it. */
export interface HelpTopic {
  /** The folded duty, so "Regears" and "regears " are one topic. */
  readonly key: string;
  readonly label: string;
  readonly targets: readonly HelpTarget[];
}

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** The duties of the units' members as topics, in unit then member order. */
export function helpTopics(units: readonly LogisticsView[]): HelpTopic[] {
  const topics = new Map<string, { label: string; targets: HelpTarget[] }>();
  for (const unit of units) {
    for (const member of unit.members) {
      const label = member.duty?.trim();
      if (!label) continue;
      const key = fold(label);
      const topic = topics.get(key) ?? { label, targets: [] };
      topic.targets.push({
        unitId: unit.id,
        unitName: unit.name,
        userId: member.user_id,
        name: member.display_name,
      });
      topics.set(key, topic);
    }
  }
  return [...topics].map(([key, topic]) => ({ key, ...topic }));
}

/**
 * Which halves of the line joining the units are on the highlighted path. The line runs under
 * the leadership box, whose stem meets it at the middle of the row; unit `index` (of `count`)
 * owns the half to its left and the half to its right, and a half is lit when it lies between
 * the stem and one of the `targets` (unit indexes).
 */
export function busHalves(
  index: number,
  count: number,
  targets: readonly number[],
): { left: boolean; right: boolean } {
  const centre = (count - 1) / 2;
  const lit = (from: number, to: number) =>
    targets.some((target) => {
      const low = Math.min(centre, target);
      const high = Math.max(centre, target);
      return from >= low - 1e-9 && to <= high + 1e-9;
    });
  return {
    left: index > 0 && lit(index - 0.5, index),
    right: index < count - 1 && lit(index, index + 0.5),
  };
}
