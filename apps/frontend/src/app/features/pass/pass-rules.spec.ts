import { describe, expect, it } from 'vitest';

import type {
  PassMemberView,
  PassMeView,
  PassRewardView,
  SeasonRewardView,
} from '../../core/models/api.models';
import {
  buildTrack,
  cardState,
  claimableRewards,
  inventoryAction,
  itemTier,
  levelAtShare,
  matchesFilter,
  memberSpread,
  membersPerLevel,
  minimapPosition,
  minimapTicks,
  rewardDestination,
  rewardGroups,
  rewardMarkers,
  rewardsIfEndedToday,
  seasonTier,
  singleClaimLevel,
} from './pass-rules';

const reward = (id: number, level: number, kind = 'item', state = 'locked'): PassRewardView => ({
  id,
  season_id: 1,
  level,
  title: `Reward ${id}`,
  kind,
  quantity: 1,
  automatic: kind === 'buff' || kind === 'achievement',
  delivery: kind === 'buff' || kind === 'achievement' ? 'automatic' : 'manual',
  state,
});

const member = (user_id: number, level: number, xp = level * 100, rank = user_id): PassMemberView => ({
  user_id,
  display_name: `Member ${user_id}`,
  level,
  xp,
  rank,
});

const seasonReward = (id: number, tier: Partial<SeasonRewardView>): SeasonRewardView => ({
  id,
  season_id: 1,
  title: `Season reward ${id}`,
  kind: 'item',
  quantity: 1,
  holders: [],
  holder_count: 0,
  granted_count: 0,
  delivery: 'manual',
  ...tier,
});

describe('matchesFilter', () => {
  it('shows everything under All and groups kinds under the other pills', () => {
    expect(matchesFilter('title', 'all')).toBe(true);
    expect(matchesFilter('silver', 'silver')).toBe(true);
    expect(matchesFilter('item', 'items')).toBe(true);
    expect(matchesFilter('build', 'items')).toBe(true);
    expect(matchesFilter('regear', 'regear')).toBe(true);
    expect(matchesFilter('achievement', 'buffs')).toBe(true);
    expect(matchesFilter('silver', 'items')).toBe(false);
    expect(matchesFilter('regear', 'items')).toBe(false);
  });
});

describe('cardState', () => {
  it('maps the backend state to what the card says', () => {
    expect(cardState({ state: 'unlocked', automatic: false })).toBe('claimable');
    expect(cardState({ state: 'unlocked', automatic: true })).toBe('granted');
    expect(cardState({ state: 'claimed', automatic: false })).toBe('claimed');
    expect(cardState({ state: 'delivered', automatic: false })).toBe('delivered');
    expect(cardState({ state: 'delivered', automatic: true })).toBe('granted');
    expect(cardState({ state: 'skipped', automatic: false })).toBe('skipped');
  });

  it('reads anything unknown or missing as locked', () => {
    expect(cardState({ state: 'weird', automatic: false })).toBe('locked');
    expect(cardState({ state: null, automatic: false })).toBe('locked');
  });
});

describe('rewardDestination', () => {
  it('sends silver with an amount to the wallet, buffs nowhere, the rest to the inventory', () => {
    expect(rewardDestination({ kind: 'silver', silver_amount: 250_000 })).toBe('balance');
    expect(rewardDestination({ kind: 'silver', silver_amount: null })).toBe('inventory');
    expect(rewardDestination({ kind: 'buff' })).toBe('automatic');
    expect(rewardDestination({ kind: 'item' })).toBe('inventory');
    expect(rewardDestination({ kind: 'regear' })).toBe('inventory');
  });

  it('marks rewards delivered automatically as applied on claim', () => {
    expect(rewardDestination({ kind: 'title', delivery: 'automatic' })).toBe('applied');
    expect(rewardDestination({ kind: 'regear', delivery: 'automatic' })).toBe('applied');
    expect(rewardDestination({ kind: 'title', delivery: 'manual' })).toBe('inventory');
    expect(rewardDestination({ kind: 'buff', delivery: 'automatic' })).toBe('automatic');
    expect(rewardDestination({ kind: 'silver', silver_amount: 10, delivery: 'automatic' })).toBe('balance');
  });
});

