import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { IntelOverview, IntelTotals } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Chart } from '../../shared/components/chart/chart';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { IntelChartCard } from './intel-chart-card';
import { buildPieChart, buildTrendChart, intelColors } from './intel-charts';
import { IntelFormat } from './intel-format';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelStats, type IntelStatItem } from './intel-stats';
import { OutcomeChip } from './outcome-chip';

type Direction = 'up' | 'down' | 'neutral';

/** A metric that moved enough against the previous period to be worth a line. */
interface Change {
  readonly id: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
  readonly delta: string;
  /** Which way the number moved. */
  readonly moved: 'up' | 'down';
  /** Whether that is good news, bad news, or just a fact. */
  readonly tone: 'good' | 'bad' | 'neutral';
}

/** Share of the previous value a metric has to move by before it counts as a change. */
const RELATIVE_THRESHOLD = 0.15;
/** Win rate moves by this many points before it counts as a change. */
const WIN_RATE_POINTS = 5;
/** Fewer decided fights than this and a win-rate swing is noise. */
const MIN_DECIDED_FOR_RATE = 3;

/**
 * Intel overview: how the guild is doing over the selected period, and what changed.
 *
 * Every figure comes from `GET /api/intel/overview`. Rates stay blank rather than showing 0%
 * when nothing was decided, and the previous period drives the deltas and the change list.
 * It stays a summary: when we fight and how many come is on Mass, what wins a fight is on
 * Fights, and the day-by-day kills are on Kills & deaths.
 */
