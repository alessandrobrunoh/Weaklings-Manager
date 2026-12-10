/**
 * Pure XP forecast for the admin progression page.
 *
 * The backend returns how many actions each member did per XP source, not XP, so every figure
 * here is priced with the admin's unsaved draft (curve, rates, ranks). Changing a rate or the
 * curve re-forecasts at once without a round trip.
 *
 * Known limit: message counts already went through the current cooldown and minimum length, so
 * changing those two settings is not simulated.
 */

/** XP sources the admin prices with a rate. `achievement` XP is fixed per unlock and kept apart. */
export const XP_SOURCES = [
  'message',
  'event_create',
  'fight_attendance',
  'event_complete',
  'vod',
] as const;

export type XpSourceKey = (typeof XP_SOURCES)[number];

/** XP each priced source pays under the draft. */
export type ForecastRates = Readonly<Record<XpSourceKey, number>>;

/** Draft level curve: `threshold(n) = round(base * (n - 1) ^ exponent)`. */
export interface ForecastCurve {
  readonly base: number;
  readonly exponent: number;
  readonly maxLevel: number;
}

/** One member's activity over the measured window (shape of `ForecastMemberActivity`). */
export interface ForecastMember {
  readonly current_xp: number;
  /** Source key to number of awards in the window. */
  readonly actions: Readonly<Record<string, number>>;
  /** XP from achievement unlocks in the window; not affected by rates or multipliers. */
  readonly achievement_xp: number;
  /** Applied ÷ base XP over the window (buffs and event multipliers). */
  readonly effective_multiplier: number;
}

/** A guild rank anchored to a level. */
export interface ForecastRank {
  readonly name: string;
  readonly min_level: number;
}

export interface Percentiles {
  readonly p25: number;
  readonly p50: number;
  readonly p75: number;
  readonly p90: number;
}

/** `ok`: p50 reaches the rank by 67% of the season; `late`: before the end; `unreachable`: never. */
export type RankForecastStatus = 'ok' | 'late' | 'unreachable';

export interface RankForecastRow {
  readonly name: string;
  readonly minLevel: number;
  /** XP of `minLevel` under the draft curve. */
  readonly xp: number;
  /** Days for a member starting at 0 XP to reach the rank at each pace; `null` means never. */
  readonly days: { readonly p50: number | null; readonly p75: number | null; readonly p90: number | null };
  readonly status: RankForecastStatus;
}

export interface RankCount {
  readonly name: string;
  readonly count: number;
}

export interface ForecastInput {
  readonly members: readonly ForecastMember[];
  /** Days the activity window actually covered. */
  readonly windowDays: number;
  /** Total season length in days. */
  readonly seasonDays: number;
  /** Days already elapsed in the season. */
  readonly elapsedDays: number;
  readonly rates: ForecastRates;
  readonly curve: ForecastCurve;
  readonly ranks: readonly ForecastRank[];
}

export interface ForecastResult {
  /** Members with any XP in the window; the pace percentiles are taken over them. */
  readonly activeMembers: number;
  readonly pace: Percentiles;
  readonly ranks: readonly RankForecastRow[];
  /** Members per rank at the end of the season. */
  readonly distribution: readonly RankCount[];
  /** Base that brings the p50 member to the top rank at 90% of the season. */
  readonly suggestedBase: number | null;
  /** Name of the rank the suggestion targets. */
  readonly suggestionRank: string | null;
  /** Fewer than 7 days of data or fewer than 5 active members: the forecast is noisy. */
  readonly lowData: boolean;
  /** The measured season is over, so the projection runs a whole season from 0 XP. */
  readonly seasonEnded: boolean;
}

/** Share of the season after which reaching a rank counts as late. */
export const LATE_SEASON_SHARE = 0.67;
/** Share of the season by which the suggested base brings the p50 member to the top rank. */
export const SUGGESTION_SEASON_SHARE = 0.9;
/** Below this many days of data the forecast is flagged as noisy. */
export const MIN_FORECAST_DAYS = 7;
/** Below this many active members the forecast is flagged as noisy. */
export const MIN_FORECAST_MEMBERS = 5;

/** Cumulative XP needed to be at `level`; same formula and rounding as the backend `curve.rs`. */
export function threshold(level: number, base: number, exponent: number): number {
  if (level <= 1) {
    return 0;
  }
  return Math.round(base * Math.pow(level - 1, exponent));
}

/** Highest level whose threshold is `<= xp`, capped at `maxLevel` (minimum 1). */
export function levelForXp(xp: number, curve: ForecastCurve): number {
  const cap = Math.max(1, Math.floor(curve.maxLevel));
  let level = 1;
  for (let candidate = 2; candidate <= cap; candidate++) {
    if (threshold(candidate, curve.base, curve.exponent) <= xp) {
      level = candidate;
    } else {
      break;
    }
  }
  return level;
}

/**
 * XP per day a member earns under the draft rates: action counts × draft rate × the member's
 * effective multiplier, plus achievement XP as its own, unmultiplied source.
 */
export function xpPerDay(member: ForecastMember, rates: ForecastRates, windowDays: number): number {
  const priced = rates as Readonly<Record<string, number>>;
  let raw = 0;
  for (const [source, count] of Object.entries(member.actions)) {
    const rate = Object.hasOwn(priced, source) ? priced[source] : 0;
    if (Number.isFinite(rate) && Number.isFinite(count)) {
      raw += count * rate;
    }
  }
  const multiplier = Number.isFinite(member.effective_multiplier) && member.effective_multiplier >= 0
    ? member.effective_multiplier
    : 1;
  const achievement = Number.isFinite(member.achievement_xp) ? member.achievement_xp : 0;
  const days = Number.isFinite(windowDays) ? Math.max(1, windowDays) : 1;
  return Math.max(0, (raw * multiplier + achievement) / days);
}

