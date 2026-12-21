import type {
  BuildItemSlot,
  BuildSlot,
  BuildVerdict,
  GuildRosterMember,
  GuildRosterView,
  RosterItem,
} from '../../../core/models/api.models';
import type { TranslationKey } from '../../../i18n/en';

const ALBION_RENDER_ITEM_BASE_URL = 'https://render.albiononline.com/v1/item';

/** Slots shown in the roster's compact build strip, in paper-doll reading order. */
export const STRIP_SLOTS: readonly BuildSlot[] = ['weapon', 'off_hand', 'head', 'armor', 'shoes', 'cape'];

/** Verdicts in the order the filter and the summary list them, best first. */
export const VERDICT_ORDER: readonly BuildVerdict[] = [
  'exact',
  'similar',
  'other_build',
  'wrong',
  'unobserved',
  'no_seat',
];

export const VERDICT_LABEL_KEYS: Readonly<Record<BuildVerdict, TranslationKey>> = {
  exact: 'roster.verdict.exact',
  similar: 'roster.verdict.similar',
  other_build: 'roster.verdict.other_build',
  wrong: 'roster.verdict.wrong',
  unobserved: 'roster.verdict.unobserved',
  no_seat: 'roster.verdict.no_seat',
  no_event: 'roster.verdict.no_event',
};

export const VERDICT_HINT_KEYS: Readonly<Record<BuildVerdict, TranslationKey>> = {
  exact: 'roster.verdictHint.exact',
  similar: 'roster.verdictHint.similar',
  other_build: 'roster.verdictHint.other_build',
  wrong: 'roster.verdictHint.wrong',
  unobserved: 'roster.verdictHint.unobserved',
  no_seat: 'roster.verdictHint.no_seat',
  no_event: 'roster.verdictHint.no_event',
};

export const SOURCE_LABEL_KEYS: Readonly<Record<NonNullable<GuildRosterMember['loadout_source']>, TranslationKey>> = {
  death: 'roster.source.death',
  kill: 'roster.source.kill',
  assist: 'roster.source.assist',
  group: 'roster.source.group',
};

/** Chip tone of a verdict: colour only for state, always beside its label. */
export function verdictTone(verdict: BuildVerdict): 'success' | 'info' | 'warning' | 'error' | 'neutral' {
  switch (verdict) {
    case 'exact':
      return 'success';
    case 'similar':
      return 'info';
    case 'other_build':
      return 'warning';
    case 'wrong':
      return 'error';
    default:
      return 'neutral';
  }
}

/** Icon of an item: the build's stored icon, else Albion's render of the identifier. */
export function itemIconUrl(item: RosterItem): string {
  return item.icon || `${ALBION_RENDER_ITEM_BASE_URL}/${encodeURIComponent(item.item_type)}.png`;
}

/** `T8_2H_HOLYSTAFF@2` → `2H Holystaff`, for items that carry no display name. */
export function itemDisplayName(itemType: string): string {
  const cleaned = itemType
    .replace(/^T\d+_/, '')
    .replace(/@\d+$/, '')
    .replace(/_/g, ' ')
    .toLowerCase();
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function itemLabel(item: RosterItem): string {
  return item.name?.trim() || itemDisplayName(item.item_type);
}

/** The strip slot's item of a loadout, or `null` for an empty slot. */
export function slotItem(items: readonly RosterItem[], slot: BuildSlot): RosterItem | null {
  return items.find((item) => item.slot === slot) ?? null;
}

/** A roster loadout as equipment-grid slots, for the read-only paper doll. */
export function toEquipmentSlots(items: readonly RosterItem[]): BuildItemSlot[] {
  return items.map((item) => ({
    loadout: 'main',
    slot: item.slot,
    openalbion_item_type: item.slot,
    openalbion_item_id: 0,
    openalbion_item_name: itemLabel(item),
    openalbion_item_icon: itemIconUrl(item),
  }));
}

/** Members matching a verdict filter (`all` keeps everyone). */
export function filterMembers(
  members: readonly GuildRosterMember[],
  verdict: BuildVerdict | 'all',
): readonly GuildRosterMember[] {
  return verdict === 'all' ? members : members.filter((member) => member.verdict === verdict);
}

/**
 * Share of seated, observed members who wore their seat's weapon (exact or similar), as a
 * whole percentage; `null` when nobody seated was seen.
 */
export function buildCompliancePercent(verdicts: GuildRosterView['verdicts']): number | null {
  const right = verdicts.exact + verdicts.similar;
  const judged = right + verdicts.other_build + verdicts.wrong;
  return judged === 0 ? null : Math.round((right / judged) * 100);
}

/** Battles of the roster not stored yet (their members are not known). */
export function missingBattleCount(roster: GuildRosterView): number {
  const stored = new Set(roster.stored_battle_ids);
  return roster.battle_ids.filter((id) => !stored.has(id)).length;
}
