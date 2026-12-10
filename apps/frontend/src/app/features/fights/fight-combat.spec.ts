import { describe, expect, it } from 'vitest';

import type { FightKillParticipant, FightKillView, FightSideView } from '../../core/models/api.models';
import { chartChrome, roleColors } from '../../shared/components/chart/chart-theme';
import {
  compositionOption,
  filterKillFeed,
  killersOfUs,
  orderedSides,
  presentRoles,
  roleCount,
} from './fight-combat';

function party(name: string, side: FightKillParticipant['side'], weapon?: string, role = 'dps'): FightKillParticipant {
  return { name, guild_name: `${name} Guild`, weapon: weapon ?? null, role, side };
}

function kill(id: number, killer: FightKillParticipant, victim: FightKillParticipant): FightKillView {
  return {
    event_id: id,
    battle_id: 1,
    time: `2026-12-01T20:00:${String(id).padStart(2, '0')}Z`,
    killer,
    victim,
    victim_item_power: 1400,
    total_kill_fame: 100_000,
  };
}

function side(name: FightSideView['side'], roles: Record<string, number>): FightSideView {
  const players = Object.values(roles).reduce((sum, n) => sum + n, 0);
  return {
    side: name,
    groups: [name],
    guild_names: [name],
    players,
    kills: 0,
    deaths: 0,
    kill_fame: 0,
    roles: Object.entries(roles).map(([role, count]) => ({ role, players: count })),
  };
}

describe('fight combat', () => {
  const kills = [
    kill(1, party('Ana', 'enemy', 'T8_2H_FIRESTAFF'), party('Us1', 'friendly')),
    kill(2, party('Ana', 'enemy', 'T8_2H_FIRESTAFF'), party('Us2', 'friendly')),
    kill(3, party('Ana', 'enemy', 'T8_MAIN_HOLYSTAFF', 'healer'), party('Us3', 'friendly')),
    kill(4, party('Bo', 'third', 'T8_2H_HAMMER', 'tank'), party('Us4', 'friendly')),
    kill(5, party('Us1', 'friendly'), party('Ana', 'enemy')),
    kill(6, party('Bo', 'third'), party('Ana', 'enemy')),
  ];

  it('ranks who killed us by credited kills, with their main weapon', () => {
    const rows = killersOfUs(kills);
    expect(rows.map((row) => [row.name, row.kills])).toEqual([
      ['Ana', 3],
      ['Bo', 1],
    ]);
    expect(rows[0].weapon).toBe('T8_2H_FIRESTAFF');
    expect(rows[0].role).toBe('dps');
    expect(rows[0].share).toBe(75);
    expect(rows[1].role).toBe('tank');
  });

  it('filters the feed into our kills and our deaths', () => {
    expect(filterKillFeed(kills, 'all')).toHaveLength(6);
    expect(filterKillFeed(kills, 'ours').map((k) => k.event_id)).toEqual([5]);
    expect(filterKillFeed(kills, 'theirs').map((k) => k.event_id)).toEqual([1, 2, 3, 4]);
  });

  it('orders sides us → enemy → third and keeps unknown roles last', () => {
    const sides = [side('third', { dps: 2 }), side('friendly', { unknown: 1, tank: 2 }), side('enemy', { healer: 3 })];
    expect(orderedSides(sides).map((s) => s.side)).toEqual(['friendly', 'enemy', 'third']);
    expect(presentRoles(sides)).toEqual(['tank', 'healer', 'dps', 'unknown']);
    expect(roleCount(sides[1], 'tank')).toBe(2);
    expect(roleCount(sides[1], 'healer')).toBe(0);
  });

  it('charts composition as shares with one fixed colour per role', () => {
    const sides = [side('friendly', { tank: 1, dps: 3 }), side('enemy', { dps: 2 })];
    const colors = roleColors(false);
    const option = compositionOption(sides, { side: (s) => s, role: (r) => r }, colors, chartChrome(false));
    const series = option.series as { name: string; data: number[]; itemStyle: { color: string } }[];
    expect(series.map((s) => s.name)).toEqual(['tank', 'dps']);
    expect(series[0].data).toEqual([25, 0]);
    expect(series[1].data).toEqual([75, 100]);
    expect(series[1].itemStyle.color).toBe(colors.dps);
  });
});
