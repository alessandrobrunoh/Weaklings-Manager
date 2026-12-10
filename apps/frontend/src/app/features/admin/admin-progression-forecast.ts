import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { ProgressionSeasonView } from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import type { SelectOption } from '../../shared/components/select/select';
import { Select } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import type { SummaryItem } from '../../shared/components/summary-band/summary-band';
import { SummaryBand } from '../../shared/components/summary-band/summary-band';
import type { TabOption } from '../../shared/components/tabs/tabs';
import { Tabs } from '../../shared/components/tabs/tabs';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import type { ForecastActivityView } from './progression-admin.models';
import {
  buildForecast,
  type ForecastCurve,
  type ForecastRank,
  type ForecastRates,
  type ForecastResult,
  MIN_FORECAST_DAYS,
  MIN_FORECAST_MEMBERS,
  type RankForecastStatus,
} from './progression-forecast';

const WINDOW_CHOICES = ['7', '14', '30'] as const;

const STATUS_LABELS: Record<RankForecastStatus, TranslationKey> = {
  ok: 'admin.progression.forecastStatusOk',
  late: 'admin.progression.forecastStatusLate',
  unreachable: 'admin.progression.forecastStatusUnreachable',
};

const STATUS_TONES: Record<RankForecastStatus, 'success' | 'warning' | 'error'> = {
  ok: 'success',
  late: 'warning',
  unreachable: 'error',
};

/**
 * How long members take to reach each rank, priced from the parent's UNSAVED draft (curve, rates,
 * ranks). The backend only supplies action counts per source, so editing a rate re-forecasts here
 * without a request.
 */
@Component({
  selector: 'app-admin-progression-forecast',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    COMPACT_FEATURE_STYLES,
    ADMIN_ACTIVITY_STYLES,
    `
      .forecast-note {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        border-radius: var(--radius-inputs);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }
      .forecast-distribution {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem 1rem;
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--ui-text-sm);
      }
      .forecast-suggestion {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.75rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        font-size: var(--ui-text-sm);
      }
    `,
  ],
  imports: [EmptyState, ErrorState, Icon, Loading, Select, StatusChip, SummaryBand, Tabs],
  template: `
    <section class="act-panel" aria-labelledby="progression-forecast-title">
      <div class="act-panel__head">
        <div>
          <h2 id="progression-forecast-title" class="act-panel__title">
            {{ t('admin.progression.forecastTitle') }}
          </h2>
          <p class="act-panel__hint">{{ t('admin.progression.forecastHint') }}</p>
        </div>
        <div class="flex flex-wrap items-end gap-3">
          <div class="grid gap-1.5">
            <span id="progression-forecast-source" class="label">{{ t('admin.progression.forecastSource') }}</span>
            <app-select
              size="sm"
              [options]="seasonOptions()"
              [value]="seasonId()"
              ariaLabelledBy="progression-forecast-source"
              (valueChange)="setSeason($event)"
            />
          </div>
          <div class="grid gap-1.5">
            <span class="label" aria-hidden="true">{{ t('admin.progression.forecastWindow') }}</span>
            <app-tabs
              variant="segmented"
              [options]="windowOptions()"
              [active]="windowDays()"
              [ariaLabel]="t('admin.progression.forecastWindow')"
              (activeChange)="setWindow($event)"
            />
          </div>
        </div>
      </div>

      <div class="act-panel__body">
      @if (loading()) {
        <app-loading variant="summary" />
      } @else if (noSeason()) {
        <app-empty-state compact icon="calendar" [message]="t('admin.progression.forecastNoSeason')" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else if (forecast(); as result) {
        <div class="grid gap-4">
          <app-summary-band [ariaLabel]="t('admin.progression.forecastPace')" [items]="summaryItems()" />

          @if (result.lowData) {
            <p class="forecast-note" role="note">
              <app-icon name="info" size="1rem" />
              <span>{{ t('admin.progression.forecastLowData', { days: minDays, members: minMembers }) }}</span>
            </p>
          }

          <div class="table-scroll">
            <table class="table" [attr.aria-label]="t('admin.progression.forecastTableLabel')">
              <thead>
                <tr>
                  <th scope="col">{{ t('admin.progression.rankName') }}</th>
                  <th scope="col" class="num">{{ t('admin.progression.forecastLevel') }}</th>
                  <th scope="col" class="num">{{ t('admin.progression.forecastXp') }}</th>
                  <th scope="col" class="num">p50</th>
                  <th scope="col" class="num">p75</th>
                  <th scope="col" class="num">p90</th>
                  <th scope="col">{{ t('common.status') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (row of result.ranks; track $index) {
                  <tr>
                    <th scope="row" class="font-medium">{{ row.name }}</th>
                    <td class="num">{{ row.minLevel }}</td>
                    <td class="num">{{ formatInt(row.xp) }}</td>
                    <td class="num">{{ formatDays(row.days.p50) }}</td>
                    <td class="num">{{ formatDays(row.days.p75) }}</td>
                    <td class="num">{{ formatDays(row.days.p90) }}</td>
                    <td>
                      <app-status-chip
                        [value]="row.status"
                        [toneOverride]="statusTone(row.status)"
                        [icon]="row.status === 'unreachable' ? 'close' : undefined"
                        [label]="t(statusLabel(row.status))"
                      />
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>

          @if (result.distribution.length > 0) {
            <div class="grid gap-1.5">
              <h4 class="label">
                {{ t(result.seasonEnded ? 'admin.progression.forecastProjectionFull' : 'admin.progression.forecastProjection') }}
              </h4>
              <ul class="forecast-distribution">
                @for (row of result.distribution; track $index) {
                  <li><span>{{ row.name }}</span> <span class="num font-medium">{{ row.count }}</span></li>
                }
              </ul>
            </div>
          }

          <div class="forecast-suggestion">
            @if (result.suggestedBase !== null && result.suggestionRank !== null) {
              <p>
                {{ t('admin.progression.forecastSuggestion', {
                  rank: result.suggestionRank,
                  base: result.suggestedBase,
                  current: curve().base,
                }) }}
              </p>
              <button type="button" class="btn btn--soft btn--sm"
                [disabled]="result.suggestedBase === curve().base"
                (click)="applyBase.emit(result.suggestedBase)">
                {{ t('admin.progression.forecastApply') }}
              </button>
            } @else {
              <p class="hint">{{ t('admin.progression.forecastNoSuggestion') }}</p>
            }
          </div>

          <p class="hint">{{ t('admin.progression.forecastCooldownHint') }}</p>
        </div>
      }
      </div>
    </section>
  `,
})
export class AdminProgressionForecast {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  /** Draft curve from the settings form (unsaved). */
  readonly curve = input.required<ForecastCurve>();
  /** Draft XP rates from the settings form (unsaved). */
  readonly rates = input.required<ForecastRates>();
  /** Draft guild ranks from the rank editor (unsaved). */
  readonly ranks = input.required<readonly ForecastRank[]>();
  readonly seasons = input<readonly ProgressionSeasonView[]>([]);
  /** The suggested `xp_base`, for the parent to put into its draft. */
  readonly applyBase = output<number>();

