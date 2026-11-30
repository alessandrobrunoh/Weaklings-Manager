import { escapeMarkdown } from 'discord.js';
import type { Locale } from '../copy/index.js';

/** Discord timestamp styles: short/long time, short/long date, short/long date-time, relative. */
export type TimestampStyle = 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R';

/**
 * A Discord timestamp, `<t:1733254200:R>`, shown in each reader's own time zone and language.
 * Returns an empty string for a date that cannot be parsed.
 */
export function ts(date: Date | string | number, style: TimestampStyle = 'f'): string {
  const ms = date instanceof Date ? date.getTime() : typeof date === 'number' ? date : Date.parse(date);
  if (!Number.isFinite(ms)) return '';
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

/** Silver with the locale's grouping: `12.450.000` in Italian, `12,450,000` in English. */
export function silver(amount: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'it' ? 'it-IT' : 'en-US', {
    maximumFractionDigits: 0,
  }).format(Math.round(amount));
}

/** A number with the locale's separators, up to `digits` decimals (`1,2` / `1.2`). */
export function num(value: number, locale: Locale, digits = 2): string {
  return new Intl.NumberFormat(locale === 'it' ? 'it-IT' : 'en-US', {
    maximumFractionDigits: digits,
  }).format(value);
}

/**
 * A text progress bar, `██████████░░`. `value` is clamped to `0..max`; a `max` of 0 or less
 * draws an empty bar.
 */
export function bar(value: number, max: number, width = 12): string {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const filled = Math.round(ratio * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

/** User-written text made safe for markdown, on one line, cut to `max` characters. */
export function plain(text: string, max = 300): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  const cut = oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
  return escapeMarkdown(cut);
}

/** Cuts `text` to `max` characters with an ellipsis. Does not escape. */
export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export const mention = {
  user: (id: string): string => `<@${id}>`,
  role: (id: string): string => `<@&${id}>`,
  channel: (id: string): string => `<#${id}>`,
};
