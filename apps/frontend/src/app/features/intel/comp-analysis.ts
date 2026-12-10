import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { IntelCompAnalysis, IntelGroupRecord, IntelWeaponRecord, IntelWeaponRoleRow } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Chart } from '../../shared/components/chart/chart';
import { chartChrome, roleColors } from '../../shared/components/chart/chart-theme';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { OBSERVED_ROLES, RoleTag, roleLabelKey, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { buildRoleMixChart, type RoleMixRow } from './intel-charts';
import { IntelFormat } from './intel-format';

/** Fewer decided fights than this and a win rate is not worth calling out. */
export const MIN_DECIDED_TO_COMPARE = 3;

/** The healer-share bucket with the best win rate among those with enough decided fights. */
export function bestHealerBucket<T extends IntelGroupRecord & { bucket: string }>(buckets: readonly T[]): T | null {
  return (
    buckets
      .filter((b) => b.decided >= MIN_DECIDED_TO_COMPARE && b.win_rate !== null)
      .sort((a, b) => (b.win_rate ?? 0) - (a.win_rate ?? 0) || b.fights - a.fights)[0] ?? null
  );
}

/** Deaths per appearance of a weapon; null without appearances. */
export function deathsPerAppearance(weapon: IntelWeaponRecord): number | null {
  return weapon.appearances > 0 ? weapon.deaths / weapon.appearances : null;
}

/**
 * How the guild's comps are built across every fight of the period, one answer per question:
 * the role mix as fights grow, ours against theirs, healer share and wins, which roles die,
 * the weapons each side brings, and the weapon → role table every figure rests on.
 */
@Component({
  selector: 'app-comp-analysis',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, DataTable, DataTableCell, RoleTag],
  template: `
    @if (analysis(); as a) {
      @if (a.fights === 0) {
        <p class="text-sm" style="color: var(--color-text-secondary)">{{ t('intel.ca.none') }}</p>
      } @else {
        <div class="grid gap-4 lg:grid-cols-2">
          <section class="card p-4" aria-labelledby="intel-ca-size">
            <h2 class="eyebrow" id="intel-ca-size">{{ t('intel.ca.bySize') }}</h2>
            <p class="mb-2 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ t('intel.ca.bySizeHint') }}</p>
            @if (sizeChart(); as chart) {
              <app-chart
                [option]="chart.option"
                height="14rem"
                [label]="t('intel.ca.bySize')"
                [tableHead]="chart.tableHead"
                [tableRows]="chart.tableRows"
              />
            }
          </section>

          <section class="card p-4" aria-labelledby="intel-ca-sides">
            <h2 class="eyebrow" id="intel-ca-sides">{{ t('intel.ca.sides') }}</h2>
            <p class="mb-2 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ t('intel.ca.sidesHint') }}</p>
            @if (sidesChart(); as chart) {
              <app-chart
                [option]="chart.option"
                height="9rem"
                [label]="t('intel.ca.sides')"
                [tableHead]="chart.tableHead"
                [tableRows]="chart.tableRows"
              />
            }
          </section>

          <section class="card p-4" aria-labelledby="intel-ca-healers">
            <h2 class="eyebrow" id="intel-ca-healers">{{ t('intel.ca.healers') }}</h2>
            <p class="mb-2 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ healerHint() }}</p>
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">{{ t('intel.ca.healerShare') }}</th>
                  <th scope="col" class="text-right">{{ t('intel.fights') }}</th>
                  <th scope="col" class="text-right">{{ t('intel.winRate') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (bucket of a.healer_share; track bucket.bucket) {
                  <tr>
                    <th scope="row" class="mono font-medium">{{ bucket.bucket }}%</th>
                    <td class="mono text-right">{{ fmt.int(bucket.fights) }}</td>
                    <td class="text-right">
                      <span class="chip mono" [class]="fmt.rateChip(bucket.win_rate)">{{ fmt.pct(bucket.win_rate) }}</span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </section>

          <section class="card p-4" aria-labelledby="intel-ca-deaths">
            <h2 class="eyebrow" id="intel-ca-deaths">{{ t('intel.ca.roleDeaths') }}</h2>
            <p class="mb-2 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ t('intel.ca.roleDeathsHint') }}</p>
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">{{ t('fights.role') }}</th>
                  <th scope="col" class="text-right">{{ t('intel.ca.appearances') }}</th>
                  <th scope="col" class="text-right">{{ t('intel.col.deaths') }}</th>
                  <th scope="col" class="text-right">{{ t('intel.ca.perAppearance') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (row of a.role_deaths; track row.role) {
                  <tr>
                    <th scope="row"><app-role-tag [role]="observed(row.role)" /></th>
                    <td class="mono text-right">{{ fmt.int(row.appearances) }}</td>
                    <td class="mono text-right">{{ fmt.int(row.deaths) }}</td>
                    <td class="mono text-right">{{ fmt.dec(row.deaths_per_appearance, 2) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </section>

          <section class="card p-4" aria-labelledby="intel-ca-our-weapons">
            <h2 class="eyebrow" id="intel-ca-our-weapons">{{ t('intel.ca.ourWeapons') }}</h2>
            <p class="mb-2 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ t('intel.ca.ourWeaponsHint') }}</p>
            <div class="overflow-x-auto">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('intel.pd.weapon') }}</th>
                    <th scope="col" class="text-right">{{ t('intel.fights') }}</th>
                    <th scope="col" class="text-right">{{ t('intel.winRate') }}</th>
                    <th scope="col" class="text-right">{{ t('intel.ca.deathsPer') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (weapon of a.our_weapons; track weapon.weapon) {
                    <tr>
                      <th scope="row" class="font-medium">
                        <span class="flex items-center gap-2">
                          <app-role-tag [role]="observed(weapon.role)" />
                          {{ fmt.weapon(weapon.weapon) }}
                        </span>
                      </th>
                      <td class="mono text-right">{{ fmt.int(weapon.fights) }}</td>
                      <td class="mono text-right">{{ fmt.pct(weapon.win_rate) }}</td>
                      <td class="mono text-right">{{ fmt.dec(perAppearance(weapon), 2) }}</td>
                    </tr>
                  } @empty {
                    <tr><td colspan="4" style="color: var(--color-text-secondary)">{{ t('intel.pd.nothing') }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
          </section>

          <section class="card p-4" aria-labelledby="intel-ca-enemy-weapons">
            <h2 class="eyebrow" id="intel-ca-enemy-weapons">{{ t('intel.ca.enemyWeapons') }}</h2>
            <p class="mb-2 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ t('intel.ca.enemyWeaponsHint') }}</p>
            <div class="overflow-x-auto">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('intel.pd.weapon') }}</th>
                    <th scope="col" class="text-right">{{ t('intel.fights') }}</th>
                    <th scope="col" class="text-right">{{ t('intel.ca.ourWinRate') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (weapon of a.enemy_weapons; track weapon.weapon) {
                    <tr>
                      <th scope="row" class="font-medium">
                        <span class="flex items-center gap-2">
                          <app-role-tag [role]="observed(weapon.role)" />
                          {{ fmt.weapon(weapon.weapon) }}
                        </span>
                      </th>
                      <td class="mono text-right">{{ fmt.int(weapon.fights) }}</td>
                      <td class="text-right">
                        <span class="chip mono" [class]="fmt.rateChip(weapon.win_rate)">{{ fmt.pct(weapon.win_rate) }}</span>
                      </td>
                    </tr>
                  } @empty {
                    <tr><td colspan="3" style="color: var(--color-text-secondary)">{{ t('intel.pd.nothing') }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
          </section>
        </div>
      }
    }

    <details class="card mt-4 p-4" (toggle)="onReferenceToggle($event)">
      <summary class="cursor-pointer text-sm font-medium">{{ t('intel.ca.reference') }}</summary>
      <p class="mb-3 mt-2 text-xs" style="color: var(--color-text-secondary)">{{ t('intel.ca.referenceHint') }}</p>
      @if (referenceOpened()) {
        <app-data-table
          [columns]="referenceColumns"
          [rows]="reference()"
          [loading]="referenceLoading()"
          [error]="referenceFailed()"
          (retry)="loadReference()"
          [trackBy]="trackWeapon"
          [pageSize]="20"
          emptyIcon="package"
          [emptyLabel]="'intel.pd.nothing'"
        >
          <ng-template dataTableCell="weapon" let-row>
            <span class="font-medium">{{ fmt.weapon(row.weapon) }}</span>
            <span class="mono ml-2 text-xs" style="color: var(--color-text-tertiary)">{{ row.weapon }}</span>
          </ng-template>
          <ng-template dataTableCell="role" let-row>
            <app-role-tag [role]="observed(row.role)" />
          </ng-template>
          <ng-template dataTableCell="sure" let-row>
            @if (!row.sure) {
              <span class="chip chip--warning">{{ t('intel.ca.toCheck') }}</span>
            }
          </ng-template>
        </app-data-table>
      }
    </details>
  `,
})
export class CompAnalysis {
  private readonly intel = inject(IntelService);
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);

  readonly analysis = input<IntelCompAnalysis | null | undefined>(null);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);
  protected readonly observed = toObservedRole;
  protected readonly perAppearance = deathsPerAppearance;
  private readonly roleName = (role: string) => this.t(roleLabelKey(toObservedRole(role)));

  private chart(rows: RoleMixRow[], groupHeader: string) {
    const dark = this.theme.isDark();
    return buildRoleMixChart({
      rows,
      roles: OBSERVED_ROLES,
      roleName: this.roleName,
      groupHeader,
      colors: roleColors(dark),
      chrome: chartChrome(dark),
    });
  }

  protected readonly sizeChart = computed(() => {
    const sizes = this.analysis()?.by_size ?? [];
    if (sizes.length === 0) return null;
    return this.chart(
      sizes.map((s) => ({
        label: this.t('intel.ca.players', { n: s.bucket }),
        note: this.t('intel.ca.sizeNote', { fights: s.fights, rate: this.fmt.pct(s.win_rate) }),
        counts: s.roles,
      })),
      this.t('intel.ca.size'),
    );
  });

  protected readonly sidesChart = computed(() => {
    const mix = this.analysis()?.role_mix;
    if (!mix || (mix.ours.length === 0 && mix.theirs.length === 0)) return null;
    return this.chart(
      [
        { label: this.t('fights.sides.friendly'), counts: mix.ours },
        { label: this.t('intel.ca.opponents'), counts: mix.theirs },
      ],
      this.t('intel.ca.side'),
    );
  });

  protected readonly healerHint = computed(() => {
    const best = bestHealerBucket(this.analysis()?.healer_share ?? []);
    return best
      ? this.t('intel.ca.healersBest', { bucket: best.bucket, rate: this.fmt.pct(best.win_rate), n: best.fights })
      : this.t('intel.ca.healersHint');
  });

  // Weapon role reference, fetched the first time the panel opens.
  protected readonly referenceOpened = signal(false);
  protected readonly reference = signal<IntelWeaponRoleRow[]>([]);
  protected readonly referenceLoading = signal(false);
  protected readonly referenceFailed = signal(false);

  protected readonly referenceColumns: readonly DataTableColumn<IntelWeaponRoleRow>[] = [
    { key: 'weapon', label: 'intel.pd.weapon', searchable: true, sortable: true, accessor: (r) => `${r.weapon} ${this.fmt.weapon(r.weapon)}` },
    { key: 'role', label: 'fights.role', sortable: true, accessor: (r) => r.role },
    { key: 'kind', label: 'intel.ca.kind', sortable: true, accessor: (r) => r.kind },
    { key: 'sure', label: 'intel.ca.sure', accessor: (r) => (r.sure ? 1 : 0) },
  ];

  protected readonly trackWeapon = (row: IntelWeaponRoleRow): unknown => row.weapon;

  protected onReferenceToggle(event: Event): void {
    const open = (event.target as HTMLDetailsElement).open;
    if (open && !this.referenceOpened()) {
      this.referenceOpened.set(true);
      void this.loadReference();
    }
  }

  protected async loadReference(): Promise<void> {
    this.referenceLoading.set(true);
    this.referenceFailed.set(false);
    try {
      this.reference.set(await firstValueFrom(this.intel.weaponRoles()));
    } catch {
      this.referenceFailed.set(true);
    } finally {
      this.referenceLoading.set(false);
    }
  }
}
