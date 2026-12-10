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

/** Silver moved by buffs: the sum of the positive deltas (equal to what the others give up). */
export function redistributedTotal(deltas: readonly (number | null)[]): number {
  return deltas.reduce<number>((sum, delta) => (delta !== null && delta > 0 ? sum + delta : sum), 0);
}
