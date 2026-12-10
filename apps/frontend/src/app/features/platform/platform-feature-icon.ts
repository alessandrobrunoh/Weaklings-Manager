import type { IconName } from '../../shared/components/icon/icon';

/** Icon of a catalog feature, by key prefix. */
const FEATURE_ICONS: readonly (readonly [prefix: string, icon: IconName])[] = [
  ['splits', 'coins'],
  ['regolamento', 'list'],
  ['sidebar', 'menu'],
  ['rail', 'menu'],
  ['events', 'calendar'],
  ['bank', 'bank'],
  ['regear', 'shield'],
  ['season', 'trophy'],
  ['battle', 'swords'],
];

/** Module-card icon for a feature key; unknown features get a generic module icon. */
export function featureIcon(key: string): IconName {
  return FEATURE_ICONS.find(([prefix]) => key.startsWith(prefix))?.[1] ?? 'package';
}
