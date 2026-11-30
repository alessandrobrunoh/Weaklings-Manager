/**
 * Event times typed in Discord, read in the server's time zone (`discord_event_timezone`).
 *
 * Accepted, in Italian or English:
 * - `21:00`, `21.00`, `2100`, `21h00`: the next time the clock shows it (today, else tomorrow);
 * - `oggi 21:00` / `today 21:00`, `domani 20:30` / `tomorrow 20:30`;
 * - a weekday and a time, `mer 21:00` / `wed 21:00` (today when still ahead, else next week);
 * - `2026-12-03 21:00` or `3/12 21:00` (server time), or ISO with an offset (`…T20:00:00Z`);
 * - flash masses only: `30m`, `1h`, `1h30m` from now, at most 12 hours ahead.
 *
 * Anything else is refused with a reason: a wrong time pings a whole role, so it never guesses.
 */

export type WhenError = 'empty' | 'unrecognized' | 'invalidTime' | 'tooFar' | 'past' | 'timezone';

export interface WhenOptions {
  /** IANA zone of the server. */
  timeZone: string;
  now?: Date;
  /** Accept `30m` / `1h30m` (flash masses). */
  relative?: boolean;
  /** Refuse anything further ahead (flash masses: 12 hours). */
  maxAheadMs?: number;
}

export type WhenResult = { at: Date } | { error: WhenError };

export const DEFAULT_TIMEZONE = 'Europe/Rome';
export const FLASH_MAX_AHEAD_MS = 12 * 60 * 60 * 1000;

const WEEKDAYS: Record<string, number> = {
  dom: 0, domenica: 0, sun: 0, sunday: 0,
  lun: 1, lunedi: 1, lunedì: 1, mon: 1, monday: 1,
  mar: 2, martedi: 2, martedì: 2, tue: 2, tues: 2, tuesday: 2,
  mer: 3, mercoledi: 3, mercoledì: 3, wed: 3, wednesday: 3,
  gio: 4, giovedi: 4, giovedì: 4, thu: 4, thur: 4, thurs: 4, thursday: 4,
  ven: 5, venerdi: 5, venerdì: 5, fri: 5, friday: 5,
  sab: 6, sabato: 6, sat: 6, saturday: 6,
};
const TODAY = new Set(['oggi', 'today', 'stasera', 'tonight']);
const TOMORROW = new Set(['domani', 'tomorrow']);

/** Whether `timeZone` is a zone the runtime knows. */
export function validTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

/** The wall clock of `date` in `timeZone`. */
export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(date);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '0';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    weekday,
  };
}

