import type { EventRosterView, EventView } from '../../core/models/api.models';
import {
  OBSERVED_ROLES,
  toObservedRole,
  type ObservedRole,
} from '../../shared/components/role-tag/role-tag';

/** Open seats of one role in an event's roster. */
export interface RoleNeed {
  readonly role: ObservedRole;
  readonly count: number;
}

/** Where the current member stands in an event's roster. */
export type MySpot =
  | { readonly state: 'seated'; readonly role: ObservedRole; readonly build: string }
  | { readonly state: 'waiting'; readonly build: string };

/** What the events list shows about one roster: fill, open roles and the member's own spot. */
export interface RosterDigest {
  /** Members signed up: seated plus waiting for a seat. */
  readonly going: number;
  /** Concrete seats of the event's comps. */
  readonly seats: number;
  /** Open seats per role, front line first; roles with no open seat are left out. */
  readonly needs: readonly RoleNeed[];
  /** True when every seat is taken; new sign-ups go to the waiting list. */
  readonly full: boolean;
  readonly mine: MySpot | null;
}

/** Summarizes a roster snapshot for one list row. */
export function digestRoster(roster: EventRosterView, userId: number | undefined): RosterDigest {
  const open = new Map<ObservedRole, number>();
  let seated = 0;
  let mine: MySpot | null = null;
  for (const seat of roster.seats) {
    if (seat.participant) {
      seated += 1;
      if (userId !== undefined && seat.participant.user_id === userId) {
        mine = { state: 'seated', role: toObservedRole(seat.role), build: seat.build_name };
      }
    } else {
      const role = toObservedRole(seat.role);
      open.set(role, (open.get(role) ?? 0) + 1);
    }
  }
  if (!mine && userId !== undefined) {
    const waiting = roster.bench.find((participant) => participant.user_id === userId);
    if (waiting) {
      mine = {
        state: 'waiting',
        build: waiting.assigned_build_name ?? waiting.primary_build_name,
      };
    }
  }
  const needs = OBSERVED_ROLES.flatMap((role) => {
    const count = open.get(role) ?? 0;
    return count > 0 ? [{ role, count }] : [];
  });
  return {
    going: seated + roster.bench.length,
    seats: roster.seats.length,
    needs,
    full: roster.seats.length > 0 && needs.length === 0,
    mine,
  };
}

/** The instant a row is placed at: start, falling back to the event date. */
export function eventInstant(event: EventView): string {
  return event.start_time_utc ?? event.event_date_utc;
}

/** Local calendar day of an instant as `YYYY-MM-DD`. */
export function localDayKey(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Events of one local day, in the order they were given. */
export interface AgendaDay {
  readonly key: string;
  /** Any instant of that day (the first event's), for labelling. */
  readonly date: Date;
  readonly events: readonly EventView[];
}

/** Groups already-sorted events by local day, keeping their order. */
export function groupByDay(events: readonly EventView[]): AgendaDay[] {
  const days: { key: string; date: Date; events: EventView[] }[] = [];
  for (const event of events) {
    const date = new Date(eventInstant(event));
    const key = localDayKey(date);
    const last = days.at(-1);
    if (last && last.key === key) {
      last.events.push(event);
    } else {
      days.push({ key, date, events: [event] });
    }
  }
  return days;
}

/** Whole local days from `today` to `date` (negative in the past). */
export function dayOffset(date: Date, today: Date): number {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((day - start) / 86_400_000);
}

/** Merges event lists by id (first wins) and sorts them by their instant. */
export function mergeByInstant(
  lists: readonly (readonly EventView[])[],
  order: 'asc' | 'desc',
): EventView[] {
  const seen = new Set<number>();
  const merged: EventView[] = [];
  for (const list of lists) {
    for (const event of list) {
      if (!seen.has(event.id)) {
        seen.add(event.id);
        merged.push(event);
      }
    }
  }
  const sign = order === 'asc' ? 1 : -1;
  return merged.sort(
    (a, b) => sign * (Date.parse(eventInstant(a)) - Date.parse(eventInstant(b))),
  );
}

/** Runs `task` over `items` with at most `limit` in flight. Rejections are the task's to handle. */
export async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++];
      await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
