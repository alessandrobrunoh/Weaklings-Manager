import type {
  SplitIsland,
  SplitIslandCity,
  SplitKpiSummary,
  SplitLocationKind,
} from '../../core/models/api.models';
import type { TranslationKey } from '../../i18n/en';

/** Royal cities that can host a guild island, in the order the pickers show them. */
export const ISLAND_CITIES: readonly SplitIslandCity[] = [
  'lymhurst',
  'bridgewatch',
  'martlock',
  'fort_sterling',
  'thetford',
  'caerleon',
  'brecilien',
];

type Translate = (key: TranslationKey) => string;

/** A location's kind; responses from before hideouts existed carry none and are city islands. */
export function locationKind(island: Pick<SplitIsland, 'kind'>): SplitLocationKind {
  return island.kind ?? 'city';
}

/** `Lymhurst`, or `Hideout · Deepwood Gorge` (zone optional): where a location is. */
export function locationPlace(
  t: Translate,
  island: { kind?: SplitLocationKind | null; city: string | null; zone?: string | null },
): string {
  if ((island.kind ?? 'city') === 'hideout') {
    const zone = island.zone?.trim();
    return zone ? `${t('splits.kind.hideout')} · ${zone}` : t('splits.kind.hideout');
  }
  return island.city ? t(`splits.city.${island.city}` as TranslationKey) : '—';
}

/** `Lymhurst · Island`, the label of a location in pickers and lists. */
export function locationLabel(t: Translate, island: SplitIsland): string {
  return `${locationPlace(t, island)} · ${island.name}`;
}

/** The guild fee a split stored at a location of this kind takes, when the API sends it. */
export function locationFee(
  kpi: SplitKpiSummary | null | undefined,
  kind: SplitLocationKind,
): string | null {
  const fee = kind === 'hideout' ? kpi?.hideout_split_fee : kpi?.city_split_fee;
  return fee == null ? null : String(fee);
}
