import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';

/** One line of a ranked list. */
export interface IntelRankRow {
  readonly id: string;
  readonly label: string;
  /** Quiet second line (guild, Albion name, role...). */
  readonly sub?: string | null;
  /** The figure on the right, already formatted. */
  readonly value: string;
  /** 0–100: draws a share bar under the label, relative to the list's top value. */
  readonly share?: number;
  /** Tier-less weapon id: shows the weapon icon before the label. */
  readonly weapon?: string | null;
  /** Router link for the label. */
  readonly link?: readonly (string | number)[] | null;
  readonly queryParams?: Record<string, string> | null;
}

let nextRankId = 0;

/** Scale `values` so the largest is 100, for {@link IntelRankRow.share}. */
export function sharesOf(values: readonly number[]): number[] {
  const top = Math.max(0, ...values);
  return values.map((value) => (top > 0 ? (value / top) * 100 : 0));
}

/**
 * A titled card listing the top entries of one ranking as hairline rows (Finance "Money in"
 * style): label left, figure right, an optional share bar and weapon icon. Used for every
 * leaderboard on the Intel tabs so they read the same.
 */
@Component({
  selector: 'app-intel-rank-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, WeaponIcon],
  styleUrls: ['./intel-ui.css'],
  host: {
    '[class.i-span-2]': 'wide()',
  },
  styles: `
    .rank__label {
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
      min-width: 0;
      flex: 1;
    }
    .rank__pos {
      flex-shrink: 0;
      width: 1.25rem;
      color: var(--color-text-tertiary);
      font-size: var(--ui-text-sm, 0.8125rem);
      font-variant-numeric: tabular-nums;
      font-weight: 600;
    }
  `,
  template: `
    <section class="i-card h-full" [attr.aria-labelledby]="headingId">
      <div class="i-card__head">
        <div>
          <h2 class="i-card__title" [id]="headingId">{{ title() }}</h2>
          @if (hint()) {
            <p class="i-card__hint">{{ hint() }}</p>
          }
        </div>
      </div>
      @if (rows().length === 0) {
        <p class="i-empty">{{ empty() }}</p>
      } @else {
        <ol class="i-rows">
          @for (row of rows(); track row.id; let i = $index) {
            <li class="i-row">
              <span class="rank__pos">{{ i + 1 }}</span>
              <span class="rank__label">
                <span class="i-weapon">
                  @if (row.weapon) {
                    <app-weapon-icon size="sm" [weaponKey]="row.weapon" [fallback]="row.label.charAt(0)" />
                  }
                  <span class="i-name__text">
                    @if (row.link) {
                      <a class="i-link i-row__title" [routerLink]="row.link" [queryParams]="row.queryParams ?? null">{{ row.label }}</a>
                    } @else {
                      <span class="i-row__title">{{ row.label }}</span>
                    }
                    @if (row.sub) {
                      <span class="i-name__sub">{{ row.sub }}</span>
                    }
                  </span>
                </span>
                @if (row.share !== undefined) {
                  <span class="i-bar" aria-hidden="true"><span [style.width.%]="row.share"></span></span>
                }
              </span>
              <span class="i-row__value">{{ row.value }}</span>
            </li>
          }
        </ol>
      }
    </section>
  `,
})
export class IntelRankCard {
  readonly title = input.required<string>();
  readonly hint = input('');
  readonly rows = input<readonly IntelRankRow[]>([]);
  readonly empty = input('');
  readonly wide = input(false);

  protected readonly headingId = `intel-rank-${++nextRankId}`;
}
