import type {
  BuildItemSlot,
  BuildLoadout,
  BuildSlot,
  OpenAlbionItem,
} from '../../core/models/api.models';
import { abilityCatalogKey, abilityKeyForItem } from '../../shared/data/albion-abilities';
import {
  albionItemSupportsEnchantment,
  albionItemSupportsQuality,
} from '../../shared/data/albion-equipment-catalog';
import { albionTierLabel, normalizeAlbionItemEnchantment } from '../../shared/data/albion-item-enchantment';
import { DEFAULT_ALBION_ITEM_QUALITY, normalizeAlbionItemQuality } from '../../shared/data/albion-item-quality';
import { SLOT_ORDER, slotSupportsEnchantment, slotSupportsQuality } from './build-loadouts';

/**
 * The Build editor's draft, as pure functions.
 *
 * The draft is the saved items plus a map of overrides (`null` = slot cleared). Saving sends only
 * the slots that differ from what is stored, one request each, so these rules decide what counts
 * as "changed".
 */

/** One slot that differs between the saved loadout and the draft. */
export interface BuildLoadoutChange {
  readonly loadout: BuildLoadout;
  readonly slot: BuildSlot;
  /** The slot's new item, or `null` when the slot was cleared. */
  readonly item: BuildItemSlot | null;
}

export type DraftKey = `${BuildLoadout}:${BuildSlot}`;

export type DraftOverrides = ReadonlyMap<DraftKey, BuildItemSlot | null>;

export const draftKey = (loadout: BuildLoadout, slot: BuildSlot): DraftKey => `${loadout}:${slot}`;

const EMPTY_SPELLS = (): NonNullable<BuildItemSlot['spells']> => ({ active: {}, passive: {} });

function canonicalSpells(item: BuildItemSlot): string {
  const sorted = (record: Record<string, string> | undefined) =>
    Object.entries(record ?? {}).sort(([left], [right]) => Number(left) - Number(right));
  return JSON.stringify([sorted(item.spells?.active), sorted(item.spells?.passive)]);
}

/** True when two items are the same equipment, ignoring fields the slot does not have. */
export function sameBuildItem(left: BuildItemSlot | null, right: BuildItemSlot | null): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return (
    left.openalbion_item_id === right.openalbion_item_id &&
    albionTierLabel(left.openalbion_item_tier, 0) === albionTierLabel(right.openalbion_item_tier, 0) &&
    normalizeAlbionItemEnchantment(left.openalbion_item_enchantment) ===
      normalizeAlbionItemEnchantment(right.openalbion_item_enchantment) &&
    (!slotSupportsQuality(left.slot) ||
      normalizeAlbionItemQuality(left.openalbion_item_quality) ===
        normalizeAlbionItemQuality(right.openalbion_item_quality)) &&
    canonicalSpells(left) === canonicalSpells(right)
  );
}

/** Saved items by loadout and slot (an item without a loadout belongs to the main set). */
export function baselineMap(items: readonly BuildItemSlot[]): ReadonlyMap<DraftKey, BuildItemSlot> {
  const map = new Map<DraftKey, BuildItemSlot>();
  for (const item of items) {
    map.set(draftKey(item.loadout ?? 'main', item.slot), item);
  }
  return map;
}

/** The draft's item for a slot: the override when there is one, otherwise the saved item. */
export function effectiveItem(
  baseline: ReadonlyMap<DraftKey, BuildItemSlot>,
  overrides: DraftOverrides,
  loadout: BuildLoadout,
  slot: BuildSlot,
): BuildItemSlot | null {
  const key = draftKey(loadout, slot);
  return overrides.has(key) ? (overrides.get(key) ?? null) : (baseline.get(key) ?? null);
}

/** Returns the overrides with one slot set; an item equal to the saved one drops the override. */
export function withOverride(
  baseline: ReadonlyMap<DraftKey, BuildItemSlot>,
  overrides: DraftOverrides,
  loadout: BuildLoadout,
  slot: BuildSlot,
  item: BuildItemSlot | null,
): DraftOverrides {
  const key = draftKey(loadout, slot);
  const next = new Map(overrides);
  if (sameBuildItem(item, baseline.get(key) ?? null)) {
    next.delete(key);
  } else {
    next.set(key, item);
  }
  return next;
}

