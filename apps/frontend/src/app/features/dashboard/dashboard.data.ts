import type {
  EventRosterBenchParticipant,
  EventRosterSeat,
  EventRosterView,
  EventView,
} from '../../core/models/api.models';
import type { TranslationKey } from '../../i18n/en';
import type { IconName } from '../../shared/components/icon/icon';
import { albionCombatIconUrl } from '../../shared/data/albion-equipment-catalog';

/**
 * Pure helpers behind the home page: which events come next, how far away they are, and what one
 * roster snapshot says about the viewer and the open seats. Kept free of Angular so the rules are
 * unit-tested directly.
 */

/** Where the viewer stands on one event's roster. */
export type RosterSpot =
  | { readonly state: 'seated'; readonly seat: EventRosterSeat }
  | { readonly state: 'waiting'; readonly participant: EventRosterBenchParticipant }
  | { readonly state: 'not-joined' };

/** Open seats of one role. */
export interface RoleNeed {
  readonly role: string;
  readonly count: number;
}

/** What the home page needs from one `GET /api/events/{id}/roster` snapshot. */
export interface RosterGlance {
  /** Members signed up: seated plus waiting. */
  readonly going: number;
  /** Concrete comp seats across every party. */
  readonly seatTotal: number;
  readonly spot: RosterSpot;
  /** Open seats per role, in the lobby's role order; roles with no open seat are left out. */
  readonly needs: readonly RoleNeed[];
  /** Usernames of everyone on the roster, to name a caller who is not the creator. */
  readonly usernames: ReadonlyMap<number, string>;
}

const ROLE_ORDER: readonly string[] = ['tank', 'healer', 'support', 'dps', 'brawler', 'battle_mount'];

const ROLE_LABEL_KEYS: Readonly<Record<string, TranslationKey>> = {
  tank: 'role.tank',
  healer: 'role.healer',
  support: 'role.support',
  dps: 'role.dps',
  brawler: 'role.brawler',
  battle_mount: 'role.battle_mount',
};

const ROLE_COLOR_VARS: Readonly<Record<string, string>> = {
  tank: 'var(--role-tank)',
  healer: 'var(--role-healer)',
  support: 'var(--role-support)',
  dps: 'var(--role-dps)',
  brawler: 'var(--role-brawler)',
  battle_mount: 'var(--role-bm)',
};

const ROLE_ICONS: Readonly<Record<string, IconName>> = {
  tank: 'shield',
  healer: 'plus',
  support: 'sparkles',
  dps: 'swords',
  brawler: 'zap',
  battle_mount: 'users',
};

/** Translation key of a comp role, or `null` for a role the app does not know. */
export function roleLabelKey(role: string): TranslationKey | null {
  return ROLE_LABEL_KEYS[role] ?? null;
}

/** The role's accent colour as a CSS value; unknown roles read in the secondary text colour. */
export function roleColor(role: string): string {
  return ROLE_COLOR_VARS[role] ?? 'var(--color-text-secondary)';
}

/** Icon shown before a role's open-seat count. */
export function roleIcon(role: string): IconName {
  return ROLE_ICONS[role] ?? 'circle-dot';
}

function roleRank(role: string): number {
  const index = ROLE_ORDER.indexOf(role);
  return index === -1 ? ROLE_ORDER.length : index;
}

/** Summarises a roster snapshot for the viewer `userId` (`null` when signed out). */
export function summarizeRoster(roster: EventRosterView, userId: number | null): RosterGlance {
  const usernames = new Map<number, string>();
  const open = new Map<string, number>();
  let seated = 0;
  let mySeat: EventRosterSeat | null = null;

  for (const seat of roster.seats) {
    if (seat.participant) {
      seated += 1;
      usernames.set(seat.participant.user_id, seat.participant.username);
      if (userId !== null && seat.participant.user_id === userId) mySeat = seat;
    } else {
      open.set(seat.role, (open.get(seat.role) ?? 0) + 1);
    }
  }
  for (const member of roster.bench) usernames.set(member.user_id, member.username);

  const waiting = userId === null ? undefined : roster.bench.find((member) => member.user_id === userId);
  const spot: RosterSpot = mySeat
    ? { state: 'seated', seat: mySeat }
    : waiting
      ? { state: 'waiting', participant: waiting }
      : { state: 'not-joined' };

  const needs = [...open.entries()]
    .map(([role, count]) => ({ role, count }))
    .sort((left, right) => roleRank(left.role) - roleRank(right.role));

  return {
    going: seated + roster.bench.length,
    seatTotal: roster.seats.length,
    spot,
    needs,
    usernames,
  };
}