/** The instant the wall clock in `timeZone` shows `year-month-day hour:minute`. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  // Two passes converge across a DST change: the offset at the guess can differ from the first.
  for (let pass = 0; pass < 2; pass += 1) {
    const shown = zonedParts(new Date(guess), timeZone);
    const shownMs = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute);
    guess += wanted - shownMs;
  }
  return new Date(guess);
}

/** `2026-12-03 21:00` in `timeZone`: what the edit form shows, and what it reads back. */
export function formatWhen(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}`;
}

function clock(raw: string): { hour: number; minute: number } | 'invalid' | null {
  const match = /^(\d{1,2})(?:[:.h]?(\d{2}))?$/.exec(raw);
  if (!match) return null;
  // A bare number is a time only with minutes (`2100`), never `21`: that reads as a day.
  if (match[2] === undefined) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return 'invalid';
  return { hour, minute };
}

function addDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number } {
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function relative(raw: string, now: Date): WhenResult | null {
  const match = /^(?:(\d{1,2})h)?(?:(\d{1,3})m(?:in)?)?$/.exec(raw);
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  const minutes = Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
  if (minutes === 0) return { error: 'invalidTime' };
  const ms = minutes * 60 * 1000;
  if (ms > FLASH_MAX_AHEAD_MS) return { error: 'tooFar' };
  return { at: new Date(now.getTime() + ms) };
}

/** A date written as `2026-12-03` or `3/12[/2026]`, or `null`. */
function calendarDate(raw: string, today: ZonedParts): { year: number; month: number; day: number } | 'invalid' | null {
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (match) return checkDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?$/.exec(raw);
  if (!match) return null;
  const year = match[3] ? Number(match[3].length === 2 ? `20${match[3]}` : match[3]) : today.year;
  const date = checkDate(year, Number(match[2]), Number(match[1]));
  if (date === 'invalid' || match[3]) return date;
  // Without a year, a day already gone this year means next year (`5/1` typed in December).
  const past = Date.UTC(date.year, date.month - 1, date.day) < Date.UTC(today.year, today.month - 1, today.day);
  return past ? { ...date, year: date.year + 1 } : date;
}

function checkDate(year: number, month: number, day: number): { year: number; month: number; day: number } | 'invalid' {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? { year, month, day }
    : 'invalid';
}

/**
 * Reads a typed event time. `{ error }` says why it was refused.
 *
 * @example
 * parseWhen('domani 20:30', { timeZone: 'Europe/Rome' }) // { at: Date }
 * parseWhen('45m', { timeZone: 'Europe/Rome', relative: true }) // 45 minutes from now
 */
export function parseWhen(input: string, options: WhenOptions): WhenResult {
  const now = options.now ?? new Date();
  const raw = input.trim().toLowerCase().replace(/\s+/g, ' ').replace(/,/g, '');
  if (!raw) return { error: 'empty' };

  if (options.relative) {
    const rel = relative(raw.replace(/ /g, ''), now);
    if (rel) return rel;
  }

  // ISO with an offset is an absolute instant: no time zone needed.
  if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:?\d{2})$/.test(raw)) {
    const ms = Date.parse(raw.toUpperCase());
    if (!Number.isFinite(ms)) return { error: 'invalidTime' };
    return checkWindow(new Date(ms), now, options);
  }

  if (!validTimeZone(options.timeZone)) return { error: 'timezone' };
  const today = zonedParts(now, options.timeZone);
  const words = raw.replace(/(?<=\d)t(?=\d{1,2}[:.]?\d{2}$)/, ' ').split(' ');
  const timePart = words.length === 1 ? words[0] : words[words.length - 1];
  const prefix = words.length === 1 ? null : words.slice(0, -1).join(' ');
  const time = clock(timePart);
  if (time === 'invalid') return { error: 'invalidTime' };
  if (!time) return { error: 'unrecognized' };

  const at = (day: { year: number; month: number; day: number }): Date =>
    zonedTimeToUtc(day.year, day.month, day.day, time.hour, time.minute, options.timeZone);

  if (prefix === null || TODAY.has(prefix)) {
    const candidate = at(today);
    if (candidate.getTime() > now.getTime()) return checkWindow(candidate, now, options);
    // `oggi 10:00` at noon is a mistake, `10:00` alone means tomorrow.
    if (prefix !== null) return { error: 'past' };
    return checkWindow(at(addDays(today.year, today.month, today.day, 1)), now, options);
  }
  if (TOMORROW.has(prefix)) {
    return checkWindow(at(addDays(today.year, today.month, today.day, 1)), now, options);
  }
  const weekday = WEEKDAYS[prefix.replace(/\.$/, '')];
  if (weekday !== undefined) {
    let ahead = (weekday - today.weekday + 7) % 7;
    let candidate = at(addDays(today.year, today.month, today.day, ahead));
    if (candidate.getTime() <= now.getTime()) {
      ahead += 7;
      candidate = at(addDays(today.year, today.month, today.day, ahead));
    }
    return checkWindow(candidate, now, options);
  }
  const date = calendarDate(prefix, today);
  if (date === 'invalid') return { error: 'invalidTime' };
  if (date) return checkWindow(at(date), now, options);
  return { error: 'unrecognized' };
}

function checkWindow(at: Date, now: Date, options: WhenOptions): WhenResult {
  if (at.getTime() <= now.getTime()) return { error: 'past' };
  if (options.maxAheadMs !== undefined && at.getTime() - now.getTime() > options.maxAheadMs) return { error: 'tooFar' };
  return { at };
}

/** `Wednesday 3 December` / `Mercoledì 3 dicembre`, in `timeZone`. */
export function dayHeading(date: Date, timeZone: string, locale: 'en' | 'it'): string {
  const text = new Intl.DateTimeFormat(locale === 'it' ? 'it-IT' : 'en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The day key of `date` in `timeZone`, to group calendar entries. */
export function dayKey(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** `mer 3 dic, 21:00` / `Wed 3 Dec, 21:00`, in `timeZone` (forum post titles). */
export function shortDateTime(date: Date, timeZone: string, locale: 'en' | 'it'): string {
  return new Intl.DateTimeFormat(locale === 'it' ? 'it-IT' : 'en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(/\./g, '');
}

/** `1 h 42 min`, `35 min`. */
export function duration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** Whether the 1-hour reminder of an event is due: its mass is in the next hour. */
export function reminderDue(massAt: Date, now: Date, windowMs = 60 * 60 * 1000): boolean {
  const diff = massAt.getTime() - now.getTime();
  return diff > 0 && diff <= windowMs;
}

/** Re-applies a mass-to-start gap to a new start (the edit form moves both together). */
export function keepMassGap(oldStart: Date, oldMass: Date | null, newStart: Date): Date | null {
  if (!oldMass) return null;
  return new Date(newStart.getTime() - (oldStart.getTime() - oldMass.getTime()));
}
