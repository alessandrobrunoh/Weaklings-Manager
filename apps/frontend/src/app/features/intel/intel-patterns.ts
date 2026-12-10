import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { IntelRhythmCell, IntelWinFactor } from '../../core/models/api.models';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { IntelChartCard } from './intel-chart-card';
import { buildRhythmChart } from './intel-charts';
import { IntelFormat } from './intel-format';

/** Fewer decided fights than this in a slot and its win rate is noise. */
export const MIN_DECIDED_FOR_SLOT = 3;

const FACTOR_LABELS: Readonly<Record<IntelWinFactor['key'], TranslationKey>> = {
  our_players: 'intel.patterns.factor.ourPlayers',
  enemy_players: 'intel.patterns.factor.enemyPlayers',
  item_power_gap: 'intel.patterns.factor.ipGap',
};

/** The slot with the best win rate among those with enough decided fights. */
export function bestSlot(cells: readonly IntelRhythmCell[]): IntelRhythmCell | null {
  return (
    cells
      .filter((cell) => cell.decided >= MIN_DECIDED_FOR_SLOT && cell.win_rate !== null)
      .sort((a, b) => (b.win_rate ?? 0) - (a.win_rate ?? 0) || b.fights - a.fights)[0] ?? null
  );
}

/** The slot with the most fights. */
export function busiestSlot(cells: readonly IntelRhythmCell[]): IntelRhythmCell | null {
  return [...cells].sort((a, b) => b.fights - a.fights || a.weekday - b.weekday || a.hour - b.hour)[0] ?? null;
}

/** Seven short weekday names, Monday first, in `locale`. */
export function weekdayNames(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, day) => format.format(new Date(Date.UTC(2024, 0, 1 + day))));
}

/**
 * When we fight: a weekday × hour punchcard (server time) with the busiest and the best slot
 * called out in the description. Used by the Mass tab.
 */
@Component({
  selector: 'app-intel-rhythm',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IntelChartCard],
  host: {
    '[class.i-span-2]': 'wide()',
  },
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
  `,
  template: `
    <app-intel-chart-card
      [title]="t('intel.patterns.rhythm')"
      [hint]="hint()"
      [chart]="chart()"
      height="15rem"
      [empty]="t('intel.ov.empty')"
    />
  `,
})
export class IntelRhythm {
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  private readonly fmt = inject(IntelFormat);

  readonly cells = input.required<readonly IntelRhythmCell[]>();
  readonly wide = input(false);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  private readonly weekdays = computed(() => weekdayNames(this.translate.locale()));

  protected readonly chart = computed(() => {
    const cells = this.cells();
    if (cells.length === 0) return null;
    const dark = this.theme.isDark();
    return buildRhythmChart({
      cells: cells.map((cell) => ({ weekday: cell.weekday, hour: cell.hour, fights: cell.fights, winRate: cell.win_rate })),
      weekdays: this.weekdays(),
      fightsName: this.t('intel.fights'),
      winRateName: this.t('intel.winRate'),
      weekdayHeader: this.t('intel.patterns.weekday'),
      hourHeader: this.t('intel.patterns.hour'),
      formatRate: (value) => this.fmt.pct(value),
      palette: chartPalette(dark),
      chrome: chartChrome(dark),
    });
  });

  protected readonly hint = computed(() => {
    const busiest = busiestSlot(this.cells());
    if (!busiest) return this.t('intel.patterns.rhythmHint');
    const best = bestSlot(this.cells());
    const busy = this.t('intel.patterns.busiest', { slot: this.slot(busiest), n: busiest.fights });
    return best
      ? `${busy} · ${this.t('intel.patterns.best', { slot: this.slot(best), rate: this.fmt.pct(best.win_rate) })}`
      : busy;
  });

  private slot(cell: IntelRhythmCell): string {
    return `${this.weekdays()[cell.weekday]} ${String(cell.hour).padStart(2, '0')}:00`;
  }
}

/** What our wins look like against our defeats: turnout and item-power gap. Used by the Fights tab. */
@Component({
  selector: 'app-intel-win-factors',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./intel-ui.css'],
  template: `
    <section class="i-card h-full" aria-labelledby="intel-factors">
      <div class="i-card__head">
        <div>
          <h2 class="i-card__title" id="intel-factors">{{ t('intel.patterns.factors') }}</h2>
          <p class="i-card__hint">{{ hint() }}</p>
        </div>
      </div>
      @if (hasFactors()) {
        <div class="i-table">
          <table class="table">
            <thead>
              <tr>
                <th scope="col"><span class="sr-only">{{ t('intel.patterns.factor') }}</span></th>
                <th scope="col" class="i-num">{{ t('intel.patterns.inWins') }}</th>
                <th scope="col" class="i-num">{{ t('intel.patterns.inLosses') }}</th>
              </tr>
            </thead>
            <tbody>
              @for (factor of factors(); track factor.key) {
                <tr>
                  <th scope="row">{{ t(factorLabel(factor.key)) }}</th>
                  <td class="i-num">{{ value(factor, factor.wins_avg) }}</td>
                  <td class="i-num">{{ value(factor, factor.losses_avg) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <p class="i-empty">{{ t('intel.patterns.factorsNone') }}</p>
      }
    </section>
  `,
})
export class IntelWinFactors {
  private readonly translate = inject(TranslateService);
  private readonly fmt = inject(IntelFormat);

  readonly factors = input.required<readonly IntelWinFactor[]>();

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);
  protected readonly factorLabel = (key: IntelWinFactor['key']) => FACTOR_LABELS[key];

  protected readonly hasFactors = computed(() => this.factors().some((f) => f.wins_sample > 0 && f.losses_sample > 0));

  protected readonly hint = computed(() => {
    const ours = this.factors().find((f) => f.key === 'our_players');
    return this.t('intel.patterns.factorsHint', { wins: ours?.wins_sample ?? 0, losses: ours?.losses_sample ?? 0 });
  });

  protected value(factor: IntelWinFactor, value: number | null): string {
    if (value === null) return '—';
    return factor.key === 'item_power_gap' ? this.fmt.signed(value, 0) : this.fmt.dec(value, 1);
  }
}
