import type { EChartsOption } from 'echarts';

import type { ChartTableRow } from '../../shared/components/chart/chart';
import type { ChartChrome, ChartPalette } from '../../shared/components/chart/chart-theme';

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
