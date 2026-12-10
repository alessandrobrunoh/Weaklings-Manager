import type {
  BuildItemSlot,
  BuildRole,
  BuildSlot,
  OpenAlbionItemAbilities,
  UserWeapon,
} from '../../core/models/api.models';
import type { TranslationKey } from '../../i18n/en';
import type { IconName } from '../../shared/components/icon/icon';
import { albionAbilityIconUrl, abilityKeyForItem } from '../../shared/data/albion-abilities';
import { albionCombatIconUrl } from '../../shared/data/albion-equipment-catalog';
import { normalizeAlbionItemEnchantment } from '../../shared/data/albion-item-enchantment';
import { albionIconUrlWithQuality, normalizeAlbionItemQuality } from '../../shared/data/albion-item-quality';
import { itemsForLoadout, slotSupportsQuality } from './build-loadouts';

/**
 * Presentation helpers shared by the builds pages (list, detail, new build, editor).
 *
 * Pure functions only: role look, item and spell icons, the "you play it" badge, swap lines and
 * compact silver. Pages keep their own state; these keep the four pages saying the same thing.
 */

/** Icon drawn next to each role. */
export const ROLE_ICONS: Readonly<Record<BuildRole, IconName>> = {
  tank: 'shield',
  healer: 'activity',
  support: 'sparkles',
  brawler: 'hammer',
  dps: 'swords',
  battle_mount: 'zap',
};

/** Short "what this role does" line, shown on the New build role cards. */
export const ROLE_BLURB_KEYS: Readonly<Record<BuildRole, TranslationKey>> = {
  tank: 'buildCreate.page.role.tank',
  healer: 'buildCreate.page.role.healer',
  support: 'buildCreate.page.role.support',
  brawler: 'buildCreate.page.role.brawler',
  dps: 'buildCreate.page.role.dps',
  battle_mount: 'buildCreate.page.role.battleMount',
};

/** Armour pieces a build card previews, in the order a player reads them. */
export const PREVIEW_SLOTS: readonly BuildSlot[] = ['head', 'armor', 'shoes', 'cape'];

/** Slots of the "Also bring" card on the build page. */
export const CARRY_SLOTS: readonly BuildSlot[] = ['food', 'potion', 'mount', 'bag'];

/** The in-game key of each active ability slot. */
const ACTIVE_KEYS: Partial<Record<BuildSlot, readonly string[]>> = {
  weapon: ['Q', 'W', 'E'],
  head: ['D'],
  armor: ['R'],
  shoes: ['F'],
};

/** Render URL of a build's weapon from its `weapon:{BASE}` key, or `null` without a weapon. */
export function weaponIconUrl(weaponKey: string | null | undefined): string | null {
  if (!weaponKey) {
    return null;
  }
  const base = weaponKey.replace(/^weapon:/, '');
  return base ? albionCombatIconUrl(base) : null;
}

/** Render URL of an equipped item at its quality (quality only where the slot has one). */
export function itemIconUrl(item: BuildItemSlot): string {
  const quality = slotSupportsQuality(item.slot) ? normalizeAlbionItemQuality(item.openalbion_item_quality) : 1;
  return albionIconUrlWithQuality(item.openalbion_item_icon, quality);
}

/** `T8.0` / `T6.3`: the tier and enchantment the way the editor cards write them. */
export function tierEnchantLabel(tier: string | null | undefined, enchantment: number | null | undefined): string {
  const digits = (tier ?? '').trim().replace(/^T/i, '').split('.')[0];
  return digits ? `T${digits}.${normalizeAlbionItemEnchantment(enchantment)}` : '';
}

/** Whether the signed-in member plays a weapon: declared as main, played otherwise, or neither. */
export type PlayStatus = 'main' | 'plays' | null;

/**
 * Reads the member's own weapon list for one build weapon.
 *
 * A weapon declared at `main` level is "your main"; one declared at any other level or certified by
 * an officer is "you play it". A locked weapon (an officer said no) is never shown as played.
 */
export function playStatus(weaponKey: string | null | undefined, weapons: readonly UserWeapon[]): PlayStatus {
  if (!weaponKey) {
    return null;
  }
  const row = weapons.find((weapon) => weapon.weapon_key === weaponKey);
  if (!row || row.locked) {
    return null;
  }
  if (row.proficiency === 'main') {
    return 'main';
  }
  return row.proficiency !== null || row.certified ? 'plays' : null;
}

/** One chosen spell of an item, ready to render. */
export interface SpellChip {
  readonly id: string;
  readonly kind: 'active' | 'passive';
  /** The key (`Q`, `R`...) or null for a passive. */
  readonly key: string | null;
  readonly name: string;
  readonly iconUrl: string;
}

/** Spell id to display name, over the whole ability catalog. */
export function spellNameIndex(catalog: Readonly<Record<string, OpenAlbionItemAbilities>>): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const entry of Object.values(catalog)) {
    for (const choices of [...Object.values(entry.active), ...Object.values(entry.passive)]) {
      for (const choice of choices) {
        names.set(choice.id, choice.name);
      }
    }
  }
  return names;
}

/** The spells chosen on an item, actives in key order then passives; unknown ids show as the id. */
export function spellChips(item: BuildItemSlot, names: ReadonlyMap<string, string>): SpellChip[] {
  const keys = ACTIVE_KEYS[item.slot] ?? [];
  const sorted = (record: Record<string, string> | undefined) =>
    Object.entries(record ?? {}).sort(([left], [right]) => Number(left) - Number(right));
  return [
    ...sorted(item.spells?.active).map(([index, id]) => ({
      id,
      kind: 'active' as const,
      key: keys[Number(index) - 1] ?? index,
      name: names.get(id) ?? id,
      iconUrl: albionAbilityIconUrl(id),
    })),
    ...sorted(item.spells?.passive).map(([, id]) => ({
      id,
      kind: 'passive' as const,
      key: null,
      name: names.get(id) ?? id,
      iconUrl: albionAbilityIconUrl(id),
    })),
  ];
}

/** Whether the ability catalog offers any active spell for this item. */
export function itemHasActiveSpells(
  item: BuildItemSlot,
  catalog: Readonly<Record<string, OpenAlbionItemAbilities>>,
): boolean {
  const key = abilityKeyForItem(item);
  const entry = key ? catalog[key] : undefined;
  return !!entry && entry.active_slots > 0 && Object.values(entry.active).some((choices) => choices.length > 0);
}

/** One swap item and the main item it replaces (null when the main set leaves the slot empty). */
export interface SwapLine {
  readonly swap: BuildItemSlot;
  readonly replaces: BuildItemSlot | null;
}

/** The swap loadout as "X instead of Y" lines, in slot order. */
export function swapLines(items: readonly BuildItemSlot[]): SwapLine[] {
  const main = new Map(itemsForLoadout(items, 'main').map((item) => [item.slot, item]));
  return itemsForLoadout(items, 'swap').map((swap) => ({ swap, replaces: main.get(swap.slot) ?? null }));
}

/** The main-loadout item in a slot, if any. */
export function mainItem(items: readonly BuildItemSlot[], slot: BuildSlot): BuildItemSlot | null {
  return itemsForLoadout(items, 'main').find((item) => item.slot === slot) ?? null;
}

/** `1.35m` / `850k`: a silver amount for a headline, compact in the active locale. */
export function compactSilver(value: number | string, locale: string): string {
  const numeric = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(numeric)) {
    return String(value);
  }
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 }).format(numeric);
}
