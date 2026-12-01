/**
 * Split money as the backend computes it. Amounts arrive as decimal strings (`"48300000.00"`);
 * older payloads used numbers.
 */

export type DecimalLike = string | number | null | undefined;

export function decimal(value: DecimalLike): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === 'number' ? value : Number(value.trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

export interface SplitMoney {
  estimated_market_value: DecimalLike;
  /** Absent on payloads older than the market tax. */
  market_tax?: DecimalLike;
  fee: DecimalLike;
  repair_value: DecimalLike;
  bags_value: DecimalLike;
  net_value?: DecimalLike;
}

/**
 * What the participants share. The stored `net_value` once the split has one, else the backend's
 * `calculate_net_value`: market tax off the loot, minus repairs, plus bags, minus the guild fee.
 */
export function netValue(split: SplitMoney): number {
  if (split.net_value !== null && split.net_value !== undefined) return decimal(split.net_value);
  const gross = decimal(split.estimated_market_value);
  const afterTax = gross - (gross * decimal(split.market_tax)) / 100;
  const beforeFee = afterTax - decimal(split.repair_value) + decimal(split.bags_value);
  const net = beforeFee - (beforeFee * decimal(split.fee)) / 100;
  return Math.max(0, Math.round(net * 100) / 100);
}

export interface ShareRow {
  weight: DecimalLike;
  /** `weight × (1 + Σbuffs)`, what the net is divided by; absent on payloads older than buffs. */
  effective_weight?: DecimalLike;
  share_amount?: DecimalLike;
}

/** The weight a participant's share is computed from: buffs included when the backend sends it. */
function shareWeight(row: ShareRow): number {
  return row.effective_weight !== null && row.effective_weight !== undefined ? decimal(row.effective_weight) : decimal(row.weight);
}

/**
 * The share of each participant when everyone gets the same: the backend's shares when they agree,
 * else the pool divided by heads when every (buffed) weight is equal. `null` when shares differ.
 */
export function equalShare(participants: readonly ShareRow[], net: number): number | null {
  if (participants.length === 0) return null;
  const shares = participants.map((p) => p.share_amount);
  if (shares.every((s) => s !== null && s !== undefined)) {
    const first = decimal(shares[0]);
    return shares.every((s) => Math.abs(decimal(s) - first) < 0.01) ? first : null;
  }
  const weight = shareWeight(participants[0]);
  if (!participants.every((p) => Math.abs(shareWeight(p) - weight) < 1e-9)) return null;
  return Math.floor((net / participants.length) * 100) / 100;
}
