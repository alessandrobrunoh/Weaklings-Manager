import { describe, expect, it } from 'vitest';

import type { EventParticipant } from '../../../core/models/api.models';
import { callerCandidates, callerPatch, eventCallerId, eventCallerName, RESET_CALLER } from './event-caller';

function participant(user_id: number, username: string): EventParticipant {
  return {
    user_id,
    username,
    discord_id: null,
    primary_build_id: null,
    primary_build_name: 'Fill',
    secondary_build_id: null,
    secondary_build_name: null,
    weapons: [],
  };
}

const base = {
  created_by: 1,
  created_by_username: 'Creator',
  participants: [participant(3, 'Zed'), participant(2, 'Amy'), participant(1, 'Creator')],
};

describe('event caller', () => {
  it('defaults to the creator', () => {
    expect(eventCallerId({ created_by: 1 })).toBe(1);
    expect(eventCallerId({ created_by: 1, caller_user_id: 0 })).toBe(1);
    expect(eventCallerId({ created_by: 1, caller_user_id: 2 })).toBe(2);
  });

  it('names the caller from the creator or the signups', () => {
    expect(eventCallerName({ ...base })).toBe('Creator');
    expect(eventCallerName({ ...base, caller_user_id: 2 })).toBe('Amy');
    expect(eventCallerName({ ...base, caller_user_id: 9 })).toBeNull();
  });

  it('lists the creator first, then signups by name, each once', () => {
    const list = callerCandidates({ ...base }, (id) => `#${id}`, 'en');
    expect(list.map((item) => [item.userId, item.username, item.isCreator])).toEqual([
      [1, 'Creator', true],
      [2, 'Amy', false],
      [3, 'Zed', false],
    ]);
  });

  it('keeps a caller who left the roster so the select shows them', () => {
    const list = callerCandidates({ ...base, caller_user_id: 9 }, (id) => `Member #${id}`, 'en');
    expect(list.map((item) => item.username)).toEqual(['Creator', 'Amy', 'Member #9', 'Zed']);
  });

  it('sends only a real change, and 0 to reset to the creator', () => {
    expect(callerPatch('1', { created_by: 1 })).toBeUndefined();
    expect(callerPatch('2', { created_by: 1 })).toBe(2);
    expect(callerPatch('2', { created_by: 1, caller_user_id: 2 })).toBeUndefined();
    expect(callerPatch(RESET_CALLER, { created_by: 1, caller_user_id: 2 })).toBe(0);
    expect(callerPatch(RESET_CALLER, { created_by: 1 })).toBeUndefined();
    expect(callerPatch('abc', { created_by: 1 })).toBeUndefined();
  });
});
