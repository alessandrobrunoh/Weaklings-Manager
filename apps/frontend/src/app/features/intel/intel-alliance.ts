import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { IntelAlliance, IntelAllianceGuild } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Meter } from '../../shared/components/meter/meter';
import { IntelChartCard } from './intel-chart-card';
import { buildBarChart, intelColors } from './intel-charts';
import { IntelFormat } from './intel-format';
import { compareBy } from './intel-insights';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelStats, type IntelStatItem } from './intel-stats';

/**
 * Intel alliance: how much each guild of our side weighs, and whether we do better together.
 *
 * A guild is on our side when the battle marked it friendly (own guild plus configured allies,
 * or every member guild for an alliance tenant). "Together" means two or more of those guilds
 * fought the same fight. Charts compare the win rate together against alone, per guild, and
 * each guild's kills against its deaths.
 */
@Component({
  selector: 'app-intel-alliance',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, DataTableCell, EmptyState, ErrorState, Icon, IntelChartCard, IntelPeriod, IntelStats, Loading, Meter],
  styleUrls: ['./intel-ui.css'],
  template: `
    <div class="i-page">
      <div class="i-toolbar">
        <app-intel-period />
      </div>
      @if (data(); as d) {
        @if (d.fights === 0) {
          <app-empty-state icon="users" [message]="t('intel.al.empty')" />
        } @else {
          <div class="i-page" [attr.aria-busy]="loading()" [class.i-busy]="loading()">
            <div class="flex flex-col gap-4">
              <app-intel-stats [ariaLabel]="t('intel.al.kpisAria')" [items]="summary()" />
              <p class="i-callout i-callout--info">
                <app-icon name="info" size="1rem" class="mt-0.5 shrink-0" />
                <span>{{ answer() }}</span>
              </p>
            </div>

            <section class="i-card" aria-labelledby="intel-al-weight">
              <div class="i-card__head">
                <div>
                  <h2 class="i-card__title" id="intel-al-weight">{{ t('intel.al.weight') }}</h2>
                  <p class="i-card__hint">{{ t('intel.al.weightHint') }}</p>
                </div>
              </div>
              <div class="i-grid i-grid--sm-2">
                <div role="group" aria-labelledby="intel-al-players">
                  <h3 class="i-label" id="intel-al-players">{{ t('intel.al.playerShare') }}</h3>
                  <div class="i-meters">
                    @for (guild of d.guilds; track guild.name) {
                      <app-meter
                        [label]="guild.name"
                        [value]="guild.player_share ?? 0"
                        [display]="fmt.pct(guild.player_share)"
                        [tone]="guild.own ? 'primary' : 'neutral'"
                      />
                    }
                  </div>
                </div>
                <div role="group" aria-labelledby="intel-al-kills">
                  <h3 class="i-label" id="intel-al-kills">{{ t('intel.al.killShare') }}</h3>
                  <div class="i-meters">
                    @for (guild of d.guilds; track guild.name) {
                      <app-meter
                        [label]="guild.name"
                        [value]="guild.kill_share ?? 0"
                        [display]="fmt.pct(guild.kill_share)"
                        [tone]="guild.own ? 'primary' : 'neutral'"
                      />
                    }
                  </div>
                </div>
              </div>
            </section>

            <div class="i-grid i-grid--3">
              <app-intel-chart-card [title]="t('intel.alx.together')" [hint]="t('intel.alx.togetherHint')" [chart]="togetherChart()" [stale]="loading()" height="14rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.alx.rates')" [hint]="t('intel.alx.ratesHint')" [chart]="rateChart()" [stale]="loading()" height="14rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.alx.trades')" [hint]="t('intel.alx.tradesHint')" [chart]="tradeChart()" [stale]="loading()" height="14rem" [empty]="t('intel.c.noData')" />
            </div>

            <app-data-table
              [columns]="columns"
              [rows]="d.guilds"
              [trackBy]="trackGuild"
              emptyIcon="users"
              [emptyLabel]="'intel.al.empty'"
            >
              <ng-template dataTableCell="name" let-row>
                <span class="inline-flex flex-wrap items-center gap-2">
                  <span class="font-semibold">{{ row.name }}</span>
                  @if (row.own) {
                    <span class="chip chip--sm chip--info">{{ t('intel.al.own') }}</span>
                  }
                </span>
              </ng-template>
              <ng-template dataTableCell="fights" let-row>
                <span class="tabular-nums">{{ fmt.int(row.fights) }}</span>
              </ng-template>
              <ng-template dataTableCell="win_rate" let-row>
                <span class="tabular-nums font-semibold">{{ fmt.pct(row.win_rate) }}</span>
              </ng-template>
              <ng-template dataTableCell="avg_players" let-row>
                <span class="tabular-nums">{{ fmt.dec(row.avg_players, 1) }}</span>
              </ng-template>
              <ng-template dataTableCell="kills" let-row>
                <span class="tabular-nums">{{ fmt.int(row.kills) }}</span>
              </ng-template>
              <ng-template dataTableCell="deaths" let-row>
                <span class="tabular-nums">{{ fmt.int(row.deaths) }}</span>
              </ng-template>
              <ng-template dataTableCell="kill_fame" let-row>
                <span class="tabular-nums">{{ fmt.compact(row.kill_fame) }}</span>
              </ng-template>
            </app-data-table>
          </div>
        }
      } @else if (failed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="reload()" />
      } @else {
        <app-loading [label]="t('common.loading')" />
      }
    </div>
  `,
})
export class IntelAlliancePage {
  private readonly intel = inject(IntelService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly data = signal<IntelAlliance | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  private requestId = 0;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  protected readonly summary = computed<readonly IntelStatItem[]>(() => {
    const d = this.data();
    if (!d) return [];
    const f = this.fmt;
    return [
      { label: this.t('intel.al.guilds'), value: f.int(d.guilds.length), hint: this.t('intel.al.guildsHint', { n: f.int(d.fights) }) },
      { label: this.t('intel.al.together'), value: f.pct(d.together.win_rate), hint: this.t('intel.al.recordHint', { n: f.int(d.together.fights), w: f.int(d.together.wins) }) },
      { label: this.t('intel.al.alone'), value: f.pct(d.alone.win_rate), hint: this.t('intel.al.recordHint', { n: f.int(d.alone.fights), w: f.int(d.alone.wins) }) },
    ];
  });

  /** The page's one-line answer: together versus alone, or why there is nothing to compare. */
  protected readonly answer = computed(() => {
    const d = this.data();
    if (!d) return '';
    if (d.together.win_rate === null || d.alone.win_rate === null) {
      return this.t('intel.al.noComparison');
    }
    return this.t('intel.al.answer', {
      together: this.fmt.pct(d.together.win_rate),
      alone: this.fmt.pct(d.alone.win_rate),
    });
  });

  private readonly colors = computed(() => {
    const dark = this.theme.isDark();
    return intelColors(chartPalette(dark), chartChrome(dark));
  });

  /** Our win rate when one guild of ours fought against when several did. */
  protected readonly togetherChart = computed(() => {
    const d = this.data();
    if (!d || (d.together.decided === 0 && d.alone.decided === 0)) return null;
    const c = this.colors();
    const groups = [
      { label: this.t('intel.al.together'), record: d.together },
      { label: this.t('intel.al.alone'), record: d.alone },
    ];
    return buildBarChart({
      categories: groups.map((g) => g.label),
      categoryHeader: this.t('intel.c.group'),
      percent: true,
      series: [{ name: this.t('intel.winRate'), data: groups.map((g) => g.record.win_rate), color: c.win }],
      format: (v) => this.fmt.pct(v),
      extra: [{ header: this.t('intel.fights'), values: groups.map((g) => this.fmt.int(g.record.fights)) }],
      chrome: c.chrome,
    });
  });

  /** Our win rate in the fights each guild took part in. */
  protected readonly rateChart = computed(() => {
    const guilds = (this.data()?.guilds ?? []).filter((g) => g.decided > 0).slice(0, 10);
    if (guilds.length === 0) return null;
    const c = this.colors();
    return buildBarChart({
      categories: guilds.map((g) => g.name),
      categoryHeader: this.t('intel.al.guild'),
      horizontal: true,
      percent: true,
      series: [{ name: this.t('intel.winRate'), data: guilds.map((g) => g.win_rate), color: c.win }],
      format: (v) => this.fmt.pct(v),
      extra: [{ header: this.t('intel.fights'), values: guilds.map((g) => this.fmt.int(g.fights)) }],
      chrome: c.chrome,
    });
  });

  /** Kills and deaths per guild of our side. */
  protected readonly tradeChart = computed(() => {
    const guilds = (this.data()?.guilds ?? []).filter((g) => g.kills > 0 || g.deaths > 0).slice(0, 10);
    if (guilds.length === 0) return null;
    const c = this.colors();
    return buildBarChart({
      categories: guilds.map((g) => g.name),
      categoryHeader: this.t('intel.al.guild'),
      horizontal: true,
      series: [
        { name: this.t('intel.kills'), data: guilds.map((g) => g.kills), color: c.palette.ally },
        { name: this.t('intel.col.deaths'), data: guilds.map((g) => g.deaths), color: c.palette.enemy },
      ],
      format: (v) => this.fmt.int(v),
      chrome: c.chrome,
    });
  });

  protected readonly columns: readonly DataTableColumn<IntelAllianceGuild>[] = [
    { key: 'name', label: 'intel.al.guild', searchable: true, sortable: true, accessor: (r) => r.name, comparator: compareBy((r) => r.name) },
    { key: 'fights', label: 'intel.fights', sortable: true, accessor: (r) => r.fights, comparator: compareBy((r) => r.fights), align: 'right' },
    { key: 'win_rate', label: 'intel.winRate', sortable: true, accessor: (r) => r.win_rate ?? -1, comparator: compareBy((r) => r.win_rate), align: 'right' },
    { key: 'avg_players', label: 'intel.al.avgPlayers', sortable: true, accessor: (r) => r.avg_players, comparator: compareBy((r) => r.avg_players), align: 'right' },
    { key: 'kills', label: 'intel.kills', sortable: true, accessor: (r) => r.kills, comparator: compareBy((r) => r.kills), align: 'right' },
    { key: 'deaths', label: 'intel.col.deaths', sortable: true, accessor: (r) => r.deaths, comparator: compareBy((r) => r.deaths), align: 'right' },
    { key: 'kill_fame', label: 'intel.killFame', sortable: true, accessor: (r) => r.kill_fame, comparator: compareBy((r) => r.kill_fame), align: 'right' },
  ];

  protected readonly trackGuild = (row: IntelAllianceGuild): unknown => row.name;

  constructor() {
    effect(() => {
      const query = this.period.query();
      untracked(() => void this.load(query));
    });
  }

  protected reload(): void {
    void this.load(this.period.query());
  }

  private async load(query: ReturnType<IntelPeriodState['query']>): Promise<void> {
    const id = ++this.requestId;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const alliance = await firstValueFrom(this.intel.alliance(query));
      if (id === this.requestId) this.data.set(alliance);
    } catch {
      if (id === this.requestId) {
        this.failed.set(true);
        this.data.set(null);
      }
    } finally {
      if (id === this.requestId) this.loading.set(false);
    }
  }
}
