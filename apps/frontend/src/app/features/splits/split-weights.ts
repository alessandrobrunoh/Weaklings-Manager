import type { DiscordUserProfile, MatchedParticipant } from '../../core/models/api.models';

/**
 * Roster weights shared by the create page and the split detail editor.
 *
 * A weight is a relative share (100 is one full share). The backend divides the net by the sum of
 * every (buffed) weight, so weights never need to add up to any total.
 */

/** One participant of a split being created. */
export interface SplitParticipantDraft {
  readonly raw_name: string;
  readonly user_id: number;
  readonly username: string;
  weight: number;
}

/** `15`, `15.5`, `15,5` or `15%`; `null` when it is not a plain non-negative number. */
export function parsePercentageInput(raw: string): number | null {
  const normalized = raw.trim().replace(/%\s*$/, '').replace(',', '.');
  if (!normalized || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) {
    return null;
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/**
 * The weight given to each participant by "distribute evenly": one full share (100%) each.
 * Weight is a relative share, not a percentage of the total that must sum to 100 — the backend
 * normalizes by dividing each participant's weight by the sum of everyone's, so giving every
 * participant the same constant share is exactly "split equally" regardless of headcount.
 */
export function evenParticipantWeight(count: number): number {
  return count > 0 ? 100 : 0;
}

export function redistributeWeights<T extends { weight: number }>(participants: T[]): T[] {
  if (participants.length === 0) {
    return [];
  }
  const weight = evenParticipantWeight(participants.length);
  return participants.map((participant) => ({ ...participant, weight }));
}

/**
 * Backend defaults (event import, older add-participant paths) stored one full share as `1`.
 * The edit UI labels the field as `%`, so `1,00` reads as 1% instead of 100%. When every
 * participant still has that unit share, lift them to the 100-scale the rest of the UI uses.
 * Mixed weights are left alone — `1` next to `100` is a real 1% share.
 */
export function upgradeLegacyUnitShares<T extends { weight: number }>(participants: T[]): T[] {
  if (participants.length === 0 || participants.some((participant) => participant.weight !== 1)) {
    return participants;
  }
  return redistributeWeights(participants);
}

/**
 * A weight is valid on its own — it never needs to add up to any particular total across
 * participants. This matches the backend's only real constraint (`weight > 0`, see
 * `SplitService::create_split`): the payout formula normalizes by the sum of all weights, so
 * `[100, 50]` (a full share and a half share) is exactly as valid as `[50, 50]`.
 */
export function participantWeightsAreValid(weights: readonly number[]): boolean {
  return weights.length > 0 && weights.every((weight) => weight > 0);
}

/** Adds the signed-in member with a full share, once; everyone is set back to a full share. */
export function addCurrentUserToParticipants(
  participants: readonly SplitParticipantDraft[],
  profile: Pick<DiscordUserProfile, 'user_id' | 'username'> | null,
): SplitParticipantDraft[] {
  if (!profile || participants.some((participant) => participant.user_id === profile.user_id)) {
    return [...participants];
  }

  return redistributeWeights([
    ...participants,
    {
      raw_name: profile.username,
      user_id: profile.user_id,
      username: profile.username,
      weight: evenParticipantWeight(1),
    },
  ]);
}

/** Matched screenshot names as roster rows with a full share each. */
export function toDraftParticipants(matched: readonly MatchedParticipant[]): SplitParticipantDraft[] {
  return matched.map((participant) => ({
    raw_name: participant.matched_name,
    user_id: participant.user_id,
    username: participant.username,
    weight: evenParticipantWeight(1),
  }));
}
