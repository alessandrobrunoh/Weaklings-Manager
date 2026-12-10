import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { IntelBuildVerdict, IntelMemberDeaths, IntelPlayer, IntelPlayerFight } from '../../core/models/api.models';
import { ApiError } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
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
import { Meter } from '../../shared/components/meter/meter';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { OBSERVED_ROLES, type ObservedRole, roleLabelKey, toObservedRole } from '../../shared/components/role-tag/role-tag';
import type { StatTone } from '../../shared/components/summary-band/summary-band';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { IntelChartCard } from './intel-chart-card';
import { buildBarChart, buildLineChart, buildRecordChart, buildTrendChart, intelColors } from './intel-charts';
import { IntelFormat } from './intel-format';
import { bucketRecords } from './intel-insights';
import { weekdayNames } from './intel-patterns';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelRankCard, type IntelRankRow, sharesOf } from './intel-rank-card';
import { IntelStats, type IntelStatItem } from './intel-stats';
import { MemberLifetime } from './member-lifetime';
import { OutcomeChip } from './outcome-chip';

/**
 * One member's page: trend, fights, weapons, who kills them, roles, builds and comps for a
 * period, then their lifetime fame outside PvP (which ignores the period). Charts per fight
 * show their gear, damage and healing over time, our record by the role they played, and when
 * they turn up; the teammates and victims cards list whom they fight beside and whom they kill.
 *
 * Sits outside the Intel shell (it is a detail page), so it provides its own
 * {@link IntelPeriodState}, seeded from the link that brought the viewer here. The backend
 * refuses another member's page without `intel.report.view`.
 */
