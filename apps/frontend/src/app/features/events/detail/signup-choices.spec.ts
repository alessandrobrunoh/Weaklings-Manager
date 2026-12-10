import { describe, expect, it } from 'vitest';

import {
  MAX_SIGNUP_CHOICES,
  backupChoicesLabel,
  moveSignupChoice,
  participantChoiceIds,
  participantChoices,
  removeSignupChoice,
  signupChoiceRank,
  toggleSignupChoice,
} from './signup-choices';

describe('signup choices', () => {
  it('allows three choices', () => {
    expect(MAX_SIGNUP_CHOICES).toBe(3);
  });

  it('appends picks in order and ignores a fourth', () => {
    let choices: readonly number[] = [];
    for (const id of [7, 3, 9, 4]) choices = toggleSignupChoice(choices, id);
    expect(choices).toEqual([7, 3, 9]);
  });

  it('drops a picked build and moves the later ones up a rank', () => {
    const choices = toggleSignupChoice([7, 3, 9], 7);
    expect(choices).toEqual([3, 9]);
    expect(signupChoiceRank(choices, 3)).toBe(1);
    expect(signupChoiceRank(choices, 9)).toBe(2);
    expect(signupChoiceRank(choices, 7)).toBeNull();
    expect(removeSignupChoice(choices, 9)).toEqual([3]);
  });

  it('moves a choice up or down and ignores moves past the ends', () => {
    expect(moveSignupChoice([7, 3, 9], 2, -1)).toEqual([7, 9, 3]);
    expect(moveSignupChoice([7, 3, 9], 0, 1)).toEqual([3, 7, 9]);
    expect(moveSignupChoice([7, 3, 9], 0, -1)).toEqual([7, 3, 9]);
    expect(moveSignupChoice([7, 3, 9], 2, 1)).toEqual([7, 3, 9]);
  });

  it('reads a participant’s ordered choices, skipping gaps and repeats', () => {
    const participant = {
      primary_build_id: 7,
      primary_build_name: 'Tank',
      secondary_build_id: null,
      secondary_build_name: null,
      tertiary_build_id: 9,
      tertiary_build_name: 'Support',
    };
    expect(participantChoices(participant)).toEqual([
      { rank: 1, buildId: 7, name: 'Tank' },
      { rank: 2, buildId: 9, name: 'Support' },
    ]);
    expect(participantChoiceIds(participant)).toEqual([7, 9]);
    expect(backupChoicesLabel(participant)).toBe('Support');
  });

  it('treats Fill as no choice and tolerates responses without a third choice', () => {
    expect(
      participantChoiceIds({
        primary_build_id: null,
        primary_build_name: 'Fill',
        secondary_build_id: null,
        secondary_build_name: null,
      }),
    ).toEqual([]);
  });
});
