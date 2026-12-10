import { describe, expect, it } from 'vitest';
import type { EChartsOption } from 'echarts';

import { shapeChartOption } from './chart-shape';
import { chartChrome } from './chart-theme';

const chrome = chartChrome(true);

type Loose = Record<string, unknown>;
const seriesOf = (option: EChartsOption): Loose[] => (option as Loose)['series'] as Loose[];

describe('shapeChartOption', () => {
  it('rounds the data end of vertical and horizontal bars and caps their width', () => {
    const vertical = seriesOf(
      shapeChartOption(
        { xAxis: { type: 'category' }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [1, 2] }] },
        chrome,
      ),
    )[0];
    expect(vertical['barMaxWidth']).toBe(24);
    expect((vertical['itemStyle'] as Loose)['borderRadius']).toEqual([4, 4, 0, 0]);

    const horizontal = seriesOf(
      shapeChartOption(
        {
          xAxis: { type: 'value' },
          yAxis: { type: 'category' },
          series: [{ type: 'bar', data: [3], barMaxWidth: 40 }],
        },
        chrome,
      ),
    )[0];
    expect(horizontal['barMaxWidth']).toBe(24);
    expect((horizontal['itemStyle'] as Loose)['borderRadius']).toEqual([0, 4, 4, 0]);
  });

  it('gives stacked segments a surface gap and diverging bars a symmetric radius', () => {
    const [stacked, diverging] = seriesOf(
      shapeChartOption(
        {
          xAxis: { type: 'category' },
          yAxis: { type: 'value' },
          series: [
            { type: 'bar', stack: 'a', data: [1] },
            { type: 'bar', data: [-2, 3] },
          ],
        },
        chrome,
      ),
    );
    expect(stacked['itemStyle']).toMatchObject({ borderRadius: 2, borderColor: chrome.surface });
    expect((diverging['itemStyle'] as Loose)['borderRadius']).toBe(3);
  });

  it('keeps what a feature set explicitly', () => {
    const bar = seriesOf(
      shapeChartOption(
        { yAxis: { type: 'value' }, series: [{ type: 'bar', barWidth: 40, itemStyle: { borderRadius: 0 } }] },
        chrome,
      ),
    )[0];
    expect(bar['barMaxWidth']).toBeUndefined();
    expect((bar['itemStyle'] as Loose)['borderRadius']).toBe(0);
  });

  it('straightens lines and hides markers on long series', () => {
    const line = seriesOf(
      shapeChartOption({ series: [{ type: 'line', smooth: true, data: Array.from({ length: 30 }, () => 1) }] }, chrome),
    )[0];
    expect(line['smooth']).toBe(false);
    expect(line['showSymbol']).toBe(false);
    expect((line['lineStyle'] as Loose)['width']).toBe(2);
  });

  it('turns a full pie into a ringed donut', () => {
    const pie = seriesOf(shapeChartOption({ series: [{ type: 'pie', data: [] }] }, chrome))[0];
    expect(pie['radius']).toEqual(['58%', '78%']);
    expect(pie['itemStyle']).toMatchObject({ borderColor: chrome.surface, borderWidth: 2 });
  });

  it('does not mutate the input', () => {
    const input: EChartsOption = { series: [{ type: 'bar', data: [1] }] };
    shapeChartOption(input, chrome);
    expect((seriesOf(input)[0] as Loose)['barMaxWidth']).toBeUndefined();
  });
});