@Component({
  selector: 'app-intel-player-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Chart,
    EmptyState,
    ErrorState,
    Icon,
    IntelChartCard,
    IntelPeriod,
    IntelRankCard,
    IntelStats,
    Loading,
    MemberLifetime,
    Meter,
    OutcomeChip,
    PageHeader,
    RouterLink,
    WeaponIcon,
  ],
  providers: [IntelPeriodState],
  styleUrls: ['./intel-ui.css'],
  styles: `
    .weapon-share {
      margin-top: 0.375rem;
      max-width: 10rem;
    }
  `,
  template: `
    <a class="i-back" routerLink="/intel/players" [queryParams]="period.queryParams()">
      <app-icon name="chevron-left" size="1rem" />
      {{ t('intel.pd.back') }}
    </a>

    @if (data(); as d) {
      <app-page-header [title]="d.member.username" [subtitle]="subtitle()" />
    }

    <div class="i-page">
      <div class="i-toolbar">
        <app-intel-period />
      </div>

      @if (notFound()) {
        <app-empty-state icon="alert" [message]="t('intel.pd.notFound')" />
      } @else if (data(); as d) {
        <div class="i-page" [attr.aria-busy]="loading()" [class.i-busy]="loading()">
          <app-intel-stats [ariaLabel]="t('intel.pd.kpisAria')" [items]="summary()" />

          @if (d.member.fights === 0) {
            <app-empty-state icon="swords" [message]="t('intel.pd.noFights')" />
          } @else {
            <section class="i-card" aria-labelledby="intel-pd-trend">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-pd-trend">{{ t('intel.pd.trend') }}</h2>
              </div>
              @if (trend(); as chart) {
                <app-chart
                  [option]="chart.option"
                  height="14rem"
                  [stale]="loading()"
                  [label]="t('intel.pd.trendLabel')"
                  [tableHead]="chart.tableHead"
                  [tableRows]="chart.tableRows"
                />
              }
            </section>

            <section class="i-card" aria-labelledby="intel-pd-weapons">
              <div class="i-card__head">
                <div>
                  <h2 class="i-card__title" id="intel-pd-weapons">{{ t('intel.pd.weaponStats') }}</h2>
                  <p class="i-card__hint">{{ t('intel.pd.weaponStatsHint') }}</p>
                </div>
              </div>
              @if (d.weapon_stats.length === 0) {
                <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
              } @else {
                <div class="i-table">
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">{{ t('intel.pd.weapon') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.fights') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.record') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.winRate') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.kd') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.survival') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.assists') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.damage') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.healing') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.killFame') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.avgIp') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (weapon of d.weapon_stats; track weapon.weapon) {
                        <tr>
                          <th scope="row" class="min-w-48">
                            <span class="i-weapon">
                              <app-weapon-icon [weaponKey]="weapon.weapon" [fallback]="fmt.weapon(weapon.weapon).charAt(0)" />
                              <span class="i-name__text">
                                {{ fmt.weapon(weapon.weapon) }}
                                <span class="i-bar weapon-share" aria-hidden="true">
                                  <span [style.width.%]="weaponShare(weapon.fights)"></span>
                                </span>
                              </span>
                            </span>
                          </th>
                          <td class="i-num font-semibold">{{ fmt.int(weapon.fights) }}</td>
                          <td class="i-num i-muted">{{ weapon.wins }} / {{ weapon.losses }} / {{ weapon.draws }}</td>
                          <td class="i-num">
                            <span class="chip chip--sm tabular-nums" [class]="fmt.rateChip(weapon.win_rate)">{{ fmt.pct(weapon.win_rate) }}</span>
                          </td>
                          <td class="i-num">{{ fmt.ratio(weapon.kd_ratio) }}</td>
                          <td class="i-num">{{ fmt.pct(weapon.survival_rate) }}</td>
                          <td class="i-num">{{ fmt.int(weapon.assists) }}</td>
                          <td class="i-num">{{ weapon.damage_done > 0 ? fmt.compact(weapon.damage_done) : '—' }}</td>
                          <td class="i-num">{{ weapon.healing_done > 0 ? fmt.compact(weapon.healing_done) : '—' }}</td>
                          <td class="i-num">{{ fmt.compact(weapon.kill_fame) }}</td>
                          <td class="i-num">{{ fmt.int(weapon.avg_item_power) }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            </section>

            <div class="i-grid i-grid--3">
              <app-intel-chart-card [wide]="true" [title]="t('intel.pdx.gear')" [hint]="t('intel.pdx.gearHint')" [chart]="gearChart()" [stale]="loading()" height="14rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.pdx.roles')" [hint]="t('intel.pdx.rolesHint')" [chart]="roleRecordChart()" [stale]="loading()" height="14rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [wide]="true" [title]="t('intel.pdx.output')" [hint]="t('intel.pdx.outputHint')" [chart]="outputChart()" [stale]="loading()" height="14rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.pdx.weekdays')" [hint]="t('intel.pdx.weekdaysHint')" [chart]="weekdayChart()" [stale]="loading()" height="14rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [full]="true" [title]="t('intel.pdx.hours')" [hint]="t('intel.pdx.hoursHint')" [chart]="hourChart()" [stale]="loading()" height="12rem" [empty]="t('intel.c.noData')" />
            </div>

            <div class="i-grid i-grid--2">
              <app-intel-rank-card [title]="t('intel.pdx.teammates')" [hint]="t('intel.pdx.teammatesHint')" [rows]="teammateRows()" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.pdx.victims')" [hint]="victimsHint()" [rows]="victimRows()" [empty]="t('intel.pdx.noVictims')" />
            </div>

            <div class="i-grid i-grid--3">
              <section class="i-card i-span-2" aria-labelledby="intel-pd-killers">
                <div class="i-card__head">
                  <div>
                    <h2 class="i-card__title" id="intel-pd-killers">{{ t('intel.pd.killers') }}</h2>
                    <p class="i-card__hint">{{ killersHint() }}</p>
                  </div>
                </div>
                @if (deaths().killers.length === 0) {
                  <p class="i-empty">{{ t('intel.pd.noDeaths') }}</p>
                } @else {
                  <div class="i-table">
                    <table class="table">
                      <thead>
                        <tr>
                          <th scope="col">{{ t('intel.pd.killer') }}</th>
                          <th scope="col">{{ t('intel.pd.weapon') }}</th>
                          <th scope="col" class="i-num">{{ t('intel.pd.killedTimes') }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        @for (killer of deaths().killers; track killer.name) {
                          <tr>
                            <th scope="row">
                              <span class="i-name__text">
                                {{ killer.name }}
                                @if (killer.guild_name) {
                                  <span class="i-name__sub">{{ killer.guild_name }}</span>
                                }
                              </span>
                            </th>
                            <td>
                              <span class="i-weapon i-muted">
                                <app-weapon-icon size="sm" [weaponKey]="killer.weapon" [fallback]="fmt.weapon(killer.weapon).charAt(0)" />
                                {{ fmt.weapon(killer.weapon) }}
                              </span>
                            </td>
                            <td class="i-num font-bold i-bad">{{ fmt.int(killer.kills) }}</td>
                          </tr>
                        }
                      </tbody>
                    </table>
                  </div>
                }
              </section>

              <section class="i-card" aria-labelledby="intel-pd-killed-with">
                <div class="i-card__head">
                  <h2 class="i-card__title" id="intel-pd-killed-with">{{ t('intel.pd.killedWith') }}</h2>
                </div>
                @if (deaths().weapons.length === 0) {
                  <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
                } @else {
                  <div class="i-meters">
                    @for (weapon of deaths().weapons; track weapon.weapon) {
                      <app-meter
                        [label]="fmt.weapon(weapon.weapon)"
                        [value]="weapon.count"
                        [max]="deaths().weapons[0].count"
                        [display]="fmt.int(weapon.count)"
                        tone="danger"
                      />
                    }
                  </div>
                }
              </section>
            </div>

            <div class="i-grid i-grid--3">
              <section class="i-card" aria-labelledby="intel-pd-roles">
                <div class="i-card__head">
                  <h2 class="i-card__title" id="intel-pd-roles">{{ t('intel.pd.roles') }}</h2>
                </div>
                @if (d.roles.length === 0) {
                  <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
                } @else {
                  <div class="i-meters">
                    @for (role of d.roles; track role.role) {
                      <app-meter
                        [label]="fmt.role(role.role)"
                        [value]="role.count"
                        [max]="d.roles[0].count"
                        [display]="fmt.int(role.count)"
                        tone="primary"
                      />
                    }
                  </div>
                }
              </section>

              <section class="i-card" aria-labelledby="intel-pd-comps">
                <div class="i-card__head">
                  <h2 class="i-card__title" id="intel-pd-comps">{{ t('intel.pd.comps') }}</h2>
                </div>
                @if (d.comps.length === 0) {
                  <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
                } @else {
                  <ul class="i-rows">
                    @for (comp of d.comps; track comp.comp_id) {
                      <li>
                        <a class="i-row" [routerLink]="['/comps', comp.comp_id]">
                          <span class="i-row__main">
                            <span class="i-row__title">{{ comp.name }}</span>
                            <span class="i-row__meta tabular-nums">{{ comp.wins }} / {{ comp.losses }} / {{ comp.draws }}</span>
                          </span>
                          <span class="i-row__value">{{ t('intel.pl.fightsCount', { n: fmt.int(comp.fights) }) }}</span>
                        </a>
                      </li>
                    }
                  </ul>
                }
              </section>

              <section class="i-card" aria-labelledby="intel-pd-builds">
                <div class="i-card__head">
                  <h2 class="i-card__title" id="intel-pd-builds">{{ t('intel.pd.builds') }}</h2>
                </div>
                @if (d.builds.length === 0) {
                  <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
                } @else {
                  <ul class="i-rows">
                    @for (build of d.builds; track build.build_id) {
                      <li class="i-row">
                        <span class="i-row__main">
                          <span class="i-row__title">{{ build.name }}</span>
                          <span class="i-row__meta">{{ fmt.role(build.role) }}</span>
                        </span>
                        <span class="i-row__value i-muted">{{ t('intel.pd.events', { n: build.events }) }}</span>
                      </li>
                    }
                  </ul>
                }
              </section>
            </div>

            <section class="i-section" aria-labelledby="intel-pd-fights">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-pd-fights">{{ t('intel.pd.fights') }}</h2>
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
                        <th scope="col">{{ t('intel.pd.weapon') }}</th>
                        <th scope="col">{{ t('intel.pd.build') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.kills') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.deaths') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.assists') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.damage') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.col.healing') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.killFame') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.avgIp') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (fight of d.fights; track fight.fight_id) {
                        <tr>
                          <td class="whitespace-nowrap">
                            <a class="i-link" [routerLink]="['/fights', fight.fight_id]">{{ fmt.dateTime(fight.started_at) }}</a>
                          </td>
                          <td>{{ fight.opponent ?? t('intel.unknownOpponent') }}</td>
                          <td><app-outcome-chip [outcome]="fight.outcome" /></td>
                          <td class="i-muted">{{ fight.comp_name ?? '—' }}</td>
                          <td>
                            @if (fight.weapon) {
                              <span class="i-weapon">
                                <app-weapon-icon size="sm" [weaponKey]="fight.weapon" [fallback]="fmt.weapon(fight.weapon).charAt(0)" />
                                {{ fmt.weapon(fight.weapon) }}
                              </span>
                            } @else {
                              <span class="i-faint">—</span>
                            }
                          </td>
                          <td>
                            @if (fight.build_verdict; as verdict) {
                              <span class="chip chip--sm whitespace-nowrap" [class]="fmt.verdictChip(verdict)" [attr.title]="buildTitle(fight)">
                                {{ t(verdictKey(verdict)) }}
                              </span>
                            } @else {
                              <span class="i-faint text-xs">{{ t('intel.pd.noSignup') }}</span>
                            }
                          </td>
                          <td class="i-num">{{ fmt.int(fight.kills) }}</td>
                          <td class="i-num">{{ fmt.int(fight.deaths) }}</td>
                          <td class="i-num">{{ fmt.int(fight.assists) }}</td>
                          <td class="i-num">{{ fight.damage_done > 0 ? fmt.compact(fight.damage_done) : '—' }}</td>
                          <td class="i-num">{{ fight.healing_done > 0 ? fmt.compact(fight.healing_done) : '—' }}</td>
                          <td class="i-num">{{ fmt.compact(fight.kill_fame) }}</td>
                          <td class="i-num">{{ fmt.int(fight.avg_item_power) }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          }

          <app-member-lifetime [lifetime]="d.member.lifetime" [medians]="d.guild_lifetime" />
        </div>
      } @else if (failed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="reload()" />
      } @else {
        <app-loading [label]="t('common.loading')" />
      }
    </div>
  `,
})
export class IntelPlayerDetailPage {
  private readonly intel = inject(IntelService);
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly data = signal<IntelPlayer | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly notFound = signal(false);
  private requestId = 0;

