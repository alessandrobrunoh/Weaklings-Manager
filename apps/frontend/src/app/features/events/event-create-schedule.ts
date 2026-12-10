/**
 * Date and time helpers of the Post an event page. Every value is in the browser's local
 * timezone until it is sent, as UTC, to the API.
 */

/** Formats a date as `YYYY-MM-DD` in the user's local timezone. */
export function formatDateInput(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local date `days` from now, as `YYYY-MM-DD`. */
export function dateInDays(days: number, now = new Date()): string {
  return formatDateInput(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
}

/** Earliest date an event can be posted for: the day one hour from now. */
export function defaultEventDate(): string {
  return formatDateInput(new Date(Date.now() + 60 * 60 * 1000));
}

export const DEFAULT_MASS_TIME = '19:30';
export const DEFAULT_START_TIME = '20:00';

/** Local date and time combined into an instant; null when either is missing or invalid. */
export function combineLocalDateTime(date: string, time: string): Date | null {
  if (!date || !time) return null;
  const value = new Date(`${date}T${time}`);
  return Number.isNaN(value.getTime()) ? null : value;
}

/** IANA name of the browser timezone, e.g. `Europe/Rome`. */
export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Offset of the browser timezone on the given day, e.g. `UTC+2` or `UTC-3:30`. */
export function utcOffsetLabel(date: Date): string {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes >= 0 ? '+' : '-';
  const absolute = Math.abs(minutes);
  const hours = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

/** `HH:mm` of an instant in UTC. */
export function formatUtcTime(date: Date): string {
  return date.toISOString().slice(11, 16);
}
