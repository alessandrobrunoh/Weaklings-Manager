import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  IntelCompAnalysis,
  IntelCountBucket,
  IntelGroupRecord,
  IntelRoleAverage,
  IntelWeaponRecord,
  IntelWeaponRoleRow,
} from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Chart } from '../../shared/components/chart/chart';
import { chartChrome, chartPalette, roleColors } from '../../shared/components/chart/chart-theme';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { OBSERVED_ROLES, RoleTag, roleLabelKey, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { IntelChartCard } from './intel-chart-card';
import { buildBarChart, buildRoleMixChart, intelColors, type RoleMixRow } from './intel-charts';
import { IntelFormat } from './intel-format';
import { compareBy } from './intel-insights';

/** Fewer decided fights than this and a win rate is not worth calling out. */
export const MIN_DECIDED_TO_COMPARE = 3;

/** Our healer share against theirs, as the backend buckets it. */
const HEALER_EDGES: readonly string[] = ['more', 'even', 'fewer'];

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
 * the weapons each side brings, and the weapon → role table every figure rests on. Three
 * charts test a role against the result: having more healers than the enemy, how many tanks
 * we field, and our mean role mix in victories against defeats.
 */
@Component({
  selector: 'app-comp-analysis',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, DataTable, DataTableCell, IntelChartCard, RoleTag, WeaponIcon],
  styleUrls: ['./intel-ui.css'],
  host: { class: 'i-page' },
  styles: `
    .reference > summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      list-style: none;
      cursor: pointer;
      border-radius: var(--radius-sm);
    }
    .reference > summary::-webkit-details-marker {
      display: none;
    }
    .reference > summary::after {
      content: '';
      flex-shrink: 0;
      width: 0.5rem;
      height: 0.5rem;
      border-right: 2px solid var(--color-text-secondary);
      border-bottom: 2px solid var(--color-text-secondary);
      transform: rotate(45deg);
      transition: transform 150ms ease;
    }
    .reference[open] > summary::after {
      transform: rotate(-135deg);
    }
    .reference > summary:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 4px;
    }
  `,
  template: `
    @if (analysis(); as a) {
      @if (a.fights === 0) {
        <p class="i-empty">{{ t('intel.ca.none') }}</p>
      } @else {
        <div class="i-grid i-grid--2">
          <section class="i-card" aria-labelledby="intel-ca-size">
            <div class="i-card__head">
              <div>
                <h2 class="i-card__title" id="intel-ca-size">{{ t('intel.ca.bySize') }}</h2>
                <p class="i-card__hint">{{ t('intel.ca.bySizeHint') }}</p>
              </div>
            </div>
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

          <section class="i-card" aria-labelledby="intel-ca-sides">
            <div class="i-card__head">
              <div>
                <h2 class="i-card__title" id="intel-ca-sides">{{ t('intel.ca.sides') }}</h2>
                <p class="i-card__hint">{{ t('intel.ca.sidesHint') }}</p>
              </div>
            </div>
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

          <section class="i-card" aria-labelledby="intel-ca-healers">
            <div class="i-card__head">
              <div>
                <h2 class="i-card__title" id="intel-ca-healers">{{ t('intel.ca.healers') }}</h2>
                <p class="i-card__hint">{{ healerHint() }}</p>
              </div>
            </div>
            <div class="i-table">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('intel.ca.healerShare') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.fights') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.winRate') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (bucket of a.healer_share; track bucket.bucket) {
                    <tr>
                      <th scope="row" class="tabular-nums">{{ bucket.bucket }}%</th>
                      <td class="i-num">{{ fmt.int(bucket.fights) }}</td>
                      <td class="i-num">
                        <span class="chip chip--sm tabular-nums" [class]="fmt.rateChip(bucket.win_rate)">{{ fmt.pct(bucket.win_rate) }}</span>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </section>

          <app-intel-chart-card [title]="t('intel.cax.healerEdge')" [hint]="t('intel.cax.healerEdgeHint')" [chart]="healerEdgeChart()" height="13rem" [empty]="t('intel.c.noData')" />
          <app-intel-chart-card [title]="t('intel.cax.tanks')" [hint]="t('intel.cax.tanksHint')" [chart]="tankChart()" height="13rem" [empty]="t('intel.c.noData')" />
          <app-intel-chart-card [title]="t('intel.cax.mixByOutcome')" [hint]="t('intel.cax.mixByOutcomeHint')" [chart]="mixByOutcomeChart()" height="14rem" [empty]="t('intel.c.noData')" />

          <section class="i-card" aria-labelledby="intel-ca-deaths">
            <div class="i-card__head">
              <div>
                <h2 class="i-card__title" id="intel-ca-deaths">{{ t('intel.ca.roleDeaths') }}</h2>
                <p class="i-card__hint">{{ t('intel.ca.roleDeathsHint') }}</p>
              </div>
            </div>
            <div class="i-table">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('fights.role') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.ca.appearances') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.col.deaths') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.ca.perAppearance') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of a.role_deaths; track row.role) {
                    <tr>
                      <th scope="row"><app-role-tag [role]="observed(row.role)" /></th>
                      <td class="i-num">{{ fmt.int(row.appearances) }}</td>
                      <td class="i-num">{{ fmt.int(row.deaths) }}</td>
                      <td class="i-num font-semibold">{{ fmt.dec(row.deaths_per_appearance, 2) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </section>

          <section class="i-card" aria-labelledby="intel-ca-our-weapons">
            <div class="i-card__head">
              <div>
                <h2 class="i-card__title" id="intel-ca-our-weapons">{{ t('intel.ca.ourWeapons') }}</h2>
                <p class="i-card__hint">{{ t('intel.ca.ourWeaponsHint') }}</p>
              </div>
            </div>
            <div class="i-table">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('intel.pd.weapon') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.fights') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.winRate') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.ca.deathsPer') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (weapon of a.our_weapons; track weapon.weapon) {
                    <tr>
                      <th scope="row">
                        <span class="i-weapon">
                          <app-weapon-icon size="sm" [weaponKey]="weapon.weapon" [fallback]="fmt.weapon(weapon.weapon).charAt(0)" />
                          <span class="i-name__text">
                            {{ fmt.weapon(weapon.weapon) }}
                            <app-role-tag class="mt-1" [role]="observed(weapon.role)" />
                          </span>
                        </span>
                      </th>
                      <td class="i-num">{{ fmt.int(weapon.fights) }}</td>
                      <td class="i-num font-semibold">{{ fmt.pct(weapon.win_rate) }}</td>
                      <td class="i-num">{{ fmt.dec(perAppearance(weapon), 2) }}</td>
                    </tr>
                  } @empty {
                    <tr><td colspan="4" class="i-muted">{{ t('intel.pd.nothing') }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
          </section>

          <section class="i-card" aria-labelledby="intel-ca-enemy-weapons">
            <div class="i-card__head">
              <div>
                <h2 class="i-card__title" id="intel-ca-enemy-weapons">{{ t('intel.ca.enemyWeapons') }}</h2>
                <p class="i-card__hint">{{ t('intel.ca.enemyWeaponsHint') }}</p>
              </div>
            </div>
            <div class="i-table">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('intel.pd.weapon') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.fights') }}</th>
                    <th scope="col" class="i-num">{{ t('intel.ca.ourWinRate') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (weapon of a.enemy_weapons; track weapon.weapon) {
                    <tr>
                      <th scope="row">
                        <span class="i-weapon">
                          <app-weapon-icon size="sm" [weaponKey]="weapon.weapon" [fallback]="fmt.weapon(weapon.weapon).charAt(0)" />
                          <span class="i-name__text">
                            {{ fmt.weapon(weapon.weapon) }}
                            <app-role-tag class="mt-1" [role]="observed(weapon.role)" />
                          </span>
                        </span>
                      </th>
                      <td class="i-num">{{ fmt.int(weapon.fights) }}</td>
                      <td class="i-num">
                        <span class="chip chip--sm tabular-nums" [class]="fmt.rateChip(weapon.win_rate)">{{ fmt.pct(weapon.win_rate) }}</span>
                      </td>
                    </tr>
                  } @empty {
                    <tr><td colspan="3" class="i-muted">{{ t('intel.pd.nothing') }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
          </section>
        </div>
      }
    }

    <details class="i-card reference" (toggle)="onReferenceToggle($event)">
      <summary class="i-card__title">{{ t('intel.ca.reference') }}</summary>
      <div class="mb-4">
        <p class="i-card__hint">{{ t('intel.ca.referenceHint') }}</p>
      </div>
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
            <span class="i-weapon">
              <app-weapon-icon size="sm" [weaponKey]="row.weapon" [fallback]="fmt.weapon(row.weapon).charAt(0)" />
              <span class="i-name__text">
                <span class="font-semibold">{{ fmt.weapon(row.weapon) }}</span>
                <span class="i-name__sub">{{ row.weapon }}</span>
              </span>
            </span>
          </ng-template>
          <ng-template dataTableCell="role" let-row>
            <app-role-tag [role]="observed(row.role)" />
          </ng-template>
          <ng-template dataTableCell="sure" let-row>
            @if (!row.sure) {
              <span class="chip chip--sm chip--warning">{{ t('intel.ca.toCheck') }}</span>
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

  private readonly colors = computed(() => {
    const dark = this.theme.isDark();
    return intelColors(chartPalette(dark), chartChrome(dark));
  });

  /** Win rate per bucket, with the fight count beside it (the record has no separate losses). */
  private rateChart(buckets: readonly IntelCountBucket[], label: (bucket: string) => string, header: string) {
    if (buckets.every((b) => b.decided === 0)) return null;
    const c = this.colors();
    return buildBarChart({
      categories: buckets.map((b) => label(b.bucket)),
      categoryHeader: header,
      percent: true,
      series: [{ name: this.t('intel.winRate'), data: buckets.map((b) => b.win_rate), color: c.win }],
      format: (v) => this.fmt.pct(v),
      extra: [{ header: this.t('intel.fights'), values: buckets.map((b) => this.fmt.int(b.fights)) }],
      chrome: c.chrome,
    });
  }

  protected readonly healerEdgeChart = computed(() =>
    this.rateChart(
      this.analysis()?.healer_edge ?? [],
      (bucket) => (HEALER_EDGES.includes(bucket) ? this.t(`intel.cax.edge.${bucket}` as TranslationKey) : bucket),
      this.t('intel.cax.edge'),
    ),
  );

  protected readonly tankChart = computed(() =>
    this.rateChart(
      this.analysis()?.tank_count ?? [],
      (bucket) => this.t('intel.cax.tanksN', { n: bucket }),
      this.t('intel.cax.tanksCol'),
    ),
  );

  protected readonly mixByOutcomeChart = computed(() => {
    const mix = this.analysis()?.role_mix_by_outcome;
    if (!mix || (mix.wins.length === 0 && mix.losses.length === 0)) return null;
    const roles = OBSERVED_ROLES.filter((role) =>
      [...mix.wins, ...mix.losses].some((r) => toObservedRole(r.role) === role && r.avg > 0),
    );
    if (roles.length === 0) return null;
    const avgOf = (list: readonly IntelRoleAverage[], role: string) =>
      list.filter((r) => toObservedRole(r.role) === role).reduce((sum, r) => sum + r.avg, 0);
    const c = this.colors();
    return buildBarChart({
      categories: roles.map((role) => this.t(roleLabelKey(role))),
      categoryHeader: this.t('fights.role'),
      series: [
        { name: this.t('intel.patterns.inWins'), data: roles.map((role) => avgOf(mix.wins, role)), color: c.win },
        { name: this.t('intel.patterns.inLosses'), data: roles.map((role) => avgOf(mix.losses, role)), color: c.loss },
      ],
      format: (v) => this.fmt.dec(v, 1),
      chrome: c.chrome,
    });
  });

  // Weapon role reference, fetched the first time the panel opens.
  protected readonly referenceOpened = signal(false);
  protected readonly reference = signal<IntelWeaponRoleRow[]>([]);
  protected readonly referenceLoading = signal(false);
  protected readonly referenceFailed = signal(false);

  protected readonly referenceColumns: readonly DataTableColumn<IntelWeaponRoleRow>[] = [
    {
      key: 'weapon',
      label: 'intel.pd.weapon',
      searchable: true,
      sortable: true,
      accessor: (r) => `${r.weapon} ${this.fmt.weapon(r.weapon)}`,
      comparator: compareBy((r) => this.fmt.weapon(r.weapon)),
    },
    { key: 'role', label: 'fights.role', sortable: true, accessor: (r) => r.role, comparator: compareBy((r) => r.role) },
    { key: 'kind', label: 'intel.ca.kind', sortable: true, accessor: (r) => r.kind, comparator: compareBy((r) => r.kind) },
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
