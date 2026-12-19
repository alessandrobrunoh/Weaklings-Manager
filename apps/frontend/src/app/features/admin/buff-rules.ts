import type {
  BuffAssignmentView,
  BuffDefinitionView,
  BuffStacking,
  BuffTarget,
  CreateBuffDefinitionRequest,
  UpdateBuffDefinitionRequest,
} from '../../core/models/api.models';
import { toPercent } from '../../shared/components/buff-chips/buff-format';

/** Largest magnitude the backend accepts for any percent (`MAX_ABS_PERCENT`). */
export const MAX_BUFF_PERCENT = 400;

/** Display order of targets and stacking modes in the selects. */
export const BUFF_TARGETS: readonly BuffTarget[] = [
  'split_weight',
  'xp_multiplier',
  'regear_credits',
  'regear_coverage',
];
export const BUFF_STACKINGS: readonly BuffStacking[] = ['unique', 'max', 'stack'];

/** The magnitudes an assigner may pick for a definition, and the sign they all share. */
export interface AssignLimits {
  /** `1` for a buff, `-1` for a debuff: a value can never cross over. */
  readonly sign: 1 | -1;
  /** Largest magnitude allowed. */
  readonly max: number;
}

/**
 * Mirrors the backend's `check_value`: the same sign as the definition's default, never 0, and for
 * an officer (no `buffs.manage`) at most `max_percent`, or the default when no limit is set.
 */
export function assignLimits(definition: BuffDefinitionView, canManage: boolean): AssignLimits {
  const value = toPercent(definition.value_percent);
  const sign = value < 0 ? -1 : 1;
  if (canManage) {
    return { sign, max: MAX_BUFF_PERCENT };
  }
  const limit = definition.max_percent != null ? Math.abs(toPercent(definition.max_percent)) : Math.abs(value);
  return { sign, max: Math.min(limit, MAX_BUFF_PERCENT) };
}

/**
 * A signed percent as the multiplier it applies: `25` reads `×1.25`, `-25` reads `×0.75`. At least
 * two decimals so `×1.10` and `×1.05` line up; never below `×0`.
 */
export function effectMultiplier(value: number | string | null | undefined, locale: string): string {
  const factor = Math.max(0, 1 + toPercent(value) / 100);
  const body = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(factor);
  return `×${body}`;
}

/** Whether `value` (signed percent) is inside the limits. */
export function valueWithinLimits(value: number, limits: AssignLimits): boolean {
  if (!Number.isFinite(value) || value === 0) return false;
  if (Math.sign(value) !== limits.sign) return false;
  return Math.abs(value) <= limits.max + 1e-9;
}

/**
 * Definitions a user may assign by hand: live, not driven by a rule, and officer-assignable unless
 * the user holds `buffs.manage`.
 */
export function assignableDefinitions(
  definitions: readonly BuffDefinitionView[],
  canManage: boolean,
): BuffDefinitionView[] {
  return definitions.filter(
    (definition) =>
      !definition.archived_at && !definition.system && !definition.key && (canManage || definition.officer_assignable),
  );
}

/**
 * System split rules an admin may switch off, by archiving them or setting them to 0 (the backend's
 * `is_switchable_rule`): Caller's Cut and Certified Weapon.
 */
export const SWITCHABLE_SYSTEM_BUFFS: readonly string[] = ['callers_cut', 'certified_weapon'];

/** Whether a definition may be archived (or restored): system buffs only when switchable. */
export function canArchiveDefinition(definition: BuffDefinitionView): boolean {
  if (definition.archived_at) return true;
  if (!(definition.system || definition.key)) return true;
  return definition.key != null && SWITCHABLE_SYSTEM_BUFFS.includes(definition.key);
}

/** Whether the user may edit or revoke this assignment (mirrors the backend's guards). */
export function canChangeAssignment(
  assignment: BuffAssignmentView,
  actorUserId: number | null | undefined,
  canManage: boolean,
): boolean {
  if (assignment.revoked_at || !assignment.active) return false;
  if (actorUserId != null && assignment.user_id === actorUserId) return false;
  return assignment.source === 'manual' || canManage;
}

/** `YYYY-MM-DD` from an `app-date-input` as the end of that local day, in RFC 3339. */
export function endOfLocalDayIso(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return null;
  const end = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59);
  return Number.isNaN(end.getTime()) ? null : end.toISOString();
}

/** An RFC 3339 instant as the local `YYYY-MM-DD` a date input shows. */
export function toLocalDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Client-side filters of the assignment list (status and member are sent to the API). */
export interface AssignmentFilter {
  readonly definitionId: number | null;
  readonly search: string;
}

