import type { EventParticipant } from '../../../core/models/api.models';

/** Most builds a member may pick when signing up: first, second and third choice. */
export const MAX_SIGNUP_CHOICES = 3;

/** The participant fields that carry the ordered build choices. */
export type ParticipantChoices = Pick<
  EventParticipant,
  | 'primary_build_id'
  | 'primary_build_name'
  | 'secondary_build_id'
  | 'secondary_build_name'
  | 'tertiary_build_id'
  | 'tertiary_build_name'
>;

/** One ordered choice of a participant, for display. */
export interface ParticipantChoice {
  /** 1-based priority. */
  readonly rank: number;
  readonly buildId: number;
  readonly name: string;
}

/**
 * Picks a build as the next choice, or drops it when it is already picked: the choices after it
 * move up one rank. A full list ignores a new build, so the order the member built never changes
 * behind their back.
 */
export function toggleSignupChoice(
  choices: readonly number[],
  buildId: number,
  max = MAX_SIGNUP_CHOICES,
): readonly number[] {
  if (choices.includes(buildId)) {
    return removeSignupChoice(choices, buildId);
  }
  return choices.length >= max ? choices : [...choices, buildId];
}

/** Drops a build from the choices; the ones after it move up one rank. */
export function removeSignupChoice(choices: readonly number[], buildId: number): readonly number[] {
  return choices.filter((id) => id !== buildId);
}

/** Swaps the choice at `index` with its neighbour above (`-1`) or below (`1`); out of range is a no-op. */
export function moveSignupChoice(
  choices: readonly number[],
  index: number,
  delta: -1 | 1,
): readonly number[] {
  const target = index + delta;
  if (index < 0 || index >= choices.length || target < 0 || target >= choices.length) {
    return choices;
  }
  const next = [...choices];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** 1-based rank of a build among the choices, or `null` when it is not picked. */
export function signupChoiceRank(choices: readonly number[], buildId: number): number | null {
  const index = choices.indexOf(buildId);
  return index === -1 ? null : index + 1;
}

/**
 * A participant's chosen build ids, first choice first, without repeats. Fill (no primary) has
 * none. Names are not needed, so a choice whose build name is missing is still kept.
 */
export function participantChoiceIds(
  participant: Pick<ParticipantChoices, 'primary_build_id' | 'secondary_build_id' | 'tertiary_build_id'>,
): number[] {
  if (participant.primary_build_id === null || participant.primary_build_id === undefined) return [];
  const ids: number[] = [];
  for (const id of [
    participant.primary_build_id,
    participant.secondary_build_id,
    participant.tertiary_build_id,
  ]) {
    if (id !== null && id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * A participant's ordered choices with their names. A choice without a known name (an older API
 * response) is skipped, and so is a repeat, so the ranks always read 1, 2, 3.
 */
export function participantChoices(participant: ParticipantChoices): ParticipantChoice[] {
  const raw: [number | null | undefined, string | null | undefined][] = [
    [participant.primary_build_id, participant.primary_build_name],
    [participant.secondary_build_id, participant.secondary_build_name],
    [participant.tertiary_build_id, participant.tertiary_build_name],
  ];
  const seen = new Set<number>();
  const choices: ParticipantChoice[] = [];
  for (const [buildId, name] of raw) {
    if (buildId === null || buildId === undefined || !name || seen.has(buildId)) continue;
    seen.add(buildId);
    choices.push({ rank: choices.length + 1, buildId, name });
  }
  return choices;
}

/** The backup choices (2nd and 3rd) as one line, e.g. `Healer · Support`; empty when none. */
export function backupChoicesLabel(participant: ParticipantChoices): string {
  return participantChoices(participant)
    .filter((choice) => choice.buildId !== participant.primary_build_id)
    .map((choice) => choice.name)
    .join(' · ');
}
