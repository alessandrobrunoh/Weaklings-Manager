import { describe, expect, it } from 'vitest';

import type { BuffAssignmentView, BuffDefinitionView } from '../../core/models/api.models';
import {
  assignableDefinitions,
  assignLimits,
  canArchiveDefinition,
  canChangeAssignment,
  createDefinitionRequest,
  draftFromDefinition,
  effectMultiplier,
  emptyDefinitionDraft,
  endOfLocalDayIso,
  filterAssignments,
  MAX_BUFF_PERCENT,
  toLocalDateInput,
  updateDefinitionRequest,
  validateDefinitionDraft,
  valueWithinLimits,
} from './buff-rules';

function definition(overrides: Partial<BuffDefinitionView> = {}): BuffDefinitionView {
  return {
    id: 1,
    key: null,
    name: 'Bag runner',
    description: null,
    icon: null,
    kind: 'buff',
    target: 'split_weight',
    value_percent: '5',
    max_percent: '10',
    stacking: 'unique',
    default_duration_days: 14,
    officer_assignable: true,
    system: false,
    archived_at: null,
    active_count: 0,
    ...overrides,
  };
}

function assignment(overrides: Partial<BuffAssignmentView> = {}): BuffAssignmentView {
  return {
    id: 10,
    user_id: 7,
    username: 'Alice',
    definition_id: 1,
    name: 'Bag runner',
    kind: 'buff',
    target: 'split_weight',
    value_percent: '5',
    starts_at: '2026-11-01T00:00:00Z',
    expires_at: null,
    source: 'manual',
    reason: 'Carried bags all week',
    assigned_by: 'Officer',
    created_at: '2026-11-01T00:00:00Z',
    active: true,
    ...overrides,
  };
}

describe('assignLimits', () => {
  it('caps an officer at max_percent, or at the default without one', () => {
    expect(assignLimits(definition(), false)).toEqual({ sign: 1, max: 10 });
    expect(assignLimits(definition({ max_percent: null }), false)).toEqual({ sign: 1, max: 5 });
  });

  it('keeps the sign of a debuff and lifts the cap for buffs.manage', () => {
    const debuff = definition({ value_percent: '-20', kind: 'debuff', max_percent: '30' });
    expect(assignLimits(debuff, false)).toEqual({ sign: -1, max: 30 });
    expect(assignLimits(debuff, true)).toEqual({ sign: -1, max: MAX_BUFF_PERCENT });
  });

  it('rejects zero, a crossed sign and values above the cap', () => {
    const limits = { sign: 1 as const, max: 10 };
    expect(valueWithinLimits(10, limits)).toBe(true);
    expect(valueWithinLimits(0.01, limits)).toBe(true);
    expect(valueWithinLimits(0, limits)).toBe(false);
    expect(valueWithinLimits(-5, limits)).toBe(false);
    expect(valueWithinLimits(10.5, limits)).toBe(false);
    expect(valueWithinLimits(Number.NaN, limits)).toBe(false);
  });
});

describe('effectMultiplier', () => {
  it('reads a signed percent as the multiplier it applies', () => {
    expect(effectMultiplier('25', 'en')).toBe('×1.25');
    expect(effectMultiplier(10, 'en')).toBe('×1.10');
    expect(effectMultiplier('-25', 'en')).toBe('×0.75');
    expect(effectMultiplier('2.5', 'en')).toBe('×1.025');
    expect(effectMultiplier(-150, 'en')).toBe('×0.00');
    expect(effectMultiplier('5', 'it')).toBe('×1,05');
  });
});

describe('assignableDefinitions', () => {
  const catalog = [
    definition({ id: 1 }),
    definition({ id: 2, officer_assignable: false }),
    definition({ id: 3, key: 'callers_cut', system: true, officer_assignable: false }),
    definition({ id: 4, archived_at: '2026-11-01T00:00:00Z' }),
  ];

  it('offers officers only officer-assignable, live, hand-assigned definitions', () => {
    expect(assignableDefinitions(catalog, false).map((item) => item.id)).toEqual([1]);
  });

  it('lets buffs.manage assign admin-only ones but never system or archived ones', () => {
    expect(assignableDefinitions(catalog, true).map((item) => item.id)).toEqual([1, 2]);
  });

  it('never offers the Certified Weapon rule', () => {
    const certified = definition({ id: 5, key: 'certified_weapon', system: true, officer_assignable: false });
    expect(assignableDefinitions([certified], true)).toEqual([]);
  });
});

