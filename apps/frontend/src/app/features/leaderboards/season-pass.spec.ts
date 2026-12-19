import { describe, expect, it } from 'vitest';

import type { GuildRankView, PassRewardView } from '../../core/models/api.models';
import {
  buildMilestones,
  etaDays,
  levelProgressPercent,
  nextReward,
  rankLevel,
  rewardState,
  rivalFor,
  trackPosition,
  windowAround,
} from './season-pass';

const rank = (name: string, min_level: number): GuildRankView => ({
  name,
  min_level,
  min_xp: 0,
  discord_role_id: null,
});

const reward = (id: number, level: number, state = 'locked'): PassRewardView => ({
  id,
  season_id: 1,
  level,
  title: `Reward ${id}`,
  kind: 'title',
  quantity: 1,
  automatic: false,
  delivery: 'manual',
  state,
});

describe('etaDays', () => {
  it('rounds up the days needed at the current pace', () => {
    expect(etaDays(232, 78)).toBe(3);
    expect(etaDays(78, 78)).toBe(1);
    expect(etaDays(1, 78)).toBe(1);
  });

  it('is 0 when nothing is missing', () => {
    expect(etaDays(0, 78)).toBe(0);
    expect(etaDays(-10, null)).toBe(0);
  });

  it('gives no estimate without a usable pace', () => {
    expect(etaDays(100, null)).toBeNull();
    expect(etaDays(100, undefined)).toBeNull();
    expect(etaDays(100, 0)).toBeNull();
    expect(etaDays(100, -3)).toBeNull();
    expect(etaDays(100, Number.NaN)).toBeNull();
  });
});

describe('levelProgressPercent', () => {
  it('measures progress inside the current level', () => {
    expect(levelProgressPercent(1_620, 1_300, 1_852)).toBe(57);
    expect(levelProgressPercent(1_300, 1_300, 1_852)).toBe(0);
  });

  it('is full at the level cap and clamped otherwise', () => {
    expect(levelProgressPercent(40_000, 34_300, 0)).toBe(100);
    expect(levelProgressPercent(5_000, 1_300, 1_852)).toBe(100);
    expect(levelProgressPercent(0, 1_300, 1_852)).toBe(0);
  });
});

describe('trackPosition', () => {
  it('maps level 1 to the left edge and the cap to the right', () => {
    expect(trackPosition(1, 50)).toBe(0);
    expect(trackPosition(50, 50)).toBe(100);
    expect(trackPosition(26, 51)).toBe(50);
  });

  it('moves part of the way to the next level and clamps', () => {
    expect(trackPosition(1, 3, 0.5)).toBe(25);
    expect(trackPosition(3, 3, 1)).toBe(100);
    expect(trackPosition(1, 1)).toBe(100);
  });
});

describe('rankLevel', () => {
  it('reads unanchored ranks as level 1', () => {
    expect(rankLevel(rank('Recruit', 0))).toBe(1);
    expect(rankLevel({ name: 'Old', min_xp: 400, discord_role_id: null })).toBe(1);
    expect(rankLevel(rank('Veteran', 7))).toBe(7);
  });
});

describe('buildMilestones', () => {
  const levels = [
    { level: 1, xp: 0 },
    { level: 3, xp: 283 },
    { level: 7, xp: 1_470 },
    { level: 8, xp: 1_852 },
  ];

  it('lists rank and reward levels plus the member level, ascending', () => {
    const milestones = buildMilestones(
      [rank('Recruit', 1), rank('Veteran', 7), rank('Core', 8)],
      [reward(1, 3, 'delivered'), reward(2, 8)],
      levels,
      5,
      50,
    );

    expect(milestones.map((m) => m.level)).toEqual([1, 3, 5, 7, 8]);
    expect(milestones.map((m) => m.reached)).toEqual([true, true, true, false, false]);
    expect(milestones.find((m) => m.current)?.level).toBe(5);
    expect(milestones[3].ranks.map((r) => r.name)).toEqual(['Veteran']);
    expect(milestones[4].ranks.map((r) => r.name)).toEqual(['Core']);
    expect(milestones[4].rewards.map((r) => r.id)).toEqual([2]);
    expect(milestones[4].xp).toBe(1_852);
    expect(milestones[2].xp).toBeNull();
  });

  it('merges the member level into an existing milestone', () => {
    const milestones = buildMilestones([rank('Veteran', 7)], [], levels, 7, 50);
    expect(milestones).toHaveLength(1);
    expect(milestones[0]).toMatchObject({ level: 7, current: true, reached: true });
  });

  it('clamps levels outside the track', () => {
    const milestones = buildMilestones([], [reward(1, 80)], levels, 1, 50);
    expect(milestones.map((m) => m.level)).toEqual([1, 50]);
  });
});

describe('windowAround', () => {
  it('centres on the focus when there is room', () => {
    expect(windowAround(20, 10, 2, 3)).toEqual({ start: 8, end: 14 });
  });

  it('shifts inwards at the edges to stay full', () => {
    expect(windowAround(20, 0, 2, 3)).toEqual({ start: 0, end: 6 });
    expect(windowAround(20, 19, 2, 3)).toEqual({ start: 14, end: 20 });
  });

  it('covers everything when the list is short', () => {
    expect(windowAround(4, 2, 2, 3)).toEqual({ start: 0, end: 4 });
    expect(windowAround(0, 0, 2, 3)).toEqual({ start: 0, end: 0 });
  });
});

describe('rewardState', () => {
  it('passes known states and treats anything else as locked', () => {
    expect(rewardState('delivered')).toBe('delivered');
    expect(rewardState('unlocked')).toBe('unlocked');
    expect(rewardState('skipped')).toBe('skipped');
    expect(rewardState(null)).toBe('locked');
    expect(rewardState('weird')).toBe('locked');
  });
});

describe('nextReward', () => {
  it('picks the lowest reward above the member level', () => {
    const rewards = [reward(3, 10), reward(1, 5), reward(2, 8)];
    expect(nextReward(rewards, 5)?.id).toBe(2);
    expect(nextReward(rewards, 10)).toBeNull();
  });
});

describe('rivalFor', () => {
  const rows = [
    { rank: 1, userId: 1, name: 'Kraviz', value: 5210 },
    { rank: 2, userId: 2, name: 'Galvdon', value: 4382 },
    { rank: 3, userId: 3, name: 'LadyTen', value: 3960 },
  ];

  it('measures the gap to the place above', () => {
    expect(rivalFor(rows, 2)).toEqual({ name: 'Kraviz', gap: 828, ahead: false });
  });

  it('measures the lead over second place at the top', () => {
    expect(rivalFor(rows, 1)).toEqual({ name: 'Galvdon', gap: 828, ahead: true });
  });

  it('is null off the board or alone on it', () => {
    expect(rivalFor(rows, 9)).toBeNull();
    expect(rivalFor(rows, null)).toBeNull();
    expect(rivalFor([rows[0]], 1)).toBeNull();
  });
});
