import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { PassRatesView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon, type IconName } from '../../shared/components/icon/icon';

interface EarnRow {
  readonly key: string;
  readonly label: string;
  readonly icon: IconName;
  readonly xp: number;
}

/**
 * "How to earn XP" on `/season`: every XP source that currently pays, with its base amount, and
 * the member's multiplier when it is not ×1.
 */
@Component({
  selector: 'app-season-earn-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <section class="earn-card" aria-labelledby="season-earn-heading">
      <h2 id="season-earn-heading" class="earn-card__title">{{ t('season.earn.title') }}</h2>
      @if (rows().length > 0) {
        <ul class="earn">
          @for (row of rows(); track row.key) {
            <li class="earn__row">
              <span class="earn__icon" aria-hidden="true"><app-icon [name]="row.icon" size="1rem" /></span>
              <span class="earn__label">{{ row.label }}</span>
              <span class="num earn__xp">{{ t('season.earn.amount', { xp: row.xp }) }}</span>
            </li>
          }
        </ul>
        <p class="earn-card__hint">{{ t('season.earn.hint', { multiplier: multiplierText() }) }}</p>
      } @else {
        <p class="earn-card__hint">{{ t('season.earn.none') }}</p>
      }
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }

      p,
      h2,
      ul {
        margin: 0;
      }

      .earn-card {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding: 1.75rem;
        border-radius: var(--radius-panels, 1.25rem);
        background: var(--color-surface);
      }

      .earn-card__title {
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
        color: var(--color-text);
      }

      .earn-card__hint {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .earn {
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
        padding: 0;
        list-style: none;
      }

      .earn__row {
        display: flex;
        align-items: center;
        gap: 0.875rem;
        font-size: var(--ui-text-md);
        font-weight: 600;
        color: var(--color-text);
      }

      .earn__icon {
        display: grid;
        flex-shrink: 0;
        place-items: center;
        width: 2.5rem;
        height: 2.5rem;
        border-radius: var(--radius-md, 0.625rem);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
      }

      .earn__label {
        flex: 1;
        min-width: 0;
      }

      .earn__xp {
        flex-shrink: 0;
        color: var(--color-warning);
        font-weight: 700;
        text-align: right;
      }
    `,
  ],
})
export class SeasonEarnCard {
  private readonly translate = inject(TranslateService);

  readonly rates = input.required<PassRatesView>();
  readonly multiplier = input<string | number>(1);

  protected readonly multiplierText = computed(() => {
    const parsed = Number(this.multiplier());
    return `×${(Number.isFinite(parsed) ? parsed : 1).toFixed(2)}`;
  });

  /** Only sources that pay right now. */
  protected readonly rows = computed<EarnRow[]>(() => {
    const rates = this.rates();
    const rows: EarnRow[] = [
      { key: 'vod', label: this.t('season.earn.vod'), icon: 'activity', xp: rates.vod },
      { key: 'event_create', label: this.t('season.earn.eventCreate'), icon: 'calendar', xp: rates.event_create },
      { key: 'event_complete', label: this.t('season.earn.eventComplete'), icon: 'check', xp: rates.event_complete },
      { key: 'fight_attendance', label: this.t('season.earn.fightAttendance'), icon: 'swords', xp: rates.fight_attendance },
      {
        key: 'message',
        label: this.t('season.earn.message', {
          seconds: rates.message_cooldown_secs,
          chars: rates.message_min_chars,
        }),
        icon: 'bell',
        xp: rates.message,
      },
    ];
    return rows.filter((row) => row.xp > 0);
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
