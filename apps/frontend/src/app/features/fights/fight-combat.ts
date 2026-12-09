import type { EChartsOption } from 'echarts';

import type { FightKillView, FightSide, FightSideView } from '../../core/models/api.models';
import type { ChartChrome, RoleColorKey } from '../../shared/components/chart/chart-theme';
import { OBSERVED_ROLES, toObservedRole, type ObservedRole } from '../../shared/components/role-tag/role-tag';
import type { TranslationKey } from '../../i18n/en';

/** Sides in reading order: us first, then the main enemy, then everyone else. */
export const SIDE_ORDER: readonly FightSide[] = ['friendly', 'enemy', 'third'];

export const SIDE_LABEL_KEYS: Readonly<Record<FightSide, TranslationKey>> = {
  friendly: 'fights.sides.friendly',
  enemy: 'fights.sides.enemy',
  third: 'fights.sides.third',
};

/** The backend sides, ordered us → enemy → third. */
export function orderedSides(sides: readonly FightSideView[] | undefined): FightSideView[] {
  return [...(sides ?? [])].sort((a, b) => SIDE_ORDER.indexOf(a.side) - SIDE_ORDER.indexOf(b.side));
}

export function kdRatio(kills: number, deaths: number): number {
  return deaths > 0 ? kills / deaths : kills;
}

/** One enemy player and how many of our players they were credited with. */
export interface FightKillerRow {
  readonly key: string;
  readonly name: string;
  readonly guildName: string | null;
  readonly side: FightSide;
  /** The weapon they were credited with most often. */
  readonly weapon: string | null;
  readonly role: ObservedRole;
  readonly kills: number;
  /** Share of all our deaths in the fight, 0–100. */
  readonly share: number;
}

/**
 * Who killed us: hostile players ranked by credited kills on friendly victims.
 *
 * Uses the backend's credited killer (top damage of the killing side), so a
 * healer who tagged the last hit does not top the list.
 */
export function killersOfUs(kills: readonly FightKillView[], limit = 10): FightKillerRow[] {
  const ourDeaths = kills.filter((kill) => kill.victim.side === 'friendly' && kill.killer.side !== 'friendly');
  type Loadout = { weapon: string | null; role: string; count: number };
  const byKiller = new Map<string, { kill: FightKillView; count: number; loadouts: Map<string, Loadout> }>();
  for (const kill of ourDeaths) {
    const key = `${kill.killer.name.toLowerCase()}|${(kill.killer.guild_name ?? '').toLowerCase()}`;
    const entry = byKiller.get(key) ?? { kill, count: 0, loadouts: new Map<string, Loadout>() };
    entry.count += 1;
    const weapon = kill.killer.weapon ?? null;
    const loadout = entry.loadouts.get(weapon ?? '') ?? { weapon, role: kill.killer.role, count: 0 };
    loadout.count += 1;
    entry.loadouts.set(weapon ?? '', loadout);
    byKiller.set(key, entry);
  }
  const total = ourDeaths.length;
  return [...byKiller.entries()]
    .map(([key, { kill, count, loadouts }]) => {
      // The weapon they killed us with most often, and that weapon's role.
      const main = [...loadouts.values()].sort((a, b) => b.count - a.count)[0];
      return {
        key,
        name: kill.killer.name,
        guildName: kill.killer.guild_name ?? null,
        side: kill.killer.side,
        weapon: main?.weapon ?? null,
        role: toObservedRole(main?.role),
        kills: count,
        share: total > 0 ? (count / total) * 100 : 0,
      };
    })
    .sort((a, b) => b.kills - a.kills || a.name.localeCompare(b.name))
    .slice(0, limit);
}

export type KillFeedFilter = 'all' | 'ours' | 'theirs';

/** `ours` = kills by our side, `theirs` = our deaths. */
export function filterKillFeed(kills: readonly FightKillView[], filter: KillFeedFilter): FightKillView[] {
  if (filter === 'ours') {
    return kills.filter((kill) => kill.killer.side === 'friendly' && kill.victim.side !== 'friendly');
  }
  if (filter === 'theirs') {
    return kills.filter((kill) => kill.victim.side === 'friendly');
  }
  return [...kills];
}

/** Roles present on any side, in composition order. */
export function presentRoles(sides: readonly FightSideView[]): ObservedRole[] {
  const present = new Set(sides.flatMap((side) => side.roles.map((count) => toObservedRole(count.role))));
  return OBSERVED_ROLES.filter((role) => present.has(role));
}

/** Players of one role on one side. */
export function roleCount(side: FightSideView, role: ObservedRole): number {
  return side.roles
    .filter((count) => toObservedRole(count.role) === role)
    .reduce((sum, count) => sum + count.players, 0);
}

/**
 * Composition per side as 100% stacked horizontal bars: one bar per side,
 * one segment per role. Shares, not counts, so a 60-man blob and a 20-man
 * third party compare on shape; the tooltip and table carry the counts.
 */
export function compositionOption(
  sides: readonly FightSideView[],
  labels: { side: (side: FightSide) => string; role: (role: ObservedRole) => string },
  colors: Readonly<Record<RoleColorKey, string>>,
  chrome: ChartChrome,
): EChartsOption {
  const ordered = orderedSides(sides);
  const roles = presentRoles(ordered);
  const categories = ordered.map((side) => labels.side(side.side));
  return {
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    legend: { top: 0, left: 0, itemWidth: 10, itemHeight: 10, textStyle: { color: chrome.textSecondary } },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: unknown) => {
        const rows = (Array.isArray(params) ? params : [params]) as {
          dataIndex: number;
          seriesName: string;
          marker: string;
          value: number;
        }[];
        const side = ordered[rows[0]?.dataIndex ?? 0];
        if (!side) return '';
        const lines = rows
          .filter((row) => row.value > 0)
          .map((row) => {
            const role = roles.find((r) => labels.role(r) === row.seriesName) ?? 'unknown';
            return `${row.marker}${row.seriesName}: ${roleCount(side, role)} (${row.value.toFixed(0)}%)`;
          });
        return [`<strong>${labels.side(side.side)}</strong> · ${side.players}`, ...lines].join('<br/>');
      },
    },
    xAxis: {
      type: 'value',
      max: 100,
      axisLabel: { formatter: '{value}%', color: chrome.textMuted },
      splitLine: { lineStyle: { color: chrome.gridline } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: categories,
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel: { color: chrome.textSecondary, fontWeight: 600 },
    },
    series: roles.map((role) => ({
      name: labels.role(role),
      type: 'bar' as const,
      stack: 'comp',
      barWidth: 18,
      itemStyle: { color: colors[role] },
      data: ordered.map((side) => (side.players > 0 ? (roleCount(side, role) / side.players) * 100 : 0)),
    })),
  };
}