  protected readonly minDays = MIN_FORECAST_DAYS;
  protected readonly minMembers = MIN_FORECAST_MEMBERS;
  protected readonly windowDays = signal<string>('14');
  /** Empty string: the backend default (the covering season, else the latest). */
  protected readonly seasonId = signal('');
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly noSeason = signal(false);
  protected readonly activity = signal<ForecastActivityView | null>(null);

  private readonly numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
  private readonly paceFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  private loadToken = 0;

  protected readonly windowOptions = computed<TabOption[]>(() =>
    WINDOW_CHOICES.map((days) => ({
      id: days,
      label: this.t('admin.progression.forecastWindowDays', { count: days }),
    })),
  );

  protected readonly seasonOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('admin.progression.forecastCurrentSeason') },
    ...this.seasons().map((season) => ({ value: String(season.id), label: season.name })),
  ]);

  protected readonly forecast = computed<ForecastResult | null>(() => {
    const view = this.activity();
    if (!view) {
      return null;
    }
    return buildForecast({
      members: view.members,
      windowDays: view.window_days,
      seasonDays: view.season_days,
      elapsedDays: view.elapsed_days,
      rates: this.rates(),
      curve: this.curve(),
      ranks: this.ranks(),
    });
  });

  protected readonly summaryItems = computed<SummaryItem[]>(() => {
    const result = this.forecast();
    const view = this.activity();
    if (!result || !view) {
      return [];
    }
    const perDay = this.t('admin.progression.forecastPerDay');
    return [
      { label: 'p25', value: this.paceFormat.format(result.pace.p25), hint: perDay },
      { label: 'p50', value: this.paceFormat.format(result.pace.p50), hint: perDay },
      { label: 'p75', value: this.paceFormat.format(result.pace.p75), hint: perDay },
      { label: 'p90', value: this.paceFormat.format(result.pace.p90), hint: perDay },
      {
        label: this.t('admin.progression.forecastActiveMembers'),
        value: result.activeMembers,
        hint: this.t('admin.progression.forecastActiveHint', {
          total: view.members.length,
          days: this.paceFormat.format(view.window_days),
        }),
        tone: result.lowData ? 'warning' : 'default',
      },
      {
        label: this.t('admin.progression.forecastSeasonLength'),
        value: this.formatDays(Math.round(view.season_days)),
        hint: view.season.name,
      },
    ];
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected setWindow(days: string): void {
    if (days === this.windowDays()) {
      return;
    }
    this.windowDays.set(days);
    void this.load();
  }

  protected setSeason(seasonId: string): void {
    if (seasonId === this.seasonId()) {
      return;
    }
    this.seasonId.set(seasonId);
    void this.load();
  }

  protected async load(): Promise<void> {
    const token = ++this.loadToken;
    this.loading.set(true);
    this.loadFailed.set(false);
    this.noSeason.set(false);
    try {
      const view = await firstValueFrom(
        this.api.get<ForecastActivityView>('api/progression/forecast/activity', {
          season_id: this.seasonId() || undefined,
          window_days: Number(this.windowDays()),
        }),
      );
      if (token !== this.loadToken) {
        return;
      }
      if (!view || !Array.isArray(view.members)) {
        this.activity.set(null);
        this.loadFailed.set(true);
        return;
      }
      this.activity.set(view);
    } catch (error) {
      if (token !== this.loadToken) {
        return;
      }
      this.activity.set(null);
      // The backend answers 400 when no season exists yet.
      if (error instanceof ApiError && error.status === 400) {
        this.noSeason.set(true);
      } else {
        this.loadFailed.set(true);
      }
    } finally {
      if (token === this.loadToken) {
        this.loading.set(false);
      }
    }
  }

  protected statusLabel(status: RankForecastStatus): TranslationKey {
    return STATUS_LABELS[status];
  }

  protected statusTone(status: RankForecastStatus): 'success' | 'warning' | 'error' {
    return STATUS_TONES[status];
  }

  protected formatInt(value: number): string {
    return this.numberFormat.format(value);
  }

  protected formatDays(days: number | null): string {
    return days === null
      ? this.t('admin.progression.forecastNever')
      : this.t('admin.progression.forecastDays', { count: days });
  }
}