/** Whole days to go from `fromXp` to `targetXp` at `perDay`; `0` when already there, `null` never. */
export function daysToReach(targetXp: number, fromXp: number, perDay: number): number | null {
  if (targetXp <= fromXp) {
    return 0;
  }
  return perDay > 0 && Number.isFinite(perDay) ? Math.ceil((targetXp - fromXp) / perDay) : null;
}

/** Linear-interpolated percentile (`p` in 0..1) of an ascending list; `0` when empty. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const position = Math.min(1, Math.max(0, p)) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/** p25, p50, p75 and p90 of `values` (any order; non-finite values are ignored). */
export function percentiles(values: readonly number[]): Percentiles {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  return {
    p25: percentile(sorted, 0.25),
    p50: percentile(sorted, 0.5),
    p75: percentile(sorted, 0.75),
    p90: percentile(sorted, 0.9),
  };
}

/**
 * The curve base that brings a member earning `perDay` to `level` in `days`. The threshold is
 * linear in the base, so this is exact up to rounding. `null` when there is nothing to solve.
 */
export function suggestBase(level: number, exponent: number, perDay: number, days: number): number | null {
  if (level <= 1 || !(perDay > 0) || !(days > 0) || !Number.isFinite(perDay * days)) {
    return null;
  }
  return Math.max(1, Math.round((perDay * days) / Math.pow(level - 1, exponent)));
}

/** Whether a rank reached in `days` fits the season. */
export function rankStatus(days: number | null, seasonDays: number): RankForecastStatus {
  if (days === null || days > seasonDays) {
    return 'unreachable';
  }
  return days > seasonDays * LATE_SEASON_SHARE ? 'late' : 'ok';
}

/** Index of the highest rank whose level is `<= level`, or `-1` below the first rank. */
export function rankIndexForLevel(ranks: readonly ForecastRank[], level: number): number {
  let index = -1;
  ranks.forEach((rank, i) => {
    if (rank.min_level <= level && (index === -1 || rank.min_level >= ranks[index].min_level)) {
      index = i;
    }
  });
  return index;
}

/** Days for a fresh member to reach each rank at p50, p75 and p90, with the season status. */
export function forecastRanks(
  ranks: readonly ForecastRank[],
  curve: ForecastCurve,
  pace: Percentiles,
  seasonDays: number,
): RankForecastRow[] {
  return ranks.map((rank) => {
    const xp = threshold(rank.min_level, curve.base, curve.exponent);
    const days = {
      p50: daysToReach(xp, 0, pace.p50),
      p75: daysToReach(xp, 0, pace.p75),
      p90: daysToReach(xp, 0, pace.p90),
    };
    return { name: rank.name, minLevel: rank.min_level, xp, days, status: rankStatus(days.p50, seasonDays) };
  });
}

/**
 * Members per rank at the end of the season: each member's XP plus their draft pace over the
 * remaining days, mapped through the draft curve. `fromZero` starts everyone at 0 XP and runs
 * `remainingDays` from there (used when the measured season is already over).
 */
export function projectRankDistribution(
  members: readonly ForecastMember[],
  options: {
    readonly rates: ForecastRates;
    readonly windowDays: number;
    readonly curve: ForecastCurve;
    readonly ranks: readonly ForecastRank[];
    readonly remainingDays: number;
    readonly fromZero?: boolean;
  },
): RankCount[] {
  const counts = options.ranks.map(() => 0);
  const remaining = Math.max(0, options.remainingDays);
  for (const member of members) {
    const start = options.fromZero ? 0 : Math.max(0, member.current_xp);
    const xp = start + xpPerDay(member, options.rates, options.windowDays) * remaining;
    const index = rankIndexForLevel(options.ranks, levelForXp(Math.floor(xp), options.curve));
    if (index >= 0) {
      counts[index]++;
    }
  }
  return options.ranks.map((rank, i) => ({ name: rank.name, count: counts[i] }));
}

/** The whole forecast panel, recomputed from the draft. */
export function buildForecast(input: ForecastInput): ForecastResult {
  const paces = input.members.map((member) => xpPerDay(member, input.rates, input.windowDays));
  const activePaces = paces.filter((pace) => pace > 0);
  const pace = percentiles(activePaces);
  const seasonDays = Math.max(0, input.seasonDays);
  const seasonEnded = input.elapsedDays >= seasonDays;
  const top = input.ranks.reduce<ForecastRank | null>(
    (best, rank) => (best === null || rank.min_level > best.min_level ? rank : best),
    null,
  );
  const suggestedBase = top
    ? suggestBase(top.min_level, input.curve.exponent, pace.p50, seasonDays * SUGGESTION_SEASON_SHARE)
    : null;
  return {
    activeMembers: activePaces.length,
    pace,
    ranks: forecastRanks(input.ranks, input.curve, pace, seasonDays),
    distribution: projectRankDistribution(input.members, {
      rates: input.rates,
      windowDays: input.windowDays,
      curve: input.curve,
      ranks: input.ranks,
      remainingDays: seasonEnded ? seasonDays : seasonDays - input.elapsedDays,
      fromZero: seasonEnded,
    }),
    suggestedBase,
    suggestionRank: suggestedBase === null ? null : (top?.name ?? null),
    lowData: input.windowDays < MIN_FORECAST_DAYS || activePaces.length < MIN_FORECAST_MEMBERS,
    seasonEnded,
  };
}
