import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { IntelMass, IntelMassMember, IntelMassSession } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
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
import { IntelChartCard } from './intel-chart-card';
import {
  buildBarChart,
  buildLineChart,
  buildPieChart,
  buildRhythmChart,
  intelColors,
  type IntelColors,
} from './intel-charts';
import { IntelFormat } from './intel-format';
import { compareBy, DURATION_BUCKETS, durationBucket, mean } from './intel-insights';
import { IntelRhythm, weekdayNames } from './intel-patterns';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelRankCard, type IntelRankRow, sharesOf } from './intel-rank-card';
import { IntelResource } from './intel-resource';
import { IntelStats, type IntelStatItem } from './intel-stats';

/** How often a member shows up to the period's sessions. */
export type Regularity = 'core' | 'regular' | 'occasional' | 'rare';

/** Core ≥ 75% of sessions, regular ≥ 50%, occasional ≥ 20%, rare below. */
export function regularityOf(sessionRate: number | null): Regularity {
  const rate = sessionRate ?? 0;
  if (rate >= 75) return 'core';
  if (rate >= 50) return 'regular';
  if (rate >= 20) return 'occasional';
  return 'rare';
}

const REGULARITY: readonly Regularity[] = ['core', 'regular', 'occasional', 'rare'];
/** Members shown on the who-masses-when punchcard. */
const HOURS_MEMBERS = 15;

/**
 * Intel mass: when, how much and who masses.
 *
 * `GET /api/intel/mass` returns the weekday × hour rhythm, every session (fights less than
 * 40 minutes apart), each fight's turnout and, for officers, every member's presence plus the
 * pairs who fight together most and the active members never seen. Members without
 * `intel.report.view` see only their own presence (the server decides).
 */
