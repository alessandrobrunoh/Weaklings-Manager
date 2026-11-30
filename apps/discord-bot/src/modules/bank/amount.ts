/**
 * Silver amounts as members type them: `2m`, `500k`, `1.5m`, `1,5m`, `2.000.000`, `2000000`, and
 * `all`/`tutto` for the whole balance.
 */

export type ParsedAmount = { readonly kind: 'all' } | { readonly kind: 'amount'; readonly value: number };

/** Words that mean "my whole balance", in both languages. */
const ALL_WORDS = new Set(['all', 'tutto', 'tutti', 'max']);

const SUFFIX: Record<string, number> = { k: 1_000, m: 1_000_000, b: 1_000_000_000 };

/** No real balance comes near this; anything above is a typo. */
const MAX_AMOUNT = 1_000_000_000_000;

function plainNumber(digits: string, suffixed: boolean): number | null {
  const separators = digits.match(/[.,]/g) ?? [];
  if (separators.length === 0) return Number(digits);
  // `2.000.000` / `12,450,000`: groups of three after the first, one kind of separator.
  if (!suffixed && /^\d{1,3}([.,])\d{3}(\1\d{3})*$/.test(digits)) return Number(digits.replace(/[.,]/g, ''));
  // One separator is a decimal point, in either convention (`1.5m`, `1,5m`).
  if (separators.length === 1) return Number(digits.replace(',', '.'));
  return null;
}

/**
 * Parses an amount. `null` when it is not one, when it is zero, or (unless `signed`) negative.
 * Fractions of a silver are rounded.
 *
 * @example
 * parseAmount('2m') // { kind: 'amount', value: 2_000_000 }
 * parseAmount('tutto', { allowAll: true }) // { kind: 'all' }
 * parseAmount('-500k', { signed: true }) // { kind: 'amount', value: -500_000 }
 */
export function parseAmount(
  input: string | null | undefined,
  options: { allowAll?: boolean; signed?: boolean } = {},
): ParsedAmount | null {
  const text = (input ?? '').toLowerCase().replace(/[\s_']/g, '').replace(/silver$/, '');
  if (!text) return null;
  if (ALL_WORDS.has(text)) return options.allowAll ? { kind: 'all' } : null;

  const match = /^([+-]?)(\d+(?:[.,]\d+)*)([kmb])?$/.exec(text);
  if (!match) return null;
  const [, sign, digits, suffix] = match;
  const base = plainNumber(digits, Boolean(suffix));
  if (base === null || !Number.isFinite(base)) return null;
  const value = Math.round(base * (suffix ? SUFFIX[suffix] : 1)) * (sign === '-' ? -1 : 1);
  if (value === 0 || Math.abs(value) > MAX_AMOUNT) return null;
  if (value < 0 && !options.signed) return null;
  return { kind: 'amount', value };
}

/** A credit the member can request: one transaction, or several rows of the same split. */
export interface CreditGroup {
  /** Positive transaction ids to request together. */
  readonly ids: number[];
  readonly amount: number;
  readonly createdAt: string;
}

export interface RequestableCredit {
  readonly id: number;
  readonly amount: string | number;
  readonly split_id?: number | null;
  readonly guild_tenant_id?: string | null;
  readonly created_at: string;
}

const cents = (value: number): number => Math.round(value * 100);

/**
 * Groups requestable rows the way the website does: the rows of one split are one credit, so a
 * clawback on a split nets against it; a group that nets to nothing cannot be requested.
 */
export function creditGroups(credits: readonly RequestableCredit[]): CreditGroup[] {
  const groups = new Map<string, { ids: number[]; cents: number; createdAt: string }>();
  for (const credit of credits) {
    const amount = Number(credit.amount) || 0;
    const key = credit.split_id != null ? `split:${credit.guild_tenant_id ?? ''}:${credit.split_id}` : `tx:${credit.id}`;
    const group = groups.get(key) ?? { ids: [], cents: 0, createdAt: credit.created_at };
    if (amount > 0) group.ids.push(credit.id);
    group.cents += cents(amount);
    if (credit.created_at < group.createdAt) group.createdAt = credit.created_at;
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((g) => g.cents > 0 && g.ids.length > 0)
    .map((g) => ({ ids: g.ids, amount: g.cents / 100, createdAt: g.createdAt }));
}

/**
 * The credits to request for an amount: oldest first, whole credits only, never more than the
 * amount. The backend withdraws transactions, not arbitrary sums, so the total may be lower.
 */
export function pickCredits(groups: readonly CreditGroup[], limit: number): { ids: number[]; total: number } {
  const ordered = [...groups].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const max = cents(limit);
  let running = 0;
  const ids: number[] = [];
  for (const group of ordered) {
    const value = cents(group.amount);
    if (running + value > max) continue;
    running += value;
    ids.push(...group.ids);
  }
  return { ids, total: running / 100 };
}
