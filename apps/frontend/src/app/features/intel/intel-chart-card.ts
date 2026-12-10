import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { Chart } from '../../shared/components/chart/chart';
import type { IntelChartBuild } from './intel-charts';

let nextCardId = 0;

/**
 * One titled chart card: an 18px title, a one-line description of what the chart shows, the
 * chart with its table twin, or a quiet empty line when there is nothing to plot.
 *
 * Every Intel chart goes through this card, so titles, descriptions and empty states read the
 * same on every tab. Extra content (a callout, a footnote) can be projected under the chart.
 * `wide` makes the card span two columns of an `i-grid--3` (or every column with `full`).
 */
@Component({
  selector: 'app-intel-chart-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart],
  styleUrls: ['./intel-ui.css'],
  host: {
    '[class.i-span-2]': 'wide()',
    '[class.i-span-all]': 'full()',
  },
  template: `
    <section class="i-card h-full" [attr.aria-labelledby]="headingId">
      <div class="i-card__head">
        <div>
          <h2 class="i-card__title" [id]="headingId">{{ title() }}</h2>
          @if (hint()) {
            <p class="i-card__hint">{{ hint() }}</p>
          }
        </div>
      </div>
      @if (chart(); as c) {
        <app-chart
          [option]="c.option"
          [height]="height()"
          [stale]="stale()"
          [label]="title()"
          [tableHead]="c.tableHead"
          [tableRows]="c.tableRows"
        />
      } @else {
        <p class="i-empty">{{ empty() }}</p>
      }
      <ng-content />
    </section>
  `,
})
export class IntelChartCard {
  readonly title = input.required<string>();
  /** One line saying what the chart shows (and how to read it). */
  readonly hint = input('');
  readonly chart = input<IntelChartBuild | null>(null);
  readonly height = input('16rem');
  readonly stale = input(false);
  /** Shown instead of the chart when `chart` is null. */
  readonly empty = input('');
  readonly wide = input(false);
  readonly full = input(false);

  protected readonly headingId = `intel-chart-${++nextCardId}`;
}