export function filterAssignments(
  rows: readonly BuffAssignmentView[],
  filter: AssignmentFilter,
): BuffAssignmentView[] {
  const needle = filter.search.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (filter.definitionId != null && row.definition_id !== filter.definitionId) return false;
    if (!needle) return true;
    return `${row.username} ${row.name} ${row.reason} ${row.assigned_by ?? ''}`
      .toLocaleLowerCase()
      .includes(needle);
  });
}

/** The definition form as the dialog holds it: magnitudes are positive, `kind` gives the sign. */
export interface DefinitionDraft {
  name: string;
  description: string;
  icon: string;
  kind: 'buff' | 'debuff';
  target: BuffTarget;
  /** Magnitude, as typed. */
  value: string;
  /** Magnitude, as typed; empty means "the default value". */
  max: string;
  stacking: BuffStacking;
  /** Days, as typed; empty means "until revoked". */
  duration: string;
  officerAssignable: boolean;
}

export function emptyDefinitionDraft(): DefinitionDraft {
  return {
    name: '',
    description: '',
    icon: '',
    kind: 'buff',
    target: 'split_weight',
    value: '',
    max: '',
    stacking: 'unique',
    duration: '',
    officerAssignable: false,
  };
}

export function draftFromDefinition(definition: BuffDefinitionView): DefinitionDraft {
  const value = toPercent(definition.value_percent);
  return {
    name: definition.name,
    description: definition.description ?? '',
    icon: definition.icon ?? '',
    kind: value < 0 ? 'debuff' : 'buff',
    target: definition.target,
    value: String(Math.abs(value)),
    max: definition.max_percent != null ? String(Math.abs(toPercent(definition.max_percent))) : '',
    stacking: definition.stacking,
    duration: definition.default_duration_days != null ? String(definition.default_duration_days) : '',
    officerAssignable: definition.officer_assignable,
  };
}

/** Field errors of a draft, keyed by field; empty when it can be saved. */
export type DefinitionErrors = Partial<Record<'name' | 'value' | 'max' | 'duration', true>>;

export function validateDefinitionDraft(draft: DefinitionDraft, system = false): DefinitionErrors {
  const errors: DefinitionErrors = {};
  const name = draft.name.trim();
  if (!name || name.length > 60) errors.name = true;
  const value = Number(draft.value);
  // Caller's Cut (a system buff) may be set to 0 to switch it off.
  const valueOk = draft.value.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= MAX_BUFF_PERCENT;
  if (!valueOk || (!system && value === 0)) errors.value = true;
  if (draft.max.trim()) {
    const max = Number(draft.max);
    if (!Number.isFinite(max) || max <= 0 || max > MAX_BUFF_PERCENT) errors.max = true;
  }
  if (draft.duration.trim()) {
    const days = Number(draft.duration);
    if (!Number.isInteger(days) || days < 1 || days > 3650) errors.duration = true;
  }
  return errors;
}

function signedValue(draft: DefinitionDraft): number {
  const magnitude = Math.abs(Number(draft.value));
  return draft.kind === 'debuff' ? -magnitude : magnitude;
}

export function createDefinitionRequest(draft: DefinitionDraft): CreateBuffDefinitionRequest {
  return {
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    icon: draft.icon.trim() || null,
    target: draft.target,
    value_percent: signedValue(draft),
    max_percent: draft.max.trim() ? Math.abs(Number(draft.max)) : null,
    stacking: draft.stacking,
    default_duration_days: draft.duration.trim() ? Number(draft.duration) : null,
    officer_assignable: draft.officerAssignable,
  };
}

/**
 * Only the fields that changed. Clearing max or duration sends `0`, which the backend reads as
 * "remove". System definitions never send stacking or officer-assignable (the backend refuses them).
 */
export function updateDefinitionRequest(
  definition: BuffDefinitionView,
  draft: DefinitionDraft,
): UpdateBuffDefinitionRequest {
  const before = draftFromDefinition(definition);
  const system = definition.system || !!definition.key;
  const request: UpdateBuffDefinitionRequest = {};
  if (draft.name.trim() !== before.name) request.name = draft.name.trim();
  if (draft.description.trim() !== before.description) request.description = draft.description.trim();
  if (draft.icon.trim() !== before.icon) request.icon = draft.icon.trim();
  const value = signedValue(draft);
  if (value !== toPercent(definition.value_percent)) request.value_percent = value;
  if (draft.max.trim() !== before.max) request.max_percent = draft.max.trim() ? Math.abs(Number(draft.max)) : 0;
  if (draft.duration.trim() !== before.duration) {
    request.default_duration_days = draft.duration.trim() ? Number(draft.duration) : 0;
  }
  if (!system) {
    if (draft.stacking !== before.stacking) request.stacking = draft.stacking;
    if (draft.officerAssignable !== before.officerAssignable) {
      request.officer_assignable = draft.officerAssignable;
    }
  }
  return request;
}
