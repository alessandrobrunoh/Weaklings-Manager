import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { PassRatesView, PassWeekView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import {
  type AchievementProgress,
  achievementIcon,
  displayName,
  progressPercent,
} from '../../shared/components/profile-achievements/achievement-format';
import { almostThere } from '../settings/profile-achievements-panel';

/** Achievements listed under "Achievements", closest to done first. */
const ACHIEVEMENT_LIMIT = 4;

interface EarnRow {
  readonly key: string;
  readonly icon: IconName;
  readonly label: string;
  readonly xp: number;
}

/**
 * Right column of `/pass`: the XP each action pays (sources switched off are left out), the
 * achievements closest to unlocking with the XP each pays, and the caller's last seven days.
 * Presentational.
 */
@Component({
  selector: 'app-pass-earn',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink],
  template: `
    <section class="card" aria-labelledby="pass-earn-heading">
      <h2 id="pass-earn-heading" class="title">{{ t('season.earn.title') }}</h2>
      @if (rows().length === 0) {
        <p class="hint">{{ t('season.earn.none') }}</p>
      } @else {
        <ul class="earn">
          @for (row of rows(); track row.key) {
            <li class="earn__row">
              <span class="earn__icon" aria-hidden="true"><app-icon [name]="row.icon" size="1rem" /></span>
              <span class="earn__label">{{ row.label }}</span>
              <span class="earn__xp num">{{ t('pass.earn.amount', { xp: row.xp }) }}</span>
            </li>
          }
        </ul>
      }
      @if (multiplierText(); as text) {
        <p class="hint">{{ text }}</p>
      }
    </section>

    @if (nearAchievements().length > 0) {
      <section class="card" aria-labelledby="pass-achievements-heading">
        <div class="card__head">
          <h2 id="pass-achievements-heading" class="title">{{ t('pass.earn.achievements.title') }}</h2>
          <a class="link" routerLink="/profile">{{ t('pass.earn.achievements.all') }}</a>
        </div>
        <p class="hint">{{ t('pass.earn.achievements.hint') }}</p>
        <ul class="earn">
          @for (row of nearAchievements(); track row.definition_id) {
            <li class="ach">
              <span class="earn__icon" aria-hidden="true"><app-icon [name]="achievementIcon(row.icon)" size="1rem" /></span>
              <span class="ach__body">
                <span class="ach__top">
                  <span class="earn__label">{{ achievementName(row) }}</span>
                  <span class="earn__xp num">{{ t('pass.earn.amount', { xp: row.xp_reward }) }}</span>
                </span>
                <span
                  class="ach__bar"
                  role="progressbar"
                  [attr.aria-valuemin]="0"
                  [attr.aria-valuemax]="row.threshold"
                  [attr.aria-valuenow]="row.current"
                  [attr.aria-label]="achievementName(row)"
                >
                  <span class="ach__fill" [style.width.%]="percent(row)"></span>
                </span>
                <span class="ach__count num">{{ format(row.current) }} / {{ format(row.threshold) }}</span>
              </span>
            </li>
          }
        </ul>
      </section>
    }

    @if (showWeek()) {
      <section class="card" aria-labelledby="pass-week-heading">
        <h2 id="pass-week-heading" class="title">{{ t('pass.week.title') }}</h2>
        <dl class="week">
          <div class="week__stat">
            <dt>{{ t('pass.week.events') }}</dt>
            <dd class="num">{{ week().events }}</dd>
          </div>
          <div class="week__stat">
            <dt>{{ t('pass.week.xp') }}</dt>
            <dd class="num">+{{ format(week().xp) }}</dd>
          </div>
          <div class="week__stat">
            <dt>{{ t('pass.week.rank') }}</dt>
            <dd class="num" [class.up]="week().rank_change > 0" [class.down]="week().rank_change < 0">
              @if (week().rank_change > 0) {
                <span aria-hidden="true">▲</span><span class="sr-only">{{ t('pass.week.up') }}</span>{{ week().rank_change }}
              } @else if (week().rank_change < 0) {
                <span aria-hidden="true">▼</span><span class="sr-only">{{ t('pass.week.down') }}</span>{{ -week().rank_change }}
              } @else {
                <span aria-hidden="true">–</span><span class="sr-only">{{ t('pass.week.same') }}</span>
              }
            </dd>
          </div>
        </dl>
      </section>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        min-width: 0;
      }

      p,
      h2,
      ul,
      dl,
      dd {
        margin: 0;
      }

      .card {
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
        padding: 1.5rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }

      .title {
        font-size: var(--ui-text-lg);
        font-weight: 700;
      }

      .earn {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        padding: 0;
        list-style: none;
      }

      .earn__row {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-height: 2.5rem;
      }

      .earn__icon {
        display: inline-flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        width: 2rem;
        height: 2rem;
        border-radius: var(--radius-md);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
      }

      .earn__label {
        flex: 1;
        min-width: 0;
        font-size: var(--ui-text-sm);
      }

      .earn__xp {
        color: var(--color-warning);
        font-size: var(--ui-text-sm);
        font-weight: 700;
        white-space: nowrap;
      }

      .card__head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.75rem;
      }

      .link {
        color: var(--color-primary);
        font-size: var(--ui-text-sm);
        font-weight: 600;
        text-decoration: none;
        white-space: nowrap;
      }

      .link:hover {
        text-decoration: underline;
      }

      .ach {
        display: flex;
        align-items: flex-start;
        gap: 0.75rem;
        padding: 0.375rem 0;
      }

      .ach__body {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 0.3125rem;
        min-width: 0;
      }

      .ach__top {
        display: flex;
        align-items: baseline;
        gap: 0.5rem;
      }

      .ach__bar {
        display: block;
        height: 0.375rem;
        overflow: hidden;
        border-radius: var(--radius-full);
        background: var(--color-surface-2);
      }

      .ach__fill {
        display: block;
        height: 100%;
        border-radius: var(--radius-full);
        background: var(--color-warning);
      }

      .ach__count {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
      }

      .week {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 0.5rem;
      }

      .week__stat {
        display: flex;
        flex-direction: column-reverse;
        gap: 0.125rem;
        padding: 0.75rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
      }

      .week__stat dt {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
      }

      .week__stat dd {
        text-align: start;
        font-size: var(--ui-text-xl);
        font-weight: 800;
      }

      .up {
        color: var(--color-success);
      }

      .down {
        color: var(--color-error);
      }
    `,
  ],
})
export class PassEarn {
  private readonly translate = inject(TranslateService);

