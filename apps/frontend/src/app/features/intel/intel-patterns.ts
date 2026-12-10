import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { IntelRhythmCell, IntelSession, IntelWinFactor } from '../../core/models/api.models';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Chart } from '../../shared/components/chart/chart';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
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
 * How the guild plays: when it fights (weekday × hour), what its wins and
 * defeats look like, and its recent sessions. All three come from the overview
 * response; nothing is re-derived here beyond picking the slots to call out.
 */
@Component({
  selector: 'app-intel-patterns',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, EmptyState],
  styleUrls: ['./intel-ui.css'],
  host: { class: 'i-page' },
  template: `
    <div class="i-grid i-grid--3">
      <section class="i-card i-span-2" aria-labelledby="intel-rhythm">
        <div class="i-card__head">
          <div>
            <h2 class="i-card__title" id="intel-rhythm">{{ t('intel.patterns.rhythm') }}</h2>
            <p class="i-card__hint">{{ rhythmHint() }}</p>
          </div>
        </div>
        @if (rhythm(); as chart) {
          <app-chart
            [option]="chart.option"
            height="15rem"
            [label]="t('intel.patterns.rhythmLabel')"
            [tableHead]="chart.tableHead"
            [tableRows]="chart.tableRows"
          />
        } @else {
          <app-empty-state compact [message]="t('intel.ov.empty')" />
        }
      </section>

      <section class="i-card" aria-labelledby="intel-factors">
        <div class="i-card__head">
          <div>
            <h2 class="i-card__title" id="intel-factors">{{ t('intel.patterns.factors') }}</h2>
            <p class="i-card__hint">{{ factorsHint() }}</p>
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
                    <td class="i-num">{{ factorValue(factor, factor.wins_avg) }}</td>
                    <td class="i-num">{{ factorValue(factor, factor.losses_avg) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <p class="i-empty">{{ t('intel.patterns.factorsNone') }}</p>
        }
      </section>
    </div>

    <section class="i-section" aria-labelledby="intel-sessions">
      <div class="i-section__head">
        <h2 class="i-section__title" id="intel-sessions">{{ t('intel.patterns.sessions') }}</h2>
        <p class="i-note i-note--small">
          {{ t('intel.patterns.sessionsHint', { shown: sessions().length, total: sessionCount() }) }}
        </p>
      </div>
      <div class="i-card">
        @if (sessions().length > 0) {
          <div class="i-table">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">{{ t('common.date') }}</th>
                  <th scope="col">{{ t('intel.patterns.window') }}</th>
                  <th scope="col" class="i-num">{{ t('intel.fights') }}</th>
                  <th scope="col" class="i-num">{{ t('intel.col.record') }}</th>
                  <th scope="col" class="i-num">{{ t('intel.kd') }}</th>
                  <th scope="col" class="i-num">{{ t('intel.patterns.peak') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (session of sessions(); track session.started_at) {
                  <tr>
                    <td class="whitespace-nowrap font-semibold">{{ fmt.date(session.started_at) }}</td>
                    <td class="whitespace-nowrap i-muted">{{ window(session) }}</td>
                    <td class="i-num">{{ fmt.int(session.fights) }}</td>
                    <td class="i-num i-muted">{{ session.wins }} / {{ session.losses }} / {{ session.draws }}</td>
                    <td class="i-num">{{ kd(session) }}</td>
                    <td class="i-num">{{ fmt.int(session.peak_players) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <app-empty-state compact [message]="t('intel.ov.empty')" />
        }
      </div>
    </section>
  `,
})
export class IntelPatterns {
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);

  readonly cells = input.required<readonly IntelRhythmCell[]>();
  readonly factors = input.required<readonly IntelWinFactor[]>();
  readonly sessions = input.required<readonly IntelSession[]>();
  readonly sessionCount = input.required<number>();

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);
  protected readonly factorLabel = (key: IntelWinFactor['key']) => FACTOR_LABELS[key];

  private readonly weekdays = computed(() => weekdayNames(this.translate.locale()));

  protected readonly rhythm = computed(() => {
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

  protected readonly rhythmHint = computed(() => {
    const busiest = busiestSlot(this.cells());
    if (!busiest) return this.t('intel.patterns.rhythmHint');
    const best = bestSlot(this.cells());
    const busy = this.t('intel.patterns.busiest', { slot: this.slot(busiest), n: busiest.fights });
    return best
      ? `${busy} · ${this.t('intel.patterns.best', { slot: this.slot(best), rate: this.fmt.pct(best.win_rate) })}`
      : busy;
  });

  protected readonly hasFactors = computed(() => this.factors().some((f) => f.wins_sample > 0 && f.losses_sample > 0));

  protected readonly factorsHint = computed(() => {
    const ours = this.factors().find((f) => f.key === 'our_players');
    return this.t('intel.patterns.factorsHint', { wins: ours?.wins_sample ?? 0, losses: ours?.losses_sample ?? 0 });
  });

  protected factorValue(factor: IntelWinFactor, value: number | null): string {
    if (value === null) return '—';
    return factor.key === 'item_power_gap' ? this.fmt.signed(value, 0) : this.fmt.dec(value, 1);
  }

  protected window(session: IntelSession): string {
    // 24-hour clock, like the heatmap's hour axis: server times read the same everywhere.
    const time = new Intl.DateTimeFormat(this.translate.locale(), {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'UTC',
    });
    const from = time.format(new Date(session.started_at));
    const to = time.format(new Date(session.last_fight_at));
    return from === to ? `${from} UTC` : `${from}–${to} UTC`;
  }

  protected kd(session: IntelSession): string {
    if (session.kills === 0 && session.deaths === 0) return '—';
    return this.fmt.ratio(session.deaths > 0 ? session.kills / session.deaths : session.kills);
  }

  private slot(cell: IntelRhythmCell): string {
    return `${this.weekdays()[cell.weekday]} ${String(cell.hour).padStart(2, '0')}:00`;
  }
}
