import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { FightSideView } from '../../core/models/api.models';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import { Chart, type ChartTableRow } from '../../shared/components/chart/chart';
import { chartChrome, roleColors } from '../../shared/components/chart/chart-theme';
import { roleLabelKey } from '../../shared/components/role-tag/role-tag';
import {
  SIDE_LABEL_KEYS,
  compositionOption,
  kdRatio,
  orderedSides,
  presentRoles,
  roleCount,
} from './fight-combat';

/**
 * Who was on the field: one row per side (us, main enemy, third parties) with
 * totals, then the role composition of each side on one shared scale.
 *
 * Sides and roles are backend verdicts (`FightDetail.sides`); this component
 * only lays them out.
 */
@Component({
  selector: 'app-fight-sides',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart],
  styles: `
    :host {
      display: block;
    }
    .side-name {
      display: block;
      font-weight: 600;
    }
    .side-groups {
      display: block;
      max-width: 22rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
  template: `
    <section class="card p-4 space-y-4" aria-labelledby="fight-sides-title">
      <div>
        <h2 id="fight-sides-title" class="section-title">{{ t('fights.sides.title') }}</h2>
        <p class="hint">{{ t('fights.sides.hint') }}</p>
      </div>

      <div class="table-scroll">
        <table class="table">
          <thead>
            <tr>
              <th scope="col">{{ t('fights.side') }}</th>
              <th scope="col" class="num">{{ t('battles.players') }}</th>
              <th scope="col" class="num">{{ t('battles.kills') }}</th>
              <th scope="col" class="num">{{ t('battles.deaths') }}</th>
              <th scope="col" class="num">{{ t('fights.kdRatio') }}</th>
              <th scope="col" class="num">{{ t('battles.kill_fame') }}</th>
            </tr>
          </thead>
          <tbody>
            @for (side of rows(); track side.side) {
              <tr>
                <th scope="row">
                  <span class="side-name">{{ t(sideKey(side.side)) }}</span>
                  <span class="side-groups hint" [title]="side.groups.join(', ')">{{ groupsText(side.groups) }}</span>
                </th>
                <td class="num">{{ format(side.players) }}</td>
                <td class="num">{{ format(side.kills) }}</td>
                <td class="num">{{ format(side.deaths) }}</td>
                <td class="num font-semibold">{{ kd(side.kills, side.deaths) }}</td>
                <td class="num">{{ compact(side.kill_fame) }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      @if (hasRoles()) {
        <div>
          <h3 class="section-title section-title--sm mb-2">{{ t('fights.sides.compTitle') }}</h3>
          <app-chart
            [option]="option()"
            [height]="chartHeight()"
            [label]="t('fights.sides.compAria')"
            [tableHead]="tableHead()"
            [tableRows]="tableRows()"
          />
        </div>
      }
    </section>
  `,
})
export class FightSides {
  private readonly theme = inject(ThemeService);
  private readonly translate = inject(TranslateService);

  /** `FightDetail.sides`, in any order. */
  readonly sides = input.required<readonly FightSideView[]>();

  protected readonly t = this.translate.t.bind(this.translate);
  protected readonly sideKey = (side: FightSideView['side']) => SIDE_LABEL_KEYS[side];

  protected readonly rows = computed(() => orderedSides(this.sides()));
  protected readonly roles = computed(() => presentRoles(this.rows()));
  protected readonly hasRoles = computed(() => this.rows().some((side) => side.players > 0));
  protected readonly chartHeight = computed(() => `${4 + this.rows().length * 2.5}rem`);

  protected readonly option = computed(() =>
    compositionOption(
      this.rows(),
      {
        side: (side) => this.t(SIDE_LABEL_KEYS[side]),
        role: (role) => this.t(roleLabelKey(role)),
      },
      roleColors(this.theme.isDark()),
      chartChrome(this.theme.isDark()),
    ),
  );

  protected readonly tableHead = computed(() => [
    this.t('fights.side'),
    ...this.roles().map((role) => this.t(roleLabelKey(role))),
  ]);

  protected readonly tableRows = computed<ChartTableRow[]>(() =>
    this.rows().map((side) => [
      this.t(SIDE_LABEL_KEYS[side.side]),
      ...this.roles().map((role) => this.format(roleCount(side, role))),
    ]),
  );

  protected groupsText(groups: readonly string[]): string {
    if (groups.length <= 2) return groups.join(', ');
    return `${groups.slice(0, 2).join(', ')} ${this.t('fights.sides.more', { count: groups.length - 2 })}`;
  }

  protected kd(kills: number, deaths: number): string {
    return kdRatio(kills, deaths).toFixed(2);
  }

  protected format(value: number): string {
    return new Intl.NumberFormat(this.translate.locale()).format(value);
  }

  protected compact(value: number): string {
    return new Intl.NumberFormat(this.translate.locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(
      value,
    );
  }
}
