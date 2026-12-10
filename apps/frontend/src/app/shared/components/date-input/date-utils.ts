/**
 * Pure helpers shared by the date, time and date-time pickers.
 *
 * Calendar dates are plain `YYYY-MM-DD` strings and are computed in UTC so a daylight saving
 * change can never shift a day. Times are `HH:mm` (24 hour). Both formats compare correctly as
 * strings, which is what the min/max checks rely on.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIME = /^(\d{2}):(\d{2})$/;

export interface DateParts {
  readonly year: number;
  /** 1-based month. */
  readonly month: number;
  readonly day: number;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/** `YYYY-MM-DD` for the given parts (month is 1-based). */
export function toIsoDate(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Parses a strict, existing `YYYY-MM-DD` date, or `null`. */
export function parseIsoDate(value: string | null | undefined): DateParts | null {
  const match = ISO_DATE.exec(value ?? '');
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** `true` for a well-formed, existing `YYYY-MM-DD` date. */
export function isIsoDate(value: string | null | undefined): value is string {
  return parseIsoDate(value) !== null;
}

/** Number of days in a 1-based month. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** UTC midnight of an ISO date, for `Intl` formatting with `timeZone: 'UTC'`. */
export function isoDateToUtc(value: string): Date {
  const parts = parseIsoDate(value);
  if (!parts) return new Date(Number.NaN);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

/** Adds (or subtracts) whole days to an ISO date. */
export function addDays(value: string, days: number): string {
  const date = isoDateToUtc(value);
  date.setUTCDate(date.getUTCDate() + days);
  return toIsoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** Adds months, clamping the day to the end of the target month (Jan 31 + 1 = Feb 28/29). */
export function addMonths(value: string, months: number): string {
  const parts = parseIsoDate(value);
  if (!parts) return value;
  const index = parts.year * 12 + (parts.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return toIsoDate(year, month, Math.min(parts.day, daysInMonth(year, month)));
}

/** 0 (Sunday) … 6 (Saturday) for an ISO date. */
export function weekdayOf(value: string): number {
  return isoDateToUtc(value).getUTCDay();
}

/** Today's local calendar date as `YYYY-MM-DD`. */
export function todayIso(now: Date = new Date()): string {
  return toIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** The current local time as `HH:mm`. */
export function nowTime(now: Date = new Date()): string {
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** `true` when `value` lies inside the optional inclusive `[min, max]` range (string compare). */
export function inRange(value: string, min: string, max: string): boolean {
  return (!min || value >= min) && (!max || value <= max);
}

/** Clamps `value` into the optional inclusive `[min, max]` range (string compare). */
export function clamp(value: string, min: string, max: string): string {
  if (min && value < min) return min;
  if (max && value > max) return max;
  return value;
}

/** Parses a strict `HH:mm` time, or `null`. */
export function parseTime(value: string | null | undefined): { hour: number; minute: number } | null {
  const match = ISO_TIME.exec(value ?? '');
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** `HH:mm` from hours and minutes. */
export function toTime(hour: number, minute: number): string {
  return `${pad(hour)}:${pad(minute)}`;
}

/**
 * Normalises what a person typed into `HH:mm`: accepts `9:5`, `09:05`, `905`, `0905`, `9.05` and
 * `9` (whole hour). Returns `null` when the text is not a valid time.
 */
export function normalizeTypedTime(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let hour: number;
  let minute: number;
  const separated = /^(\d{1,2})\s*[:.h]\s*(\d{1,2})$/i.exec(trimmed);
  if (separated) {
    hour = Number(separated[1]);
    minute = Number(separated[2]);
  } else if (/^\d{1,2}$/.test(trimmed)) {
    hour = Number(trimmed);
    minute = 0;
  } else if (/^\d{3,4}$/.test(trimmed)) {
    hour = Number(trimmed.slice(0, trimmed.length - 2));
    minute = Number(trimmed.slice(-2));
  } else {
    return null;
  }
  if (hour > 23 || minute > 59) return null;
  return toTime(hour, minute);
}

/** Splits `YYYY-MM-DDTHH:mm` into its parts; either part is `''` when missing or malformed. */
export function splitDateTime(value: string | null | undefined): { date: string; time: string } {
  const [datePart = '', timePart = ''] = (value ?? '').split('T');
  const date = isIsoDate(datePart) ? datePart : '';
  const time = parseTime(timePart.slice(0, 5)) ? timePart.slice(0, 5) : '';
  return { date, time };
}

/** The first day of the week for a locale: Sunday (0) for `en-US`, Monday (1) otherwise. */
export function firstDayOfWeek(locale: string): 0 | 1 {
  return locale === 'en-US' ? 0 : 1;
}

/**
 * Whether a popover anchored below its trigger should align to the trigger's end edge because
 * starting at its left edge would overflow the viewport. Like `app-select`, the panel always opens
 * below (inside a dialog body the body scrolls to reveal it). Only called from event handlers, so
 * it never runs during server rendering.
 */
export function alignPopoverToEnd(trigger: HTMLElement, panelWidthPx: number): boolean {
  if (typeof window === 'undefined') return false;
  const rect = trigger.getBoundingClientRect();
  return rect.left + panelWidthPx > window.innerWidth && rect.right - panelWidthPx >= 0;
}