/** Large render of a seat's weapon (`weapon:{BASE}`) for the next-event card. */
export function weaponArtUrl(weaponKey: string): string {
  return albionCombatIconUrl(weaponKey.replace(/^weapon:/, '')).replace(/size=\d+/, 'size=217');
}

/** Mass gather time for an event — the first clock time of that event day. */
export function eventMassAt(event: EventView): Date | null {
  const raw = event.mass_time_utc ?? event.event_date_utc;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function eventStartAt(event: EventView): Date | null {
  const raw = event.start_time_utc ?? event.event_date_utc;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function byMassTime(left: EventView, right: EventView): number {
  const leftTime = eventMassAt(left)?.getTime() ?? Number.POSITIVE_INFINITY;
  const rightTime = eventMassAt(right)?.getTime() ?? Number.POSITIVE_INFINITY;
  return leftTime - rightTime;
}

export interface MassEta {
  readonly unit: 'now' | 'minutes' | 'hours' | 'days';
  readonly count: number;
}

export function formatMassEta(target: Date, now: Date = new Date()): MassEta {
  const diffMs = target.getTime() - now.getTime();
  if (diffMs <= 0) return { unit: 'now', count: 0 };
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return { unit: 'minutes', count: Math.max(1, mins) };
  const hours = Math.round(mins / 60);
  if (hours < 24) return { unit: 'hours', count: hours };
  return { unit: 'days', count: Math.round(hours / 24) };
}

/**
 * Events the member can still act on, in order: live ones first, then scheduled ones whose start
 * has not passed yet. Each group is sorted by mass time.
 */
export function selectUpcomingEvents(
  events: readonly EventView[],
  now: Date = new Date(),
): EventView[] {
  const nowMs = now.getTime();
  const live = events.filter((event) => event.status === 'live').sort(byMassTime);
  const scheduled = events
    .filter((event) => event.status === 'scheduled')
    .filter((event) => {
      const startAt = eventStartAt(event);
      return startAt !== null && startAt.getTime() >= nowMs;
    })
    .sort(byMassTime);
  return [...live, ...scheduled];
}

/** The event the next-event card shows: the first upcoming one, live or scheduled. */
export function selectNextMass(
  events: readonly EventView[],
  now: Date = new Date(),
): EventView | null {
  return selectUpcomingEvents(events, now)[0] ?? null;
}

/** Upcoming events (live included) whose mass falls within the next `days` days. */
export function countEventsWithin(
  events: readonly EventView[],
  days: number,
  now: Date = new Date(),
): number {
  const horizon = now.getTime() + days * 24 * 60 * 60 * 1000;
  return selectUpcomingEvents(events, now).filter((event) => {
    if (event.status === 'live') return true;
    const massAt = eventMassAt(event);
    return massAt !== null && massAt.getTime() <= horizon;
  }).length;
}

/**
 * Whole days needed to earn `xpMissing` at `pacePerDay`, rounded up; `0` when nothing is missing
 * and `null` without a usable pace, so the page never guesses.
 */
export function etaDays(xpMissing: number, pacePerDay: number | null | undefined): number | null {
  if (xpMissing <= 0) return 0;
  if (pacePerDay == null || !Number.isFinite(pacePerDay) || pacePerDay <= 0) return null;
  return Math.ceil(xpMissing / pacePerDay);
}

/** Percent (0..100) of the way from the current level's floor to the next level; 100 at the cap. */
export function levelProgressPercent(xp: number, levelFloorXp: number, nextLevelAt: number): number {
  const span = nextLevelAt - levelFloorXp;
  if (span <= 0) return 100;
  return Math.min(100, Math.max(0, Math.floor(((xp - levelFloorXp) / span) * 100)));
}

export function formatCompactSilver(
  value: number | string | null | undefined,
  showPlus = false,
): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = typeof value === 'number' ? value : Number(value);
  if (Number.isNaN(num)) return '—';
  const sign = showPlus && num > 0 ? '+' : '';
  const abs = Math.abs(num);
  if (abs >= 1_000_000_000) return `${sign}${(num / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}${(num / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${(num / 1_000).toFixed(1)}k`;
  return `${sign}${Math.round(num).toLocaleString()}`;
}
