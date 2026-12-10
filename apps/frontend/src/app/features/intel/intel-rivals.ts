import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import type { IntelRivalAlliance, IntelRivalGuild, IntelRivals } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { IntelChartCard } from './intel-chart-card';
import { buildBarChart, buildRecordChart, buildScatterChart, intelColors, type IntelColors, seriesColor } from './intel-charts';
import { IntelFormat } from './intel-format';
import { compareBy } from './intel-insights';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelResource } from './intel-resource';
import { IntelStats, type IntelStatItem } from './intel-stats';

/** Guilds on the record chart. */
const RECORD_GUILDS = 10;

/**
 * Rivals: our record against every enemy guild and alliance met over the period
 * (`GET /api/intel/rivals`, `intel.view`). A guild counts as met when it fielded players in one
 * of our fights; "main opponent" is the guild with the most players there. Kills are split by
 * side: their players we killed, our players they killed.
 */
@Component({
  selector: 'app-intel-rivals',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, DataTableCell, EmptyState, ErrorState, IntelChartCard, IntelPeriod, IntelStats, Loading],
  styleUrls: ['./intel-ui.css'],
  template: `
    <div class="i-page">
      <div class="i-toolbar">
        <app-intel-period />
      </div>

      @if (res.data(); as d) {
        <div class="i-page" [attr.aria-busy]="res.loading()" [class.i-busy]="res.loading()">
          @if (d.guilds.length === 0) {
            <app-empty-state icon="shield" [message]="t('intel.rv.empty')" [hint]="t('intel.ov.emptyHint')" />
          } @else {
            <app-intel-stats [ariaLabel]="t('intel.rv.kpisAria')" [items]="stats()" />

            <div class="i-grid i-grid--2">
              <app-intel-chart-card [title]="t('intel.rv.record')" [hint]="t('intel.rv.recordHint')" [chart]="recordChart()" height="20rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rv.kills')" [hint]="t('intel.rv.killsHint')" [chart]="killsChart()" height="20rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rv.map')" [hint]="t('intel.rv.mapHint')" [chart]="mapChart()" height="18rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rv.calendar')" [hint]="t('intel.rv.calendarHint')" [chart]="calendarChart()" height="18rem" [empty]="t('intel.c.noData')" />
            </div>

            <section class="i-section" aria-labelledby="intel-rv-guilds">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-rv-guilds">{{ t('intel.rv.guilds') }}</h2>
                <p class="i-note i-note--small">{{ t('intel.rv.guildsHint') }}</p>
              </div>
              <app-data-table
                [columns]="guildColumns"
                [rows]="d.guilds"
                [trackBy]="trackGuild"
                [pageSize]="15"
                [syncUrl]="false"
                emptyIcon="shield"
                [emptyLabel]="'intel.opponents.empty.guilds'"
                exportFileName="intel-rivals"
              >
                <ng-template dataTableCell="name" let-row>
                  <span class="i-name__text">
                    <span class="font-semibold">{{ row.name }}</span>
                    @if (row.alliance) {
                      <span class="i-name__sub">{{ row.alliance }}</span>
                    }
                  </span>
                </ng-template>
                <ng-template dataTableCell="fights" let-row>
                  <span class="tabular-nums font-semibold">{{ fmt.int(row.fights) }}</span>
                </ng-template>
                <ng-template dataTableCell="main" let-row>
                  <span class="tabular-nums i-muted">{{ fmt.int(row.main_fights) }}</span>
                </ng-template>
                <ng-template dataTableCell="record" let-row>
                  <span class="tabular-nums i-muted">{{ row.wins }} / {{ row.losses }} / {{ row.draws }}</span>
                </ng-template>
                <ng-template dataTableCell="win_rate" let-row>
                  <span class="chip chip--sm tabular-nums" [class]="fmt.rateChip(row.win_rate)">{{ fmt.pct(row.win_rate) }}</span>
                </ng-template>
                <ng-template dataTableCell="our_kills" let-row>
                  <span class="tabular-nums i-good">{{ fmt.int(row.our_kills) }}</span>
                </ng-template>
                <ng-template dataTableCell="their_kills" let-row>
                  <span class="tabular-nums i-bad">{{ fmt.int(row.their_kills) }}</span>
                </ng-template>
                <ng-template dataTableCell="fame" let-row>
                  <span class="tabular-nums" [class.i-good]="row.kill_fame > row.death_fame" [class.i-bad]="row.kill_fame < row.death_fame">
                    {{ fmt.compact(row.kill_fame) }} / {{ fmt.compact(row.death_fame) }}
                  </span>
                </ng-template>
                <ng-template dataTableCell="players" let-row>
                  <span class="tabular-nums">{{ fmt.dec(row.avg_players, 1) }}</span>
                </ng-template>
                <ng-template dataTableCell="ip" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.avg_item_power) }}</span>
                </ng-template>
                <ng-template dataTableCell="last" let-row>
                  <span class="i-muted whitespace-nowrap">{{ fmt.date(row.last_met) }}</span>
                </ng-template>
              </app-data-table>
            </section>

            <section class="i-section" aria-labelledby="intel-rv-alliances">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-rv-alliances">{{ t('intel.rv.alliances') }}</h2>
                <p class="i-note i-note--small">{{ t('intel.rv.alliancesHint') }}</p>
              </div>
              <app-data-table
                [columns]="allianceColumns"
                [rows]="d.alliances"
                [trackBy]="trackAlliance"
                [pageSize]="10"
                [syncUrl]="false"
                [hideSearch]="true"
                emptyIcon="shield"
                [emptyLabel]="'intel.rv.noAlliances'"
                exportFileName="intel-rival-alliances"
              >
                <ng-template dataTableCell="win_rate" let-row>
                  <span class="chip chip--sm tabular-nums" [class]="fmt.rateChip(row.win_rate)">{{ fmt.pct(row.win_rate) }}</span>
                </ng-template>
                <ng-template dataTableCell="kills" let-row>
                  <span class="tabular-nums"><span class="i-good">{{ fmt.int(row.our_kills) }}</span> / <span class="i-bad">{{ fmt.int(row.their_kills) }}</span></span>
                </ng-template>
                <ng-template dataTableCell="players" let-row>
                  <span class="tabular-nums">{{ fmt.dec(row.avg_players, 1) }}</span>
                </ng-template>
              </app-data-table>
            </section>
          }
        </div>
      } @else if (res.failed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="res.reload()" />
      } @else {
        <app-loading [label]="t('common.loading')" />
      }
    </div>
  `,
})
export class IntelRivalsPanel {
  private readonly intel = inject(IntelService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly res = new IntelResource<IntelRivals>((q) => this.intel.rivals(q), this.period.query);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  private readonly colors = computed<IntelColors>(() => {
    const dark = this.theme.isDark();
    return intelColors(chartPalette(dark), chartChrome(dark));
  });

  private readonly top = computed(() => (this.res.data()?.guilds ?? []).slice(0, RECORD_GUILDS));

  protected readonly stats = computed<readonly IntelStatItem[]>(() => {
    const d = this.res.data();
    if (!d) return [];
    const guilds = d.guilds;
    const nemesis = [...guilds].sort((a, b) => b.their_kills - a.their_kills)[0];
    const prey = [...guilds].sort((a, b) => b.our_kills - a.our_kills)[0];
    const worst = guilds.filter((g) => g.decided >= 3 && g.win_rate !== null).sort((a, b) => (a.win_rate ?? 0) - (b.win_rate ?? 0))[0];
    return [
      { label: this.t('intel.rv.guildsMet'), value: this.fmt.int(guilds.length), hint: this.t('intel.rv.alliancesMet', { n: d.alliances.length }) },
      { label: this.t('intel.rv.mostMet'), value: guilds[0]?.name ?? '—', hint: guilds[0] ? this.t('intel.rv.fightsN', { n: guilds[0].fights }) : undefined },
      { label: this.t('intel.rv.nemesis'), value: nemesis?.their_kills ? nemesis.name : '—', hint: nemesis?.their_kills ? this.t('intel.rv.nemesisHint', { n: nemesis.their_kills }) : undefined },
      { label: this.t('intel.rv.prey'), value: prey?.our_kills ? prey.name : '—', hint: prey?.our_kills ? this.t('intel.rv.preyHint', { n: prey.our_kills }) : undefined },
      { label: this.t('intel.rv.toughest'), value: worst?.name ?? '—', hint: worst ? this.t('intel.rv.toughestHint', { rate: this.fmt.pct(worst.win_rate) }) : this.t('intel.rv.toughestNone') },
    ];
  });

  protected readonly recordChart = computed(() => {
    const top = this.top();
    if (top.length === 0) return null;
    return buildRecordChart({
      rows: top.map((g) => ({ label: g.name, wins: g.wins, losses: g.losses, draws: g.draws, winRate: g.win_rate })),
      horizontal: true,
      categoryHeader: this.t('intel.rv.guild'),
      names: { wins: this.t('intel.c.wins'), losses: this.t('intel.c.losses'), draws: this.t('intel.c.draws'), winRate: this.t('intel.winRate') },
      formatRate: (value) => this.fmt.pct(value),
      colors: this.colors(),
    });
  });

  protected readonly killsChart = computed(() => {
    const top = this.top();
    if (top.length === 0) return null;
    const c = this.colors();
    return buildBarChart({
      categories: top.map((g) => g.name),
      categoryHeader: this.t('intel.rv.guild'),
      horizontal: true,
      series: [
        { name: this.t('intel.opponents.ourKills'), data: top.map((g) => g.our_kills), color: c.palette.ally },
        { name: this.t('intel.opponents.theirKills'), data: top.map((g) => g.their_kills), color: c.palette.enemy },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly mapChart = computed(() => {
    const guilds = (this.res.data()?.guilds ?? []).filter((g) => g.decided > 0 && g.win_rate !== null);
    if (guilds.length === 0) return null;
    const c = this.colors();
    return buildScatterChart({
      points: guilds.map((g) => ({ label: g.name, x: g.fights, y: g.win_rate ?? 0 })),
      labelHeader: this.t('intel.rv.guild'),
      xName: this.t('intel.fights'),
      yName: this.t('intel.winRate'),
      formatX: (v) => this.fmt.int(v),
      formatY: (v) => this.fmt.pct(v),
      yPercent: true,
      color: c.palette.fights,
      chrome: c.chrome,
    });
  });

  protected readonly calendarChart = computed(() => {
    const calendar = this.res.data()?.calendar;
    if (!calendar || calendar.top.length === 0 || calendar.weeks.length === 0) return null;
    const c = this.colors();
    return buildBarChart({
      categories: calendar.weeks.map((w) => this.fmt.shortDate(w.week_start)),
      categoryHeader: this.t('intel.trends.week'),
      series: calendar.top.map((name, index) => ({
        name,
        data: calendar.weeks.map((w) => w.counts[index] ?? 0),
        color: seriesColor(c.palette, index),
        stack: 'rivals',
      })),
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly guildColumns: readonly DataTableColumn<IntelRivalGuild>[] = [
    {
      key: 'name',
      label: 'intel.rv.guild',
      sortable: true,
      searchable: true,
      accessor: (r) => `${r.name} ${r.alliance ?? ''}`.trim(),
      exportValue: (r) => r.name,
      comparator: compareBy((r) => r.name.toLowerCase()),
    },
    { key: 'fights', label: 'intel.rv.met', sortable: true, align: 'right', accessor: (r) => r.fights, comparator: compareBy((r) => r.fights) },
    { key: 'main', label: 'intel.rv.main', sortable: true, align: 'right', accessor: (r) => r.main_fights, comparator: compareBy((r) => r.main_fights) },
    { key: 'record', label: 'intel.col.record', align: 'right', accessor: (r) => `${r.wins}/${r.losses}/${r.draws}` },
    { key: 'win_rate', label: 'intel.winRate', sortable: true, align: 'right', accessor: (r) => r.win_rate, comparator: compareBy((r) => r.win_rate) },
    { key: 'our_kills', label: 'intel.opponents.ourKills', sortable: true, align: 'right', accessor: (r) => r.our_kills, comparator: compareBy((r) => r.our_kills) },
    { key: 'their_kills', label: 'intel.opponents.theirKills', sortable: true, align: 'right', accessor: (r) => r.their_kills, comparator: compareBy((r) => r.their_kills) },
    { key: 'fame', label: 'intel.rv.fame', sortable: true, align: 'right', accessor: (r) => r.kill_fame - r.death_fame, comparator: compareBy((r) => r.kill_fame - r.death_fame) },
    { key: 'players', label: 'intel.rv.theirPlayers', sortable: true, align: 'right', accessor: (r) => r.avg_players, comparator: compareBy((r) => r.avg_players) },
    { key: 'ip', label: 'intel.rv.theirIp', sortable: true, align: 'right', accessor: (r) => r.avg_item_power, comparator: compareBy((r) => r.avg_item_power) },
    { key: 'last', label: 'intel.rv.lastMet', sortable: true, accessor: (r) => r.last_met, comparator: compareBy((r) => r.last_met) },
  ];

  protected readonly allianceColumns: readonly DataTableColumn<IntelRivalAlliance>[] = [
    { key: 'name', label: 'intel.opponents.alliance', sortable: true, accessor: (r) => r.name, comparator: compareBy((r) => r.name.toLowerCase()) },
    { key: 'guilds', label: 'intel.rv.guildsCount', sortable: true, align: 'right', accessor: (r) => r.guilds, comparator: compareBy((r) => r.guilds) },
    { key: 'fights', label: 'intel.rv.met', sortable: true, align: 'right', accessor: (r) => r.fights, comparator: compareBy((r) => r.fights) },
    { key: 'win_rate', label: 'intel.winRate', sortable: true, align: 'right', accessor: (r) => r.win_rate, comparator: compareBy((r) => r.win_rate) },
    { key: 'kills', label: 'intel.rv.killsCol', align: 'right', accessor: (r) => `${r.our_kills}/${r.their_kills}` },
    { key: 'players', label: 'intel.rv.theirPlayers', sortable: true, align: 'right', accessor: (r) => r.avg_players, comparator: compareBy((r) => r.avg_players) },
  ];

  protected readonly trackGuild = (row: IntelRivalGuild): unknown => row.name;
  protected readonly trackAlliance = (row: IntelRivalAlliance): unknown => row.name;
}