@Component({
  selector: 'app-intel-mass',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, DataTableCell, EmptyState, ErrorState, Icon, IntelChartCard, IntelPeriod, IntelRankCard, IntelRhythm, IntelStats, Loading, RouterLink],
  styleUrls: ['./intel-ui.css'],
  template: `
    <div class="i-page">
      <div class="i-toolbar">
        <app-intel-period />
        @if (periodText()) {
          <p class="i-note i-note--small">{{ periodText() }}</p>
        }
      </div>

      @if (res.data(); as d) {
        <div class="i-page" [attr.aria-busy]="res.loading()" [class.i-busy]="res.loading()">
          @if (d.session_count === 0) {
            <app-empty-state icon="calendar" [message]="t('intel.ov.empty')" [hint]="t('intel.ov.emptyHint')" />
          } @else {
            <app-intel-stats [ariaLabel]="t('intel.ms.kpisAria')" [items]="stats()" />

            <section class="i-section" aria-labelledby="intel-ms-when">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-ms-when">{{ t('intel.ms.when') }}</h2>
                <p class="i-note i-note--small">{{ t('intel.ms.utc') }}</p>
              </div>
              <div class="i-grid i-grid--3">
                <app-intel-rhythm [cells]="d.rhythm" [wide]="true" />
                <app-intel-chart-card [title]="t('intel.ms.weekdays')" [hint]="t('intel.ms.weekdaysHint')" [chart]="weekdayChart()" height="15rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [full]="true" [title]="t('intel.ms.hours')" [hint]="t('intel.ms.hoursHint')" [chart]="hourChart()" height="13rem" [empty]="t('intel.c.noData')" />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-ms-much">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-ms-much">{{ t('intel.ms.much') }}</h2>
              </div>
              <div class="i-grid i-grid--3">
                <app-intel-chart-card [wide]="true" [title]="t('intel.ms.turnout')" [hint]="t('intel.ms.turnoutHint')" [chart]="turnoutChart()" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.ms.sessionLength')" [hint]="t('intel.ms.sessionLengthHint')" [chart]="lengthChart()" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [wide]="true" [title]="t('intel.ms.weeklyTurnout')" [hint]="t('intel.ms.weeklyTurnoutHint')" [chart]="weeklyTurnoutChart()" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.ms.fightsPerSession')" [hint]="t('intel.ms.fightsPerSessionHint')" [chart]="perSessionChart()" [empty]="t('intel.c.noData')" />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-ms-sessions">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-ms-sessions">{{ t('intel.patterns.sessions') }}</h2>
                <p class="i-note i-note--small">
                  {{ t('intel.patterns.sessionsHint', { shown: d.sessions.length, total: d.session_count }) }}
                </p>
              </div>
              <app-data-table
                [columns]="sessionColumns"
                [rows]="d.sessions"
                [trackBy]="trackSession"
                [pageSize]="10"
                [syncUrl]="false"
                [hideSearch]="true"
                emptyIcon="calendar"
                [emptyLabel]="'intel.ov.empty'"
                exportFileName="intel-sessions"
              >
                <ng-template dataTableCell="date" let-row>
                  <span class="whitespace-nowrap font-semibold">{{ fmt.date(row.started_at) }}</span>
                </ng-template>
                <ng-template dataTableCell="window" let-row>
                  <span class="whitespace-nowrap i-muted">{{ window(row) }}</span>
                </ng-template>
                <ng-template dataTableCell="duration" let-row>
                  <span class="tabular-nums">{{ minutes(row.duration_minutes) }}</span>
                </ng-template>
                <ng-template dataTableCell="fights" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.fights) }}</span>
                </ng-template>
                <ng-template dataTableCell="record" let-row>
                  <span class="tabular-nums i-muted">{{ row.wins }} / {{ row.losses }} / {{ row.draws }}</span>
                </ng-template>
                <ng-template dataTableCell="kd" let-row>
                  <span class="tabular-nums">{{ kd(row) }}</span>
                </ng-template>
                <ng-template dataTableCell="peak" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.peak_players) }}</span>
                </ng-template>
                <ng-template dataTableCell="members" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.members) }}</span>
                </ng-template>
              </app-data-table>
            </section>

            <section class="i-section" aria-labelledby="intel-ms-who">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-ms-who">{{ t('intel.ms.who') }}</h2>
                @if (d.scope === 'self') {
                  <p class="i-note i-note--small">{{ t('intel.ms.selfNote') }}</p>
                }
              </div>
              @if (d.scope === 'all') {
                <div class="i-grid i-grid--3">
                  <app-intel-rank-card [title]="t('intel.ms.ranking')" [hint]="t('intel.ms.rankingHint')" [rows]="rankingRows()" [empty]="t('intel.c.noData')" />
                  <app-intel-chart-card [title]="t('intel.ms.regularity')" [hint]="t('intel.ms.regularityHint')" [chart]="regularityChart()" height="15rem" [empty]="t('intel.c.noData')" />
                  <app-intel-rank-card [title]="t('intel.ms.pairs')" [hint]="t('intel.ms.pairsHint')" [rows]="pairRows()" [empty]="t('intel.ms.pairsNone')" />
                  <app-intel-chart-card [full]="true" [title]="t('intel.ms.memberHours')" [hint]="t('intel.ms.memberHoursHint')" [chart]="memberHoursChart()" height="22rem" [empty]="t('intel.c.noData')" />
                </div>
              }

              <app-data-table
                [columns]="memberColumns"
                [rows]="d.members"
                [trackBy]="trackMember"
                [pageSize]="25"
                [syncUrl]="false"
                emptyIcon="users"
                [emptyLabel]="'intel.pl.empty'"
                exportFileName="intel-presence"
              >
                <ng-template dataTableCell="member" let-row>
                  <span class="i-name__text">
                    @if (canOpen(row)) {
                      <a class="i-link" [routerLink]="['/intel/players', row.user_id]" [queryParams]="period.queryParams()">{{ row.username }}</a>
                    } @else {
                      <span class="font-semibold">{{ row.username }}</span>
                    }
                    @if (row.albion_name && row.albion_name !== row.username) {
                      <span class="i-name__sub">{{ row.albion_name }}</span>
                    }
                  </span>
                </ng-template>
                <ng-template dataTableCell="fights" let-row>
                  <span class="tabular-nums font-semibold">{{ fmt.int(row.fights) }}</span>
                </ng-template>
                <ng-template dataTableCell="sessions" let-row>
                  <span class="tabular-nums">{{ fmt.int(row.sessions) }}</span>
                </ng-template>
                <ng-template dataTableCell="rate" let-row>
                  <span class="tabular-nums">{{ fmt.pct(row.session_rate) }}</span>
                </ng-template>
                <ng-template dataTableCell="regularity" let-row>
                  <span class="chip chip--sm" [class]="regularityChip(row)">{{ t(regularityKey(row)) }}</span>
                </ng-template>
                <ng-template dataTableCell="win_rate" let-row>
                  <span class="tabular-nums">{{ fmt.pct(row.win_rate) }}</span>
                </ng-template>
                <ng-template dataTableCell="first" let-row>
                  <span class="i-muted whitespace-nowrap">{{ fmt.date(row.first_seen) }}</span>
                </ng-template>
                <ng-template dataTableCell="last" let-row>
                  <span class="i-muted whitespace-nowrap">{{ fmt.date(row.last_seen) }}</span>
                </ng-template>
              </app-data-table>

              @if (d.scope === 'all') {
                <section class="i-card" aria-labelledby="intel-ms-absent">
                  <div class="i-card__head">
                    <div>
                      <h2 class="i-card__title" id="intel-ms-absent">{{ t('intel.ms.absent') }}</h2>
                      <p class="i-card__hint">{{ t('intel.ms.absentHint', { n: d.absent.length }) }}</p>
                    </div>
                  </div>
                  @if (d.absent.length === 0) {
                    <p class="i-callout i-callout--success">
                      <app-icon name="check" size="1rem" class="mt-0.5 shrink-0 i-good" />
                      <span>{{ t('intel.ms.absentNone') }}</span>
                    </p>
                  } @else {
                    <ul class="i-chips">
                      @for (member of d.absent; track member.user_id) {
                        <li class="chip">
                          <span class="text-[var(--color-text)]">{{ member.username }}</span>
                          @if (member.albion_name && member.albion_name !== member.username) {
                            <span>{{ member.albion_name }}</span>
                          } @else if (!member.linked) {
                            <span>{{ t('intel.notLinked') }}</span>
                          }
                        </li>
                      }
                    </ul>
                  }
                </section>
              }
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
export class IntelMassPage {
  private readonly intel = inject(IntelService);
  private readonly auth = inject(AuthService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly res = new IntelResource<IntelMass>((q) => this.intel.mass(q), this.period.query);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  private readonly colors = computed<IntelColors>(() => {
    const dark = this.theme.isDark();
    return intelColors(chartPalette(dark), chartChrome(dark));
  });
  private readonly weekdays = computed(() => weekdayNames(this.translate.locale()));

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
    const sessions = d.sessions;
    const turnout = d.turnout.map((p) => p.our_players);
    const peak = Math.max(0, ...turnout.map((n) => n ?? 0));
    const items: IntelStatItem[] = [
      { label: this.t('intel.ms.sessions'), value: this.fmt.int(d.session_count) },
      { label: this.t('intel.ms.fightsPerSessionStat'), value: this.fmt.dec(mean(sessions.map((s) => s.fights)), 1) },
      { label: this.t('intel.ms.avgLength'), value: this.minutes(mean(sessions.map((s) => s.duration_minutes))) },
      { label: this.t('intel.ov.avgPlayers'), value: this.fmt.dec(mean(turnout), 1), hint: this.t('intel.ms.peak', { n: peak }) },
    ];
    if (d.scope === 'all') {
      const seen = d.members.filter((m) => m.fights > 0);
      const core = seen.filter((m) => regularityOf(m.session_rate) === 'core' || regularityOf(m.session_rate) === 'regular');
      items.push(
        { label: this.t('intel.ms.membersSeen'), value: this.fmt.int(seen.length), hint: this.t('intel.ms.absentCount', { n: d.absent.length }) },
        { label: this.t('intel.ms.regulars'), value: this.fmt.int(core.length), hint: this.t('intel.ms.regularsHint') },
        { label: this.t('intel.ms.membersPerSession'), value: this.fmt.dec(mean(sessions.map((s) => s.members)), 1) },
      );
    }
    return items;
  });

  protected readonly weekdayChart = computed(() => {
    const cells = this.res.data()?.rhythm ?? [];
    if (cells.length === 0) return null;
    const c = this.colors();
    const fights = this.weekdays().map((_, day) => cells.filter((cell) => cell.weekday === day).reduce((sum, cell) => sum + cell.fights, 0));
    return buildBarChart({
      categories: this.weekdays(),
      categoryHeader: this.t('intel.patterns.weekday'),
      series: [{ name: this.t('intel.fights'), data: fights, color: c.palette.fights }],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly hourChart = computed(() => {
    const cells = this.res.data()?.rhythm ?? [];
    if (cells.length === 0) return null;
    const c = this.colors();
    const hours = Array.from({ length: 24 }, (_, hour) => hour);
    const fightsAt = (hour: number) => cells.filter((cell) => cell.hour === hour).reduce((sum, cell) => sum + cell.fights, 0);
    const winsAt = (hour: number) => cells.filter((cell) => cell.hour === hour).reduce((sum, cell) => sum + cell.wins, 0);
    const decidedAt = (hour: number) => cells.filter((cell) => cell.hour === hour).reduce((sum, cell) => sum + cell.decided, 0);
    return buildBarChart({
      categories: hours.map((h) => `${String(h).padStart(2, '0')}:00`),
      categoryHeader: this.t('intel.patterns.hour'),
      series: [{ name: this.t('intel.fights'), data: hours.map(fightsAt), color: c.palette.fights }],
      extra: [
        {
          header: this.t('intel.winRate'),
          values: hours.map((h) => this.fmt.pct(decidedAt(h) > 0 ? (winsAt(h) / decidedAt(h)) * 100 : null)),
        },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly turnoutChart = computed(() => {
    const points = (this.res.data()?.turnout ?? []).filter((p) => p.our_players !== null);
    if (points.length === 0) return null;
    const c = this.colors();
    return buildLineChart({
      categories: points.map((p) => this.fmt.dateTime(p.started_at)),
      categoryHeader: this.t('common.date'),
      series: [
        { name: this.t('intel.c.us'), data: points.map((p) => p.our_players), color: c.palette.ally, area: true },
        { name: this.t('intel.c.them'), data: points.map((p) => p.enemy_players), color: c.palette.enemy },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly weeklyTurnoutChart = computed(() => {
    const points = (this.res.data()?.turnout ?? []).filter((p) => p.our_players !== null);
    if (points.length === 0) return null;
    const weeks = new Map<string, number[]>();
    for (const point of points) {
      const key = this.weekOf(point.started_at);
      weeks.set(key, [...(weeks.get(key) ?? []), point.our_players ?? 0]);
    }
    const keys = [...weeks.keys()].sort();
    const c = this.colors();
    return buildBarChart({
      categories: keys.map((k) => this.fmt.shortDate(k)),
      categoryHeader: this.t('intel.trends.week'),
      series: [
        { name: this.t('intel.ov.avgPlayers'), data: keys.map((k) => mean(weeks.get(k) ?? [])), color: c.palette.ally },
        { name: this.t('intel.ms.peakName'), data: keys.map((k) => Math.max(...(weeks.get(k) ?? [0]))), color: c.palette.fights },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.dec(v, 1),
    });
  });

  protected readonly lengthChart = computed(() => {
    const sessions = this.res.data()?.sessions ?? [];
    if (sessions.length === 0) return null;
    const c = this.colors();
    return buildBarChart({
      categories: DURATION_BUCKETS.map((b) => this.t('intel.fx.min', { n: b })),
      categoryHeader: this.t('intel.fx.colDuration'),
      series: [
        {
          name: this.t('intel.ms.sessions'),
          data: DURATION_BUCKETS.map((b) => sessions.filter((s) => durationBucket(s.duration_minutes) === b).length),
          color: c.palette.events,
        },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly perSessionChart = computed(() => {
    const sessions = this.res.data()?.sessions ?? [];
    if (sessions.length === 0) return null;
    const buckets = ['1', '2', '3', '4-5', '6-9', '10+'];
    const bucketOf = (n: number) => (n >= 10 ? '10+' : n >= 6 ? '6-9' : n >= 4 ? '4-5' : String(n));
    const c = this.colors();
    return buildBarChart({
      categories: buckets,
      categoryHeader: this.t('intel.fights'),
      series: [{ name: this.t('intel.ms.sessions'), data: buckets.map((b) => sessions.filter((s) => bucketOf(s.fights) === b).length), color: c.palette.events }],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly rankingRows = computed<IntelRankRow[]>(() => {
    const members = [...(this.res.data()?.members ?? [])].filter((m) => m.fights > 0).sort((a, b) => b.fights - a.fights).slice(0, 12);
    const shares = sharesOf(members.map((m) => m.fights));
    return members.map((m, i) => ({
      id: String(m.user_id),
      label: m.username,
      sub: this.t('intel.ms.rankingSub', { rate: this.fmt.pct(m.session_rate), sessions: m.sessions }),
      value: this.fmt.int(m.fights),
      share: shares[i],
      link: this.canOpen(m) ? ['/intel/players', m.user_id] : null,
      queryParams: this.period.queryParams(),
    }));
  });

  protected readonly regularityChart = computed(() => {
    const members = (this.res.data()?.members ?? []).filter((m) => m.fights > 0);
    if (members.length === 0) return null;
    const c = this.colors();
    const colors = [c.palette.regearPaid, c.palette.lootIn, c.palette.silverLost, c.chrome.axis];
    return buildPieChart({
      slices: REGULARITY.map((r, i) => ({
        name: this.t(`intel.ms.reg.${r}` as TranslationKey),
        value: members.filter((m) => regularityOf(m.session_rate) === r).length,
        color: colors[i],
      })),
      nameHeader: this.t('intel.ms.regularity'),
      valueHeader: this.t('intel.ms.membersSeen'),
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly pairRows = computed<IntelRankRow[]>(() => {
    const pairs = (this.res.data()?.pairs ?? []).slice(0, 10);
    const shares = sharesOf(pairs.map((p) => p.fights));
    return pairs.map((p, i) => ({
      id: `${p.a_id}-${p.b_id}`,
      label: `${p.a_name} + ${p.b_name}`,
      sub: this.t('intel.ms.pairSub', { rate: this.fmt.pct(p.win_rate) }),
      value: this.fmt.int(p.fights),
      share: shares[i],
    }));
  });

  protected readonly memberHoursChart = computed(() => {
    const members = [...(this.res.data()?.members ?? [])]
      .filter((m) => m.fights > 0)
      .sort((a, b) => b.fights - a.fights)
      .slice(0, HOURS_MEMBERS);
    if (members.length === 0) return null;
    const dark = this.theme.isDark();
    return buildRhythmChart({
      cells: members.flatMap((member, index) =>
        member.hours.map((fights, hour) => ({ weekday: index, hour, fights, winRate: null })).filter((cell) => cell.fights > 0),
      ),
      weekdays: members.map((m) => m.username),
      fightsName: this.t('intel.fights'),
      winRateName: this.t('intel.winRate'),
      weekdayHeader: this.t('intel.pl.member'),
      hourHeader: this.t('intel.patterns.hour'),
      formatRate: (value) => this.fmt.pct(value),
      palette: chartPalette(dark),
      chrome: chartChrome(dark),
    });
  });

  protected readonly sessionColumns: readonly DataTableColumn<IntelMassSession>[] = [
    { key: 'date', label: 'common.date', sortable: true, accessor: (r) => r.started_at, comparator: compareBy((r) => r.started_at) },
    { key: 'window', label: 'intel.patterns.window', accessor: (r) => this.window(r) },
    { key: 'duration', label: 'intel.fx.colDuration', sortable: true, align: 'right', accessor: (r) => r.duration_minutes, comparator: compareBy((r) => r.duration_minutes) },
    { key: 'fights', label: 'intel.fights', sortable: true, align: 'right', accessor: (r) => r.fights, comparator: compareBy((r) => r.fights) },
    { key: 'record', label: 'intel.col.record', align: 'right', accessor: (r) => `${r.wins}/${r.losses}/${r.draws}` },
    { key: 'kd', label: 'intel.kd', align: 'right', accessor: (r) => this.kd(r) },
    { key: 'peak', label: 'intel.patterns.peak', sortable: true, align: 'right', accessor: (r) => r.peak_players, comparator: compareBy((r) => r.peak_players) },
    { key: 'members', label: 'intel.ms.colMembers', sortable: true, align: 'right', accessor: (r) => r.members, comparator: compareBy((r) => r.members) },
  ];

  protected readonly memberColumns: readonly DataTableColumn<IntelMassMember>[] = [
    {
      key: 'member',
      label: 'intel.pl.member',
      sortable: true,
      searchable: true,
      accessor: (r) => `${r.username} ${r.albion_name ?? ''}`.trim(),
      exportValue: (r) => (r.albion_name ? `${r.username} (${r.albion_name})` : r.username),
      comparator: compareBy((r) => r.username.toLowerCase()),
    },
    { key: 'fights', label: 'intel.fights', sortable: true, align: 'right', accessor: (r) => r.fights, comparator: compareBy((r) => r.fights) },
    { key: 'sessions', label: 'intel.ms.sessions', sortable: true, align: 'right', accessor: (r) => r.sessions, comparator: compareBy((r) => r.sessions) },
    { key: 'rate', label: 'intel.ms.colRate', sortable: true, align: 'right', accessor: (r) => r.session_rate, comparator: compareBy((r) => r.session_rate) },
    { key: 'regularity', label: 'intel.ms.regularity', accessor: (r) => this.t(this.regularityKey(r)) },
    { key: 'win_rate', label: 'intel.winRate', sortable: true, align: 'right', accessor: (r) => r.win_rate, comparator: compareBy((r) => r.win_rate) },
    { key: 'first', label: 'intel.ms.firstSeen', sortable: true, accessor: (r) => r.first_seen, comparator: compareBy((r) => r.first_seen) },
    { key: 'last', label: 'intel.ms.lastSeen', sortable: true, accessor: (r) => r.last_seen, comparator: compareBy((r) => r.last_seen) },
  ];

  protected readonly trackSession = (row: IntelMassSession): unknown => row.started_at;
  protected readonly trackMember = (row: IntelMassMember): unknown => row.user_id;

  protected canOpen(row: { user_id: number }): boolean {
    return this.auth.hasPermission('intel.report.view') || row.user_id === this.auth.profile()?.user_id;
  }

  protected regularityKey(row: IntelMassMember): TranslationKey {
    return `intel.ms.reg.${regularityOf(row.session_rate)}` as TranslationKey;
  }

  protected regularityChip(row: IntelMassMember): string {
    const r = regularityOf(row.session_rate);
    return r === 'core' ? 'chip--success' : r === 'regular' ? 'chip--info' : r === 'occasional' ? 'chip--warning' : 'chip--neutral';
  }

  protected minutes(value: number | null): string {
    return value === null ? '—' : this.t('intel.fx.minutesValue', { n: this.fmt.dec(value, 0) });
  }

  protected window(session: IntelMassSession): string {
    const time = new Intl.DateTimeFormat(this.translate.locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
    const from = time.format(new Date(session.started_at));
    const to = time.format(new Date(session.last_fight_at));
    return from === to ? `${from} UTC` : `${from}–${to} UTC`;
  }

  protected kd(session: IntelMassSession): string {
    if (session.kills === 0 && session.deaths === 0) return '—';
    return this.fmt.ratio(session.deaths > 0 ? session.kills / session.deaths : session.kills);
  }

  private weekOf(iso: string): string {
    const date = new Date(iso);
    const day = (date.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day)).toISOString();
  }
}