/** Slots that differ from the saved loadout, main before swap, in slot order. */
export function draftChanges(
  baseline: ReadonlyMap<DraftKey, BuildItemSlot>,
  overrides: DraftOverrides,
): BuildLoadoutChange[] {
  const changes: BuildLoadoutChange[] = [];
  for (const loadout of ['main', 'swap'] as const) {
    for (const slot of SLOT_ORDER) {
      const key = draftKey(loadout, slot);
      if (overrides.has(key) && !sameBuildItem(overrides.get(key) ?? null, baseline.get(key) ?? null)) {
        changes.push({ loadout, slot, item: overrides.get(key) ?? null });
      }
    }
  }
  return changes;
}

/** Every equipped item of the draft, both loadouts, in slot order. */
export function draftItems(
  baseline: ReadonlyMap<DraftKey, BuildItemSlot>,
  overrides: DraftOverrides,
): BuildItemSlot[] {
  return (['main', 'swap'] as const).flatMap((loadout) =>
    SLOT_ORDER.flatMap((slot) => {
      const item = effectiveItem(baseline, overrides, loadout, slot);
      return item ? [item] : [];
    }),
  );
}

/** The catalog identifier (`T8_2H_BOW`) behind an item, read back out of its render URL. */
export function identifierOfItem(item: Pick<BuildItemSlot, 'openalbion_item_icon'>): string | null {
  return item.openalbion_item_icon?.match(/\/item\/([^.?@%]+)/)?.[1] ?? null;
}

/**
 * Turns a catalog result into the item for a slot.
 *
 * Tier-independent choices carry over from the previous item: quality and enchantment where the
 * new item has them, and the abilities when it is the same family at another tier. A different
 * family offers different abilities, so those start empty.
 */
export function itemFromCatalog(
  target: { readonly loadout: BuildLoadout; readonly slot: BuildSlot },
  result: OpenAlbionItem,
  previous: BuildItemSlot | null,
): BuildItemSlot {
  const supportsQuality = slotSupportsQuality(target.slot) && albionItemSupportsQuality(result.identifier);
  const supportsEnchantment =
    slotSupportsEnchantment(target.slot) && albionItemSupportsEnchantment(result.identifier);
  const family = result.identifier ? abilityCatalogKey(result.identifier) : null;
  const sameFamily = previous !== null && family !== null && family === abilityKeyForItem(previous);
  return {
    loadout: target.loadout,
    slot: target.slot,
    openalbion_item_type: result.type,
    openalbion_item_id: result.id,
    openalbion_item_name: result.name,
    openalbion_item_icon: result.icon ?? null,
    openalbion_item_tier: albionTierLabel(result.tier, 0),
    openalbion_item_quality: supportsQuality
      ? normalizeAlbionItemQuality(previous?.openalbion_item_quality)
      : DEFAULT_ALBION_ITEM_QUALITY,
    openalbion_item_enchantment: supportsEnchantment
      ? normalizeAlbionItemEnchantment(previous?.openalbion_item_enchantment)
      : 0,
    spells: sameFamily && previous ? cloneSpells(previous) : EMPTY_SPELLS(),
  };
}

/** A copy of an item's spell choices, so editing the copy never touches the original. */
export function cloneSpells(item: BuildItemSlot): NonNullable<BuildItemSlot['spells']> {
  return {
    active: { ...(item.spells?.active ?? {}) },
    passive: { ...(item.spells?.passive ?? {}) },
  };
}

/**
 * Whether the main loadout still has a main-hand weapon once `changes` are applied.
 *
 * The server refuses a non-mount build without one, so the editor checks before sending anything.
 */
export function hasMainWeaponAfter(
  items: readonly BuildItemSlot[],
  changes: readonly BuildLoadoutChange[],
): boolean {
  const change = changes.find((entry) => entry.loadout === 'main' && entry.slot === 'weapon');
  if (change) {
    return change.item !== null;
  }
  return items.some((item) => (item.loadout ?? 'main') === 'main' && item.slot === 'weapon');
}
