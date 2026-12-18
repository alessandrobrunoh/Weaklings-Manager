import type { ParamMap } from '@angular/router';

import type { IntelFightInsight, IntelOutcome } from '../../core/models/api.models';

const OUTCOMES: readonly IntelOutcome[] = ['victory', 'defeat', 'draw', 'unknown'];

/** Bound pairs of the fights list; the URL keys are these names. */
export const FIGHT_RANGE_KEYS = [
  'our_min',
  'our_max',
  'enemy_min',
  'enemy_max',
  'kd_min',
  'kd_max',
  'ip_min',
  'ip_max',
] as const;
export type FightRangeKey = (typeof FIGHT_RANGE_KEYS)[number];

/** `comp` value for fights without a detected comp. */
export const NO_COMP = 'none';

/**
 * What the Intel fights tab narrows its list (and charts) to. Every value is the raw URL string:
 * `''` means "any".
 *
 * - `q`: part of an opponent guild or alliance name (any enemy guild, not only the main one),
 *   the event title or the comp name.
 * - `outcome`: one of the fight outcomes.
 * - `comp`: a comp id, or {@link NO_COMP}.
 * - `event`: `yes` (linked to an event) or `no`.
 * - `member`: a member's user id; the server narrows the fights to theirs.
 * - the {@link FIGHT_RANGE_KEYS}: inclusive bounds on our and the enemy's player count, our K/D
 *   and our average item power. A fight without that figure fails any bound set on it.
 */
export interface IntelFightFilters {
  readonly q: string;
  readonly outcome: '' | IntelOutcome;
  readonly comp: string;
  readonly event: '' | 'yes' | 'no';
  readonly member: string;
  readonly our_min: string;
  readonly our_max: string;
  readonly enemy_min: string;
  readonly enemy_max: string;
  readonly kd_min: string;
  readonly kd_max: string;
  readonly ip_min: string;
  readonly ip_max: string;
}

export const EMPTY_FIGHT_FILTERS: IntelFightFilters = {
  q: '',
  outcome: '',
  comp: '',
  event: '',
  member: '',
  our_min: '',
  our_max: '',
  enemy_min: '',
  enemy_max: '',
  kd_min: '',
  kd_max: '',
  ip_min: '',
  ip_max: '',
};

/** A non-negative number as typed (decimals allowed), or `''`. */
export function cleanBound(value: string | null | undefined): string {
  const text = (value ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return '';
  return String(Number(text));
}

/** Reads the filters back from a shared link; unusable values fall back to "any". */
export function parseFightFilters(params: ParamMap): IntelFightFilters {
  const outcome = params.get('outcome') ?? '';
  const event = params.get('event') ?? '';
  const comp = (params.get('comp') ?? '').trim();
  const member = (params.get('member') ?? '').trim();
  const filters: Record<string, string> = {
    q: (params.get('q') ?? '').trim(),
    outcome: (OUTCOMES as readonly string[]).includes(outcome) ? outcome : '',
    comp: comp === NO_COMP || /^\d+$/.test(comp) ? comp : '',
    event: event === 'yes' || event === 'no' ? event : '',
    member: /^\d+$/.test(member) ? member : '',
  };
  for (const key of FIGHT_RANGE_KEYS) {
    filters[key] = cleanBound(params.get(key));
  }
  return filters as unknown as IntelFightFilters;
}

/** Query params for the URL; `null` drops a key that is back to "any". */
export function fightFilterParams(filters: IntelFightFilters): Record<string, string | null> {
  const params: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(filters)) {
    params[key] = value === '' ? null : value;
  }
  return params;
}

/** Filters in force, `q` included; `member` counts as one. */
export function activeFightFilterCount(filters: IntelFightFilters): number {
  return Object.values(filters).filter((value) => value !== '').length;
}

/** Range filters in force, for the "More filters" badge. */
export function activeFightRangeCount(filters: IntelFightFilters): number {
  return FIGHT_RANGE_KEYS.filter((key) => filters[key] !== '').length;
}

function within(value: number | null, min: string, max: string): boolean {
  if (min === '' && max === '') return true;
  if (value === null) return false;
  return (min === '' || value >= Number(min)) && (max === '' || value <= Number(max));
}

/**
 * Whether one fight passes every client-side filter. `member` is not checked here: the server
 * already narrowed the list to that member's fights.
 */
export function matchesFightFilters(row: IntelFightInsight, filters: IntelFightFilters): boolean {
  const fight = row.fight;
  if (filters.outcome && fight.outcome !== filters.outcome) return false;
  if (filters.comp) {
    if (filters.comp === NO_COMP ? fight.comp_id !== null : String(fight.comp_id) !== filters.comp) {
      return false;
    }
  }
  if (filters.event === 'yes' && fight.event_id === null) return false;
  if (filters.event === 'no' && fight.event_id !== null) return false;
  if (!within(fight.our_players, filters.our_min, filters.our_max)) return false;
  if (!within(fight.enemy_players, filters.enemy_min, filters.enemy_max)) return false;
  if (!within(fight.kd_ratio, filters.kd_min, filters.kd_max)) return false;
  if (!within(fight.avg_item_power, filters.ip_min, filters.ip_max)) return false;
  const query = filters.q.trim().toLowerCase();
  if (query) {
    const names = [
      fight.opponent,
      fight.event_title,
      fight.comp_name,
      ...(row.enemy_guild_names ?? []),
      ...(row.enemy_alliances ?? []),
    ];
    if (!names.some((name) => name?.toLowerCase().includes(query))) return false;
  }
  return true;
}
