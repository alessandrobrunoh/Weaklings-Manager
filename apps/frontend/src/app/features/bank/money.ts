/**
 * Formatting helpers shared by the Wallet, the Guild Bank and the Regears pages.
 *
 * Amounts are silver; the API sends them as numbers or numeric strings.
 */

/** Parses an API amount; anything that is not a finite number counts as 0. */
export function toSilver(value: number | string | null | undefined): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

/** Full amount with grouping and no decimals, e.g. `2,193,624`. */
export function formatSilver(value: number | string | null | undefined, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(toSilver(value));
}

/** Signed full amount, e.g. `+412,300` or `−1,000,000` (with a true minus sign). */
export function formatSignedSilver(value: number | string | null | undefined, locale: string): string {
  const amount = toSilver(value);
  const text = formatSilver(Math.abs(amount), locale);
  if (amount > 0) {
    return `+${text}`;
  }
  return amount < 0 ? `−${text}` : text;
}

/** Short amount for headline figures, e.g. `85.2M`. */
export function formatCompactSilver(value: number | string | null | undefined, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(
    toSilver(value),
  );
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Day of a timestamp relative to now: "today", "yesterday", otherwise a short date
 * ("Dec 5", with the year when it is not the current one). Lower case where the locale
 * writes it so; use {@link capitalize} for a standalone label.
 */
export function relativeDay(iso: string | null | undefined, locale: string, now = new Date()): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days === 0 || days === 1) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day');
  }
  return date.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Hour and minute of a timestamp in the locale's clock, e.g. `21:14`. */
export function timeOfDay(iso: string | null | undefined, locale: string): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** Upper-cases the first letter, for relative day labels shown on their own. */
export function capitalize(text: string): string {
  return text ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text;
}

/** True when `iso` falls within the last `days` days before `now`. */
export function withinDays(iso: string | null | undefined, days: number, now = new Date()): boolean {
  if (!iso) {
    return false;
  }
  const time = new Date(iso).getTime();
  return Number.isFinite(time) && now.getTime() - time <= days * 86_400_000 && time <= now.getTime();
}
