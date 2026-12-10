import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { IntelKillboard, IntelKillCount, IntelRichKill, IntelRoleCount, WeaponShare } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { chartChrome, chartPalette, roleColors } from '../../shared/components/chart/chart-theme';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { roleLabelKey, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { IntelChartCard } from './intel-chart-card';
import { buildBarChart, buildPieChart, intelColors, type IntelColors } from './intel-charts';
import { IntelFormat } from './intel-format';
import { IntelKillersPanel } from './intel-killers';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelRankCard, type IntelRankRow, sharesOf } from './intel-rank-card';
import { IntelResource } from './intel-resource';
import { IntelStats, type IntelStatItem } from './intel-stats';

/**
 * Intel kills & deaths: the guild's killboard over the period.
 *
 * `GET /api/intel/killboard` (`intel.view`) covers our side: kills and deaths per day and hour,
 * who kills (credited and last hit), who dies, what we kill with and what we held when we died,
 * item power at each kill, the roles on both ends, the items we lose and the richest kills.
 * Enemy player names come back only with `intel.opponents.view`; with it the page also shows the
 * kill ledger (`GET /api/intel/killers`): the enemy players and guilds who kill us and the guilds
 * we kill.
 */
@Component({
  selector: 'app-intel-killboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, IntelChartCard, IntelKillersPanel, IntelPeriod, IntelRankCard, IntelStats, Loading, RouterLink, WeaponIcon],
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
          @if (d.kills === 0 && d.deaths === 0) {
            <app-empty-state icon="swords" [message]="t('intel.kb.empty')" [hint]="t('intel.ov.emptyHint')" />
          } @else {
            <app-intel-stats [ariaLabel]="t('intel.kb.kpisAria')" [items]="stats()" />

            <section class="i-section" aria-labelledby="intel-kb-trend">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-kb-trend">{{ t('intel.kb.trend') }}</h2>
                <p class="i-note i-note--small">{{ t('intel.ms.utc') }}</p>
              </div>
              <div class="i-grid i-grid--3">
                <app-intel-chart-card [wide]="true" [title]="t('intel.kb.daily')" [hint]="t('intel.kb.dailyHint')" [chart]="dailyChart()" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.kb.hourly')" [hint]="t('intel.kb.hourlyHint')" [chart]="hourlyChart()" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [full]="true" [title]="t('intel.kb.fame')" [hint]="t('intel.kb.fameHint')" [chart]="fameChart()" height="13rem" [empty]="t('intel.c.noData')" />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-kb-people">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-kb-people">{{ t('intel.kb.people') }}</h2>
              </div>
              <div class="i-grid i-grid--3">
                <app-intel-rank-card [title]="t('intel.kb.topKillers')" [hint]="t('intel.kb.topKillersHint')" [rows]="countRows(d.top_killers)" [empty]="t('intel.c.noData')" />
                <app-intel-rank-card [title]="t('intel.kb.lastHits')" [hint]="t('intel.kb.lastHitsHint')" [rows]="countRows(d.last_hits)" [empty]="t('intel.c.noData')" />
                <app-intel-rank-card [title]="t('intel.kb.deaths')" [hint]="t('intel.kb.deathsHint')" [rows]="countRows(d.deaths_by_member)" [empty]="t('intel.c.noData')" />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-kb-how">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-kb-how">{{ t('intel.kb.how') }}</h2>
              </div>
              <div class="i-grid i-grid--2">
                <app-intel-rank-card [title]="t('intel.kb.killsWith')" [hint]="t('intel.kb.killsWithHint')" [rows]="weaponRows(d.kills_with)" [empty]="t('intel.c.noData')" />
                <app-intel-rank-card [title]="t('intel.kb.heldAtDeath')" [hint]="t('intel.kb.heldAtDeathHint')" [rows]="weaponRows(d.held_at_death)" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.kb.ipAtKill')" [hint]="t('intel.kb.ipAtKillHint')" [chart]="ipKillChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.kb.ipAtDeath')" [hint]="t('intel.kb.ipAtDeathHint')" [chart]="ipDeathChart()" height="14rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.kb.victimRoles')" [hint]="t('intel.kb.victimRolesHint')" [chart]="victimRolesChart()" height="15rem" [empty]="t('intel.c.noData')" />
                <app-intel-chart-card [title]="t('intel.kb.deathRoles')" [hint]="t('intel.kb.deathRolesHint')" [chart]="deathRolesChart()" height="15rem" [empty]="t('intel.c.noData')" />
                <app-intel-rank-card
                  [title]="t('intel.kb.healerKills', { n: d.healer_kills })"
                  [hint]="t('intel.kb.healerKillsHint')"
                  [rows]="weaponRows(d.healer_kill_weapons)"
                  [empty]="t('intel.c.noData')"
                />
                <app-intel-rank-card [title]="t('intel.kb.itemsLost')" [hint]="t('intel.kb.itemsLostHint')" [rows]="itemRows()" [empty]="t('intel.c.noData')" />
              </div>
            </section>

            <section class="i-section" aria-labelledby="intel-kb-rich">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-kb-rich">{{ t('intel.kb.rich') }}</h2>
                @if (!canSeeEnemies()) {
                  <p class="i-note i-note--small">{{ t('intel.kb.namesHidden') }}</p>
                }
              </div>
              <div class="i-grid i-grid--2">
                @for (list of richLists(); track list.id) {
                  <section class="i-card" [attr.aria-labelledby]="'intel-kb-' + list.id">
                    <div class="i-card__head">
                      <div>
                        <h2 class="i-card__title" [id]="'intel-kb-' + list.id">{{ list.title }}</h2>
                        <p class="i-card__hint">{{ list.hint }}</p>
                      </div>
                    </div>
                    @if (list.rows.length === 0) {
                      <p class="i-empty">{{ t('intel.c.noData') }}</p>
                    } @else {
                      <div class="i-table">
                        <table class="table">
                          <thead>
                            <tr>
                              <th scope="col">{{ t('common.date') }}</th>
                              <th scope="col">{{ t('intel.pd.killer') }}</th>
                              <th scope="col">{{ t('intel.kb.victim') }}</th>
                              <th scope="col" class="i-num">{{ t('intel.kb.fameCol') }}</th>
                            </tr>
                          </thead>
                          <tbody>
                            @for (kill of list.rows; track $index) {
                              <tr>
                                <td class="whitespace-nowrap">
                                  @if (kill.fight_id) {
                                    <a class="i-link" [routerLink]="['/fights', kill.fight_id]">{{ fmt.dateTime(kill.occurred_at) }}</a>
                                  } @else {
                                    {{ fmt.dateTime(kill.occurred_at) }}
                                  }
                                </td>
                                <td>
                                  <span class="i-weapon">
                                    @if (kill.weapon) {
                                      <app-weapon-icon size="sm" [weaponKey]="kill.weapon" [fallback]="fmt.weapon(kill.weapon).charAt(0)" />
                                    }
                                    <span class="i-name__text">
                                      <span>{{ kill.killer ?? t('intel.kb.hidden') }}</span>
                                      <span class="i-name__sub">{{ kill.killer_guild ?? '—' }} · {{ fmt.int(kill.killer_item_power) }} IP</span>
                                    </span>
                                  </span>
                                </td>
                                <td>
                                  <span class="i-name__text">
                                    <span>{{ kill.victim ?? t('intel.kb.hidden') }}</span>
                                    <span class="i-name__sub">{{ kill.victim_guild ?? '—' }} · {{ fmt.int(kill.victim_item_power) }} IP</span>
                                  </span>
                                </td>
                                <td class="i-num font-semibold">{{ fmt.compact(kill.fame) }}</td>
                              </tr>
                            }
                          </tbody>
                        </table>
                      </div>
                    }
                  </section>
                }
              </div>
            </section>
          }

          @if (canSeeEnemies()) {
            <section class="i-section" aria-labelledby="intel-kb-ledger">
              <div class="i-section__head">
                <h2 class="i-section__title" id="intel-kb-ledger">{{ t('intel.kb.ledger') }}</h2>
                <p class="i-note i-note--small">{{ t('intel.kb.ledgerHint') }}</p>
              </div>
              <app-intel-killers [showPeriod]="false" />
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
export class IntelKillboardPage {
  private readonly intel = inject(IntelService);
  private readonly auth = inject(AuthService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly res = new IntelResource<IntelKillboard>((q) => this.intel.killboard(q), this.period.query);
  protected readonly canSeeEnemies = computed(() => this.auth.hasPermission('intel.opponents.view'));

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  private readonly colors = computed<IntelColors>(() => {
    const dark = this.theme.isDark();
    return intelColors(chartPalette(dark), chartChrome(dark));
  });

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
    const kd = d.deaths > 0 ? d.kills / d.deaths : d.kills > 0 ? d.kills : null;
    return [
      { label: this.t('intel.kills'), value: this.fmt.int(d.kills), tone: 'success', hint: this.t('intel.kb.killsHint') },
      { label: this.t('intel.col.deaths'), value: this.fmt.int(d.deaths), tone: 'danger', hint: this.t('intel.kb.deathsStatHint') },
      { label: this.t('intel.kd'), value: this.fmt.ratio(kd) },
      { label: this.t('intel.killFame'), value: this.fmt.compact(d.kill_fame), hint: `${this.t('intel.col.deathFame')} ${this.fmt.compact(d.death_fame)}` },
      { label: this.t('intel.kb.victimIp'), value: this.fmt.int(d.avg_victim_ip), hint: this.t('intel.kb.victimIpHint') },
      { label: this.t('intel.kb.deathIp'), value: this.fmt.int(d.avg_ip_at_death), hint: this.t('intel.kb.deathIpHint') },
      { label: this.t('intel.kb.healersDown'), value: this.fmt.int(d.healer_kills), hint: this.t('intel.kb.healersDownHint') },
    ];
  });

  protected readonly dailyChart = computed(() => {
    const days = this.res.data()?.daily ?? [];
    if (days.length === 0) return null;
    const c = this.colors();
    return buildBarChart({
      categories: days.map((d) => this.fmt.shortDate(`${d.day}T00:00:00Z`)),
      categoryHeader: this.t('common.date'),
      absolute: true,
      series: [
        { name: this.t('intel.kills'), data: days.map((d) => d.kills), color: c.palette.ally, stack: 'kd' },
        { name: this.t('intel.col.deaths'), data: days.map((d) => -d.deaths), color: c.palette.enemy, stack: 'kd' },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly hourlyChart = computed(() => {
    const hours = this.res.data()?.hourly ?? [];
    if (hours.every((h) => h.kills === 0 && h.deaths === 0)) return null;
    const c = this.colors();
    return buildBarChart({
      categories: hours.map((h) => String(h.hour).padStart(2, '0')),
      categoryHeader: this.t('intel.patterns.hour'),
      series: [
        { name: this.t('intel.kills'), data: hours.map((h) => h.kills), color: c.palette.ally },
        { name: this.t('intel.col.deaths'), data: hours.map((h) => h.deaths), color: c.palette.enemy },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  });

  protected readonly fameChart = computed(() => {
    const days = this.res.data()?.daily ?? [];
    if (days.length === 0) return null;
    const c = this.colors();
    return buildBarChart({
      categories: days.map((d) => this.fmt.shortDate(`${d.day}T00:00:00Z`)),
      categoryHeader: this.t('common.date'),
      series: [
        { name: this.t('intel.killFame'), data: days.map((d) => d.kill_fame), color: c.palette.ally },
        { name: this.t('intel.col.deathFame'), data: days.map((d) => d.death_fame), color: c.palette.enemy },
      ],
      chrome: c.chrome,
      format: (v) => this.fmt.compact(v),
    });
  });

  private ipChart(buckets: readonly { bucket: string; count: number }[], color: string) {
    if (buckets.every((b) => b.count === 0)) return null;
    const c = this.colors();
    return buildBarChart({
      categories: buckets.map((b) => b.bucket),
      categoryHeader: this.t('intel.kb.ipGap'),
      series: [{ name: this.t('intel.kills'), data: buckets.map((b) => b.count), color }],
      chrome: c.chrome,
      format: (v) => this.fmt.int(v),
    });
  }

  protected readonly ipKillChart = computed(() => this.ipChart(this.res.data()?.ip_gap_at_kill ?? [], this.colors().palette.ally));
  protected readonly ipDeathChart = computed(() => this.ipChart(this.res.data()?.ip_gap_at_death ?? [], this.colors().palette.enemy));

  private roleChart(roles: readonly IntelRoleCount[]) {
    if (roles.length === 0) return null;
    const dark = this.theme.isDark();
    const colors = roleColors(dark);
    return buildPieChart({
      slices: roles.map((r) => ({
        name: this.t(roleLabelKey(toObservedRole(r.role))),
        value: r.count,
        color: colors[toObservedRole(r.role)],
      })),
      nameHeader: this.t('fights.role'),
      valueHeader: this.t('intel.kills'),
      chrome: chartChrome(dark),
      format: (v) => this.fmt.int(v),
    });
  }

  protected readonly victimRolesChart = computed(() => this.roleChart(this.res.data()?.victim_roles ?? []));
  protected readonly deathRolesChart = computed(() => this.roleChart(this.res.data()?.death_roles ?? []));

  protected countRows(counts: readonly IntelKillCount[]): IntelRankRow[] {
    const rows = counts.slice(0, 10);
    const shares = sharesOf(rows.map((r) => r.count));
    return rows.map((r, i) => ({
      id: `${r.name}-${i}`,
      label: r.name,
      sub: this.t('intel.kb.fameSub', { fame: this.fmt.compact(r.fame) }),
      value: this.fmt.int(r.count),
      share: shares[i],
      link: r.user_id !== null && this.canOpen(r.user_id) ? ['/intel/players', r.user_id] : null,
      queryParams: this.period.queryParams(),
    }));
  }

  protected weaponRows(weapons: readonly WeaponShare[]): IntelRankRow[] {
    const rows = weapons.slice(0, 10);
    const shares = sharesOf(rows.map((w) => w.count));
    return rows.map((w, i) => ({ id: w.weapon, label: this.fmt.weapon(w.weapon), weapon: w.weapon, value: this.fmt.int(w.count), share: shares[i] }));
  }

  protected readonly itemRows = computed<IntelRankRow[]>(() => {
    const items = (this.res.data()?.items_lost ?? []).slice(0, 12);
    const shares = sharesOf(items.map((item) => item.count));
    return items.map((item, i) => ({
      id: `${item.slot}-${item.item}`,
      label: this.fmt.weapon(item.item),
      sub: item.slot,
      weapon: item.item,
      value: this.fmt.int(item.count),
      share: shares[i],
    }));
  });

  protected readonly richLists = computed<{ id: string; title: string; hint: string; rows: readonly IntelRichKill[] }[]>(() => {
    const d = this.res.data();
    if (!d) return [];
    return [
      { id: 'richest', title: this.t('intel.kb.richest'), hint: this.t('intel.kb.richestHint'), rows: d.richest_kills },
      { id: 'costliest', title: this.t('intel.kb.costliest'), hint: this.t('intel.kb.costliestHint'), rows: d.costliest_deaths },
    ];
  });

  private canOpen(userId: number): boolean {
    return this.auth.hasPermission('intel.report.view') || userId === this.auth.profile()?.user_id;
  }
}
