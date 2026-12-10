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
 * When we fight: a weekday × hour punchcard, one dot per slot sized by fight count, so the busy
 * evenings stand out at a glance. A scatter rather than a heatmap: the app's ECharts runtime
 * registers bar, line, pie and scatter only. The win rate rides in the tooltip and the table twin
 * instead of a second colour scale, which would make each dot encode two things at once.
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
      boundaryGap: true,
      axisTick: { show: false },
      axisLine: { show: false },
      splitLine: { show: true, lineStyle: { color: chrome.gridline } },
      axisLabel: { ...axisLabel, interval: 2 },
    },
    yAxis: {
      type: 'category',
      data: [...spec.weekdays],
      inverse: true,
      axisTick: { show: false },
      axisLine: { show: false },
      splitLine: { show: true, lineStyle: { color: chrome.gridline } },
      axisLabel,
    },
    series: [
      {
        type: 'scatter',
        name: spec.fightsName,
        data: cells.map((cell) => [cell.hour, cell.weekday, cell.fights]),
        symbolSize: (value: number[]) => 6 + Math.sqrt(value[2] / max) * 18,
        itemStyle: { color: palette.fights, opacity: 0.85 },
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

/* ------------------------------------------------------------------------------------------ */
/* Generic builders: every Intel chart is one of these, so marks, tooltips and table twins     */
/* read the same everywhere.                                                                   */
/* ------------------------------------------------------------------------------------------ */

/** The colours an Intel chart needs, resolved once per theme. */
export interface IntelColors {
  readonly palette: ChartPalette;
  readonly chrome: ChartChrome;
  /** Victories: the validated "recovery" green. */
  readonly win: string;
  /** Defeats: the validated "them" red. */
  readonly loss: string;
  /** Draws and unknowns: recessive grey. */
  readonly draw: string;
}

export function intelColors(palette: ChartPalette, chrome: ChartChrome): IntelColors {
  return { palette, chrome, win: palette.regearPaid, loss: palette.enemy, draw: chrome.axis };
}

/** Formats a number for a table twin or a tooltip; null renders as an em dash. */
export type ValueFormat = (value: number | null) => string;

const plain: ValueFormat = (value) => (value === null ? '—' : String(Math.round(value * 100) / 100));

/** A column appended to a chart's table twin (and its tooltip), one value per category. */
export interface ExtraColumn {
  readonly header: string;
  readonly values: readonly string[];
}

export interface BarSeriesSpec {
  readonly name: string;
  readonly data: readonly (number | null)[];
  readonly color: string;
  /** Series sharing a stack id are stacked. */
  readonly stack?: string;
}

export interface BarChartSpec {
  readonly categories: readonly string[];
  readonly series: readonly BarSeriesSpec[];
  readonly categoryHeader: string;
  /** Bars grow to the right, categories down the side (long labels such as names). */
  readonly horizontal?: boolean;
  /** Value axis fixed to 0–100 with a % suffix. */
  readonly percent?: boolean;
  /** Show absolute values in tooltip and table (a diverging chart plots deaths below zero). */
  readonly absolute?: boolean;
  readonly format?: ValueFormat;
  readonly extra?: readonly ExtraColumn[];
  readonly chrome: ChartChrome;
}

/** Bars: one or more series over categories, grouped or stacked, vertical or horizontal. */
export function buildBarChart(spec: BarChartSpec): IntelChartBuild {
  const format = spec.format ?? plain;
  const show = (value: number | null) => format(value === null ? null : spec.absolute ? Math.abs(value) : value);
  const axisLabel = { color: spec.chrome.textMuted, fontSize: 12 };
  const valueAxis = {
    type: 'value' as const,
    ...(spec.percent ? { min: 0, max: 100 } : {}),
    axisLabel: {
      ...axisLabel,
      formatter: (value: number) => (spec.percent ? `${value}%` : spec.absolute ? String(Math.abs(value)) : compactAxis(value)),
    },
    splitLine: { lineStyle: { color: spec.chrome.gridline } },
  };
  const categoryAxis = {
    type: 'category' as const,
    data: [...spec.categories],
    axisTick: { show: false },
    axisLabel: spec.horizontal
      ? { color: spec.chrome.textSecondary, fontSize: 12, width: 120, overflow: 'truncate' as const }
      : { ...axisLabel, hideOverlap: true },
    ...(spec.horizontal ? { inverse: true } : {}),
  };
  const legend = spec.series.length > 1;
  const option: EChartsOption = {
    aria: { enabled: true },
    grid: { left: 8, right: 16, top: legend ? 32 : 12, bottom: 8, containLabel: true },
    ...(legend
      ? { legend: { top: 0, left: 0, itemWidth: 10, itemHeight: 10, textStyle: { color: spec.chrome.textSecondary } } }
      : {}),
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: unknown) => {
        const items = (Array.isArray(params) ? params : [params]) as { dataIndex: number; marker: string; seriesName: string; value: number | null }[];
        const index = items[0]?.dataIndex ?? 0;
        const lines = items.map((item) => `${item.marker}${item.seriesName}: ${show(item.value ?? null)}`);
        const extra = (spec.extra ?? []).map((column) => `${column.header}: ${column.values[index] ?? '—'}`);
        return [`<strong>${spec.categories[index] ?? ''}</strong>`, ...lines, ...extra].join('<br/>');
      },
    },
    xAxis: spec.horizontal ? valueAxis : categoryAxis,
    yAxis: spec.horizontal ? categoryAxis : valueAxis,
    series: spec.series.map((series) => ({
      type: 'bar' as const,
      name: series.name,
      data: [...series.data],
      itemStyle: { color: series.color },
      ...(series.stack ? { stack: series.stack } : {}),
    })),
  };
  return {
    option,
    tableHead: [spec.categoryHeader, ...spec.series.map((series) => series.name), ...(spec.extra ?? []).map((c) => c.header)],
    tableRows: spec.categories.map((category, index) => [
      category,
      ...spec.series.map((series) => show(series.data[index] ?? null)),
      ...(spec.extra ?? []).map((column) => column.values[index] ?? '—'),
    ]),
  };
}

