import type { EChartsOption } from 'echarts';

import type { ChartChrome } from './chart-theme';

/**
 * Mark shapes every chart shares, applied by `app-chart` on top of the theme.
 *
 * The theme owns colours and chrome; this pass owns the geometry the theme cannot express:
 * thin bars rounded at their data end, 2px lines with straight segments, a surface-coloured
 * ring that separates touching marks (stacked segments, heatmap cells, donut slices, scatter
 * dots). A value a feature sets explicitly always wins, so a chart can still opt out.
 */

type Loose = Record<string, unknown>;

const BAR_MAX_WIDTH = 24;
/** Lines with more points than this show no markers until hovered. */
const MAX_MARKED_POINTS = 14;

const asArray = <T>(value: T | readonly T[] | undefined): readonly T[] =>
  value === undefined ? [] : Array.isArray(value) ? (value as readonly T[]) : [value as T];

const isObject = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function dataValues(data: unknown, horizontal: boolean): number[] {
  return asArray(data as unknown[]).flatMap((point) => {
    const value = isObject(point) ? point['value'] : point;
    const picked = Array.isArray(value) ? value[horizontal ? 0 : 1] : value;
    return typeof picked === 'number' ? [picked] : [];
  });
}

function shapeBar(series: Loose, option: Loose, chrome: ChartChrome): Loose {
  if (series['coordinateSystem'] === 'polar') {
    return series;
  }
  const yAxes = asArray(option['yAxis'] as Loose | Loose[] | undefined);
  const yAxis = yAxes[(series['yAxisIndex'] as number | undefined) ?? 0];
  const horizontal = isObject(yAxis) && yAxis['type'] === 'category';
  const stacked = series['stack'] !== undefined;
  const negative = dataValues(series['data'], horizontal).some((value) => value < 0);
  const radius = stacked ? 2 : negative ? 3 : horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0];
  const itemStyle = isObject(series['itemStyle']) ? series['itemStyle'] : {};
  const maxWidth = series['barMaxWidth'];
  return {
    ...series,
    ...(series['barWidth'] === undefined
      ? { barMaxWidth: typeof maxWidth === 'number' ? Math.min(maxWidth, BAR_MAX_WIDTH) : BAR_MAX_WIDTH }
      : {}),
    itemStyle: {
      borderRadius: radius,
      ...(stacked ? { borderColor: chrome.surface, borderWidth: 1 } : {}),
      ...itemStyle,
    },
  };
}

function shapeLine(series: Loose, chrome: ChartChrome): Loose {
  const points = asArray(series['data'] as unknown[]).length;
  return {
    ...series,
    smooth: series['smooth'] === true ? false : series['smooth'],
    showSymbol: series['showSymbol'] ?? points <= MAX_MARKED_POINTS,
    symbol: series['symbol'] ?? 'circle',
    symbolSize: series['symbolSize'] ?? 7,
    lineStyle: { width: 2, ...(isObject(series['lineStyle']) ? series['lineStyle'] : {}) },
    itemStyle: {
      borderColor: chrome.surface,
      borderWidth: 2,
      ...(isObject(series['itemStyle']) ? series['itemStyle'] : {}),
    },
  };
}

function ringed(series: Loose, chrome: ChartChrome, ring: Loose): Loose {
  return {
    ...series,
    itemStyle: {
      borderColor: chrome.surface,
      ...ring,
      ...(isObject(series['itemStyle']) ? series['itemStyle'] : {}),
    },
  };
}

function shapePie(series: Loose, chrome: ChartChrome): Loose {
  const radius = series['radius'];
  const donut =
    series['roseType'] !== undefined || Array.isArray(radius)
      ? {}
      : { radius: ['58%', (radius as string | number | undefined) ?? '78%'] };
  return ringed({ ...series, ...donut }, chrome, { borderWidth: 2, borderRadius: 4 });
}

function shapeSeries(series: unknown, option: Loose, chrome: ChartChrome): unknown {
  if (!isObject(series)) {
    return series;
  }
  switch (series['type']) {
    case 'bar':
      return shapeBar(series, option, chrome);
    case 'line':
      return shapeLine(series, chrome);
    case 'pie':
      return shapePie(series, chrome);
    case 'heatmap':
      return ringed(series, chrome, { borderWidth: 2, borderRadius: 3 });
    case 'scatter':
      return ringed(series, chrome, { borderWidth: 1 });
    default:
      return series;
  }
}

/** Returns `option` with the shared mark shapes applied. Pure: the input is not mutated. */
export function shapeChartOption(option: EChartsOption, chrome: ChartChrome): EChartsOption {
  const loose = option as Loose;
  if (loose['series'] === undefined) {
    return option;
  }
  const series = Array.isArray(loose['series'])
    ? (loose['series'] as unknown[]).map((entry) => shapeSeries(entry, loose, chrome))
    : shapeSeries(loose['series'], loose, chrome);
  return { ...loose, series } as EChartsOption;
}
