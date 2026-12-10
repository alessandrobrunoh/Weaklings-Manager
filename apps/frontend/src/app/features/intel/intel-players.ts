import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { IntelRoster, IntelRosterMember } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { Icon } from '../../shared/components/icon/icon';
import { RoleTag, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { GuildOperations } from './guild-operations';
import { IntelFormat } from './intel-format';
import { IntelPeriod, IntelPeriodState } from './intel-period';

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
 */
@Component({
  selector: 'app-intel-players',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, DataTable, DataTableCell, GuildOperations, Icon, IntelPeriod, RoleTag, RouterLink, Tabs, WeaponIcon],
  styleUrls: ['./intel-ui.css'],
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
      </div>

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
  private readonly router = inject(Router);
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

  protected readonly rows = computed<IntelRosterMember[]>(() =>
    [...(this.data()?.members ?? [])].sort(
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

  private readonly memberColumn: DataTableColumn<IntelRosterMember> = {
    key: 'member',
    label: 'intel.pl.member',
    searchable: true,
    sortable: true,
    accessor: (r) => r.username,
  };

  private readonly productionColumns: readonly DataTableColumn<IntelRosterMember>[] = [
    this.memberColumn,
    ...PRODUCTION_KEYS.map(
      (key): DataTableColumn<IntelRosterMember> => ({
        key,
        label: PRODUCTION_LABELS[key],
        sortable: true,
        accessor: (r) => lifetimeValue(r, key) ?? -1,
        align: 'right',
      }),
    ),
    { key: 'focus', label: 'intel.life.focus', accessor: (r) => mainFocus(r) ?? '' },
  ];

  private readonly combatColumns: readonly DataTableColumn<IntelRosterMember>[] = [
    this.memberColumn,
    { key: 'fights', label: 'intel.fights', sortable: true, accessor: (r) => r.fights, align: 'right' },
    { key: 'attendance', label: 'intel.pl.attendance', sortable: true, accessor: (r) => r.attendance_rate ?? -1, align: 'right' },
    { key: 'win_rate', label: 'intel.winRate', sortable: true, accessor: (r) => r.win_rate ?? -1, align: 'right' },
    { key: 'kd', label: 'intel.kd', sortable: true, accessor: (r) => r.kd_ratio ?? -1, align: 'right' },
    { key: 'kills', label: 'intel.kills', sortable: true, accessor: (r) => r.kills, align: 'right' },
    { key: 'deaths', label: 'intel.col.deaths', sortable: true, accessor: (r) => r.deaths, align: 'right' },
    { key: 'assists', label: 'intel.col.assists', sortable: true, accessor: (r) => r.assists, align: 'right' },
    { key: 'survival', label: 'intel.col.survival', sortable: true, accessor: (r) => r.survival_rate ?? -1, align: 'right' },
    { key: 'build', label: 'intel.col.onBuild', sortable: true, accessor: (r) => r.build_compliance.rate ?? -1, align: 'right' },
    { key: 'damage', label: 'intel.col.damage', sortable: true, accessor: (r) => r.damage_done, align: 'right' },
    { key: 'healing', label: 'intel.col.healing', sortable: true, accessor: (r) => r.healing_done, align: 'right' },
    { key: 'kill_fame', label: 'intel.killFame', sortable: true, accessor: (r) => r.kill_fame, align: 'right' },
    { key: 'ip', label: 'intel.avgIp', sortable: true, accessor: (r) => r.avg_item_power ?? -1, align: 'right' },
    { key: 'weapons', label: 'intel.pl.weapons', accessor: (r) => this.weaponsLabel(r) },
    { key: 'role', label: 'intel.pl.mainRole', accessor: (r) => r.main_role },
    { key: 'last_fight', label: 'intel.pl.lastFight', sortable: true, accessor: (r) => r.last_fight_at ?? '' },
  ];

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