@Component({
  selector: 'app-intel-overview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, EmptyState, ErrorState, Icon, IntelChartCard, IntelPeriod, IntelStats, Loading, OutcomeChip, RouterLink],
  styleUrls: ['./intel-ui.css'],
  template: `
    <div class="i-page">
      <div class="i-toolbar">
        <app-intel-period />
        @if (periodText()) {
          <p class="i-note i-note--small">{{ periodText() }}</p>
        }
      </div>

      @if (data(); as d) {
        <div class="i-page" [attr.aria-busy]="loading()" [class.i-busy]="loading()">
          @if (d.current.fights === 0) {
            <app-empty-state icon="swords" [message]="t('intel.ov.empty')" [hint]="t('intel.ov.emptyHint')" />
          } @else {
            <app-intel-stats [ariaLabel]="t('intel.ov.kpisAria')" [items]="stats()" />

            <div class="i-grid i-grid--3">
              <section class="i-card i-span-2" aria-labelledby="intel-ov-trend">
                <div class="i-card__head">
                  <div>
                    <h2 class="i-card__title" id="intel-ov-trend">{{ t('intel.ov.trend') }}</h2>
                    <p class="i-card__hint">{{ t('intel.ovx.trendHint') }}</p>
                  </div>
                </div>
                @if (trend(); as chart) {
                  <app-chart
                    [option]="chart.option"
                    height="16rem"
                    [stale]="loading()"
                    [label]="t('intel.ov.trendLabel')"
                    [tableHead]="chart.tableHead"
                    [tableRows]="chart.tableRows"
                  />
                }
              </section>

              <app-intel-chart-card
                [title]="t('intel.ovx.outcomes')"
                [hint]="t('intel.ovx.outcomesHint')"
                [chart]="outcomeChart()"
                [stale]="loading()"
                [empty]="t('intel.c.noData')"
              />
            </div>

            <div class="i-grid i-grid--2">
              <section class="i-card" aria-labelledby="intel-ov-changes">
                <div class="i-card__head">
                  <div>
                    <h2 class="i-card__title" id="intel-ov-changes">{{ t('intel.ov.changes') }}</h2>
                    <p class="i-card__hint">{{ t('intel.ov.changesHint') }}</p>
                  </div>
                </div>
                @if (d.previous === null) {
                  <p class="i-empty">{{ t('intel.ov.changesNoPrevious') }}</p>
                } @else if (changes().length === 0) {
                  <p class="i-empty">{{ t('intel.ov.changesNone') }}</p>
                } @else {
                  <ul class="i-rows">
                    @for (change of changes(); track change.id) {
                      <li class="i-row">
                        <div class="i-row__main">
                          <span class="i-row__title">{{ change.label }}</span>
                          <span class="i-row__meta">{{ change.from }} → {{ change.to }}</span>
                        </div>
                        <span class="i-row__value inline-flex items-center gap-1" [style.color]="toneColor(change.tone)">
                          <app-icon [name]="change.moved === 'up' ? 'chevron-up' : 'chevron-down'" size="0.875rem" />
                          <span class="sr-only">{{ change.moved === 'up' ? t('intel.ov.up') : t('intel.ov.down') }}</span>
                          {{ change.delta }}
                        </span>
                      </li>
                    }
                  </ul>
                }
              </section>

              <section class="i-card" aria-labelledby="intel-ov-opponents">
                <div class="i-card__head">
                  <div>
                    <h2 class="i-card__title" id="intel-ov-opponents">{{ t('intel.ov.topOpponents') }}</h2>
                    <p class="i-card__hint">{{ t('intel.ovx.opponentsHint') }}</p>
                  </div>
                </div>
                @if (d.top_opponents.length === 0) {
                  <p class="i-empty">{{ t('intel.ov.noOpponents') }}</p>
                } @else {
                  <div class="i-table">
                    <table class="table">
                      <thead>
                        <tr>
                          <th scope="col">{{ t('intel.col.opponent') }}</th>
                          <th scope="col" class="i-num">{{ t('intel.fights') }}</th>
                          <th scope="col" class="i-num">{{ t('intel.col.record') }}</th>
                          <th scope="col" class="i-num">{{ t('intel.winRate') }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        @for (row of d.top_opponents; track row.opponent) {
                          <tr>
                            <th scope="row">{{ row.opponent }}</th>
                            <td class="i-num">{{ fmt.int(row.fights) }}</td>
                            <td class="i-num i-muted">{{ row.wins }} / {{ row.losses }} / {{ row.draws }}</td>
                            <td class="i-num">{{ fmt.pct(row.win_rate) }}</td>
                          </tr>
                        }
                      </tbody>
                    </table>
                  </div>
                }
              </section>
            </div>

            <section class="i-section" aria-labelledby="intel-ov-recent">
              <div class="i-section__head">
                <div>
                  <h2 class="i-section__title" id="intel-ov-recent">{{ t('intel.ov.recent') }}</h2>
                  <p class="i-card__hint">{{ t('intel.ovx.recentHint') }}</p>
                </div>
                <a class="i-more" routerLink="/intel/fights" [queryParams]="period.queryParams()">
                  {{ t('intel.ov.allFights') }}
                  <app-icon name="arrow-right" size="1rem" />
                </a>
              </div>
              <div class="i-card">
                <div class="i-table">
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">{{ t('common.date') }}</th>
                        <th scope="col">{{ t('intel.col.opponent') }}</th>
                        <th scope="col">{{ t('intel.col.outcome') }}</th>
                        <th scope="col">{{ t('intel.col.comp') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.players') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.kd') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (fight of d.recent_fights; track fight.fight_id) {
                        <tr>
                          <td class="whitespace-nowrap">
                            <a class="i-link" [routerLink]="['/fights', fight.fight_id]">{{ fmt.dateTime(fight.started_at) }}</a>
                          </td>
                          <td>{{ fight.opponent ?? t('intel.unknownOpponent') }}</td>
                          <td><app-outcome-chip [outcome]="fight.outcome" /></td>
                          <td class="i-muted">{{ fight.comp_name ?? '—' }}</td>
                          <td class="i-num">{{ fmt.int(fight.our_players) }}</td>
                          <td class="i-num">{{ fmt.ratio(fight.kd_ratio) }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </div>
            </section>

            <div class="i-grid i-grid--2">
              <section class="i-card i-span-all" aria-labelledby="intel-ov-coverage">
                <div class="i-card__head">
                  <div>
                    <h2 class="i-card__title" id="intel-ov-coverage">{{ t('intel.ov.coverage') }}</h2>
                    <p class="i-card__hint">{{ t('intel.ovx.coverageHint') }}</p>
                  </div>
                </div>
                @if (coverageNotes().length === 0) {
                  <p class="i-callout i-callout--success">
                    <app-icon name="check" size="1rem" class="mt-0.5 shrink-0 i-good" />
                    <span>{{ t('intel.ov.coverageOk') }}</span>
                  </p>
                } @else {
                  <ul class="i-rows">
                    @for (note of coverageNotes(); track note) {
                      <li class="i-row i-row--start">
                        <app-icon name="info" size="1rem" class="shrink-0 i-faint" />
                        <span class="i-row__meta">{{ note }}</span>
                      </li>
                    }
                  </ul>
                }
              </section>
            </div>
          }
        </div>
      } @else if (failed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="reload()" />
      } @else {
        <app-loading [label]="t('common.loading')" />
      }
    </div>
  `,
})
export class IntelOverviewPage {
  private readonly intel = inject(IntelService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly data = signal<IntelOverview | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  private requestId = 0;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly periodText = computed(() => {
    const d = this.data();
    if (!d) {
      return '';
    }
    const to = this.fmt.date(d.period.to);
    return d.period.from
      ? this.t('intel.period.showing', { from: this.fmt.date(d.period.from), to })
      : this.t('intel.period.showingAll', { to });
  });

  protected readonly kpis = computed(() => {
    const d = this.data();
    if (!d) {
      return [];
    }
    const cur = d.current;
    const prev = d.previous;
    const f = this.fmt;
    const list: {
      id: string;
      label: string;
      value: string;
      sub?: string;
      delta?: string;
      direction: Direction;
      moved?: 'up' | 'down' | 'flat';
    }[] = [
      {
        id: 'fights',
        label: this.t('intel.fights'),
        value: f.int(cur.fights),
        sub: this.t('intel.ov.fightsSub', { n: cur.fights_with_stats }),
        ...this.deltaOf(prev, cur, (t) => t.fights, (n) => f.signed(n), false),
      },
      {
        id: 'win_rate',
        label: this.t('intel.winRate'),
        value: f.pct(cur.win_rate),
        sub: cur.decided > 0 ? this.t('intel.ov.decided', { n: cur.decided }) : this.t('intel.ov.noneDecided'),
        ...this.deltaOf(
          prev,
          cur,
          (t) => t.win_rate,
          (n) => this.t('intel.ov.pts', { n: f.signed(n, 1) }),
          true,
        ),
      },
      {
        id: 'kd',
        label: this.t('intel.kd'),
        value: f.ratio(cur.kd_ratio),
        sub: `${f.int(cur.kills)} / ${f.int(cur.deaths)}`,
        ...this.deltaOf(prev, cur, (t) => t.kd_ratio, (n) => f.signed(n, 2), true),
      },
      {
        id: 'kill_fame',
        label: this.t('intel.killFame'),
        value: f.compact(cur.kill_fame),
        sub: `${this.t('intel.col.deathFame')} ${f.compact(cur.death_fame)}`,
        ...this.deltaOf(prev, cur, (t) => t.kill_fame, (n) => `${n < 0 ? '-' : '+'}${f.compact(Math.abs(n))}`, true),
      },
      {
        id: 'players',
        label: this.t('intel.ov.avgPlayers'),
        value: f.dec(cur.avg_players, 1),
        ...this.deltaOf(prev, cur, (t) => t.avg_players, (n) => f.signed(n, 1), false),
      },
      {
        id: 'ip',
        label: this.t('intel.avgIp'),
        value: f.int(cur.avg_item_power),
        sub: cur.enemy_avg_item_power === null ? undefined : `${this.t('intel.enemy')} ${f.int(cur.enemy_avg_item_power)}`,
        ...this.deltaOf(prev, cur, (t) => t.avg_item_power, (n) => f.signed(n, 0), false),
      },
    ];
    if (cur.estimated_silver_lost !== null) {
      list.push({
        id: 'silver',
        label: this.t('intel.silverLost'),
        value: f.compact(cur.estimated_silver_lost),
        sub: this.t('intel.ov.silverSub'),
        direction: 'neutral',
      });
    }
    return list;
  });

  /** The KPIs as stat cards; the change against the previous period rides under the figure. */
  protected readonly stats = computed<readonly IntelStatItem[]>(() =>
    this.kpis().map((kpi) => ({
      label: kpi.label,
      value: kpi.value,
      hint: kpi.sub,
      delta: kpi.delta ? this.t('intel.ov.vsPrevious', { delta: kpi.delta }) : undefined,
      direction: kpi.direction,
      moved: kpi.moved,
    })),
  );

  protected readonly changes = computed<Change[]>(() => {
    const d = this.data();
    if (!d?.previous) {
      return [];
    }
    return this.collectChanges(d.previous, d.current);
  });

  protected readonly trend = computed(() => {
    const d = this.data();
    if (!d || d.weekly.length === 0) {
      return null;
    }
    const dark = this.theme.isDark();
    return buildTrendChart({
      points: d.weekly.map((week) => ({
        label: this.fmt.shortDate(week.week_start),
        bar: week.fights,
        line: week.win_rate,
      })),
      barName: this.t('intel.fights'),
      lineName: this.t('intel.winRate'),
      linePercent: true,
      weekHeader: this.t('intel.trends.week'),
      formatLine: (value) => this.fmt.pct(value),
      palette: chartPalette(dark),
      chrome: chartChrome(dark),
    });
  });

  /** How the period's fights ended, unknown outcomes included so the split adds up. */
  protected readonly outcomeChart = computed(() => {
    const cur = this.data()?.current;
    if (!cur || cur.fights === 0) {
      return null;
    }
    const dark = this.theme.isDark();
    const colors = intelColors(chartPalette(dark), chartChrome(dark));
    return buildPieChart({
      slices: [
        { name: this.t('intel.outcome.victory'), value: cur.wins, color: colors.win },
        { name: this.t('intel.outcome.defeat'), value: cur.losses, color: colors.loss },
        { name: this.t('intel.outcome.draw'), value: cur.draws, color: colors.draw },
        { name: this.t('intel.outcome.unknown'), value: cur.unknown, color: colors.chrome.gridline },
      ],
      nameHeader: this.t('intel.col.outcome'),
      valueHeader: this.t('intel.fights'),
      format: (value) => this.fmt.int(value),
      chrome: colors.chrome,
    });
  });

  protected readonly coverageNotes = computed<string[]>(() => {
    const q = this.data()?.data_quality;
    if (!q) {
      return [];
    }
    const notes: string[] = [];
    if (q.fights_without_stats > 0) {
      notes.push(this.t('intel.ov.noStats', { n: q.fights_without_stats }));
    }
    if (q.fights_unknown_outcome > 0) {
      notes.push(this.t('intel.ov.unknownOutcome', { n: q.fights_unknown_outcome }));
    }
    if (q.fights_without_comp > 0) {
      notes.push(this.t('intel.ov.noComp', { n: q.fights_without_comp }));
    }
    return notes;
  });

  constructor() {
    effect(() => {
      const query = this.period.query();
      untracked(() => void this.load(query));
    });
  }

  protected reload(): void {
    void this.load(this.period.query());
  }

  protected toneColor(tone: Change['tone']): string {
    if (tone === 'good') {
      return 'var(--color-success)';
    }
    return tone === 'bad' ? 'var(--color-error)' : 'var(--color-text-secondary)';
  }

  private async load(query: ReturnType<IntelPeriodState['query']>): Promise<void> {
    const id = ++this.requestId;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const overview = await firstValueFrom(this.intel.overview(query));
      if (id === this.requestId) {
        this.data.set(overview);
      }
    } catch {
      if (id === this.requestId) {
        this.failed.set(true);
        this.data.set(null);
      }
    } finally {
      if (id === this.requestId) {
        this.loading.set(false);
      }
    }
  }

