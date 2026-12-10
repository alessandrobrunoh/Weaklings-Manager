import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import type { EChartsOption } from 'echarts';
import { firstValueFrom } from 'rxjs';

import type {
  FightLead,
  FightMomentumVerdict,
  FightTimeline,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Chart, type ChartTableRow } from '../../shared/components/chart/chart';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';

type ChipTone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

const VERDICT_TONE: Record<FightMomentumVerdict, ChipTone> = {
  no_data: 'neutral',
  dominant: 'success',
  comeback: 'success',
  ahead: 'success',
  back_and_forth: 'warning',
  even: 'neutral',
  behind: 'error',
  collapse: 'error',
  outclassed: 'error',
};

/**
 * How a fight swung, minute by minute: the running fame lead, the fame traded each minute,
 * who led each phase, and the fight's shape in one word (comeback, collapse, dominant...).
 *
 * Loads `GET /api/fight-analytics/{fightId}/timeline` on its own, so the fight page only has
 * to place it.
 */
@Component({
  selector: 'app-fight-momentum',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, ErrorState, Loading, StatusChip, SummaryBand],
  styles: `
    :host {
      display: block;
    }
    .momentum-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-bottom: 0.75rem;
    }
    .verdict {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 0;
    }
    .phases {
      display: flex;
      width: 100%;
      height: 0.5rem;
      margin: 0.75rem 0 0.25rem;
      overflow: hidden;
      border-radius: var(--radius-full);
      background: var(--color-border);
    }
    .phase {
      height: 100%;
    }
    .phase-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem 1rem;
    }
  `,
  template: `
    <section class="card p-4" aria-labelledby="fight-momentum-title">
      <div class="momentum-head">
        <div class="verdict">
          <h2 id="fight-momentum-title" class="section-title">{{ t('fights.momentum.title') }}</h2>
          @if (timeline(); as data) {
            <p class="hint">{{ verdictText() }}</p>
          }
        </div>
        @if (timeline(); as data) {
          <app-status-chip
            [value]="data.summary.verdict"
            [label]="t(verdictKey(data.summary.verdict))"
            [toneOverride]="verdictTone()"
          />
        }
      </div>

      @if (loading()) {
        <app-loading variant="lines" [rows]="4" [label]="t('common.loading')" />
      } @else if (failed()) {
        <app-error-state [retryLabel]="t('common.retry')" (retry)="load()" />
      } @else if (timeline(); as data) {
        @if (data.minutes.length === 0) {
          <p class="hint py-8 text-center">{{ t('fights.momentum.empty') }}</p>
        } @else {
          <app-summary-band [ariaLabel]="t('fights.momentum.kpisAria')" [items]="summaryItems()" />

          <div class="phases" role="img" [attr.aria-label]="t('fights.momentum.phasesAria')">
            @for (phase of phaseBars(); track phase.start) {
              <span
                class="phase"
                [style.width.%]="phase.width"
                [style.background]="phase.color"
                [attr.title]="phase.title"
              ></span>
            }
          </div>
          <div class="phase-legend hint">
            <span>{{ t('fights.momentum.legendOurs') }}</span>
            <span>{{ t('fights.momentum.legendTheirs') }}</span>
          </div>

          <app-chart
            class="mt-3 block"
            [option]="chartOption()"
            height="17rem"
            [label]="t('fights.momentum.chartAria')"
            [tableHead]="tableHead()"
            [tableRows]="tableRows()"
          />
        }
      }
    </section>
  `,
})
export class FightMomentum {
  private readonly api = inject(ApiService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);

  /** Canonical fight id. */
  readonly fightId = input.required<number>();

  protected readonly t = this.translate.t.bind(this.translate);
  protected readonly timeline = signal<FightTimeline | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  private requestSeq = 0;

  private readonly palette = computed(() => chartPalette(this.theme.isDark()));
  private readonly chrome = computed(() => chartChrome(this.theme.isDark()));

