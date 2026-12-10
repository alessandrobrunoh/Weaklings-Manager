import type {
  GuildRankView,
  LevelThresholdView,
  PassRewardView,
} from '../../core/models/api.models';

/**
 * Pure helpers behind the Guild Pass on `/season`: the personal ETA, level
 * progress, the milestones on the track and the window of them shown by default.
 * Kept free of Angular so the rules are unit-tested directly.
 */

/** A reward's state for the caller, as `GET /api/progression/pass` reports it. */
export type PassRewardState = 'locked' | 'unlocked' | 'delivered' | 'skipped';

const REWARD_STATES: readonly PassRewardState[] = ['locked', 'unlocked', 'delivered', 'skipped'];

/** Normalises the backend state; anything unknown or missing reads as locked. */
export function rewardState(raw: string | null | undefined): PassRewardState {
  return REWARD_STATES.find((state) => state === raw) ?? 'locked';
}

/**
 * Whole days needed to earn `xpMissing` at `pacePerDay`, rounded up.
 * `0` when nothing is missing; `null` when there is no usable pace (no data,
 * zero or negative), so the caller says "no recent activity" instead of guessing.
 */
export function etaDays(xpMissing: number, pacePerDay: number | null | undefined): number | null {
  if (xpMissing <= 0) {
    return 0;
  }
  if (pacePerDay == null || !Number.isFinite(pacePerDay) || pacePerDay <= 0) {
    return null;
  }
  return Math.ceil(xpMissing / pacePerDay);
}

/**
 * Percent (0..100, floored) of the way from the current level's threshold to the
 * next one. At the level cap (`nextLevelAt` not above the floor) it is 100.
 */
export function levelProgressPercent(xp: number, levelFloorXp: number, nextLevelAt: number): number {
  const span = nextLevelAt - levelFloorXp;
  if (span <= 0) {
    return 100;
  }
  const percent = Math.floor(((xp - levelFloorXp) / span) * 100);
  return Math.min(100, Math.max(0, percent));
}

/**
 * Position (0..100) of a point on the level track, where level 1 is the left
 * edge and `maxLevel` the right. `fraction` (0..1) moves it towards the next level.
 */
export function trackPosition(level: number, maxLevel: number, fraction = 0): number {
  if (maxLevel <= 1) {
    return 100;
  }
  const raw = ((level - 1 + Math.min(1, Math.max(0, fraction))) / (maxLevel - 1)) * 100;
  return Math.min(100, Math.max(0, raw));
}

/** The level that grants a rank; ranks saved before level anchoring read as level 1. */
export function rankLevel(rank: GuildRankView): number {
  return rank.min_level && rank.min_level > 0 ? rank.min_level : 1;
}

/** One level worth showing on the track. */
export interface PassMilestone {
  readonly level: number;
  /** Cumulative season XP of this level, when the curve lists it. */
  readonly xp: number | null;
  readonly ranks: readonly GuildRankView[];
  readonly rewards: readonly PassRewardView[];
  /** The member's level is at or past this one. */
  readonly reached: boolean;
  /** This is the member's current level. */
  readonly current: boolean;
}

/**
 * Levels that carry a rank or a reward, plus the member's own level so the
 * "you are here" marker always has a place. Ascending, one entry per level,
 * clamped to `1..maxLevel`.
 */
export function buildMilestones(
  ranks: readonly GuildRankView[],
  rewards: readonly PassRewardView[],
  levels: readonly LevelThresholdView[],
  currentLevel: number,
  maxLevel: number,
): PassMilestone[] {
  const clamp = (level: number) => Math.min(Math.max(1, maxLevel), Math.max(1, level));
  const xpByLevel = new Map(levels.map((row) => [row.level, row.xp]));
  const ranksByLevel = new Map<number, GuildRankView[]>();
  const rewardsByLevel = new Map<number, PassRewardView[]>();
  for (const rank of ranks) {
    const level = clamp(rankLevel(rank));
    ranksByLevel.set(level, [...(ranksByLevel.get(level) ?? []), rank]);
  }
  for (const reward of rewards) {
    const level = clamp(reward.level);
    rewardsByLevel.set(level, [...(rewardsByLevel.get(level) ?? []), reward]);
  }
  const here = clamp(currentLevel);
  const all = new Set<number>([...ranksByLevel.keys(), ...rewardsByLevel.keys(), here]);
  return [...all]
    .sort((a, b) => a - b)
    .map((level) => ({
      level,
      xp: xpByLevel.get(level) ?? (level === 1 ? 0 : null),
      ranks: ranksByLevel.get(level) ?? [],
      rewards: rewardsByLevel.get(level) ?? [],
      reached: level <= here,
      current: level === here,
    }));
}

/**
 * Index window `[start, end)` of at most `before + after + 1` items around
 * `focus`, shifted inwards at either edge so it stays full when it can.
 */
export function windowAround(
  total: number,
  focus: number,
  before: number,
  after: number,
): { start: number; end: number } {
  if (total <= 0) {
    return { start: 0, end: 0 };
  }
  const size = Math.min(total, before + after + 1);
  const anchor = Math.min(Math.max(0, focus), total - 1);
  const start = Math.min(Math.max(0, anchor - before), total - size);
  return { start, end: start + size };
}

/** One place on a ranking board. */
export interface BoardRow {
  readonly rank: number;
  readonly userId: number | null;
  readonly name: string;
  readonly value: number;
  /** Season level, on the Season XP board only. */
  readonly level?: number | null;
}

/** The member's distance to the next place up, or (at the top) their lead over second place. */
export interface Rival {
  readonly name: string;
  readonly gap: number;
  readonly ahead: boolean;
}

/**
 * Who the member chases on a ranked board: the row just above theirs, or, when they are first,
 * the runner-up they lead. Null when the member is not on the board or is alone on it.
 */
export function rivalFor(rows: readonly BoardRow[], userId: number | null | undefined): Rival | null {
  if (userId == null) return null;
  const index = rows.findIndex((row) => row.userId === userId);
  if (index < 0) return null;
  const me = rows[index];
  if (index === 0) {
    const second = rows[1];
    return second ? { name: second.name, gap: Math.max(0, me.value - second.value), ahead: true } : null;
  }
  const above = rows[index - 1];
  return { name: above.name, gap: Math.max(0, above.value - me.value), ahead: false };
}

/** The first reward above the member's level, lowest level first. */
export function nextReward(
  rewards: readonly PassRewardView[],
  currentLevel: number,
): PassRewardView | null {
  return (
    [...rewards]
      .filter((reward) => reward.level > currentLevel)
      .sort((a, b) => a.level - b.level || a.id - b.id)[0] ?? null
  );
}
