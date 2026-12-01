import type { ActiveBuff, BuffTarget, SplitBuffView } from '../../../core/models/api.models';

/** One chip: a buff or a debuff and what it changes, already parsed from the API's decimals. */
export interface BuffChipItem {
  /** Stable identity inside one list. */
  readonly id: string;
  readonly name: string;
  /** Percent; negative for a debuff. */
  readonly percent: number;
  /** End of the buff (RFC 3339); `null` keeps it until revoked; `undefined` hides the expiry. */
  readonly expiresAt?: string | null;
  /** `manual`, `rule`, `pass_reward`, ... */
  readonly source?: string;
  readonly target?: BuffTarget;
}

/** The minus sign used for negative figures (U+2212), so it never reads as a hyphen. */
export const MINUS = '−';

/** Parses an API decimal (string or number); anything unreadable is 0. */
export function toPercent(value: number | string | null | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isDebuff(percent: number): boolean {
  return percent < 0;
}

/** `+3%`, `−12.5%`, `0%`: the sign is always written, never left to colour. */
export function formatSignedPercent(value: number | string | null | undefined, locale: string): string {
  const percent = toPercent(value);
  const body = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Math.abs(percent));
  return `${signOf(percent)}${body}%`;
}

/** `+14,229`, `−749`, `0`: a silver difference with its sign, no decimals. */
export function formatSignedAmount(value: number | string | null | undefined, locale: string): string {
  const amount = Math.round(toPercent(value));
  const body = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.abs(amount));
  return `${signOf(amount)}${body}`;
}

function signOf(value: number): string {
  if (value > 0) return '+';
  if (value < 0) return MINUS;
  return '';
}

/** Chips for a member's live buffs: buffs first, then debuffs, the strongest first in each group. */
export function activeBuffChips(buffs: readonly ActiveBuff[]): BuffChipItem[] {
  return sortChips(
    buffs.map((buff, index) => ({
      id: buff.assignment_id != null ? `a${buff.assignment_id}` : `d${buff.definition_id}-${index}`,
      name: buff.name,
      percent: toPercent(buff.value_percent),
      expiresAt: buff.expires_at ?? null,
      source: buff.source,
      target: buff.target,
    })),
  );
}

/** Chips for a split participant. Split buffs carry no expiry: they are read live or frozen. */
export function splitBuffChips(buffs: readonly SplitBuffView[] | null | undefined): BuffChipItem[] {
  return sortChips(
    (buffs ?? []).map((buff, index) => ({
      id: `${buff.source}-${buff.name}-${index}`,
      name: buff.name,
      percent: toPercent(buff.percent),
      source: buff.source,
      target: 'split_weight' as const,
    })),
  );
}

function sortChips(chips: BuffChipItem[]): BuffChipItem[] {
  return chips.sort((a, b) => {
    const kind = Number(isDebuff(a.percent)) - Number(isDebuff(b.percent));
    return kind !== 0 ? kind : Math.abs(b.percent) - Math.abs(a.percent);
  });
}
