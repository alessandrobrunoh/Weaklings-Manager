import type { EChartsOption } from 'echarts';

import type { ChartTableRow } from '../../shared/components/chart/chart';
import type { ChartChrome, ChartPalette, RoleColorKey } from '../../shared/components/chart/chart-theme';

/** One built chart plus its accessible table twin. */
export interface IntelChartBuild {
  readonly option: EChartsOption;
  readonly tableHead: string[];
  readonly tableRows: ChartTableRow[];
}

/** One week on a trend chart. `line` is null when there is nothing to plot that week. */
export interface TrendPoint {
  readonly label: string;
  readonly bar: number;
  readonly line: number | null;
}

export interface TrendChartSpec {
  readonly points: readonly TrendPoint[];
  readonly barName: string;
  readonly lineName: string;
  /** True when the line is a 0..100 percentage. */
  readonly linePercent: boolean;
  readonly weekHeader: string;
  /** Formats a line value for the table twin. */
  readonly formatLine: (value: number | null) => string;
  readonly palette: ChartPalette;
  readonly chrome: ChartChrome;
}

/**
 * Weekly trend: volume (bars) on top, the rate (line) below, sharing the week axis.
 *
 * Two panels instead of two y-scales on one plot: a dual axis makes the reader compare two
 * scales that have nothing in common. Gaps stay gaps — a week with no decided fights breaks the
 * line rather than dropping it to 0%.
 */
export function buildTrendChart(spec: TrendChartSpec): IntelChartBuild {
  const { points, palette, chrome } = spec;
  const labels = points.map((point) => point.label);
  const axisLabel = { color: chrome.textMuted, fontSize: 12 };
  const panelName = (name: string) => ({
    name,
    nameLocation: 'end' as const,
    nameGap: 10,
    nameTextStyle: { color: chrome.textSecondary, fontSize: 12, fontWeight: 600, align: 'left' as const },
  });
  const option: EChartsOption = {
    aria: { enabled: true },
    grid: [
      { left: 8, right: 8, top: 28, height: '42%', containLabel: true },
      { left: 8, right: 8, bottom: 8, height: '30%', containLabel: true },
    ],
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: [
      { type: 'category', data: labels, gridIndex: 0, axisLabel: { show: false } },
      { type: 'category', data: labels, gridIndex: 1, axisLabel },
    ],
    yAxis: [
      { type: 'value', gridIndex: 0, minInterval: 1, axisLabel, ...panelName(spec.barName) },
      {
        type: 'value',
        gridIndex: 1,
        min: 0,
        ...(spec.linePercent ? { max: 100 } : {}),
        axisLabel: { ...axisLabel, formatter: spec.linePercent ? '{value}%' : '{value}' },
        ...panelName(spec.lineName),
      },
    ],
    series: [
      {
        type: 'bar',
        name: spec.barName,
        data: points.map((point) => point.bar),
        itemStyle: { color: palette.fights },
      },
      {
        type: 'line',
        name: spec.lineName,
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: points.map((point) => point.line),
        connectNulls: false,
        itemStyle: { color: palette.ally },
        lineStyle: { color: palette.ally },
      },
    ],
  };
  return {
    option,
    tableHead: [spec.weekHeader, spec.barName, spec.lineName],
    tableRows: points.map((point) => [point.label, String(point.bar), spec.formatLine(point.line)]),
  };
}

/** One weekday × hour slot of the rhythm heatmap. */
export interface RhythmPoint {
  /** 0 = Monday … 6 = Sunday. */
  readonly weekday: number;
  /** 0–23. */
  readonly hour: number;
  readonly fights: number;
  readonly winRate: number | null;
}

export interface RhythmChartSpec {
  readonly cells: readonly RhythmPoint[];
  /** Seven localized weekday names, Monday first. */
  readonly weekdays: readonly string[];
  readonly fightsName: string;
  readonly winRateName: string;
  readonly weekdayHeader: string;
  readonly hourHeader: string;
  readonly formatRate: (value: number | null) => string;
  readonly palette: ChartPalette;
  readonly chrome: ChartChrome;
}

/**
 * When we fight: a weekday × hour grid shaded by fight count, one hue from
 * light to dark (sequential), so the busy evenings stand out at a glance. The
 * win rate rides in the tooltip and the table twin instead of a second colour
 * scale, which would make each cell encode two things at once.
 */
