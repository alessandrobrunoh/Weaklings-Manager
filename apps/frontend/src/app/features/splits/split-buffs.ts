import type { SplitParticipant } from '../../core/models/api.models';

/**
 * Split-weight buffs, as the split page shows them.
 *
 * A buff multiplies the participant's weight before the net is divided
 * (`effective = weight × (1 + Σbuffs)`), so it is paid by the other participants and never by
 * the guild: the net and the guild fee stay the same.
 */

/** `effective_weight / weight` per user, from the API rows (before any client-side rescaling). */
export function buffFactors(participants: readonly SplitParticipant[]): Map<number, number> {
  const factors = new Map<number, number>();
  for (const participant of participants) {
    const weight = Number(participant.weight);
    const effective = Number(participant.effective_weight);
    const factor =
      participant.effective_weight != null && Number.isFinite(effective) && weight > 0 ? effective / weight : 1;
    factors.set(participant.user_id, factor >= 0 ? factor : 0);
  }
  return factors;
}

/** True when any participant has a split buff or debuff. */
export function splitHasBuffs(participants: readonly SplitParticipant[]): boolean {
  return participants.some(
    (participant) =>
      (participant.buffs?.length ?? 0) > 0 ||
      (participant.effective_weight != null && Number(participant.effective_weight) !== Number(participant.weight)),
  );
}

/** `net × weight / total`, rounded to cents; 0 without a positive net or total. */
export function proportionalShare(net: number, weight: number, totalWeight: number): number {
  if (totalWeight <= 0 || net <= 0) return 0;
  return Math.round(net * (weight / totalWeight) * 100) / 100;
}

/**
 * The silver a participant gains (or gives up) because of buffs: their share with the effective
 * weights minus their share with no buffs on anyone. Used when the API leaves `buff_delta` out.
 */
export function estimateBuffDelta(
  net: number,
  weight: number,
  totalWeight: number,
  effectiveWeight: number,
  totalEffectiveWeight: number,
): number {
  return (
    Math.round(
      (proportionalShare(net, effectiveWeight, totalEffectiveWeight) - proportionalShare(net, weight, totalWeight)) * 100,
    ) / 100
  );
}

/** Rounds to the nearest integer, halves to even, like `rust_decimal`'s `round_dp`. */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (Math.abs(fraction - 0.5) < 1e-9) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(value);
}

/**
 * The payout split, as the backend computes it (`participant_shares`): participants in user id
 * order, each share `net × weight / total` rounded to cents (halves to even) and capped at what
 * is left, and the last participant takes the remainder, so the shares always add up to the net
 * exactly. Works in whole cents to avoid float drift.
 */
export function participantShares(
  net: number,
  weights: readonly { readonly user_id: number; readonly weight: number }[],
): Map<number, number> {
  const shares = new Map<number, number>();
  const ordered = [...weights].sort((a, b) => a.user_id - b.user_id);
  const total = ordered.reduce((sum, row) => sum + row.weight, 0);
  const netCents = Math.max(0, Math.round(net * 100));
  if (ordered.length === 0) return shares;
  if (total <= 0) {
    for (const row of ordered) shares.set(row.user_id, 0);
    return shares;
  }
  let allocated = 0;
  ordered.forEach((row, index) => {
    const left = Math.max(0, netCents - allocated);
    const cents =
      index === ordered.length - 1 ? left : Math.min(roundHalfEven((netCents * row.weight) / total), left);
    allocated += cents;
    shares.set(row.user_id, cents / 100);
  });
  return shares;
}

/** One participant's share with buffs and what it would be with no buffs on anyone. */
export interface BuffedShare {
  readonly share: number;
  readonly baseShare: number;
}

/**
 * Shares of `net` with the effective (buffed) weights and with the base weights, both rounded
 * like the payout. The difference is the buff effect; it adds up to zero across the split.
 */
export function buffedShares(
  net: number,
  rows: readonly { readonly user_id: number; readonly weight: number; readonly effectiveWeight: number }[],
): Map<number, BuffedShare> {
  const buffed = participantShares(
    net,
    rows.map((row) => ({ user_id: row.user_id, weight: row.effectiveWeight })),
  );
  const base = participantShares(net, rows);
  const out = new Map<number, BuffedShare>();
  for (const row of rows) {
    out.set(row.user_id, { share: buffed.get(row.user_id) ?? 0, baseShare: base.get(row.user_id) ?? 0 });
  }
  return out;
}

/** Silver moved by buffs: the sum of the positive deltas (equal to what the others give up). */
export function redistributedTotal(deltas: readonly (number | null)[]): number {
  return deltas.reduce<number>((sum, delta) => (delta !== null && delta > 0 ? sum + delta : sum), 0);
}