describe('claimableRewards and singleClaimLevel', () => {
  it('collects unlocked manual rewards and names their level when there is one', () => {
    const rewards = [
      reward(1, 12, 'item', 'claimed'),
      reward(2, 13, 'item', 'unlocked'),
      reward(3, 13, 'silver', 'unlocked'),
      reward(4, 13, 'buff', 'unlocked'),
      reward(5, 15),
    ];
    const claimable = claimableRewards(rewards);
    expect(claimable.map((row) => row.id)).toEqual([2, 3]);
    expect(singleClaimLevel(claimable)).toBe(13);
    expect(singleClaimLevel([...claimable, reward(6, 11, 'item', 'unlocked')])).toBeNull();
    expect(singleClaimLevel([])).toBeNull();
  });
});

describe('buildTrack', () => {
  const me: PassMeView = {
    level: 3,
    xp: 300,
    level_floor_xp: 280,
    next_level_at: 500,
    xp_to_next: 200,
    multiplier: 1,
    pace_window_days: 14,
    albion_linked: true,
    lifetime_xp: 300,
    exempt: false,
  };
  const pass = {
    levels: [1, 2, 3, 4].map((level) => ({ level, xp: (level - 1) * 100 })),
    rewards: [reward(1, 2, 'silver'), reward(2, 4, 'item'), reward(3, 4, 'regear')],
    members: [member(7, 4), member(1, 3), member(9, 3)],
    ranks: [{ name: 'Recruit', min_level: 1, min_xp: 0, discord_role_id: null }],
    me,
  };

  it('puts filtered rewards, other members and ranks on each level', () => {
    const track = buildTrack(pass, 1, 'all');
    expect(track.map((row) => row.level)).toEqual([1, 2, 3, 4]);
    expect(track[0].ranks).toEqual(['Recruit']);
    expect(track[2].current).toBe(true);
    expect(track[1].reached).toBe(true);
    expect(track[3].reached).toBe(false);
    expect(track[2].members.map((row) => row.user_id)).toEqual([9]);
    expect(track[3].rewards.map((row) => row.id)).toEqual([2, 3]);
  });

  it('drops rewards the filter hides but keeps every level', () => {
    const track = buildTrack(pass, 1, 'regear');
    expect(track).toHaveLength(4);
    expect(track[1].rewards).toEqual([]);
    expect(track[3].rewards.map((row) => row.id)).toEqual([3]);
  });
});

describe('memberSpread and membersPerLevel', () => {
  it('gives the middle half of the members by level', () => {
    const members = [1, 3, 3, 4, 5, 6, 9, 9, 16].map((level, i) => member(i + 1, level));
    expect(memberSpread(members)).toEqual({ low: 3, high: 9 });
    expect(memberSpread([member(1, 7)])).toEqual({ low: 7, high: 7 });
    expect(memberSpread([])).toBeNull();
  });

  it('counts members per level in level order', () => {
    expect(membersPerLevel([member(1, 5), member(2, 2), member(3, 5)])).toEqual([
      { level: 2, count: 1 },
      { level: 5, count: 2 },
    ]);
  });
});

