import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../icon/icon';
import { type BuffChipItem, formatSignedPercent, isDebuff } from './buff-format';

/**
 * A row of buff and debuff chips: name and signed percent, plus the end date when asked.
 *
 * A debuff never relies on colour alone: it has a down chevron, a minus sign, a dashed border and
 * a "Debuff" prefix for screen readers. Buffs get an up chevron and a plus sign.
 *
 * @example
 * ```html
 * <app-buff-chips [buffs]="chips" [showExpiry]="true" />
 * ```
 */
@Component({
  selector: 'app-buff-chips',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  styles: `
    :host {
      display: block;
    }
    .buff-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.375rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .buff-chip {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      min-height: 1.375rem;
      padding: 0 0.5rem 0 0.3125rem;
      border: 1px solid color-mix(in oklab, var(--color-success) 32%, transparent);
      border-radius: var(--radius-sm);
      background: var(--color-success-container);
      color: var(--color-text);
      font-size: 0.75rem;
      line-height: 1rem;
      white-space: nowrap;
    }
    .buff-chip--debuff {
      border-style: dashed;
      border-color: color-mix(in oklab, var(--color-error) 45%, transparent);
      background: var(--color-error-container);
    }
    .buff-chip__icon {
      color: var(--color-success);
    }
    .buff-chip--debuff .buff-chip__icon {
      color: var(--color-error);
    }
    .buff-chip__value {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-weight: 600;
    }
    .buff-chip__expiry {
      color: var(--color-text-secondary);
    }
  `,
  template: `
    @if (buffs().length > 0) {
      <ul class="buff-chips" [attr.aria-label]="ariaLabel() || t('buffs.listLabel')">
        @for (buff of buffs(); track buff.id) {
          @let debuff = isDebuff(buff.percent);
          <li class="buff-chip" [class.buff-chip--debuff]="debuff" [attr.data-buff-kind]="debuff ? 'debuff' : 'buff'">
            <app-icon
              class="buff-chip__icon"
              [name]="debuff ? 'chevron-down' : 'chevron-up'"
              size="0.75rem"
              aria-hidden="true"
            />
            <span class="sr-only">{{ debuff ? t('buffs.kind.debuff') : t('buffs.kind.buff') }}:</span>
            <span>{{ buff.name }}</span>
            <span class="buff-chip__value">{{ percent(buff.percent) }}</span>
            @if (showExpiry() && buff.expiresAt !== undefined) {
              <span class="buff-chip__expiry">
                · {{ buff.expiresAt ? t('buffs.until', { date: formatDate(buff.expiresAt) }) : t('buffs.permanent') }}
              </span>
            }
          </li>
        }
      </ul>
    }
  `,
})
export class BuffChips {
  private readonly translate = inject(TranslateService);

  readonly buffs = input.required<readonly BuffChipItem[]>();
  /** Show "until <date>" or "until revoked" after each value. */
  readonly showExpiry = input(false);
  /** Accessible name of the list; defaults to "Buffs and debuffs". */
  readonly ariaLabel = input('');

  protected readonly isDebuff = isDebuff;

  protected t(key: TranslationKey, params?: Record<string, string | number>): string {
    return this.translate.t(key, params);
  }

  protected percent(value: number): string {
    return formatSignedPercent(value, this.translate.locale());
  }

  protected formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? iso
      : date.toLocaleDateString(this.translate.locale(), { dateStyle: 'medium' });
  }
}