  private readonly userId = Number(this.route.snapshot.paramMap.get('userId'));

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly subtitle = computed(() => {
    const member = this.data()?.member;
    if (!member) {
      return '';
    }
    const parts = [member.albion_name, member.role].filter((part): part is string => !!part);
    return parts.join(' · ');
  });

  protected readonly summary = computed<readonly IntelStatItem[]>(() => {
    const m = this.data()?.member;
    if (!m) return [];
    const f = this.fmt;
    return [
      { label: this.t('intel.fights'), value: f.int(m.fights), hint: `${this.t('intel.pl.attendance')} ${f.pct(m.attendance_rate)}` },
      { label: this.t('intel.winRate'), value: f.pct(m.win_rate), hint: `${m.wins} / ${m.losses} / ${m.draws}` },
      { label: this.t('intel.kd'), value: f.ratio(m.kd_ratio), hint: `${f.int(m.kills)} / ${f.int(m.deaths)}` },
      { label: this.t('intel.killFame'), value: f.compact(m.kill_fame), hint: `${this.t('intel.col.deathFame')} ${f.compact(m.death_fame)}` },
      { label: this.t('intel.col.onBuild'), value: f.pct(m.build_compliance.rate), hint: this.complianceSub(), tone: this.complianceTone() },
      { label: this.t('intel.col.survival'), value: f.pct(m.survival_rate), hint: this.t('intel.pd.survivalSub') },
      {
        label: this.t('intel.col.damage'),
        value: m.damage_done > 0 ? f.compact(m.damage_done) : '—',
        hint: this.t('intel.pd.assistsSub', { n: f.int(m.assists) }),
      },
      {
        label: this.t('intel.col.healing'),
        value: m.healing_done > 0 ? f.compact(m.healing_done) : '—',
        hint: this.t('intel.pd.killFeedSub'),
      },
    ];
  });

