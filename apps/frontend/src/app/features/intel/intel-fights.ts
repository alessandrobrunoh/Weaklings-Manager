import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { IntelFightInsight, IntelFights, PaginatedData, UserProfile } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { IntelService, type IntelFightsQuery } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Loading } from '../../shared/components/loading/loading';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import {
  activeFightFilterCount,
  activeFightRangeCount,
  cleanBound,
  EMPTY_FIGHT_FILTERS,
  type FightRangeKey,
  fightFilterParams,
  type IntelFightFilters,
  matchesFightFilters,
  NO_COMP,
  parseFightFilters,
} from './intel-fight-filters';
import { IntelChartCard } from './intel-chart-card';
import { buildBarChart, buildRecordChart, intelColors, type IntelColors, type RecordRow } from './intel-charts';
import { IntelFormat } from './intel-format';
import {
  ADVANTAGE_BUCKETS,
  advantageBucket,
  type BucketStats,
  bucketRecords,
  compareBy,
  DURATION_BUCKETS,
  durationBucket,
  FAME_BUCKETS,
  fameBucket,
  IP_GAP_BUCKETS,
  ipGapBucket,
  LOSS_BUCKETS,
  lossBucket,
  mean,
  recordOf,
  SEGMENT_BUCKETS,
  segmentBucket,
  SIZE_BUCKETS,
  sizeBucket,
  weeklyRecords,
} from './intel-insights';
import { IntelWinFactors } from './intel-patterns';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelResource } from './intel-resource';
import { IntelStats, type IntelStatItem } from './intel-stats';
import { OutcomeChip } from './outcome-chip';

/**
 * Intel fights: every fight of the period and what decides them.
 *
 * One request (`GET /api/intel/fights`) returns a row per fight with first blood, healers and
 * tanks lost, duration and enemy guilds; the tab groups those rows client-side to answer: how
 * do our results move week by week, do numbers, item power, rounds, first blood or losing our
 * healers change the outcome, when in a fight do the kills happen, and how long do fights last.
 * The full list sits at the bottom and links to each fight.
 *
 * A filter bar narrows the fights the KPIs, charts and list read (see {@link IntelFightFilters});
 * the filters live in the URL. The member filter goes to the server (`participant`); everything
 * else filters the loaded rows. Kill timing and win factors stay computed over the whole period.
 */