  /**
   * Delta for a KPI. `higherIsBetter` decides whether a rise reads as good news; when it is false
   * the delta stays neutral (grey), since more fights or bigger fights are facts, not verdicts.
   * `moved` always says which way the number went, for the arrow.
   */
  private deltaOf(
    previous: IntelTotals | null,
    current: IntelTotals,
    pick: (totals: IntelTotals) => number | null,
    format: (diff: number) => string,
    higherIsBetter: boolean,
  ): { delta?: string; direction: Direction; moved?: 'up' | 'down' | 'flat' } {
    if (!previous || previous.fights === 0) {
      return { direction: 'neutral' };
    }
    const a = pick(previous);
    const b = pick(current);
    if (a === null || b === null) {
      return { direction: 'neutral' };
    }
    const diff = b - a;
    if (Math.abs(diff) < 1e-9) {
      return { delta: format(0), direction: 'neutral', moved: 'flat' };
    }
    const moved = diff > 0 ? 'up' : 'down';
    if (!higherIsBetter) {
      return { delta: format(diff), direction: 'neutral', moved };
    }
    return { delta: format(diff), direction: moved, moved };
  }

  private collectChanges(previous: IntelTotals, current: IntelTotals): Change[] {
    const f = this.fmt;
    const out: Change[] = [];

    if (
      previous.decided >= MIN_DECIDED_FOR_RATE &&
      current.decided >= MIN_DECIDED_FOR_RATE &&
      previous.win_rate !== null &&
      current.win_rate !== null &&
      Math.abs(current.win_rate - previous.win_rate) >= WIN_RATE_POINTS
    ) {
      const diff = current.win_rate - previous.win_rate;
      out.push({
        id: 'win_rate',
        label: this.t('intel.winRate'),
        from: f.pct(previous.win_rate),
        to: f.pct(current.win_rate),
        delta: this.t('intel.ov.pts', { n: f.signed(diff, 1) }),
        moved: diff > 0 ? 'up' : 'down',
        tone: diff > 0 ? 'good' : 'bad',
      });
    }

    const relative = (
      id: string,
      label: string,
      a: number | null,
      b: number | null,
      show: (n: number) => string,
      showDiff: (n: number) => string,
      good: 'up' | 'down' | 'neutral',
      minAbs: number,
    ): void => {
      if (a === null || b === null || a === 0) {
        return;
      }
      const diff = b - a;
      if (Math.abs(diff) < minAbs || Math.abs(diff) / Math.abs(a) < RELATIVE_THRESHOLD) {
        return;
      }
      const moved = diff > 0 ? 'up' : 'down';
      out.push({
        id,
        label,
        from: show(a),
        to: show(b),
        delta: showDiff(diff),
        moved,
        tone: good === 'neutral' ? 'neutral' : good === moved ? 'good' : 'bad',
      });
    };

    relative('fights', this.t('intel.fights'), previous.fights, current.fights, (n) => f.int(n), (n) => f.signed(n), 'neutral', 3);
    relative('kd', this.t('intel.kd'), previous.kd_ratio, current.kd_ratio, (n) => f.ratio(n), (n) => f.signed(n, 2), 'up', 0.1);
    relative('kill_fame', this.t('intel.killFame'), previous.kill_fame, current.kill_fame, (n) => f.compact(n), (n) => `${n < 0 ? '-' : '+'}${f.compact(Math.abs(n))}`, 'up', 1);
    relative('death_fame', this.t('intel.col.deathFame'), previous.death_fame, current.death_fame, (n) => f.compact(n), (n) => `${n < 0 ? '-' : '+'}${f.compact(Math.abs(n))}`, 'down', 1);
    relative('players', this.t('intel.ov.avgPlayers'), previous.avg_players, current.avg_players, (n) => f.dec(n, 1), (n) => f.signed(n, 1), 'neutral', 1);
    return out;
  }
}