  protected readonly deaths = computed<IntelMemberDeaths>(
    () => this.data()?.deaths ?? { total: 0, killers: [], weapons: [] },
  );

  protected readonly killersHint = computed(() => this.t('intel.pd.killersHint', { n: this.deaths().total }));

  protected readonly complianceSub = computed(() => {
    const c = this.data()?.member.build_compliance;
    if (!c) {
      return '';
    }
    if (c.rate === null) {
      return this.t('intel.pl.buildNone');
    }
    return this.t('intel.pd.complianceSub', {
      on: c.matched + c.secondary,
      judged: c.matched + c.secondary + c.mismatched,
    });
  });

  protected readonly complianceTone = computed<StatTone>(() => {
    const rate = this.data()?.member.build_compliance.rate;
    if (rate === null || rate === undefined) {
      return 'default';
    }
    return rate >= 80 ? 'success' : rate >= 50 ? 'warning' : 'danger';
  });

  /** A weapon's fights as a share of the most-played weapon's, for the usage bar. */
  protected weaponShare(fights: number): number {
    const top = this.data()?.weapon_stats[0]?.fights ?? 0;
    return top > 0 ? (fights / top) * 100 : 0;
  }

  protected verdictKey(verdict: IntelBuildVerdict): TranslationKey {
    return `intel.build.${verdict}` as TranslationKey;
  }