@Component({
  selector: 'app-intel-fights',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DataTable,
    DataTableCell,
    EmptyState,
    ErrorState,
    FilterBar,
    IntelChartCard,
    IntelPeriod,
    IntelStats,
    IntelWinFactors,
    Loading,
    OutcomeChip,
    RouterLink,
    SearchableSelect,
    Select,
    Tabs,
  ],
  styleUrls: ['./intel-ui.css'],
  styles: `
    .fx-more {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.625rem 1rem;
      flex-basis: 100%;
    }
    .fx-range {
      display: flex;
      align-items: center;
      gap: 0.375rem;
      color: var(--color-text-secondary);
    }
    .fx-range .input {
      width: 6rem;
    }
    .fx-member {
      min-width: 12rem;
    }
  `,
  template: `
    <div class="i-page">
      <div class="i-toolbar">
        <app-intel-period />
        @if (periodText()) {
          <p class="i-note i-note--small">{{ periodText() }}</p>
        }
      </div>

      <app-filter-bar
        [searchLabel]="t('intel.fx.filter.search')"
        [searchPlaceholder]="t('intel.fx.filter.searchPlaceholder')"
        [query]="searchText()"
        [activeCount]="activeFilters()"
        [hasMore]="true"
        [moreCount]="rangeFilters()"
        (queryChange)="onSearch($event)"
        (clear)="clearFilters()"
      >
        <app-tabs
          filterPrimary
          variant="segmented"
          [ariaLabel]="t('intel.col.outcome')"
          [options]="outcomeTabs()"
          [active]="filters().outcome || 'all'"
          (activeChange)="setFilter('outcome', $event === 'all' ? '' : $event)"
        />
        <div class="filter-field">
          <span class="filter-field__label" id="fx-filter-comp-label">{{ t('intel.col.comp') }}</span>
          <app-select
            size="sm"
            ariaLabelledBy="fx-filter-comp-label"
            [options]="compOptions()"
            [value]="filters().comp"
            (valueChange)="setFilter('comp', $event)"
          />
        </div>
        <div class="filter-field">
          <span class="filter-field__label" id="fx-filter-event-label">{{ t('intel.fx.filter.event') }}</span>
          <app-select
            size="sm"
            ariaLabelledBy="fx-filter-event-label"
            [options]="eventOptions()"
            [value]="filters().event"
            (valueChange)="setFilter('event', $event)"
          />
        </div>
        <div class="filter-field fx-member">
          <span class="filter-field__label" id="fx-filter-member-label">{{ t('intel.fx.filter.member') }}</span>
          <app-searchable-select
            [options]="memberOptions()"
            [value]="filters().member"
            [loading]="membersLoading()"
            [emptyLabel]="t('intel.fx.filter.anyMember')"
            [searchPlaceholder]="t('common.search')"
            [noMatchesLabel]="t('picker.noMatches')"
            [emptyOptionsLabel]="t('picker.empty')"
            [ariaLabel]="t('intel.fx.filter.member')"
            (valueChange)="setFilter('member', $event)"
          />
        </div>

        <div filterMore class="fx-more">
          @for (range of rangeFields; track range.min) {
            <div class="filter-field">
              <span class="filter-field__label">{{ t(range.label) }}</span>
              <div class="fx-range">
                <input
                  type="number"
                  class="input input--sm"
                  min="0"
                  [attr.step]="range.step"
                  inputmode="decimal"
                  [attr.aria-label]="t(range.label) + ' ' + t('battles.filter.min')"
                  [placeholder]="t('battles.filter.min')"
                  [value]="filters()[range.min]"
                  (change)="setRange(range.min, $any($event.target).value)"
                />
                <span aria-hidden="true">–</span>
                <input
                  type="number"
                  class="input input--sm"
                  min="0"
                  [attr.step]="range.step"
                  inputmode="decimal"
                  [attr.aria-label]="t(range.label) + ' ' + t('battles.filter.max')"
                  [placeholder]="t('battles.filter.max')"
                  [value]="filters()[range.max]"
                  (change)="setRange(range.max, $any($event.target).value)"
                />
              </div>
            </div>
          }
        </div>
      </app-filter-bar>

      @if (res.data(); as d) {
        <div class="i-page" [attr.aria-busy]="res.loading()" [class.i-busy]="res.loading()">
          @if (d.total > 0 && fights().length === 0) {
            <app-empty-state icon="filter" [message]="t('intel.fx.filter.noMatch')" [hint]="t('intel.fx.filter.noMatchHint')" />
          } @else if (d.total === 0) {
            <app-empty-state icon="swords" [message]="t('intel.ov.empty')" [hint]="t('intel.ov.emptyHint')" />
          } @else {
            <app-intel-stats [ariaLabel]="t('intel.fx.kpisAria')" [items]="stats()" />

            <section class="i-section" aria-labelledby="intel-fx-results">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-fx-results">{{ t('intel.fx.results') }}</h2>
              </div>
              <div class="i-grid i-grid--3">
                <app-intel-chart-card
                  [wide]="true"
                  [title]="t('intel.fx.weekly')"
                  [hint]="t('intel.fx.weeklyHint')"
                  [chart]="weeklyChart()"
                  [empty]="t('intel.c.noData')"
                />
                <app-intel-chart-card
                  [title]="t('intel.fx.fame')"
                  [hint]="t('intel.fx.fameHint')"
                  [chart]="fameChart()"
                  [empty]="t('intel.c.noData')"
                />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-fx-factors">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-fx-factors">{{ t('intel.fx.factors') }}</h2>
                <p class="i-note i-note--small">{{ t('intel.fx.factorsHint') }}</p>
              </div>
              <div class="i-grid i-grid--2">
                <app-intel-chart-card [title]="t('intel.fx.size')" [hint]="t('intel.fx.sizeHint')" [chart]="sizeChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.fx.advantage')" [hint]="t('intel.fx.advantageHint')" [chart]="advantageChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.fx.ipGap')" [hint]="t('intel.fx.ipGapHint')" [chart]="ipChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.fx.firstBlood')" [hint]="t('intel.fx.firstBloodHint')" [chart]="firstBloodChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.fx.healersLost')" [hint]="t('intel.fx.healersLostHint')" [chart]="healersChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.fx.rounds')" [hint]="t('intel.fx.roundsHint')" [chart]="roundsChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-win-factors [factors]="d.win_factors" />
                <app-intel-chart-card [title]="t('intel.fx.healersKilled')" [hint]="t('intel.fx.healersKilledHint')" [chart]="healersKilledChart()" height="14rem" [empty]="t('intel.c.noData')" />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-fx-flow">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-fx-flow">{{ t('intel.fx.flow') }}</h2>
              </div>
              <div class="i-grid i-grid--3">
                <app-intel-chart-card
                  [wide]="true"
                  [title]="t('intel.fx.minutes')"
                  [hint]="t('intel.fx.minutesHint')"
                  [chart]="minutesChart()"
                  [empty]="t('intel.c.noData')"
                />
                <app-intel-chart-card
                  [title]="t('intel.fx.duration')"
                  [hint]="t('intel.fx.durationHint')"
                  [chart]="durationChart()"
                  [empty]="t('intel.c.noData')"
                />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-fx-list">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-fx-list">{{ t('intel.fx.list') }}</h2>
                <p class="i-note i-note--small">
                  {{ d.fights.length < d.total ? t('intel.fx.listCapped', { shown: d.fights.length, total: d.total }) : t('intel.fx.listHint') }}
                </p>
              </div>
              <app-data-table
                [columns]="columns"
                [rows]="fights()"
                [trackBy]="trackFight"
                [pageSize]="25"
                [syncUrl]="false"
                [hideSearch]="true"
                emptyIcon="swords"
                [emptyLabel]="'intel.ov.empty'"
                [rowClickable]="true"
                (rowClick)="open($event)"
                exportFileName="intel-fights"
              >
                <ng-template dataTableCell="date" let-row>
                  <a class="i-link whitespace-nowrap" [routerLink]="['/fights', row.fight.fight_id]" (click)="$event.stopPropagation()">
                    {{ fmt.dateTime(row.fight.started_at) }}
                  </a>
                </ng-template>
                <ng-template dataTableCell="opponent" let-row>
                  <span class="i-name__text">
                    <span>{{ row.fight.opponent ?? t('intel.unknownOpponent') }}</span>
                    @if (row.enemy_guilds > 1) {
                      <span class="i-name__sub">{{ t('intel.fx.moreGuilds', { n: row.enemy_guilds - 1 }) }}</span>
                    }
                  </span>
                </ng-template>
                <ng-template dataTableCell="outcome" let-row>
                  <app-outcome-chip [outcome]="row.fight.outcome" />
                </ng-template>
                <ng-template dataTableCell="comp" let-row>
                  <span class="i-muted">{{ row.fight.comp_name ?? '—' }}</span>
                </ng-template>
                <ng-template dataTableCell="players" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.fight.our_players) }} / {{ fmt.int(row.fight.enemy_players) }}</span>
                </ng-template>
                <ng-template dataTableCell="kd" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.fight.kills) }} / {{ fmt.int(row.fight.deaths) }}</span>
                </ng-template>
                <ng-template dataTableCell="fame" let-row>
                  <span class="tabular-nums" [class.i-good]="balance(row) > 0" [class.i-bad]="balance(row) < 0">{{ fameBalance(row) }}</span>
                </ng-template>
                <ng-template dataTableCell="ip" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.fight.avg_item_power) }} / {{ fmt.int(row.fight.enemy_avg_item_power) }}</span>
                </ng-template>
                <ng-template dataTableCell="rounds" let-row>
                  <span class="tabular-nums">{{ row.fight.segments }}</span>
                </ng-template>
                <ng-template dataTableCell="first_blood" let-row>
                  @if (row.first_blood) {
                    <span class="chip chip--sm" [class.chip--success]="row.first_blood === 'us'" [class.chip--error]="row.first_blood === 'them'">
                      {{ row.first_blood === 'us' ? t('intel.c.us') : t('intel.c.them') }}
                    </span>
                  } @else {
                    <span class="i-faint">—</span>
                  }
                </ng-template>
                <ng-template dataTableCell="healers" let-row>
                  <span class="tabular-nums">{{ row.healers_lost }}</span>
                </ng-template>
                <ng-template dataTableCell="duration" let-row>
                  <span class="tabular-nums i-muted">{{ minutes(row.duration_minutes) }}</span>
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
export class IntelFightsPage {
  private readonly intel = inject(IntelService);
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly theme = inject(ThemeService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  /** The list filters, read once from the URL and written back on every change. */
  protected readonly filters = signal<IntelFightFilters>(parseFightFilters(this.route.snapshot.queryParamMap));
  /** The search box text; the filter follows after a short pause. */
  protected readonly searchText = signal(this.filters().q);
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly fightsQuery = computed<IntelFightsQuery>(() => {
    const member = this.filters().member;
    return member ? { ...this.period.query(), participant: Number(member) } : this.period.query();
  });

  protected readonly res = new IntelResource<IntelFights, IntelFightsQuery>(
    (q) => this.intel.fights(q),
    this.fightsQuery,
  );

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  private readonly colors = computed<IntelColors>(() => {
    const dark = this.theme.isDark();
    return intelColors(chartPalette(dark), chartChrome(dark));
  });

  /** The period's fights that pass the filters: what the KPIs, charts and list read. */
  protected readonly fights = computed<readonly IntelFightInsight[]>(() => {
    const filters = this.filters();
    return (this.res.data()?.fights ?? []).filter((row) => matchesFightFilters(row, filters));
  });

  protected readonly activeFilters = computed(() => activeFightFilterCount(this.filters()));
  protected readonly rangeFilters = computed(() => activeFightRangeCount(this.filters()));

  protected readonly outcomeTabs = computed<TabOption[]>(() => [
    { id: 'all', label: this.t('common.all') },
    { id: 'victory', label: this.t('intel.outcome.victory') },
    { id: 'defeat', label: this.t('intel.outcome.defeat') },
    { id: 'draw', label: this.t('intel.outcome.draw') },
    { id: 'unknown', label: this.t('intel.outcome.unknown') },
  ]);

  /** The comps the period's fights used, plus "no comp" and any comp a shared link asked for. */
  protected readonly compOptions = computed<SelectOption[]>(() => {
    const comps = new Map<string, string>();
    for (const row of this.res.data()?.fights ?? []) {
      if (row.fight.comp_id !== null) {
        comps.set(String(row.fight.comp_id), row.fight.comp_name ?? `#${row.fight.comp_id}`);
      }
    }
    const selected = this.filters().comp;
    if (selected && selected !== NO_COMP && !comps.has(selected)) {
      comps.set(selected, `#${selected}`);
    }
    return [
      { value: '', label: this.t('intel.fx.filter.anyComp') },
      { value: NO_COMP, label: this.t('intel.fx.filter.noComp') },
      ...[...comps.entries()]
        .sort((a, b) => a[1].localeCompare(b[1]))
        .map(([value, label]) => ({ value, label })),
    ];
  });

  protected readonly eventOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('battles.filter.eventAny') },
    { value: 'yes', label: this.t('battles.filter.eventLinked') },
    { value: 'no', label: this.t('battles.filter.eventUnlinked') },
  ]);

  /** Officers pick any member; everyone else may only narrow the list to their own fights. */
  private readonly canPickAnyMember = computed(() => this.auth.hasPermission('intel.report.view'));
  private readonly members = signal<readonly UserProfile[]>([]);
  protected readonly membersLoading = signal(false);
  protected readonly memberOptions = computed<SearchableSelectOption[]>(() => {
    const own = this.auth.profile();
    const options: SearchableSelectOption[] = this.canPickAnyMember()
      ? this.members().map((member) => ({ id: String(member.id), label: member.username }))
      : own
        ? [{ id: String(own.user_id), label: own.username }]
        : [];
    const selected = this.filters().member;
    if (selected && !options.some((option) => option.id === selected)) {
      options.unshift({ id: selected, label: `#${selected}` });
    }
    return options;
  });

  /** The bound pairs, in the order they render. */
  protected readonly rangeFields: readonly {
    label: TranslationKey;
    min: FightRangeKey;
    max: FightRangeKey;
    step: string;
  }[] = [
    { label: 'intel.fx.filter.ourPlayers', min: 'our_min', max: 'our_max', step: '1' },
    { label: 'intel.fx.filter.enemyPlayers', min: 'enemy_min', max: 'enemy_max', step: '1' },
    { label: 'intel.fx.filter.kd', min: 'kd_min', max: 'kd_max', step: '0.1' },
    { label: 'intel.fx.filter.ip', min: 'ip_min', max: 'ip_max', step: '1' },
  ];

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.searchTimer));
    void this.loadMembers();
  }

  protected setFilter(key: keyof IntelFightFilters, value: string): void {
    this.filters.update((filters) => ({ ...filters, [key]: value }));
    this.writeUrl();
  }

  /** Bounds apply when the field is committed (blur or Enter); a broken value drops the bound. */
  protected setRange(key: FightRangeKey, value: string): void {
    this.setFilter(key, cleanBound(value));
  }

  protected onSearch(text: string): void {
    this.searchText.set(text);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.setFilter('q', text.trim()), 250);
  }

  protected clearFilters(): void {
    clearTimeout(this.searchTimer);
    this.searchText.set('');
    this.filters.set(EMPTY_FIGHT_FILTERS);
    this.writeUrl();
  }

  private writeUrl(): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: fightFilterParams(this.filters()),
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  /** The member list for officers, read once; the picker works (on ids) without it. */
  private async loadMembers(): Promise<void> {
    if (!this.canPickAnyMember()) return;
    this.membersLoading.set(true);
    try {
      const members = await fetchAllPages((page, limit) =>
        firstValueFrom(
          this.api.get<PaginatedData<UserProfile>>('api/users', { page, limit, sort: 'username', order: 'asc' }),
        ),
      );
      this.members.set(members);
    } catch {
      this.members.set([]);
    } finally {
      this.membersLoading.set(false);
    }
  }

  protected readonly periodText = computed(() => {
    const d = this.res.data();
    if (!d) return '';
    const to = this.fmt.date(d.period.to);
    return d.period.from
      ? this.t('intel.period.showing', { from: this.fmt.date(d.period.from), to })
      : this.t('intel.period.showingAll', { to });
  });

  protected readonly stats = computed<readonly IntelStatItem[]>(() => {
    const d = this.res.data();
    if (!d) return [];
    const fights = this.fights();
    // With list filters the count is what passed them; otherwise the server's (uncapped) total.
    const total = fights.length === d.fights.length ? d.total : fights.length;
    const record = recordOf(fights.map((f) => f.fight.outcome));
    const multi = fights.filter((f) => f.fight.segments > 1).length;
    const withBlood = fights.filter((f) => f.first_blood !== null);
    const ourBlood = withBlood.filter((f) => f.first_blood === 'us').length;
    const healers = mean(fights.map((f) => (f.fight.kills === null ? null : f.healers_lost)));
    return [
      { label: this.t('intel.fights'), value: this.fmt.int(total), hint: this.t('intel.ov.decided', { n: record.decided }) },
      { label: this.t('intel.winRate'), value: this.fmt.pct(record.winRate), hint: `${record.wins} / ${record.losses} / ${record.draws}` },
      {
        label: this.t('intel.fx.multiBoard'),
        value: this.fmt.pct(fights.length > 0 ? (multi / fights.length) * 100 : null),
        hint: this.t('intel.fx.multiBoardHint', { n: multi }),
      },
      {
        label: this.t('intel.fx.firstBloodRate'),
        value: this.fmt.pct(withBlood.length > 0 ? (ourBlood / withBlood.length) * 100 : null),
        hint: this.t('intel.fx.firstBloodRateHint', { n: withBlood.length }),
      },
      { label: this.t('intel.fx.avgDuration'), value: this.minutes(mean(fights.map((f) => f.duration_minutes))) },
      {
        label: this.t('intel.fx.avgEnemies'),
        value: this.fmt.dec(mean(fights.map((f) => f.fight.enemy_players)), 1),
        hint: `${this.t('intel.ov.avgPlayers')} ${this.fmt.dec(mean(fights.map((f) => f.fight.our_players)), 1)}`,
      },
      { label: this.t('intel.fx.healersPerFight'), value: this.fmt.dec(healers, 2), hint: this.t('intel.fx.healersPerFightHint') },
    ];
  });

  private record(buckets: readonly BucketStats[], label: (bucket: string) => string, horizontal = false) {
    if (buckets.every((b) => b.fights === 0)) return null;
    const rows: RecordRow[] = buckets.map((b) => ({ label: label(b.bucket), wins: b.wins, losses: b.losses, draws: b.draws, winRate: b.winRate }));
    return buildRecordChart({
      rows,
      horizontal,
      categoryHeader: this.t('intel.c.group'),
      names: { wins: this.t('intel.c.wins'), losses: this.t('intel.c.losses'), draws: this.t('intel.c.draws'), winRate: this.t('intel.winRate') },
      formatRate: (value) => this.fmt.pct(value),
      colors: this.colors(),
    });
  }

  private readonly outcome = (f: IntelFightInsight) => f.fight.outcome;

  protected readonly weeklyChart = computed(() => {
    const weeks = weeklyRecords(this.fights(), (f) => f.fight.started_at, this.outcome);
    return weeks.length === 0 ? null : this.record(weeks, (week) => this.fmt.shortDate(week));
  });

  protected readonly fameChart = computed(() => {
    const fights = this.fights();
    const counts = FAME_BUCKETS.map((bucket) => fights.filter((f) => fameBucket(f.fight.kill_fame, f.fight.death_fame) === bucket).length);
    if (counts.every((c) => c === 0)) return null;
    const c = this.colors();
    return buildBarChart({
      categories: [...FAME_BUCKETS],
      categoryHeader: this.t('intel.fx.fameBalance'),
      series: [{ name: this.t('intel.fights'), data: counts, color: c.palette.fights }],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly sizeChart = computed(() =>
    this.record(
      bucketRecords(this.fights(), SIZE_BUCKETS, (f) => sizeBucket(f.fight.our_players), this.outcome),
      (b) => this.t('intel.ca.players', { n: b }),
    ),
  );

  protected readonly advantageChart = computed(() =>
    this.record(
      bucketRecords(this.fights(), ADVANTAGE_BUCKETS, (f) => advantageBucket(f.fight.our_players, f.fight.enemy_players), this.outcome),
      (b) => this.t(`intel.fx.adv.${b}` as TranslationKey),
      true,
    ),
  );

  protected readonly ipChart = computed(() =>
    this.record(
      bucketRecords(this.fights(), IP_GAP_BUCKETS, (f) => ipGapBucket(f.fight.avg_item_power, f.fight.enemy_avg_item_power), this.outcome),
      (b) => `${b} IP`,
    ),
  );

  protected readonly firstBloodChart = computed(() =>
    this.record(
      bucketRecords(this.fights(), ['us', 'them'], (f) => f.first_blood, this.outcome),
      (b) => (b === 'us' ? this.t('intel.fx.bloodUs') : this.t('intel.fx.bloodThem')),
      true,
    ),
  );

  protected readonly healersChart = computed(() =>
    this.record(
      bucketRecords(this.fights(), LOSS_BUCKETS, (f) => (f.fight.kills === null ? null : lossBucket(f.healers_lost)), this.outcome),
      (b) => this.t('intel.fx.lost', { n: b }),
    ),
  );

  protected readonly healersKilledChart = computed(() =>
    this.record(
      bucketRecords(this.fights(), LOSS_BUCKETS, (f) => (f.fight.kills === null ? null : lossBucket(f.healers_killed)), this.outcome),
      (b) => this.t('intel.fx.killed', { n: b }),
    ),
  );

  protected readonly roundsChart = computed(() =>
    this.record(
      bucketRecords(this.fights(), SEGMENT_BUCKETS, (f) => segmentBucket(f.fight.segments), this.outcome),
      (b) => this.t('intel.fx.boards', { n: b }),
    ),
  );

  protected readonly minutesChart = computed(() => {
    const minutes = this.res.data()?.kill_minutes ?? [];
    if (minutes.every((m) => m.our_kills === 0 && m.our_deaths === 0)) return null;
    const c = this.colors();
    return buildBarChart({
      categories: minutes.map((m) => (m.minute >= 30 ? '30+' : String(m.minute))),
      categoryHeader: this.t('intel.fx.minute'),
      absolute: true,
      series: [
        { name: this.t('intel.kills'), data: minutes.map((m) => m.our_kills), color: c.palette.ally, stack: 'kd' },
        { name: this.t('intel.col.deaths'), data: minutes.map((m) => -m.our_deaths), color: c.palette.enemy, stack: 'kd' },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly durationChart = computed(() => {
    const fights = this.fights();
    const groups = bucketRecords(fights, DURATION_BUCKETS, (f) => durationBucket(f.duration_minutes), this.outcome);
    return this.record(groups, (b) => this.t('intel.fx.min', { n: b }), true);
  });

  protected readonly columns: readonly DataTableColumn<IntelFightInsight>[] = [
    { key: 'date', label: 'common.date', sortable: true, accessor: (r) => r.fight.started_at, comparator: compareBy((r) => r.fight.started_at) },
    {
      key: 'opponent',
      label: 'intel.col.opponent',
      sortable: true,
      searchable: true,
      accessor: (r) => [r.fight.opponent, r.fight.event_title, r.fight.comp_name].filter(Boolean).join(' '),
      exportValue: (r) => r.fight.opponent,
      comparator: compareBy((r) => r.fight.opponent),
    },
    { key: 'outcome', label: 'intel.col.outcome', sortable: true, accessor: (r) => r.fight.outcome, comparator: compareBy((r) => r.fight.outcome) },
    { key: 'comp', label: 'intel.col.comp', accessor: (r) => r.fight.comp_name },
    { key: 'players', label: 'intel.fx.colPlayers', sortable: true, align: 'right', accessor: (r) => r.fight.our_players, comparator: compareBy((r) => r.fight.our_players) },
    { key: 'kd', label: 'intel.fx.colKills', sortable: true, align: 'right', accessor: (r) => r.fight.kd_ratio, comparator: compareBy((r) => r.fight.kd_ratio) },
    { key: 'fame', label: 'intel.fx.fameBalance', sortable: true, align: 'right', accessor: (r) => this.balance(r), comparator: compareBy((r) => this.balance(r)) },
    { key: 'ip', label: 'intel.fx.colIp', sortable: true, align: 'right', accessor: (r) => r.fight.avg_item_power, comparator: compareBy((r) => r.fight.avg_item_power) },
    { key: 'rounds', label: 'intel.fx.colRounds', sortable: true, align: 'right', accessor: (r) => r.fight.segments, comparator: compareBy((r) => r.fight.segments) },
    { key: 'first_blood', label: 'intel.fx.colFirstBlood', accessor: (r) => r.first_blood },
    { key: 'healers', label: 'intel.fx.colHealers', sortable: true, align: 'right', accessor: (r) => r.healers_lost, comparator: compareBy((r) => r.healers_lost) },
    { key: 'duration', label: 'intel.fx.colDuration', sortable: true, align: 'right', accessor: (r) => r.duration_minutes, comparator: compareBy((r) => r.duration_minutes) },
  ];

  protected readonly trackFight = (row: IntelFightInsight): unknown => row.fight.fight_id;

  protected balance(row: IntelFightInsight): number {
    return (row.fight.kill_fame ?? 0) - (row.fight.death_fame ?? 0);
  }

  protected fameBalance(row: IntelFightInsight): string {
    if (row.fight.kill_fame === null) return '—';
    const value = this.balance(row);
    return `${value > 0 ? '+' : value < 0 ? '−' : ''}${this.fmt.compact(Math.abs(value))}`;
  }

  protected minutes(value: number | null): string {
    return value === null ? '—' : this.t('intel.fx.minutesValue', { n: this.fmt.dec(value, 0) });
  }

  protected open(row: IntelFightInsight): void {
    void this.router.navigate(['/fights', row.fight.fight_id]);
  }
}