  constructor() {
    effect(() => {
      this.fightId();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    const id = this.fightId();
    const seq = ++this.requestSeq;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const data = await firstValueFrom(
        this.api.get<FightTimeline>(`api/fight-analytics/${id}/timeline`),
      );
      if (seq === this.requestSeq) this.timeline.set(data);
    } catch {
      if (seq === this.requestSeq) {
        this.timeline.set(null);
        this.failed.set(true);
      }
    } finally {
      if (seq === this.requestSeq) this.loading.set(false);
    }
  }

  protected verdictKey(verdict: FightMomentumVerdict): TranslationKey {
    return `fights.momentum.verdict.${verdict}` as TranslationKey;
  }

  protected readonly verdictTone = computed<ChipTone>(() => {
    const verdict = this.timeline()?.summary.verdict ?? 'no_data';
    return VERDICT_TONE[verdict];
  });

  /** One sentence telling the story of the curve. */
  protected readonly verdictText = computed(() => {
    const summary = this.timeline()?.summary;
    if (!summary || summary.verdict === 'no_data') return this.t('fights.momentum.empty');
    return this.t(`fights.momentum.story.${summary.verdict}` as TranslationKey, {
      share: this.formatPercent(summary.leading_share),
      lead: this.formatCompact(summary.peak_lead),
      leadMinute: this.minuteLabel(summary.peak_lead_minute),
      deficit: this.formatCompact(Math.abs(summary.peak_deficit)),
      deficitMinute: this.minuteLabel(summary.peak_deficit_minute),
      changes: summary.lead_changes,
    });
  });

  protected readonly summaryItems = computed<SummaryItem[]>(() => {
    const summary = this.timeline()?.summary;
    if (!summary) return [];
    const signed = (value: number) => (value > 0 ? `+${this.formatCompact(value)}` : this.formatCompact(value));
    return [
      {
        label: this.t('fights.momentum.leadingShare'),
        value: this.formatPercent(summary.leading_share),
        hint: this.t('fights.momentum.minutesOf', {
          leading: summary.minutes_leading,
          total: summary.minutes,
        }),
      },
      {
        label: this.t('fights.momentum.peakLead'),
        value: summary.peak_lead > 0 ? `+${this.formatCompact(summary.peak_lead)}` : '—',
        hint: this.minuteLabel(summary.peak_lead_minute),
        tone: summary.peak_lead > 0 ? 'success' : 'default',
      },
      {
        label: this.t('fights.momentum.peakDeficit'),
        value: summary.peak_deficit < 0 ? this.formatCompact(summary.peak_deficit) : '—',
        hint: this.minuteLabel(summary.peak_deficit_minute),
        tone: summary.peak_deficit < 0 ? 'danger' : 'default',
      },
      {
        label: this.t('fights.momentum.leadChanges'),
        value: summary.lead_changes,
      },
      {
        label: this.t('fights.momentum.finalFame'),
        value: signed(summary.final_fame_diff),
        hint: this.t('fights.momentum.finalKills', {
          value: summary.final_kill_diff > 0 ? `+${summary.final_kill_diff}` : summary.final_kill_diff,
        }),
        tone: summary.final_fame_diff > 0 ? 'success' : summary.final_fame_diff < 0 ? 'danger' : 'default',
      },
    ];
  });

  protected readonly phaseBars = computed(() => {
    const data = this.timeline();
    if (!data || data.minutes.length === 0) return [];
    const total = data.minutes.length;
    const palette = this.palette();
    const color = (lead: FightLead) =>
      lead === 'ours' ? palette.ally : lead === 'theirs' ? palette.enemy : 'var(--color-border)';
    return data.phases.map((phase) => ({
      start: phase.start_minute,
      width: ((phase.end_minute - phase.start_minute + 1) / total) * 100,
      color: color(phase.lead),
      title: this.t(`fights.momentum.phase.${phase.lead}` as TranslationKey, {
        from: phase.start_minute + 1,
        to: phase.end_minute + 1,
        swing: phase.fame_swing > 0 ? `+${this.formatCompact(phase.fame_swing)}` : this.formatCompact(phase.fame_swing),
      }),
    }));
  });

  protected readonly chartOption = computed<EChartsOption>(() => {
    const minutes = this.timeline()?.minutes ?? [];
    if (minutes.length === 0) return {};
    const palette = this.palette();
    const chrome = this.chrome();
    const labels = minutes.map((m) => this.minuteLabel(m.minute));
    return {
      aria: { enabled: true },
      grid: { top: 36, bottom: 28, left: 56, right: 16 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'line' } },
      legend: { top: 0, left: 'center', textStyle: { color: chrome.axis } },
      xAxis: { type: 'category', data: labels, boundaryGap: true },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: chrome.gridline } },
        axisLabel: { formatter: (value: number) => this.formatCompact(value) },
      },
      series: [
        {
          name: this.t('fights.momentum.fameTaken'),
          type: 'bar',
          stack: 'minute',
          data: minutes.map((m) => m.our_fame),
          itemStyle: { color: palette.ally, opacity: 0.45, borderRadius: [3, 3, 0, 0] },
          barMaxWidth: 14,
        },
        {
          name: this.t('fights.momentum.fameGiven'),
          type: 'bar',
          stack: 'minute',
          data: minutes.map((m) => -m.enemy_fame),
          itemStyle: { color: palette.enemy, opacity: 0.45, borderRadius: [0, 0, 3, 3] },
          barMaxWidth: 14,
        },
        {
          name: this.t('fights.momentum.runningLead'),
          type: 'line',
          data: minutes.map((m) => m.fame_diff),
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 2.5, color: chrome.axis },
          itemStyle: {
            color: (params: { value?: unknown }) =>
              Number(params.value) >= 0 ? palette.ally : palette.enemy,
          },
          markLine: {
            silent: true,
            symbol: 'none',
            label: { show: false },
            lineStyle: { color: chrome.gridline, type: 'dashed' },
            data: [{ yAxis: 0 }],
          },
        },
      ],
    } as EChartsOption;
  });

  protected readonly tableHead = computed(() => [
    this.t('fights.momentum.minute'),
    this.t('fights.momentum.ourKills'),
    this.t('fights.momentum.ourDeaths'),
    this.t('fights.momentum.fameTaken'),
    this.t('fights.momentum.fameGiven'),
    this.t('fights.momentum.runningLead'),
  ]);

  protected readonly tableRows = computed<ChartTableRow[]>(() =>
    (this.timeline()?.minutes ?? []).map((m) => [
      this.minuteLabel(m.minute),
      String(m.our_kills),
      String(m.our_deaths),
      this.formatCompact(m.our_fame),
      this.formatCompact(m.enemy_fame),
      this.formatCompact(m.fame_diff),
    ]),
  );

  private minuteLabel(minute: number | null): string {
    return minute === null ? '—' : this.t('fights.momentum.minuteN', { n: minute + 1 });
  }

  private formatPercent(value: number | null): string {
    return value === null ? '—' : `${Math.round(value)}%`;
  }

  private formatCompact(value: number): string {
    return Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  }
}
