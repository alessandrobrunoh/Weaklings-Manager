import type {
  RegearBreakdownRow,
  RegearBuildSlot,
  RegearDeathView,
} from '../../core/models/api.models';
import type { TranslationKey } from '../../i18n/en';

/** Translation key for each equipment slot (the shared slot names used by regear settings). */
export const REGEAR_SLOT_LABEL_KEYS: Readonly<Record<RegearBuildSlot, TranslationKey>> = {
  weapon: 'admin.regears.slot.weapon',
  off_hand: 'admin.regears.slot.off_hand',
  head: 'admin.regears.slot.head',
  armor: 'admin.regears.slot.armor',
  shoes: 'admin.regears.slot.shoes',
  cape: 'admin.regears.slot.cape',
  bag: 'admin.regears.slot.bag',
  potion: 'admin.regears.slot.potion',
  food: 'admin.regears.slot.food',
  mount: 'admin.regears.slot.mount',
};

/** Slots shown as the "lost items" strip, in paper-doll order; bags and consumables are left out. */
const GEAR_SLOT_ORDER: readonly RegearBuildSlot[] = [
  'weapon',
  'off_hand',
  'head',
  'armor',
  'shoes',
  'cape',
  'mount',
];

/** Albion render service icon for an item at a quality. */
export function regearItemIconUrl(itemId: string, quality = 1, size = 104): string {
  return `https://render.albiononline.com/v1/item/${encodeURIComponent(itemId)}.png?quality=${quality}&size=${size}`;
}

/** The death's gear (final breakdown once decided, otherwise the estimate), in paper-doll order. */
export function regearGearItems(death: RegearDeathView): RegearBreakdownRow[] {
  const rows = death.final_breakdown ?? death.auto_estimate_breakdown;
  return rows
    .filter((row) => GEAR_SLOT_ORDER.includes(row.slot) && !!row.item_id)
    .sort((a, b) => GEAR_SLOT_ORDER.indexOf(a.slot) - GEAR_SLOT_ORDER.indexOf(b.slot));
}

/** A killboard-extracted death is verified; a self-reported one was not matched to a kill. */
export function regearIsVerified(death: RegearDeathView): boolean {
  return death.source === 'extracted';
}