export function buildRhythmChart(spec: RhythmChartSpec): IntelChartBuild {
  const { cells, palette, chrome } = spec;
  const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
  const max = Math.max(1, ...cells.map((cell) => cell.fights));
  const byKey = new Map(cells.map((cell) => [`${cell.weekday}:${cell.hour}`, cell]));
  const axisLabel = { color: chrome.textMuted, fontSize: 12 };
  const option: EChartsOption = {
    aria: { enabled: true },
    grid: { left: 8, right: 8, top: 8, bottom: 8, containLabel: true },
    tooltip: {
      formatter: (params: unknown) => {
        const [hour, weekday] = (params as { value: [number, number, number] }).value;
        const cell = byKey.get(`${weekday}:${hour}`);
        if (!cell) return '';
        return `<strong>${spec.weekdays[weekday]} ${hours[hour]}:00</strong><br/>${spec.fightsName}: ${cell.fights}<br/>${spec.winRateName}: ${spec.formatRate(cell.winRate)}`;
      },
    },
    xAxis: {
      type: 'category',
      data: hours,
      splitArea: { show: false },
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel: { ...axisLabel, interval: 2 },
    },
    yAxis: {
      type: 'category',
      data: [...spec.weekdays],
      inverse: true,
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel,
    },
    visualMap: {
      show: false,
      min: 0,
      max,
      inRange: { color: [chrome.gridline, palette.fights] },
    },
    series: [
      {
        type: 'heatmap',
        name: spec.fightsName,
        data: cells.map((cell) => [cell.hour, cell.weekday, cell.fights]),
        emphasis: { itemStyle: { borderColor: chrome.textPrimary, borderWidth: 1 } },
      },
    ],
  };
  return {
    option,
    tableHead: [spec.weekdayHeader, spec.hourHeader, spec.fightsName, spec.winRateName],
    tableRows: [...cells]
      .sort((a, b) => a.weekday - b.weekday || a.hour - b.hour)
      .map((cell) => [spec.weekdays[cell.weekday], `${hours[cell.hour]}:00`, String(cell.fights), spec.formatRate(cell.winRate)]),
  };
}

/** One bar of a role-mix chart: a group of players and how many of each role it had. */
export interface RoleMixRow {
  readonly label: string;
  /** Extra context for the tooltip and table (fights, win rate). */
  readonly note?: string;
  readonly counts: readonly { role: string; count: number }[];
}

export interface RoleMixChartSpec {
  readonly rows: readonly RoleMixRow[];
  /** Roles in stacking order; roles missing from every row are dropped. */
  readonly roles: readonly RoleColorKey[];
  readonly roleName: (role: RoleColorKey) => string;
  readonly groupHeader: string;
  readonly colors: Readonly<Record<RoleColorKey, string>>;
  readonly chrome: ChartChrome;
}

/**
 * Role mix as 100% stacked horizontal bars, one bar per group (a fight size, a side). Shares, not
 * counts, so a 40-player group and a 10-player one compare on shape; tooltip and table carry
 * the counts.
 */
export function buildRoleMixChart(spec: RoleMixChartSpec): IntelChartBuild {
  const countOf = (row: RoleMixRow, role: string) => row.counts.find((c) => c.role === role)?.count ?? 0;
  const totalOf = (row: RoleMixRow) => row.counts.reduce((sum, c) => sum + c.count, 0);
  const roles = spec.roles.filter((role) => spec.rows.some((row) => countOf(row, role) > 0));
  const share = (row: RoleMixRow, role: string) => {
    const total = totalOf(row);
    return total > 0 ? (countOf(row, role) / total) * 100 : 0;
  };
  const option: EChartsOption = {
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    legend: { top: 0, left: 0, itemWidth: 10, itemHeight: 10, textStyle: { color: spec.chrome.textSecondary } },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: unknown) => {
        const items = (Array.isArray(params) ? params : [params]) as { dataIndex: number; marker: string }[];
        const row = spec.rows[items[0]?.dataIndex ?? 0];
        if (!row) return '';
        const lines = roles
          .filter((role) => countOf(row, role) > 0)
          // One series per role, in `roles` order, so the item at a role's index carries its marker.
          .map((role) => {
            const marker = items[roles.indexOf(role)]?.marker ?? '';
            return `${marker}${spec.roleName(role)}: ${countOf(row, role)} (${share(row, role).toFixed(0)}%)`;
          });
        const head = row.note ? `<strong>${row.label}</strong> · ${row.note}` : `<strong>${row.label}</strong>`;
        return [head, ...lines].join('<br/>');
      },
    },
    xAxis: {
      type: 'value',
      max: 100,
      axisLabel: { formatter: '{value}%', color: spec.chrome.textMuted },
      splitLine: { lineStyle: { color: spec.chrome.gridline } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: spec.rows.map((row) => row.label),
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel: { color: spec.chrome.textSecondary, fontWeight: 600 },
    },
    series: roles.map((role) => ({
      name: spec.roleName(role),
      type: 'bar' as const,
      stack: 'mix',
      barWidth: 18,
      itemStyle: { color: spec.colors[role] },
      data: spec.rows.map((row) => share(row, role)),
    })),
  };
  return {
    option,
    tableHead: [spec.groupHeader, ...roles.map((role) => spec.roleName(role))],
    tableRows: spec.rows.map((row) => [
      row.note ? `${row.label} (${row.note})` : row.label,
      ...roles.map((role) => `${countOf(row, role)} (${share(row, role).toFixed(0)}%)`),
    ]),
  };
}