  protected buildTitle(fight: IntelPlayerFight): string {
    return this.t('intel.pd.buildTitle', {
      build: fight.planned_build ?? '—',
      planned: this.fmt.weapon(fight.planned_weapon),
      used: this.fmt.weapon(fight.weapon),
    });
  }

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
        line: week.kills,
      })),
      barName: this.t('intel.fights'),
      lineName: this.t('intel.kills'),
      linePercent: false,
      weekHeader: this.t('intel.trends.week'),
      formatLine: (value) => this.fmt.int(value),
      palette: chartPalette(dark),
      chrome: chartChrome(dark),
    });
  });

  private readonly colors = computed(() => {
    const dark = this.theme.isDark();
    return intelColors(chartPalette(dark), chartChrome(dark));
  });

  /** The member's fights, oldest first, for the per-fight charts. */
  private readonly chronological = computed(() =>
    [...(this.data()?.fights ?? [])].sort((a, b) => a.started_at.localeCompare(b.started_at)),
  );

  protected readonly gearChart = computed(() => {
    const fights = this.chronological().filter((f) => f.avg_item_power !== null);
    if (fights.length < 2) return null;
    const c = this.colors();
    return buildLineChart({
      categories: fights.map((f) => this.fmt.shortDate(f.started_at)),
      categoryHeader: this.t('common.date'),
      series: [{ name: this.t('intel.avgIp'), data: fights.map((f) => f.avg_item_power), color: c.palette.lootIn, area: true }],
      format: (v) => this.fmt.int(v),
      chrome: c.chrome,
    });
  });

  protected readonly outputChart = computed(() => {
    const fights = this.chronological();
    if (!fights.some((f) => f.damage_done > 0 || f.healing_done > 0)) return null;
    const c = this.colors();
    return buildBarChart({
      categories: fights.map((f) => this.fmt.shortDate(f.started_at)),
      categoryHeader: this.t('common.date'),
      series: [
        { name: this.t('intel.col.damage'), data: fights.map((f) => f.damage_done), color: c.palette.outflow },
        { name: this.t('intel.col.healing'), data: fights.map((f) => f.healing_done), color: c.palette.regearPaid },
      ],
      format: (v) => (v === null ? '—' : this.fmt.compact(v)),
      chrome: c.chrome,
    });
  });

  /** Our record in the member's fights, by the role they played in each. */
  protected readonly roleRecordChart = computed(() => {
    const fights = this.data()?.fights ?? [];
    const order = OBSERVED_ROLES.filter((role) => fights.some((f) => f.role && toObservedRole(f.role) === role));
    if (order.length === 0) return null;
    const c = this.colors();
    const rows = bucketRecords(fights, order, (f) => (f.role ? toObservedRole(f.role) : null), (f) => f.outcome);
    return buildRecordChart({
      rows: rows.map((row) => ({ label: this.t(roleLabelKey(row.bucket as ObservedRole)), wins: row.wins, losses: row.losses, draws: row.draws, winRate: row.winRate })),
      categoryHeader: this.t('fights.role'),
      names: { wins: this.t('intel.c.wins'), losses: this.t('intel.c.losses'), draws: this.t('intel.c.draws'), winRate: this.t('intel.winRate') },
      formatRate: (v) => this.fmt.pct(v),
      horizontal: true,
      colors: c,
    });
  });

  protected readonly weekdayChart = computed(() => {
    const fights = this.data()?.fights ?? [];
    if (fights.length === 0) return null;
    const counts = Array.from({ length: 7 }, () => 0);
    for (const f of fights) counts[(new Date(f.started_at).getUTCDay() + 6) % 7]++;
    const c = this.colors();
    return buildBarChart({
      categories: weekdayNames(this.translate.locale()),
      categoryHeader: this.t('intel.patterns.weekday'),
      series: [{ name: this.t('intel.fights'), data: counts, color: c.palette.fights }],
      format: (v) => this.fmt.int(v),
      chrome: c.chrome,
    });
  });

  protected readonly hourChart = computed(() => {
    const fights = this.data()?.fights ?? [];
    if (fights.length === 0) return null;
    const counts = Array.from({ length: 24 }, () => 0);
    for (const f of fights) counts[new Date(f.started_at).getUTCHours()]++;
    const c = this.colors();
    return buildBarChart({
      categories: counts.map((_, hour) => `${String(hour).padStart(2, '0')}:00`),
      categoryHeader: this.t('intel.patterns.hour'),
      series: [{ name: this.t('intel.fights'), data: counts, color: c.palette.fights }],
      format: (v) => this.fmt.int(v),
      chrome: c.chrome,
    });
  });

  protected readonly teammateRows = computed<IntelRankRow[]>(() => {
    const mates = (this.data()?.teammates ?? []).slice(0, 10);
    const shares = sharesOf(mates.map((m) => m.fights));
    return mates.map((m, i) => ({
      id: String(m.user_id),
      label: m.username,
      sub: this.t('intel.pdx.together', { rate: this.fmt.pct(m.win_rate) }),
      value: this.t('intel.pl.fightsCount', { n: this.fmt.int(m.fights) }),
      share: shares[i],
      // Another member's page needs the officer permission; without it the name stays plain.
      link: this.auth.hasPermission('intel.report.view') ? ['/intel/players', m.user_id] : null,
      queryParams: this.period.queryParams(),
    }));
  });

  protected readonly victimRows = computed<IntelRankRow[]>(() => {
    const victims = (this.data()?.victims?.killers ?? []).slice(0, 10);
    const shares = sharesOf(victims.map((v) => v.kills));
    return victims.map((v, i) => ({
      id: `${v.name}-${i}`,
      label: v.name,
      sub: v.guild_name,
      value: this.fmt.int(v.kills),
      share: shares[i],
    }));
  });

  protected readonly victimsHint = computed(() => this.t('intel.pdx.victimsHint', { n: this.data()?.victims?.total ?? 0 }));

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
    this.notFound.set(false);
    try {
      const player = await firstValueFrom(this.intel.rosterMember(this.userId, query));
      if (id === this.requestId) {
        this.data.set(player);
      }
    } catch (error) {
      if (id === this.requestId) {
        this.data.set(null);
        if (error instanceof ApiError && error.status === 404) {
          this.notFound.set(true);
        } else {
          this.failed.set(true);
        }
      }
    } finally {
      if (id === this.requestId) {
        this.loading.set(false);
      }
    }
  }
}