describe('canArchiveDefinition', () => {
  it('lets the split rules be switched off but keeps the XP rules live', () => {
    expect(canArchiveDefinition(definition())).toBe(true);
    expect(canArchiveDefinition(definition({ key: 'callers_cut', system: true }))).toBe(true);
    expect(canArchiveDefinition(definition({ key: 'certified_weapon', system: true }))).toBe(true);
    expect(canArchiveDefinition(definition({ key: 'warn_xp_penalty', system: true }))).toBe(false);
    expect(
      canArchiveDefinition(definition({ key: 'warn_xp_penalty', system: true, archived_at: '2026-11-01T00:00:00Z' })),
    ).toBe(true);
  });
});

describe('canChangeAssignment', () => {
  it('blocks the actor’s own buffs, ended ones and rule buffs without buffs.manage', () => {
    expect(canChangeAssignment(assignment(), 1, false)).toBe(true);
    expect(canChangeAssignment(assignment(), 7, true)).toBe(false);
    expect(canChangeAssignment(assignment({ active: false }), 1, true)).toBe(false);
    expect(canChangeAssignment(assignment({ revoked_at: '2026-11-02T00:00:00Z' }), 1, true)).toBe(false);
    expect(canChangeAssignment(assignment({ source: 'warn' }), 1, false)).toBe(false);
    expect(canChangeAssignment(assignment({ source: 'warn' }), 1, true)).toBe(true);
  });
});

describe('dates', () => {
  it('turns a date input into the end of that local day and back', () => {
    const iso = endOfLocalDayIso('2026-12-24');
    expect(iso).not.toBeNull();
    const end = new Date(iso!);
    expect([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours()]).toEqual([2026, 11, 24, 23]);
    expect(toLocalDateInput(iso)).toBe('2026-12-24');
    expect(endOfLocalDayIso('24/12/2026')).toBeNull();
    expect(toLocalDateInput(null)).toBe('');
  });
});

describe('filterAssignments', () => {
  const rows = [
    assignment({ id: 1, definition_id: 1, username: 'Alice' }),
    assignment({ id: 2, definition_id: 2, username: 'Bob', name: 'Probation', reason: 'Late' }),
  ];

  it('filters by definition and by text in member, buff and reason', () => {
    expect(filterAssignments(rows, { definitionId: 2, search: '' }).map((row) => row.id)).toEqual([2]);
    expect(filterAssignments(rows, { definitionId: null, search: 'probation' }).map((row) => row.id)).toEqual([2]);
    expect(filterAssignments(rows, { definitionId: null, search: 'alice' }).map((row) => row.id)).toEqual([1]);
    expect(filterAssignments(rows, { definitionId: null, search: '  ' })).toHaveLength(2);
  });
});

describe('definition drafts', () => {
  it('validates name, value, limit and duration', () => {
    expect(Object.keys(validateDefinitionDraft(emptyDefinitionDraft()))).toEqual(['name', 'value']);
    const draft = { ...emptyDefinitionDraft(), name: 'Scout', value: '3', max: '-1', duration: '1.5' };
    expect(validateDefinitionDraft(draft)).toEqual({ max: true, duration: true });
    expect(validateDefinitionDraft({ ...draft, max: '5', duration: '7' })).toEqual({});
  });

  it('allows 0 only on a system definition (switches Caller’s Cut off)', () => {
    const draft = { ...emptyDefinitionDraft(), name: "Caller's Cut", value: '0' };
    expect(validateDefinitionDraft(draft).value).toBe(true);
    expect(validateDefinitionDraft(draft, true).value).toBeUndefined();
  });

  it('signs a debuff on create and leaves empty fields null', () => {
    const request = createDefinitionRequest({
      ...emptyDefinitionDraft(),
      name: ' Probation ',
      kind: 'debuff',
      value: '5',
      officerAssignable: true,
    });
    expect(request).toEqual({
      name: 'Probation',
      description: null,
      icon: null,
      target: 'split_weight',
      value_percent: -5,
      max_percent: null,
      stacking: 'unique',
      default_duration_days: null,
      officer_assignable: true,
    });
  });

  it('sends only the changed fields and 0 to clear max or duration', () => {
    const existing = definition({ value_percent: '-5', kind: 'debuff' });
    const draft = draftFromDefinition(existing);
    expect(draft).toMatchObject({ kind: 'debuff', value: '5', max: '10', duration: '14' });
    expect(updateDefinitionRequest(existing, draft)).toEqual({});
    expect(updateDefinitionRequest(existing, { ...draft, value: '8', max: '', duration: '' })).toEqual({
      value_percent: -8,
      max_percent: 0,
      default_duration_days: 0,
    });
  });

  it('never sends stacking or officer-assignable for a system definition', () => {
    const system = definition({ key: 'callers_cut', system: true, officer_assignable: false, value_percent: '3' });
    const draft = { ...draftFromDefinition(system), stacking: 'stack' as const, officerAssignable: true, value: '4' };
    expect(updateDefinitionRequest(system, draft)).toEqual({ value_percent: 4 });
  });
});