  readonly rates = input.required<PassRatesView>();
  readonly week = input.required<PassWeekView>();
  readonly multiplier = input<string | number>(1);
  /** Hidden for exempt members, who earn nothing. */
  readonly showWeek = input(true);
  /** The member's achievement progress; the closest ones that pay XP are listed. */
  readonly achievements = input<readonly AchievementProgress[]>([]);

  protected readonly nearAchievements = computed(() =>
    almostThere(this.achievements().filter((row) => row.xp_reward > 0)).slice(0, ACHIEVEMENT_LIMIT),
  );

  protected readonly achievementIcon = achievementIcon;

  protected readonly rows = computed<EarnRow[]>(() => {
    const rates = this.rates();
    const rows: EarnRow[] = [
      { key: 'create', icon: 'calendar', label: this.t('pass.earn.organise'), xp: rates.event_create },
      { key: 'complete', icon: 'users', label: this.t('pass.earn.join'), xp: rates.event_complete },
      { key: 'fight', icon: 'swords', label: this.t('pass.earn.fight'), xp: rates.fight_attendance },
      { key: 'vod', icon: 'image', label: this.t('pass.earn.vod'), xp: rates.vod },
      {
        key: 'message',
        icon: 'message-circle',
        label: this.t('pass.earn.message', { seconds: rates.message_cooldown_secs }),
        xp: rates.message,
      },
    ];
    return rows.filter((row) => row.xp > 0);
  });

  protected readonly multiplierText = computed(() => {
    const multiplier = Number(this.multiplier());
    if (!Number.isFinite(multiplier) || Math.abs(multiplier - 1) < 0.001) {
      return null;
    }
    return this.t('season.earn.hint', { multiplier: `×${multiplier.toLocaleString(this.translate.locale())}` });
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected format(value: number): string {
    return value.toLocaleString(this.translate.locale());
  }

  protected achievementName(row: AchievementProgress): string {
    return displayName(row.name, row.tier);
  }

  protected percent(row: AchievementProgress): number {
    return progressPercent(row.current, row.threshold);
  }
}