/** Axis labels in thousands / millions, so long fame figures fit. */
function compactAxis(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
  if (abs >= 10_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

/** One group of fights and our record in it, for {@link buildRecordChart}. */
export interface RecordRow {
  readonly label: string;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly winRate: number | null;
}

export interface RecordChartSpec {
  readonly rows: readonly RecordRow[];
  readonly categoryHeader: string;
  readonly names: { readonly wins: string; readonly losses: string; readonly draws: string; readonly winRate: string };
  readonly formatRate: ValueFormat;
  readonly horizontal?: boolean;
  readonly colors: IntelColors;
}

/** Wins, losses and draws stacked per group; the win rate rides in the tooltip and the table. */
export function buildRecordChart(spec: RecordChartSpec): IntelChartBuild {
  const { rows, colors } = spec;
  const withDraws = rows.some((row) => row.draws > 0);
  return buildBarChart({
    categories: rows.map((row) => row.label),
    categoryHeader: spec.categoryHeader,
    horizontal: spec.horizontal,
    chrome: colors.chrome,
    format: (value) => (value === null ? '—' : String(value)),
    series: [
      { name: spec.names.wins, data: rows.map((row) => row.wins), color: colors.win, stack: 'record' },
      { name: spec.names.losses, data: rows.map((row) => row.losses), color: colors.loss, stack: 'record' },
      ...(withDraws ? [{ name: spec.names.draws, data: rows.map((row) => row.draws), color: colors.draw, stack: 'record' }] : []),
    ],
    extra: [{ header: spec.names.winRate, values: rows.map((row) => spec.formatRate(row.winRate)) }],
  });
}

export interface ScatterPoint {
  readonly label: string;
  readonly x: number;
  readonly y: number;
}

export interface ScatterChartSpec {
  readonly points: readonly ScatterPoint[];
  readonly labelHeader: string;
  readonly xName: string;
  readonly yName: string;
  readonly formatX: ValueFormat;
  readonly formatY: ValueFormat;
  readonly xPercent?: boolean;
  readonly yPercent?: boolean;
  readonly color: string;
  readonly chrome: ChartChrome;
}

/** One dot per member (or fight); the label is in the tooltip and the table twin. */
export function buildScatterChart(spec: ScatterChartSpec): IntelChartBuild {
  const axisLabel = { color: spec.chrome.textMuted, fontSize: 12 };
  const axis = (name: string, percent: boolean | undefined, location: 'middle' | 'end') => ({
    type: 'value' as const,
    name,
    nameLocation: location,
    nameGap: location === 'middle' ? 28 : 10,
    nameTextStyle: { color: spec.chrome.textSecondary, fontSize: 12, fontWeight: 600 },
    scale: !percent,
    ...(percent ? { min: 0, max: 100 } : {}),
    axisLabel: { ...axisLabel, formatter: (value: number) => (percent ? `${value}%` : compactAxis(value)) },
    splitLine: { lineStyle: { color: spec.chrome.gridline } },
  });
  const option: EChartsOption = {
    aria: { enabled: true },
    grid: { left: 12, right: 24, top: 32, bottom: 32, containLabel: true },
    tooltip: {
      trigger: 'item',
      formatter: (params: unknown) => {
        const index = (params as { dataIndex: number }).dataIndex;
        const point = spec.points[index];
        if (!point) return '';
        return `<strong>${point.label}</strong><br/>${spec.xName}: ${spec.formatX(point.x)}<br/>${spec.yName}: ${spec.formatY(point.y)}`;
      },
    },
    xAxis: axis(spec.xName, spec.xPercent, 'middle'),
    yAxis: axis(spec.yName, spec.yPercent, 'end'),
    series: [
      {
        type: 'scatter',
        name: spec.yName,
        data: spec.points.map((point) => [point.x, point.y]),
        symbolSize: 10,
        itemStyle: { color: spec.color, opacity: 0.8 },
      },
    ],
  };
  return {
    option,
    tableHead: [spec.labelHeader, spec.xName, spec.yName],
    tableRows: spec.points.map((point) => [point.label, spec.formatX(point.x), spec.formatY(point.y)]),
  };
}

export interface LineSeriesSpec {
  readonly name: string;
  readonly data: readonly (number | null)[];
  readonly color: string;
  /** Shade the area under the line. */
  readonly area?: boolean;
}

export interface LineChartSpec {
  readonly categories: readonly string[];
  readonly series: readonly LineSeriesSpec[];
  readonly categoryHeader: string;
  readonly percent?: boolean;
  readonly format?: ValueFormat;
  readonly chrome: ChartChrome;
}

/** Lines over an ordered axis (weeks, fights, minutes). Gaps stay gaps. */
export function buildLineChart(spec: LineChartSpec): IntelChartBuild {
  const format = spec.format ?? plain;
  const axisLabel = { color: spec.chrome.textMuted, fontSize: 12 };
  const legend = spec.series.length > 1;
  const option: EChartsOption = {
    aria: { enabled: true },
    grid: { left: 8, right: 16, top: legend ? 32 : 12, bottom: 8, containLabel: true },
    ...(legend
      ? { legend: { top: 0, left: 0, itemWidth: 10, itemHeight: 10, textStyle: { color: spec.chrome.textSecondary } } }
      : {}),
    tooltip: {
      trigger: 'axis',
      formatter: (params: unknown) => {
        const items = (Array.isArray(params) ? params : [params]) as { dataIndex: number; marker: string; seriesName: string; value: number | null }[];
        const index = items[0]?.dataIndex ?? 0;
        return [`<strong>${spec.categories[index] ?? ''}</strong>`, ...items.map((item) => `${item.marker}${item.seriesName}: ${format(item.value ?? null)}`)].join('<br/>');
      },
    },
    xAxis: { type: 'category', data: [...spec.categories], boundaryGap: false, axisLabel: { ...axisLabel, hideOverlap: true } },
    yAxis: {
      type: 'value',
      ...(spec.percent ? { min: 0, max: 100 } : { scale: true }),
      axisLabel: { ...axisLabel, formatter: (value: number) => (spec.percent ? `${value}%` : compactAxis(value)) },
      splitLine: { lineStyle: { color: spec.chrome.gridline } },
    },
    series: spec.series.map((series) => ({
      type: 'line' as const,
      name: series.name,
      data: [...series.data],
      connectNulls: false,
      itemStyle: { color: series.color },
      lineStyle: { color: series.color },
      ...(series.area ? { areaStyle: { color: series.color, opacity: 0.12 } } : {}),
    })),
  };
  return {
    option,
    tableHead: [spec.categoryHeader, ...spec.series.map((series) => series.name)],
    tableRows: spec.categories.map((category, index) => [category, ...spec.series.map((series) => format(series.data[index] ?? null))]),
  };
}

export interface PieSlice {
  readonly name: string;
  readonly value: number;
  readonly color: string;
}

export interface PieChartSpec {
  readonly slices: readonly PieSlice[];
  readonly nameHeader: string;
  readonly valueHeader: string;
  readonly format?: ValueFormat;
  readonly chrome: ChartChrome;
}

/** A donut for a part-to-whole split with few parts (outcomes, guild shares). */
export function buildPieChart(spec: PieChartSpec): IntelChartBuild {
  const format = spec.format ?? plain;
  const slices = spec.slices.filter((slice) => slice.value > 0);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const share = (value: number) => (total > 0 ? `${Math.round((value / total) * 100)}%` : '—');
  const option: EChartsOption = {
    aria: { enabled: true },
    legend: { bottom: 0, left: 'center', itemWidth: 10, itemHeight: 10, textStyle: { color: spec.chrome.textSecondary } },
    tooltip: {
      trigger: 'item',
      formatter: (params: unknown) => {
        const p = params as { name: string; value: number; marker: string };
        return `${p.marker}<strong>${p.name}</strong>: ${format(p.value)} (${share(p.value)})`;
      },
    },
    series: [
      {
        type: 'pie',
        radius: ['48%', '72%'],
        center: ['50%', '45%'],
        avoidLabelOverlap: true,
        label: { show: false },
        itemStyle: { borderColor: spec.chrome.surface, borderWidth: 2 },
        data: slices.map((slice) => ({ name: slice.name, value: slice.value, itemStyle: { color: slice.color } })),
      },
    ],
  };
  return {
    option,
    tableHead: [spec.nameHeader, spec.valueHeader, '%'],
    tableRows: slices.map((slice) => [slice.name, format(slice.value), share(slice.value)]),
  };
}

/** A categorical colour for the n-th series where no entity colour applies (rivals, guilds). */
export function seriesColor(palette: ChartPalette, index: number): string {
  const cycle = [palette.lootIn, palette.outflow, palette.regearPaid, palette.silverLost, palette.fights, palette.events];
  return cycle[index % cycle.length];
}
