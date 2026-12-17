import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { IntelRoster, IntelRosterMember } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { chartChrome, chartPalette, roleColors } from '../../shared/components/chart/chart-theme';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { Icon } from '../../shared/components/icon/icon';
import { type ObservedRole, RoleTag, roleLabelKey, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { GuildOperations } from './guild-operations';
import { IntelChartCard } from './intel-chart-card';
import { buildBarChart, buildPieChart, buildScatterChart, intelColors, seriesColor } from './intel-charts';
import { IntelFormat } from './intel-format';
import { compareBy } from './intel-insights';
import { IntelPeriod, IntelPeriodState } from './intel-period';
import { IntelRankCard, type IntelRankRow, sharesOf } from './intel-rank-card';

/** Fewest fights before a member's survival or build rate makes a leaderboard. */
const MIN_FIGHTS_FOR_RATE = 3;

export type RosterView = 'combat' | 'production';
export type ProductionKey = 'pve' | 'gathering' | 'crafting' | 'fishing' | 'farming';
export const PRODUCTION_KEYS: readonly ProductionKey[] = ['pve', 'gathering', 'crafting', 'fishing', 'farming'];

export const PRODUCTION_LABELS: Readonly<Record<ProductionKey, TranslationKey>> = {
  pve: 'intel.life.pve',
  gathering: 'intel.life.gathering',
  crafting: 'intel.life.crafting',
  fishing: 'intel.life.fishing',
  farming: 'intel.life.farming',
};

/** One lifetime figure of a member; null when Albion's statistics were never fetched for them. */
export function lifetimeValue(member: IntelRosterMember, key: ProductionKey): number | null {
  const life = member.lifetime;
  if (!life) return null;
  switch (key) {
    case 'pve':
      return life.pve.total;
    case 'gathering':
      return life.gathering.total;
    default:
      return life[key];
  }
}

/**
 * Roster narrowing: guild rank (`rank`), observed main role (`main_role`, `none` for members
 * without one), a minimum number of fights (`min_fights`) and "still in the guild" (`active`).
 * Empty values mean "any".
 */
export interface RosterFilters {
  readonly rank: string;
  readonly mainRole: string;
  readonly minFights: string;
  readonly activeOnly: boolean;
}

export const NO_MAIN_ROLE = 'none';

export function filterRoster(
  members: readonly IntelRosterMember[],
  filters: RosterFilters,
): IntelRosterMember[] {
  const minFights = /^\d+$/.test(filters.minFights) ? Number(filters.minFights) : 0;
  return members.filter((member) => {
    if (filters.rank && member.role !== filters.rank) return false;
    if (filters.mainRole) {
      const role = member.main_role ?? NO_MAIN_ROLE;
      if (role !== filters.mainRole) return false;
    }
    if (member.fights < minFights) return false;
    return !filters.activeOnly || member.active;
  });
}

/** What the member earns most fame with outside PvP; null when every figure is 0 or unknown. */
export function mainFocus(member: IntelRosterMember): ProductionKey | null {
  let best: ProductionKey | null = null;
  let top = 0;
  for (const key of PRODUCTION_KEYS) {
    const value = lifetimeValue(member, key) ?? 0;
    if (value > top) {
      top = value;
      best = key;
    }
  }
  return best;
}

/**
 * Intel players: every member's record, in two views over the same rows.
 *
 * - **Combat**: the selected period's fights (attendance, K/D, build compliance...).
 * - **Production**: lifetime fame Albion reports outside PvP (PvE, gathering, crafting, fishing,
 *   farming), copied once a day; it ignores the period.
 *
 * Officers (`intel.report.view`) get the whole roster; everyone else gets only their own row,
 * decided by the backend, and a note says so. A row opens the member's page only when the
 * viewer may see it: their own, or any member for an officer.
 *
 * With the whole roster, squad charts sit above the table: the role pool, presence against
 * results, K/D against survival, damage against healing and the leaderboards (the kill and
 * death rankings are on Kills & deaths). The production view swaps them for the guild's
 * lifetime totals by activity, PvE content and resource, and the top farmers.
 *
 * Search matches the Discord name and the linked Albion character; every numeric column sorts
 * numerically. With the whole roster, a filter row narrows the table and the charts by guild
 * rank, main role, minimum fights and "still in the guild" ({@link RosterFilters}, in the URL).
 */
@Component({
  selector: 'app-intel-players',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Checkbox, DataTable, DataTableCell, GuildOperations, Icon, IntelChartCard, IntelPeriod, IntelRankCard, RoleTag, RouterLink, Select, Tabs, WeaponIcon],
  styleUrls: ['./intel-ui.css'],
  styles: `
    .pl-min-fights {
      width: 6rem;
    }
  `,
  template: `
    <div class="i-page">
      <div class="flex flex-col gap-3">
        <div class="i-toolbar">
          <app-intel-period />
          <app-tabs
            variant="segmented"
            [options]="viewOptions()"
            [active]="view()"
            [ariaLabel]="t('intel.pl.viewAria')"
            (activeChange)="setView($event)"
          />
        </div>
        <p class="i-note">
          {{ view() === 'production' ? productionHint() : t('intel.pl.hint') }}
        </p>
        @if (data()?.scope === 'self') {
          <p class="i-callout i-callout--info" role="note">
            <app-icon name="info" size="1rem" class="mt-0.5 shrink-0" />
            <span>{{ t('intel.pl.selfNote') }}</span>
          </p>
        }
        @if (data()?.scope === 'all') {
          <div class="i-filters" role="group" [attr.aria-label]="t('intel.pl.filter.label')">
            <div class="i-field">
              <span class="i-field__label" id="intel-pl-rank-label">{{ t('intel.pl.filter.rank') }}</span>
              <app-select
                size="sm"
                ariaLabelledBy="intel-pl-rank-label"
                [options]="rankOptions()"
                [value]="filters().rank"
                (valueChange)="setFilter({ rank: $event })"
              />
            </div>
            <div class="i-field">
              <span class="i-field__label" id="intel-pl-role-label">{{ t('intel.pl.mainRole') }}</span>
              <app-select
                size="sm"
                ariaLabelledBy="intel-pl-role-label"
                [options]="mainRoleOptions()"
                [value]="filters().mainRole"
                (valueChange)="setFilter({ mainRole: $event })"
              />
            </div>
            <div class="i-field">
              <label class="i-field__label" for="intel-pl-min-fights">{{ t('intel.pl.filter.minFights') }}</label>
              <input
                id="intel-pl-min-fights"
                type="number"
                class="input input--sm pl-min-fights"
                min="0"
                step="1"
                inputmode="numeric"
                [value]="filters().minFights"
                (change)="setMinFights($any($event.target).value)"
              />
            </div>
            <app-checkbox
              inputId="intel-pl-active"
              [label]="t('intel.pl.filter.activeOnly')"
              [checked]="filters().activeOnly"
              (checkedChange)="setFilter({ activeOnly: $event })"
            />
            @if (filtersActive()) {
              <button type="button" class="btn btn--ghost btn--sm" (click)="clearFilters()">
                {{ t('ui.filters.clear') }}
              </button>
            }
          </div>
        }
      </div>

      @if (showInsights()) {
        @if (view() === 'combat') {
          <section class="i-section" aria-labelledby="intel-pl-insights">
            <div class="i-section__head">
              <h2 class="i-section__title" id="intel-pl-insights">{{ t('intel.rs.insights') }}</h2>
            </div>
            <div class="i-grid i-grid--3">
              <app-intel-chart-card [title]="t('intel.rs.roles')" [hint]="t('intel.rs.rolesHint')" [chart]="roleChart()" [stale]="loading()" height="15rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rs.presence')" [hint]="t('intel.rs.presenceHint')" [chart]="presenceChart()" [stale]="loading()" height="15rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rs.survival')" [hint]="t('intel.rs.survivalHint')" [chart]="survivalChart()" [stale]="loading()" height="15rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rs.output')" [hint]="t('intel.rs.outputHint')" [chart]="outputChart()" [stale]="loading()" height="15rem" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topDamage')" [hint]="t('intel.rs.topDamageHint')" [rows]="topDamage()" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topHealing')" [hint]="t('intel.rs.topHealingHint')" [rows]="topHealing()" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topAssists')" [hint]="t('intel.rs.topAssistsHint')" [rows]="topAssists()" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topSurvival')" [hint]="t('intel.rs.topSurvivalHint', { n: minFights })" [rows]="topSurvival()" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topBuild')" [hint]="t('intel.rs.topBuildHint', { n: minFights })" [rows]="topBuild()" [empty]="t('intel.c.noData')" />
            </div>
          </section>
        } @else {
          <section class="i-section" aria-labelledby="intel-pl-production">
            <div class="i-section__head">
              <h2 class="i-section__title" id="intel-pl-production">{{ t('intel.rs.production') }}</h2>
            </div>
            <div class="i-grid i-grid--3">
              <app-intel-chart-card [title]="t('intel.rs.totals')" [hint]="t('intel.rs.totalsHint')" [chart]="totalsChart()" [stale]="loading()" height="15rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rs.regions')" [hint]="t('intel.rs.regionsHint')" [chart]="regionsChart()" [stale]="loading()" height="15rem" [empty]="t('intel.c.noData')" />
              <app-intel-chart-card [title]="t('intel.rs.resources')" [hint]="t('intel.rs.resourcesHint')" [chart]="resourcesChart()" [stale]="loading()" height="15rem" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topPve')" [hint]="t('intel.rs.topPveHint')" [rows]="topLifetime('pve')" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topGathering')" [hint]="t('intel.rs.topGatheringHint')" [rows]="topLifetime('gathering')" [empty]="t('intel.c.noData')" />
              <app-intel-rank-card [title]="t('intel.rs.topCrafting')" [hint]="t('intel.rs.topCraftingHint')" [rows]="topLifetime('crafting')" [empty]="t('intel.c.noData')" />
            </div>
          </section>
        }
      }

      <app-data-table
        [columns]="columns()"
        [rows]="rows()"
        [loading]="loading()"
        [error]="failed()"
        (retry)="reload()"
        [trackBy]="trackMember"
        [pageSize]="25"
        emptyIcon="users"
        [emptyLabel]="'intel.pl.empty'"
        [rowClickable]="true"
        (rowClick)="open($event)"
      >
        <ng-template dataTableCell="member" let-row>
          <span class="i-name">
            <app-avatar size="sm" [userId]="row.user_id" [username]="row.username" />
            <span class="i-name__text">
              @if (canOpen(row)) {
                <a
                  class="i-link"
                  [routerLink]="['/intel/players', row.user_id]"
                  [queryParams]="period.queryParams()"
                  (click)="$event.stopPropagation()"
                >
                  {{ row.username }}
                </a>
              } @else {
                <span class="font-semibold">{{ row.username }}</span>
              }
              @if (row.albion_name && row.albion_name !== row.username) {
                <span class="i-name__sub">{{ row.albion_name }}</span>
              } @else if (!row.linked) {
                <span class="i-name__sub">{{ t('intel.notLinked') }}</span>
              }
            </span>
          </span>
        </ng-template>
        <ng-template dataTableCell="fights" let-row>
          @if (row.fights === 0) {
            <span class="i-faint text-xs">{{ t('intel.pl.noFights') }}</span>
          } @else {
            <span class="tabular-nums font-semibold">{{ fmt.int(row.fights) }}</span>
          }
        </ng-template>
        <ng-template dataTableCell="attendance" let-row>
          <span class="tabular-nums font-semibold" [class.text-warning]="isLow(row.attendance_rate)">{{ fmt.pct(row.attendance_rate) }}</span>
        </ng-template>
        <ng-template dataTableCell="win_rate" let-row>
          <span class="tabular-nums">{{ fmt.pct(row.win_rate) }}</span>
        </ng-template>
        <ng-template dataTableCell="kd" let-row>
          <span class="tabular-nums">{{ fmt.ratio(row.kd_ratio) }}</span>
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
        <ng-template dataTableCell="build" let-row>
          @if (row.build_compliance.rate === null) {
            <span class="i-faint" [attr.title]="t('intel.pl.buildNone')">—</span>
          } @else {
            <span
              class="chip chip--sm tabular-nums"
              [class]="fmt.rateChip(row.build_compliance.rate)"
              [attr.title]="complianceTitle(row)"
            >
              {{ fmt.pct(row.build_compliance.rate) }}
            </span>
          }
        </ng-template>
        <ng-template dataTableCell="survival" let-row>
          <span class="tabular-nums">{{ fmt.pct(row.survival_rate) }}</span>
        </ng-template>
        <ng-template dataTableCell="assists" let-row>
          <span class="tabular-nums">{{ fmt.int(row.assists) }}</span>
        </ng-template>
        <ng-template dataTableCell="damage" let-row>
          <span class="tabular-nums">{{ row.damage_done > 0 ? fmt.compact(row.damage_done) : '—' }}</span>
        </ng-template>
        <ng-template dataTableCell="healing" let-row>
          <span class="tabular-nums">{{ row.healing_done > 0 ? fmt.compact(row.healing_done) : '—' }}</span>
        </ng-template>
        <ng-template dataTableCell="ip" let-row>
          <span class="tabular-nums">{{ fmt.int(row.avg_item_power) }}</span>
        </ng-template>
        <ng-template dataTableCell="weapons" let-row>
          @if (row.weapons.length === 0) {
            <span class="i-faint">—</span>
          } @else {
            <span class="i-weapons" [attr.title]="weaponsLabel(row)">
              @for (weapon of row.weapons.slice(0, 3); track weapon.weapon) {
                <app-weapon-icon size="sm" [weaponKey]="weapon.weapon" [fallback]="fmt.weapon(weapon.weapon).charAt(0)" />
              }
              <span class="sr-only">{{ weaponsLabel(row) }}</span>
            </span>
          }
        </ng-template>
        <ng-template dataTableCell="role" let-row>
          @if (row.main_role) {
            <app-role-tag [role]="observed(row.main_role)" />
          } @else {
            <span class="i-faint">—</span>
          }
        </ng-template>
        <ng-template dataTableCell="last_fight" let-row>
          <span class="i-muted whitespace-nowrap">{{ fmt.date(row.last_fight_at) }}</span>
        </ng-template>
        <ng-template dataTableCell="pve" let-row>
          <span class="tabular-nums">{{ lifetimeCell(row, 'pve') }}</span>
        </ng-template>
        <ng-template dataTableCell="gathering" let-row>
          <span class="tabular-nums">{{ lifetimeCell(row, 'gathering') }}</span>
        </ng-template>
        <ng-template dataTableCell="crafting" let-row>
          <span class="tabular-nums">{{ lifetimeCell(row, 'crafting') }}</span>
        </ng-template>
        <ng-template dataTableCell="fishing" let-row>
          <span class="tabular-nums">{{ lifetimeCell(row, 'fishing') }}</span>
        </ng-template>
        <ng-template dataTableCell="farming" let-row>
          <span class="tabular-nums">{{ lifetimeCell(row, 'farming') }}</span>
        </ng-template>
        <ng-template dataTableCell="focus" let-row>
          <span class="i-muted">{{ focusLabel(row) }}</span>
        </ng-template>
      </app-data-table>

      @if ((data()?.unlinked_players?.length ?? 0) > 0) {
        <section class="i-card" aria-labelledby="intel-pl-unlinked">
          <div class="i-card__head">
            <div>
              <h2 class="i-card__title" id="intel-pl-unlinked">{{ t('intel.pl.unlinked') }}</h2>
              <p class="i-card__hint">{{ t('intel.pl.unlinkedHint') }}</p>
            </div>
          </div>
          <ul class="i-chips">
            @for (player of data()!.unlinked_players; track player.name) {
              <li class="chip">
                <span class="text-[var(--color-text)]">{{ player.name }}</span>
                <span class="tabular-nums">{{ t('intel.pl.fightsCount', { n: player.fights }) }}</span>
              </li>
            }
          </ul>
        </section>
      }

      @if (showOperations() && data(); as d) {
        <app-guild-operations [period]="d.period" />
      }
    </div>
  `,
})
export class IntelPlayersPage {
  private readonly intel = inject(IntelService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly data = signal<IntelRoster | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  private requestId = 0;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly observed = toObservedRole;

  /** Attendance under half reads as a warning, like the design's show-up column. */
  protected isLow(rate: number | null): boolean {
    return rate !== null && rate < 50;
  }

  /** Read once from the URL, written back on every change. */
  protected readonly filters = signal<RosterFilters>(this.readFilters());

  protected readonly filtersActive = computed(() => {
    const f = this.filters();
    return !!f.rank || !!f.mainRole || !!f.minFights || f.activeOnly;
  });

  /** The roster after the filters: what the table and the charts read. */
  private readonly members = computed<IntelRosterMember[]>(() =>
    filterRoster(this.data()?.members ?? [], this.filters()),
  );

  protected readonly rankOptions = computed<SelectOption[]>(() => {
    const ranks = new Set((this.data()?.members ?? []).map((m) => m.role).filter(Boolean));
    if (this.filters().rank) ranks.add(this.filters().rank);
    return [
      { value: '', label: this.t('intel.pl.filter.anyRank') },
      ...[...ranks].sort((a, b) => a.localeCompare(b)).map((rank) => ({ value: rank, label: rank })),
    ];
  });

  protected readonly mainRoleOptions = computed<SelectOption[]>(() => {
    const roles = new Set(
      (this.data()?.members ?? []).map((m) => m.main_role).filter((role): role is string => !!role),
    );
    const selected = this.filters().mainRole;
    if (selected && selected !== NO_MAIN_ROLE) roles.add(selected);
    return [
      { value: '', label: this.t('intel.pl.filter.anyRole') },
      { value: NO_MAIN_ROLE, label: this.t('intel.pl.filter.noRole') },
      ...[...roles]
        .sort((a, b) => a.localeCompare(b))
        .map((role) => ({ value: role, label: this.t(roleLabelKey(toObservedRole(role))) })),
    ];
  });

  protected setFilter(change: Partial<RosterFilters>): void {
    this.filters.update((filters) => ({ ...filters, ...change }));
    this.writeFilters();
  }

  protected setMinFights(value: string): void {
    const text = value.trim();
    this.setFilter({ minFights: /^\d+$/.test(text) && Number(text) > 0 ? String(Number(text)) : '' });
  }

  protected clearFilters(): void {
    this.filters.set({ rank: '', mainRole: '', minFights: '', activeOnly: false });
    this.writeFilters();
  }

  private readFilters(): RosterFilters {
    const params = this.route.snapshot.queryParamMap;
    const minFights = params.get('min_fights') ?? '';
    return {
      rank: (params.get('rank') ?? '').trim(),
      mainRole: (params.get('main_role') ?? '').trim(),
      minFights: /^\d+$/.test(minFights) && Number(minFights) > 0 ? String(Number(minFights)) : '',
      activeOnly: params.get('active') === 'true',
    };
  }

  private writeFilters(): void {
    const f = this.filters();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        rank: f.rank || null,
        main_role: f.mainRole || null,
        min_fights: f.minFights || null,
        active: f.activeOnly ? 'true' : null,
      },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected readonly rows = computed<IntelRosterMember[]>(() =>
    [...this.members()].sort(
      (a, b) => b.fights - a.fights || a.username.localeCompare(b.username),
    ),
  );

  protected readonly view = signal<RosterView>('combat');

  /** Event operations follow the combat period, and only officers see the guild report. */
  protected readonly showOperations = computed(
    () => this.view() === 'combat' && this.auth.hasPermission('intel.report.view'),
  );

  protected readonly viewOptions = computed<readonly TabOption[]>(() => [
    { id: 'combat', label: this.t('intel.pl.viewCombat') },
    { id: 'production', label: this.t('intel.pl.viewProduction') },
  ]);

  protected setView(id: string): void {
    this.view.set(id === 'production' ? 'production' : 'combat');
  }

  /** When the freshest copy was fetched, or that none was. */
  protected readonly productionHint = computed(() => {
    const latest = (this.data()?.members ?? [])
      .map((m) => m.lifetime?.fetched_at)
      .filter((at): at is string => !!at)
      .sort()
      .at(-1);
    return latest
      ? this.t('intel.pl.productionHint', { date: this.fmt.date(latest) })
      : this.t('intel.pl.productionNone');
  });

  protected lifetimeCell(row: IntelRosterMember, key: ProductionKey): string {
    const value = lifetimeValue(row, key);
    return value === null || value === 0 ? '—' : this.fmt.compact(value);
  }

  protected focusLabel(row: IntelRosterMember): string {
    const focus = mainFocus(row);
    return focus ? this.t(PRODUCTION_LABELS[focus]) : '—';
  }

  protected readonly columns = computed<readonly DataTableColumn<IntelRosterMember>[]>(() =>
    this.view() === 'production' ? this.productionColumns : this.combatColumns,
  );

  /**
   * The member column searches the Discord name and the linked Albion character together, so
   * either finds the row; it sorts by the Discord name.
   */
  private readonly memberColumn: DataTableColumn<IntelRosterMember> = {
    key: 'member',
    label: 'intel.pl.member',
    searchable: true,
    sortable: true,
    accessor: (r) => (r.albion_name ? `${r.username} ${r.albion_name}` : r.username),
    comparator: compareBy((r) => r.username.toLowerCase()),
    exportValue: (r) => (r.albion_name && r.albion_name !== r.username ? `${r.username} (${r.albion_name})` : r.username),
  };

  /** A sortable numeric column; members without a figure sort below every real value. */
  private numeric(
    key: string,
    label: TranslationKey,
    pick: (row: IntelRosterMember) => number | null,
  ): DataTableColumn<IntelRosterMember> {
    return { key, label, sortable: true, accessor: (r) => pick(r) ?? -1, comparator: compareBy(pick), align: 'right' };
  }

  private readonly productionColumns: readonly DataTableColumn<IntelRosterMember>[] = [
    this.memberColumn,
    ...PRODUCTION_KEYS.map((key) => this.numeric(key, PRODUCTION_LABELS[key], (r) => lifetimeValue(r, key))),
    {
      key: 'focus',
      label: 'intel.life.focus',
      sortable: true,
      accessor: (r) => mainFocus(r) ?? '',
      comparator: compareBy((r) => {
        const focus = mainFocus(r);
        return focus ? this.t(PRODUCTION_LABELS[focus]) : null;
      }),
    },
  ];

  private readonly combatColumns: readonly DataTableColumn<IntelRosterMember>[] = [
    this.memberColumn,
    this.numeric('fights', 'intel.fights', (r) => r.fights),
    this.numeric('attendance', 'intel.pl.attendance', (r) => r.attendance_rate),
    this.numeric('win_rate', 'intel.winRate', (r) => r.win_rate),
    this.numeric('kd', 'intel.kd', (r) => r.kd_ratio),
    this.numeric('kills', 'intel.kills', (r) => r.kills),
    this.numeric('deaths', 'intel.col.deaths', (r) => r.deaths),
    this.numeric('assists', 'intel.col.assists', (r) => r.assists),
    this.numeric('survival', 'intel.col.survival', (r) => r.survival_rate),
    this.numeric('build', 'intel.col.onBuild', (r) => r.build_compliance.rate),
    this.numeric('damage', 'intel.col.damage', (r) => r.damage_done),
    this.numeric('healing', 'intel.col.healing', (r) => r.healing_done),
    this.numeric('kill_fame', 'intel.killFame', (r) => r.kill_fame),
    this.numeric('ip', 'intel.avgIp', (r) => r.avg_item_power),
    { key: 'weapons', label: 'intel.pl.weapons', accessor: (r) => this.weaponsLabel(r) },
    {
      key: 'role',
      label: 'intel.pl.mainRole',
      sortable: true,
      accessor: (r) => r.main_role,
      comparator: compareBy((r) => r.main_role),
    },
    {
      key: 'last_fight',
      label: 'intel.pl.lastFight',
      sortable: true,
      accessor: (r) => r.last_fight_at ?? '',
      comparator: compareBy((r) => r.last_fight_at),
    },
  ];

  /** Members with fewer fights than this stay out of the rate leaderboards (one lucky fight is noise). */
  protected readonly minFights = MIN_FIGHTS_FOR_RATE;

  /** The squad charts need the whole roster; a member who sees only themselves gets the table. */
  protected readonly showInsights = computed(() => {
    const d = this.data();
    if (!d || d.scope !== 'all') return false;
    return this.view() === 'production'
      ? d.members.some((m) => !!m.lifetime)
      : d.members.some((m) => m.fights > 0);
  });

  private readonly colors = computed(() => {
    const dark = this.theme.isDark();
    return { ...intelColors(chartPalette(dark), chartChrome(dark)), roles: roleColors(dark) };
  });

  private readonly fighters = computed(() => this.members().filter((m) => m.fights > 0));

  protected readonly roleChart = computed(() => {
    const counts = new Map<ObservedRole, number>();
    for (const m of this.fighters()) {
      if (!m.main_role) continue;
      const role = toObservedRole(m.main_role);
      counts.set(role, (counts.get(role) ?? 0) + 1);
    }
    if (counts.size === 0) return null;
    const c = this.colors();
    return buildPieChart({
      slices: [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([role, count]) => ({ name: this.t(roleLabelKey(role)), value: count, color: c.roles[role] })),
      nameHeader: this.t('fights.role'),
      valueHeader: this.t('intel.rs.members'),
      format: (v) => this.fmt.int(v),
      chrome: c.chrome,
    });
  });

  private scatter(
    pickX: (m: IntelRosterMember) => number | null,
    pickY: (m: IntelRosterMember) => number | null,
    names: { x: TranslationKey; y: TranslationKey },
    format: { x: (v: number | null) => string; y: (v: number | null) => string },
    percent: { x?: boolean; y?: boolean },
    color: string,
  ) {
    const points = this.fighters()
      .map((m) => ({ label: m.albion_name ?? m.username, x: pickX(m), y: pickY(m) }))
      .filter((p): p is { label: string; x: number; y: number } => p.x !== null && p.y !== null);
    if (points.length < 2) return null;
    return buildScatterChart({
      points,
      labelHeader: this.t('intel.pl.member'),
      xName: this.t(names.x),
      yName: this.t(names.y),
      formatX: format.x,
      formatY: format.y,
      xPercent: percent.x,
      yPercent: percent.y,
      color,
      chrome: this.colors().chrome,
    });
  }

  protected readonly presenceChart = computed(() =>
    this.scatter(
      (m) => m.attendance_rate,
      (m) => (m.wins + m.losses > 0 ? m.win_rate : null),
      { x: 'intel.pl.attendance', y: 'intel.winRate' },
      { x: (v) => this.fmt.pct(v), y: (v) => this.fmt.pct(v) },
      { x: true, y: true },
      this.colors().palette.ally,
    ),
  );

  protected readonly survivalChart = computed(() =>
    this.scatter(
      (m) => m.kd_ratio,
      (m) => m.survival_rate,
      { x: 'intel.kd', y: 'intel.col.survival' },
      { x: (v) => this.fmt.ratio(v), y: (v) => this.fmt.pct(v) },
      { y: true },
      this.colors().palette.fights,
    ),
  );

  protected readonly outputChart = computed(() =>
    this.scatter(
      (m) => (m.damage_done > 0 || m.healing_done > 0 ? m.damage_done : null),
      (m) => (m.damage_done > 0 || m.healing_done > 0 ? m.healing_done : null),
      { x: 'intel.col.damage', y: 'intel.col.healing' },
      { x: (v) => this.fmt.compact(v), y: (v) => this.fmt.compact(v) },
      {},
      this.colors().palette.regearPaid,
    ),
  );

  /** The top ten members by one figure, as rank-card rows. */
  private ranked(
    members: readonly IntelRosterMember[],
    score: (m: IntelRosterMember) => number | null,
    show: (value: number) => string,
    sub?: (m: IntelRosterMember) => string,
  ): IntelRankRow[] {
    const top = members
      .map((m) => ({ m, value: score(m) }))
      .filter((e): e is { m: IntelRosterMember; value: number } => e.value !== null && e.value > 0)
      .sort((a, b) => b.value - a.value || a.m.username.localeCompare(b.m.username))
      .slice(0, 10);
    const shares = sharesOf(top.map((e) => e.value));
    return top.map((e, i) => ({
      id: String(e.m.user_id),
      label: e.m.username,
      sub: sub ? sub(e.m) : e.m.albion_name !== e.m.username ? e.m.albion_name : null,
      value: show(e.value),
      share: shares[i],
      link: this.canOpen(e.m) ? ['/intel/players', e.m.user_id] : null,
      queryParams: this.period.queryParams(),
    }));
  }

  private readonly regulars = computed(() => this.fighters().filter((m) => m.fights >= MIN_FIGHTS_FOR_RATE));
  private readonly fightsSub = (m: IntelRosterMember) => this.t('intel.rs.fightsSub', { n: m.fights });

  protected readonly topDamage = computed(() => this.ranked(this.fighters(), (m) => m.damage_done, (v) => this.fmt.compact(v)));
  protected readonly topHealing = computed(() => this.ranked(this.fighters(), (m) => m.healing_done, (v) => this.fmt.compact(v)));
  protected readonly topAssists = computed(() => this.ranked(this.fighters(), (m) => m.assists, (v) => this.fmt.int(v)));
  protected readonly topSurvival = computed(() =>
    this.ranked(this.regulars(), (m) => m.survival_rate, (v) => this.fmt.pct(v), this.fightsSub),
  );
  protected readonly topBuild = computed(() =>
    this.ranked(this.regulars(), (m) => m.build_compliance.rate, (v) => this.fmt.pct(v), this.fightsSub),
  );

  private readonly withLifetime = computed(() => this.members().filter((m) => !!m.lifetime));

  protected readonly totalsChart = computed(() => {
    const members = this.withLifetime();
    if (members.length === 0) return null;
    const c = this.colors();
    const totals = PRODUCTION_KEYS.map((key) => members.reduce((sum, m) => sum + (lifetimeValue(m, key) ?? 0), 0));
    if (totals.every((v) => v === 0)) return null;
    return buildBarChart({
      categories: PRODUCTION_KEYS.map((key) => this.t(PRODUCTION_LABELS[key])),
      categoryHeader: this.t('intel.rs.activity'),
      series: [{ name: this.t('intel.rs.fame'), data: totals, color: c.palette.lootIn }],
      format: (v) => (v === null ? '—' : this.fmt.compact(v)),
      chrome: c.chrome,
    });
  });

  protected readonly regionsChart = computed(() => {
    const members = this.withLifetime();
    const regions: { key: keyof NonNullable<IntelRosterMember['lifetime']>['pve']; label: TranslationKey }[] = [
      { key: 'royal', label: 'intel.life.pve.royal' },
      { key: 'outlands', label: 'intel.life.pve.outlands' },
      { key: 'avalon', label: 'intel.life.pve.avalon' },
      { key: 'hellgate', label: 'intel.life.pve.hellgate' },
      { key: 'corrupted_dungeon', label: 'intel.life.pve.corrupted' },
      { key: 'mists', label: 'intel.life.pve.mists' },
    ];
    const values = regions.map((r) => members.reduce((sum, m) => sum + (m.lifetime?.pve[r.key] ?? 0), 0));
    if (values.every((v) => v === 0)) return null;
    const c = this.colors();
    return buildBarChart({
      categories: regions.map((r) => this.t(r.label)),
      categoryHeader: this.t('intel.rs.activity'),
      horizontal: true,
      series: [{ name: this.t('intel.rs.fame'), data: values, color: c.palette.lootIn }],
      format: (v) => (v === null ? '—' : this.fmt.compact(v)),
      chrome: c.chrome,
    });
  });

  protected readonly resourcesChart = computed(() => {
    const members = this.withLifetime();
    const resources: { key: 'fiber' | 'hide' | 'ore' | 'rock' | 'wood'; label: TranslationKey }[] = [
      { key: 'fiber', label: 'intel.life.res.fiber' },
      { key: 'hide', label: 'intel.life.res.hide' },
      { key: 'ore', label: 'intel.life.res.ore' },
      { key: 'rock', label: 'intel.life.res.rock' },
      { key: 'wood', label: 'intel.life.res.wood' },
    ];
    const c = this.colors();
    const slices = resources.map((r, i) => ({
      name: this.t(r.label),
      value: members.reduce((sum, m) => sum + (m.lifetime?.gathering[r.key] ?? 0), 0),
      color: seriesColor(c.palette, i),
    }));
    if (slices.every((s) => s.value === 0)) return null;
    return buildPieChart({
      slices,
      nameHeader: this.t('intel.life.gathering'),
      valueHeader: this.t('intel.rs.fame'),
      format: (v) => (v === null ? '—' : this.fmt.compact(v)),
      chrome: c.chrome,
    });
  });

  private readonly lifetimeRanks = computed(() => {
    const members = this.withLifetime();
    const rank = (key: ProductionKey) => this.ranked(members, (m) => lifetimeValue(m, key), (v) => this.fmt.compact(v));
    return { pve: rank('pve'), gathering: rank('gathering'), crafting: rank('crafting') } as const;
  });

  protected topLifetime(key: 'pve' | 'gathering' | 'crafting'): IntelRankRow[] {
    return this.lifetimeRanks()[key];
  }

  protected readonly trackMember = (row: IntelRosterMember): unknown => row.user_id;

  constructor() {
    effect(() => {
      const query = this.period.query();
      untracked(() => void this.load(query));
    });
  }

  protected reload(): void {
    void this.load(this.period.query());
  }

  protected canOpen(row: IntelRosterMember): boolean {
    return (
      this.auth.hasPermission('intel.report.view') || row.user_id === this.auth.profile()?.user_id
    );
  }

  protected open(row: IntelRosterMember): void {
    if (this.canOpen(row)) {
      void this.router.navigate(['/intel/players', row.user_id], {
        queryParams: this.period.queryParams(),
      });
    }
  }

  protected complianceTitle(row: IntelRosterMember): string {
    const c = row.build_compliance;
    return this.t('intel.pl.buildTitle', {
      matched: c.matched,
      secondary: c.secondary,
      mismatched: c.mismatched,
      unobserved: c.unobserved,
    });
  }

  protected weaponsLabel(row: IntelRosterMember): string {
    const names = row.weapons.slice(0, 2).map((weapon) => this.fmt.weapon(weapon.weapon));
    return names.length === 0 ? '—' : names.join(', ');
  }

  private async load(query: ReturnType<IntelPeriodState['query']>): Promise<void> {
    const id = ++this.requestId;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const roster = await firstValueFrom(this.intel.roster(query));
      if (id === this.requestId) {
        this.data.set(roster);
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
}
