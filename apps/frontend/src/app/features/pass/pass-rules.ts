import type {
  PassMemberView,
  PassRewardView,
  ProgressionPassView,
  SeasonRewardView,
} from '../../core/models/api.models';

/**
 * Pure rules behind `/pass` and `/inventory`: reward filters and states, where a claimed reward
 * lands, the level track with the members on it, the minimap and the season-end preview.
 * Free of Angular so they are unit-tested directly.
 */

/** Filter pills above the level track. */
export type RewardFilter = 'all' | 'silver' | 'items' | 'regear' | 'buffs';

export const REWARD_FILTERS: readonly RewardFilter[] = ['all', 'silver', 'items', 'regear', 'buffs'];

/** Kinds the system grants on its own when the level is reached; nothing to claim. */
export const AUTOMATIC_KINDS: readonly string[] = ['buff', 'achievement'];

const FILTER_KINDS: Readonly<Record<Exclude<RewardFilter, 'all'>, readonly string[]>> = {
  silver: ['silver'],
  items: ['item', 'build', 'title', 'discord_role', 'other'],
  regear: ['regear'],
  buffs: ['buff', 'achievement'],
};

/** Whether a reward of `kind` shows under `filter`. Unknown kinds show only under "All". */
export function matchesFilter(kind: string, filter: RewardFilter): boolean {
  return filter === 'all' || FILTER_KINDS[filter].includes(kind);
}

/** What a reward card says about a reward, for the caller. */
export type CardState = 'claimable' | 'claimed' | 'delivered' | 'granted' | 'skipped' | 'locked';

/** The card state from the backend state; anything unknown reads as locked. */
export function cardState(reward: Pick<PassRewardView, 'state' | 'automatic'>): CardState {
  switch (reward.state) {
    case 'unlocked':
      return reward.automatic ? 'granted' : 'claimable';
    case 'claimed':
      return 'claimed';
    case 'delivered':
      return reward.automatic ? 'granted' : 'delivered';
    case 'skipped':
      return 'skipped';
    default:
      return 'locked';
  }
}

/**
 * Where a reward goes once claimed: the wallet, the inventory for an officer to hand over, applied
 * by the system on claim (`applied`: a title, a Discord role, regear requests), or nowhere because
 * it is granted at the level (`automatic`: buffs and achievements).
 */
export type RewardDestination = 'balance' | 'inventory' | 'applied' | 'automatic';

export function rewardDestination(
  reward: Pick<PassRewardView, 'kind' | 'silver_amount'> & Partial<Pick<PassRewardView, 'delivery'>>,
): RewardDestination {
  if (AUTOMATIC_KINDS.includes(reward.kind)) {
    return 'automatic';
  }
  if (reward.kind === 'silver' && (reward.silver_amount ?? 0) > 0) {
    return 'balance';
  }
  return reward.delivery === 'automatic' ? 'applied' : 'inventory';
}

/** Rewards the caller can claim right now. */
export function claimableRewards(rewards: readonly PassRewardView[]): PassRewardView[] {
  return rewards.filter((reward) => cardState(reward) === 'claimable');
}

/** The level the claim button names when every claimable reward sits on one level, else null. */
export function singleClaimLevel(claimable: readonly PassRewardView[]): number | null {
  const levels = new Set(claimable.map((reward) => reward.level));
  return levels.size === 1 ? claimable[0].level : null;
}

/** One column of the level track. */
export interface TrackLevel {
  readonly level: number;
  /** Cumulative season XP of this level. */
  readonly xp: number;
  readonly reached: boolean;
  readonly current: boolean;
  /** Rewards of this level that pass the filter. */
  readonly rewards: readonly PassRewardView[];
  /** Other members whose level is this one, best first. */
  readonly members: readonly PassMemberView[];
  /** Guild ranks granted at this level. */
  readonly ranks: readonly string[];
}

/**
 * Every level the pass lists, each with its filtered rewards, the other members standing on it
 * and the guild ranks it grants. The caller is left out of `members`: the track marks them apart.
 */
export function buildTrack(
  pass: Pick<ProgressionPassView, 'levels' | 'rewards' | 'members' | 'ranks' | 'me'>,
  meId: number | null,
  filter: RewardFilter,
): TrackLevel[] {
  const rewardsByLevel = new Map<number, PassRewardView[]>();
  for (const reward of pass.rewards) {
    if (matchesFilter(reward.kind, filter)) {
      rewardsByLevel.set(reward.level, [...(rewardsByLevel.get(reward.level) ?? []), reward]);
    }
  }
  const membersByLevel = new Map<number, PassMemberView[]>();
  for (const member of pass.members) {
    if (member.user_id !== meId) {
      membersByLevel.set(member.level, [...(membersByLevel.get(member.level) ?? []), member]);
    }
  }
  const ranksByLevel = new Map<number, string[]>();
  for (const rank of pass.ranks) {
    const level = rank.min_level && rank.min_level > 0 ? rank.min_level : 1;
    ranksByLevel.set(level, [...(ranksByLevel.get(level) ?? []), rank.name]);
  }
  const here = pass.me.level;
  return pass.levels.map((row) => ({
    level: row.level,
    xp: row.xp,
    reached: row.level <= here,
    current: row.level === here,
    rewards: rewardsByLevel.get(row.level) ?? [],
    members: membersByLevel.get(row.level) ?? [],
    ranks: ranksByLevel.get(row.level) ?? [],
  }));
}

/**
 * Level range `[low, high]` that holds the middle half of the members (25th to 75th percentile),
 * for "most members are between X and Y". Null without members.
 */
