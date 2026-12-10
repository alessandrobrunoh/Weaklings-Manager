import type { IntelOutcome } from '../../core/models/api.models';

/**
 * Pure helpers that slice fights into groups and count our record in each. The server sends
 * one row per fight; the grouping lives here so every chart on a tab buckets the same way.
 */

/** Our record over a group of fights. `winRate` is null when nothing was decided. */
export interface GroupStats {
  readonly fights: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly decided: number;
  readonly winRate: number | null;
}

/** A labelled group of fights. */
export interface BucketStats extends GroupStats {
  readonly bucket: string;
}

export function recordOf(outcomes: readonly IntelOutcome[]): GroupStats {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const outcome of outcomes) {
    if (outcome === 'victory') wins++;
    else if (outcome === 'defeat') losses++;
    else if (outcome === 'draw') draws++;
  }
  const decided = wins + losses + draws;
  return { fights: outcomes.length, wins, losses, draws, decided, winRate: decided > 0 ? (wins / decided) * 100 : null };
}

/**
 * Groups `items` by `bucketOf` (null leaves an item out) and returns the buckets in `order`,
 * empty ones included so the axis never jumps between periods.
 */
export function bucketRecords<T>(
  items: readonly T[],
  order: readonly string[],
  bucketOf: (item: T) => string | null,
  outcomeOf: (item: T) => IntelOutcome,
): BucketStats[] {
  const groups = new Map<string, IntelOutcome[]>(order.map((bucket) => [bucket, []]));
  for (const item of items) {
    const bucket = bucketOf(item);
    if (bucket !== null) groups.get(bucket)?.push(outcomeOf(item));
  }
  return order.map((bucket) => ({ bucket, ...recordOf(groups.get(bucket) ?? []) }));
}

/** Our players in a fight. */
export const SIZE_BUCKETS = ['1-10', '11-20', '21-30', '31-50', '51+'] as const;

export function sizeBucket(players: number | null): string | null {
  if (players === null || players <= 0) return null;
  if (players <= 10) return '1-10';
  if (players <= 20) return '11-20';
  if (players <= 30) return '21-30';
  if (players <= 50) return '31-50';
  return '51+';
}

/** Our players against theirs: keys for `intel.fx.adv.*`. */
export const ADVANTAGE_BUCKETS = ['much_fewer', 'fewer', 'even', 'more', 'much_more'] as const;

export function advantageBucket(ours: number | null, theirs: number | null): string | null {
  if (!ours || !theirs) return null;
  const ratio = ours / theirs;
  if (ratio < 0.67) return 'much_fewer';
  if (ratio < 0.9) return 'fewer';
  if (ratio <= 1.1) return 'even';
  if (ratio <= 1.5) return 'more';
  return 'much_more';
}

/** Our average item power minus theirs. */
export const IP_GAP_BUCKETS = ['<-50', '-50..-20', '-20..20', '20..50', '>50'] as const;

export function ipGapBucket(ours: number | null, theirs: number | null): string | null {
  if (!ours || !theirs) return null;
  const gap = ours - theirs;
  if (gap < -50) return '<-50';
  if (gap < -20) return '-50..-20';
  if (gap <= 20) return '-20..20';
  if (gap <= 50) return '20..50';
  return '>50';
}

/** Fame we took minus fame we gave. */
export const FAME_BUCKETS = ['<-5M', '-5M..-1M', '-1M..0', '0..1M', '1M..5M', '>5M'] as const;

export function fameBucket(killFame: number | null, deathFame: number | null): string | null {
  if (killFame === null || deathFame === null) return null;
  const balance = killFame - deathFame;
  if (balance < -5_000_000) return '<-5M';
  if (balance < -1_000_000) return '-5M..-1M';
  if (balance < 0) return '-1M..0';
  if (balance <= 1_000_000) return '0..1M';
  if (balance <= 5_000_000) return '1M..5M';
  return '>5M';
}

/** Battle boards a fight spans. */
export const SEGMENT_BUCKETS = ['1', '2', '3', '4+'] as const;

export function segmentBucket(segments: number): string | null {
  if (segments <= 0) return null;
  return segments >= 4 ? '4+' : String(segments);
}

/** Players of one role lost in a fight. */
export const LOSS_BUCKETS = ['0', '1', '2', '3+'] as const;

export function lossBucket(lost: number): string {
  return lost >= 3 ? '3+' : String(Math.max(0, lost));
}

/** Fight or session length in minutes. */
export const DURATION_BUCKETS = ['<5', '5-10', '10-20', '20-40', '40-90', '90+'] as const;

export function durationBucket(minutes: number | null): string | null {
  if (minutes === null || minutes < 0) return null;
  if (minutes < 5) return '<5';
  if (minutes < 10) return '5-10';
  if (minutes < 20) return '10-20';
  if (minutes < 40) return '20-40';
  if (minutes < 90) return '40-90';
  return '90+';
}

/** Monday 00:00 UTC of the week containing `iso`, as `YYYY-MM-DD`. */
export function weekKey(iso: string): string {
  const date = new Date(iso);
  const day = (date.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day));
  return monday.toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` of `iso` in UTC. */
export function dayKey(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

/** Our record per week, oldest first, over the weeks that saw a fight. */
export function weeklyRecords<T>(
  items: readonly T[],
  startedAt: (item: T) => string,
  outcomeOf: (item: T) => IntelOutcome,
): BucketStats[] {
  const weeks = [...new Set(items.map((item) => weekKey(startedAt(item))))].sort();
  return bucketRecords(items, weeks, (item) => weekKey(startedAt(item)), outcomeOf);
}

/** Mean of the non-null values; null when there are none. */
export function mean(values: readonly (number | null | undefined)[]): number | null {
  const present = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return present.length > 0 ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
}

/** Sum of a numeric field. */
export function sumOf<T>(items: readonly T[], pick: (item: T) => number | null | undefined): number {
  return items.reduce((sum, item) => sum + (pick(item) ?? 0), 0);
}

/**
 * A data-table comparator from an accessor: numbers numerically, strings by locale, missing
 * values first so a descending sort puts them last.
 */
export function compareBy<T>(pick: (item: T) => number | string | null | undefined): (a: T, b: T) => number {
  return (a, b) => {
    const x = pick(a);
    const y = pick(b);
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : -1;
    if (y === null || y === undefined) return 1;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x).localeCompare(String(y));
  };
}

/** The `limit` items with the highest `score`, ties broken by input order. */
export function topBy<T>(items: readonly T[], score: (item: T) => number, limit: number): T[] {
  return items
    .map((item, index) => ({ item, index, value: score(item) }))
    .filter((entry) => entry.value > 0)
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.item);
}
