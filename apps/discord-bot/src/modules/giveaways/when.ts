/**
 * The draw time typed in the giveaway creation form, read in the server's time zone. Accepted, in Italian
 * or English:
 *
 * - relative: `2d`, `2g`, `3h30m`, `45m`, `1d 12h`
 * - a weekday and a time: `sab 21:00`, `saturday 21:00` (the next one; today if still ahead),
 *   or `domani 21:00` / `tomorrow 21:00`
 * - a date and a time: `24/12 21:00`, `24/12/2026 21.00` (this year, or the next once it passed)
 * - ISO: `2026-12-24T21:00:00Z` (its own offset), `2026-12-24 21:00` (server time)
 * - a time: `21:00` (today, or tomorrow once it passed)
 *
 * Anything else is refused rather than guessed: a giveaway drawn at the wrong time cannot be
 * undone.
 */

export type WhenResult = { at: Date } | { error: 'unreadable' | 'past' | 'zone' };

export const DEFAULT_ZONE = 'Europe/Rome';

/** Giveaways run for days or weeks; a year ahead is surely a typo. */
const MAX_AHEAD_MS = 366 * 24 * 3_600_000;

/** Whole words only: `domani` is tomorrow, not Sunday. */
const DAY_WORDS: Record<string, number> = Object.fromEntries(
  (
    [
      [1, 'lun lunedì lunedi mon monday'],
      [2, 'mar martedì martedi tue tues tuesday'],
      [3, 'mer mercoledì mercoledi wed wednesday'],
      [4, 'gio giovedì giovedi thu thur thurs thursday'],
      [5, 'ven venerdì venerdi fri friday'],
      [6, 'sab sabato sat saturday'],
      [7, 'dom domenica sun sunday'],
    ] as const
  ).flatMap(([day, words]) => words.split(' ').map((word) => [word, day])),
);
/** Days from today. */
const RELATIVE_DAYS: Record<string, number> = { oggi: 0, today: 0, domani: 1, tomorrow: 1, dopodomani: 2 };

interface WallDate {
  year: number;
  month: number;
  day: number;
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock fields of `instant` in `zone`. */
function wallClock(instant: number, zone: string): WallDate & { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

/** The instant `date hour:minute` reads on a wall clock in `zone`; DST gaps move forward. */
export function zonedInstant(date: WallDate, hour: number, minute: number, zone: string): number {
  const wanted = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  let guess = wanted;
  for (let pass = 0; pass < 3; pass++) {
    const seen = wallClock(guess, zone);
    const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
    const next = guess + (wanted - seenAsUtc);
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

function addDays(date: WallDate, days: number): WallDate {
  const moved = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

function isoWeekday(date: WallDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() || 7;
}

function validTime(hour: number, minute: number): boolean {
  return hour <= 23 && minute <= 59;
}

function validDate(date: WallDate): boolean {
  const check = new Date(Date.UTC(date.year, date.month - 1, date.day));
  return check.getUTCFullYear() === date.year && check.getUTCMonth() === date.month - 1 && check.getUTCDate() === date.day;
}

export function parseWhen(input: string, now: Date = new Date(), zone: string = DEFAULT_ZONE): WhenResult {
  const raw = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!raw) return { error: 'unreadable' };
  if (!validZone(zone)) return { error: 'zone' };
  const at = read(raw, now.getTime(), zone);
  if (at === null) return { error: 'unreadable' };
  if (at <= now.getTime()) return { error: 'past' };
  if (at - now.getTime() > MAX_AHEAD_MS) return { error: 'unreadable' };
  return { at: new Date(at) };
}

function read(raw: string, now: number, zone: string): number | null {
  const relative = /^(?:(\d{1,3}) ?[dg])? ?(?:(\d{1,4}) ?h)? ?(?:(\d{1,5}) ?m(?:in)?)?$/.exec(raw);
  if (relative && (relative[1] || relative[2] || relative[3])) {
    const [days, hours, minutes] = [relative[1], relative[2], relative[3]].map((v) => Number(v ?? 0));
    return now + ((days * 24 + hours) * 60 + minutes) * 60_000;
  }

  if (/^\d{4}-\d{2}-\d{2}t.*(z|[+-]\d{2}:?\d{2})$/.test(raw)) {
    const parsed = Date.parse(raw.toUpperCase());
    return Number.isFinite(parsed) ? parsed : null;
  }

  const today = wallClock(now, zone);
  const isoLocal = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2})[:.](\d{2})$/.exec(raw);
  if (isoLocal) {
    const date = { year: Number(isoLocal[1]), month: Number(isoLocal[2]), day: Number(isoLocal[3]) };
    const [hour, minute] = [Number(isoLocal[4]), Number(isoLocal[5])];
    return validDate(date) && validTime(hour, minute) ? zonedInstant(date, hour, minute, zone) : null;
  }

  const dated = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))? (?:alle |at )?(\d{1,2})[:.](\d{2})$/.exec(raw);
  if (dated) {
    const [hour, minute] = [Number(dated[4]), Number(dated[5])];
    if (!validTime(hour, minute)) return null;
    const year = dated[3] ? (dated[3].length === 2 ? 2000 + Number(dated[3]) : Number(dated[3])) : today.year;
    const date = { year, month: Number(dated[2]), day: Number(dated[1]) };
    if (!validDate(date)) return null;
    const at = zonedInstant(date, hour, minute, zone);
    if (at > now || dated[3]) return at;
    const nextYear = { ...date, year: year + 1 };
    return validDate(nextYear) ? zonedInstant(nextYear, hour, minute, zone) : null;
  }

  const weekday = /^([a-zì]+)\.? (?:alle |at )?(\d{1,2})[:.](\d{2})$/.exec(raw);
  if (weekday) {
    const [hour, minute] = [Number(weekday[2]), Number(weekday[3])];
    if (!validTime(hour, minute)) return null;
    const offset = RELATIVE_DAYS[weekday[1]];
    if (offset !== undefined) return zonedInstant(addDays(today, offset), hour, minute, zone);
    const target = DAY_WORDS[weekday[1]];
    if (!target) return null;
    const ahead = (target - isoWeekday(today) + 7) % 7;
    const at = zonedInstant(addDays(today, ahead), hour, minute, zone);
    return at > now ? at : zonedInstant(addDays(today, ahead + 7), hour, minute, zone);
  }

  const time = /^(\d{1,2})[:.](\d{2})$/.exec(raw);
  if (time) {
    const [hour, minute] = [Number(time[1]), Number(time[2])];
    if (!validTime(hour, minute)) return null;
    const at = zonedInstant(today, hour, minute, zone);
    return at > now ? at : zonedInstant(addDays(today, 1), hour, minute, zone);
  }
  return null;
}