export function memberSpread(members: readonly Pick<PassMemberView, 'level'>[]): {
  low: number;
  high: number;
} | null {
  if (members.length === 0) {
    return null;
  }
  const levels = members.map((member) => member.level).sort((a, b) => a - b);
  const at = (share: number) => levels[Math.min(levels.length - 1, Math.floor(share * (levels.length - 1)))];
  return { low: at(0.25), high: at(0.75) };
}

/** Members per level, for the minimap dots. Ascending by level. */
export function membersPerLevel(
  members: readonly Pick<PassMemberView, 'level'>[],
): { level: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const member of members) {
    counts.set(member.level, (counts.get(member.level) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([level, count]) => ({ level, count }));
}

/** Position (0..100) of `level` on a minimap that runs from level 1 to `lastLevel`. */
export function minimapPosition(level: number, lastLevel: number): number {
  if (lastLevel <= 1) {
    return 0;
  }
  const raw = ((level - 1) / (lastLevel - 1)) * 100;
  return Math.min(100, Math.max(0, raw));
}

/** Level (1..`lastLevel`) under a point `share` (0..1) of the way along the minimap. */
export function levelAtShare(share: number, lastLevel: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(share) ? share : 0));
  return Math.round(1 + clamped * (Math.max(1, lastLevel) - 1));
}

/** A level with rewards, marked on the minimap; `claimable` when one of them can be claimed. */
export interface RewardMarker {
  readonly level: number;
  readonly position: number;
  readonly claimable: boolean;
}

/** One marker per level that has a reward passing the filter, ascending. */
export function rewardMarkers(
  rewards: readonly PassRewardView[],
  lastLevel: number,
  filter: RewardFilter = 'all',
): RewardMarker[] {
  const levels = new Map<number, boolean>();
  for (const reward of rewards) {
    if (matchesFilter(reward.kind, filter)) {
      levels.set(reward.level, (levels.get(reward.level) ?? false) || cardState(reward) === 'claimable');
    }
  }
  return [...levels.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([level, claimable]) => ({ level, position: minimapPosition(level, lastLevel), claimable }));
}

/** Rewards passing the filter, grouped by level ascending, for the list view. */
export function rewardGroups(
  rewards: readonly PassRewardView[],
  filter: RewardFilter,
): { level: number; rewards: PassRewardView[] }[] {
  const groups = new Map<number, PassRewardView[]>();
  for (const reward of rewards) {
    if (matchesFilter(reward.kind, filter)) {
      groups.set(reward.level, [...(groups.get(reward.level) ?? []), reward]);
    }
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([level, list]) => ({ level, rewards: list }));
}

/** Round tick levels for the minimap labels: 1, then every 10 up to `lastLevel`. */
export function minimapTicks(lastLevel: number): number[] {
  const step = lastLevel > 60 ? 25 : 10;
  const ticks = [1];
  for (let level = step; level < lastLevel; level += step) {
    ticks.push(level);
  }
  return ticks;
}

/**
 * Tier and enchantment of an Albion item id: `T8_CAPEITEM_MORGANA@1` gives `8.1`, `T6_MAIN_SWORD`
 * gives `6.0`. Null when the id has no tier prefix.
 */
export function itemTier(identifier: string | null | undefined): string | null {
  const match = /^T(\d)_[^@]*(?:@(\d))?$/i.exec(identifier?.trim() ?? '');
  if (!match) {
    return null;
  }
  return `${match[1]}.${match[2] ?? '0'}`;
}

/** Label of a season-end reward tier: `#1`, `#2–3`, `#4+` or a level tier. */
export type SeasonTierLabel =
  | { readonly kind: 'rank'; readonly from: number; readonly to: number | null }
  | { readonly kind: 'level'; readonly level: number };

export function seasonTier(reward: Pick<SeasonRewardView, 'rank_from' | 'rank_to' | 'min_level'>): SeasonTierLabel {
  if (reward.min_level != null && reward.min_level > 0) {
    return { kind: 'level', level: reward.min_level };
  }
  const from = reward.rank_from ?? 1;
  return { kind: 'rank', from, to: reward.rank_to ?? from };
}

/**
 * Season-end rewards the caller would get if the season ended now: rank tiers covering their rank
 * (members without XP are not ranked for them) and level tiers they have reached.
 */
export function rewardsIfEndedToday(
  rewards: readonly SeasonRewardView[],
  me: { readonly level: number; readonly xp: number; readonly rank: number | null | undefined },
): SeasonRewardView[] {
  return rewards.filter((reward) => {
    const tier = seasonTier(reward);
    if (tier.kind === 'level') {
      return me.level >= tier.level;
    }
    if (me.rank == null || me.xp <= 0) {
      return false;
    }
    return me.rank >= tier.from && me.rank <= (tier.to ?? tier.from);
  });
}

/** Inventory statuses, in the order the page lists them. */
export type InventoryStatus = 'available' | 'requested' | 'delivered';

const INVENTORY_STATUSES: readonly InventoryStatus[] = ['available', 'requested', 'delivered'];

export function inventoryStatus(raw: string | null | undefined): InventoryStatus {
  return INVENTORY_STATUSES.find((status) => status === raw) ?? 'available';
}

/**
 * What the owner can do with an item: ask for it, take the ask back, or nothing once delivered.
 * Silver credited to the wallet is already delivered; silver still available (the credit failed,
 * or it has no amount) is asked for like anything else.
 */
export function inventoryAction(item: { readonly status: string }): 'request' | 'cancel' | null {
  const status = inventoryStatus(item.status);
  if (status === 'available') {
    return 'request';
  }
  return status === 'requested' ? 'cancel' : null;
}