describe('minimap', () => {
  it('places levels between the ends and clamps outside them', () => {
    expect(minimapPosition(1, 21)).toBe(0);
    expect(minimapPosition(11, 21)).toBe(50);
    expect(minimapPosition(40, 21)).toBe(100);
    expect(minimapPosition(1, 1)).toBe(0);
  });

  it('labels level 1 and round levels below the end', () => {
    expect(minimapTicks(26)).toEqual([1, 10, 20]);
    expect(minimapTicks(10)).toEqual([1]);
    expect(minimapTicks(110)).toEqual([1, 25, 50, 75, 100]);
  });

  it('turns a point on the minimap back into a level', () => {
    expect(levelAtShare(0, 21)).toBe(1);
    expect(levelAtShare(0.5, 21)).toBe(11);
    expect(levelAtShare(1, 21)).toBe(21);
    expect(levelAtShare(-3, 21)).toBe(1);
    expect(levelAtShare(7, 21)).toBe(21);
    expect(levelAtShare(Number.NaN, 21)).toBe(1);
    expect(levelAtShare(0.5, 1)).toBe(1);
  });

  it('marks each level with rewards once, flagging the ones to claim', () => {
    const rewards = [
      reward(1, 5, 'item', 'unlocked'),
      reward(2, 5, 'silver'),
      reward(3, 11, 'buff'),
      reward(4, 1, 'item', 'claimed'),
    ];
    expect(rewardMarkers(rewards, 21)).toEqual([
      { level: 1, position: 0, claimable: false },
      { level: 5, position: 20, claimable: true },
      { level: 11, position: 50, claimable: false },
    ]);
    expect(rewardMarkers(rewards, 21, 'buffs').map((marker) => marker.level)).toEqual([11]);
  });
});

describe('rewardGroups', () => {
  it('groups the filtered rewards by level, ascending', () => {
    const rewards = [reward(1, 7), reward(2, 3, 'silver'), reward(3, 7, 'build'), reward(4, 3)];
    expect(rewardGroups(rewards, 'all').map((group) => [group.level, group.rewards.map((r) => r.id)])).toEqual([
      [3, [2, 4]],
      [7, [1, 3]],
    ]);
    expect(rewardGroups(rewards, 'items').map((group) => group.level)).toEqual([3, 7]);
    expect(rewardGroups(rewards, 'regear')).toEqual([]);
  });
});

describe('itemTier', () => {
  it('reads tier and enchantment from an Albion item id', () => {
    expect(itemTier('T8_CAPEITEM_MORGANA@1')).toBe('8.1');
    expect(itemTier('T6_MAIN_SWORD')).toBe('6.0');
    expect(itemTier('SILVER')).toBeNull();
    expect(itemTier(null)).toBeNull();
  });
});

describe('season-end tiers', () => {
  it('labels rank ranges and level tiers', () => {
    expect(seasonTier({ rank_from: 1, rank_to: 1 })).toEqual({ kind: 'rank', from: 1, to: 1 });
    expect(seasonTier({ rank_from: 2, rank_to: 3 })).toEqual({ kind: 'rank', from: 2, to: 3 });
    expect(seasonTier({ min_level: 10 })).toEqual({ kind: 'level', level: 10 });
  });

  it('picks the rewards the caller would get today', () => {
    const rewards = [
      seasonReward(1, { rank_from: 1, rank_to: 1 }),
      seasonReward(2, { rank_from: 2, rank_to: 3 }),
      seasonReward(3, { min_level: 10 }),
      seasonReward(4, { min_level: 20 }),
    ];
    expect(rewardsIfEndedToday(rewards, { level: 13, xp: 4382, rank: 2 }).map((row) => row.id)).toEqual([2, 3]);
    expect(rewardsIfEndedToday(rewards, { level: 1, xp: 0, rank: 1 }).map((row) => row.id)).toEqual([]);
    expect(rewardsIfEndedToday(rewards, { level: 25, xp: 9000, rank: null }).map((row) => row.id)).toEqual([3, 4]);
  });
});

describe('inventoryAction', () => {
  it('lets the owner request available items and take back a request', () => {
    expect(inventoryAction({ status: 'available' })).toBe('request');
    expect(inventoryAction({ status: 'requested' })).toBe('cancel');
    expect(inventoryAction({ status: 'delivered' })).toBeNull();
  });
});
