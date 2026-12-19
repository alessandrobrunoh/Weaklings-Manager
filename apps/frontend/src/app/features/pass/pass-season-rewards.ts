import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type {
  ProgressionPassView,
  SeasonRewardHolderView,
  SeasonRewardView,
} from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { TooltipDirective } from '../../shared/directives/tooltip.directive';
import { regearItemIconUrl } from '../regears/regear-items';
import { rewardsIfEndedToday, seasonTier } from './pass-rules';
import { KIND_ICONS } from './pass-track';

/** Holders listed by name before the row switches to an avatar stack. */
const NAMED_HOLDERS = 2;
const STACK_MAX = 4;

interface TierRow {
  readonly reward: SeasonRewardView;
  readonly label: string;
  readonly mine: boolean;
  readonly level: boolean;
}

/**
 * "Season-end rewards" on `/pass`: what each final rank range and level tier pays, who holds it
 * right now and what the caller would get if the season ended today. Presentational.
 */
@Component({
  selector: 'app-pass-season-rewards',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, TooltipDirective],
  template: `
    <section class="card" aria-labelledby="pass-season-rewards-heading">
      <div class="head">
        <div class="head__text">
          <h2 id="pass-season-rewards-heading" class="title">{{ t('pass.seasonEnd.title') }}</h2>
          <p class="hint">{{ subtitle() }}</p>
        </div>
        @if (preview(); as text) {
          <p class="today">
            <app-icon name="trophy" size="0.875rem" />
            {{ text }}
          </p>
        }
      </div>

      @if (rows().length === 0) {
        <p class="hint empty">{{ t('pass.seasonEnd.empty') }}</p>
      } @else {
        <ul class="tiers">
          @for (row of rows(); track row.reward.id) {
            <li class="tier" [class.tier--mine]="row.mine">
              <span class="tier__label num">{{ row.label }}</span>

              <span class="tier__reward">
                <span class="tier__art" aria-hidden="true">
                  @if (row.reward.item_identifier) {
                    <img [src]="iconUrl(row.reward.item_identifier)" alt="" width="40" height="40" loading="lazy" />
                  } @else {
                    <app-icon [name]="kindIcon(row.reward.kind)" size="1.125rem" />
                  }
                </span>
                <span class="tier__text">
                  <span class="tier__title">{{ row.reward.title }}</span>
                  @if (rewardDetail(row.reward); as detail) {
                    <span class="tier__detail">{{ detail }}</span>
                  }
                </span>
              </span>

              <span class="tier__who">
                @if (row.level) {
                  @if (row.reward.holders.length > 0) {
                    <span class="stack" [appTooltip]="names(row.reward.holders)" tabindex="0"
                      [attr.aria-label]="names(row.reward.holders)">
                      @for (holder of row.reward.holders.slice(0, stackMax); track holder.user_id) {
                        <app-avatar class="stack__avatar" [username]="holder.display_name" size="sm" />
                      }
                    </span>
                  }
                  <span class="hint">{{ t('pass.seasonEnd.soFar', { count: row.reward.holder_count }) }}</span>
                } @else if (row.reward.holders.length === 0) {
                  <span class="hint">{{ t('pass.seasonEnd.open') }}</span>
                } @else if (row.reward.holders.length <= namedHolders) {
                  @for (holder of row.reward.holders; track holder.user_id) {
                    <span class="holder">
                      <app-avatar [username]="holder.display_name" size="sm" />
                      <span class="holder__name" [class.holder__name--me]="holder.user_id === meId()">
                        {{ holderText(holder) }}
                      </span>
                    </span>
                  }
                } @else {
                  <span class="stack" aria-hidden="true">
                    @for (holder of row.reward.holders.slice(0, stackMax); track holder.user_id) {
                      <app-avatar class="stack__avatar" [username]="holder.display_name" size="sm" />
                    }
                  </span>
                  <span class="stack__names">{{ names(row.reward.holders) }}</span>
                }
              </span>
            </li>
          }
        </ul>
      }

      <p class="foot">{{ t('pass.seasonEnd.footnote') }}</p>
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

      .card {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        min-width: 0;
        padding: 1.75rem 2rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }

      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 0.75rem 1.5rem;
      }

      .head__text {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .title {
        font-size: var(--ui-text-xl);
        font-weight: 700;
      }

      .today {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.375rem 0.875rem;
        border-radius: var(--radius-pills);
        background: color-mix(in oklab, var(--color-warning) 14%, transparent);
        color: var(--color-warning);
        font-size: var(--ui-text-sm);
        font-weight: 600;
      }

      .tiers {
        display: flex;
        flex-direction: column;
        padding: 0;
        list-style: none;
      }

      .tier {
        display: grid;
        grid-template-columns: 6.5rem minmax(0, 1.1fr) minmax(0, 1fr);
        align-items: center;
        gap: 0.5rem 1rem;
        padding: 0.875rem 0.75rem;
        border-top: 1px solid var(--color-border);
      }

      .tier:first-child {
        border-top: 0;
      }

      .tier--mine {
        border-radius: var(--radius-lg);
        background: color-mix(in oklab, var(--color-warning) 8%, transparent);
      }

      .tier--mine + .tier {
        border-top-color: transparent;
      }

      .tier__label {
        font-size: var(--ui-text-md);
        font-weight: 800;
      }

      .tier__reward {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-width: 0;
      }

      .tier__art {
        display: inline-flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        width: 2.5rem;
        height: 2.5rem;
        border-radius: var(--radius-md);
        background: var(--color-surface-2);
        color: var(--color-warning);
      }

      .tier__art img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }

      .tier__text {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }

      .tier__title {
        font-size: var(--ui-text-sm);
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .tier__detail {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
      }

      .tier__who {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.375rem 0.875rem;
        min-width: 0;
      }

      .holder {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        min-width: 0;
      }

      .holder__name {
        font-size: var(--ui-text-sm);
        font-weight: 600;
      }

      .holder__name--me {
        color: var(--color-warning);
      }

      .stack {
        display: inline-flex;
        border-radius: var(--radius-pills);
      }

      .stack:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .stack__avatar + .stack__avatar {
        margin-left: -0.25rem;
      }

      .stack__avatar {
        border-radius: var(--radius-full);
        box-shadow: 0 0 0 2px var(--color-surface);
      }

      .stack__names {
        min-width: 0;
        overflow: hidden;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .foot {
        color: var(--color-text-tertiary);
        font-size: var(--ui-text-xs);
      }

      @media (max-width: 48rem) {
        .card {
          padding: 1.25rem;
        }

        .tier {
          grid-template-columns: 4.5rem minmax(0, 1fr);
        }

        .tier__who {
          grid-column: 2;
        }
      }
    `,
  ],
})
export class PassSeasonRewards {
  private readonly translate = inject(TranslateService);

  readonly pass = input.required<ProgressionPassView>();
  readonly meId = input<number | null>(null);

  protected readonly namedHolders = NAMED_HOLDERS;
  protected readonly stackMax = STACK_MAX;

  private readonly mine = computed(() => {
    const pass = this.pass();
    if (pass.me.exempt) {
      return [];
    }
    return rewardsIfEndedToday(pass.season_rewards, {
      level: pass.me.level,
      xp: pass.me.xp,
      rank: pass.me.rank,
    });
  });

  protected readonly rows = computed<TierRow[]>(() => {
    const mineIds = new Set(this.mine().map((reward) => reward.id));
    return this.pass().season_rewards.map((reward) => {
      const tier = seasonTier(reward);
      const label = tier.kind === 'level'
        ? this.t('pass.seasonEnd.levelTier', { level: tier.level })
        : tier.to === null || tier.to === tier.from
          ? `#${tier.from}`
          : `#${tier.from}–${tier.to}`;
      return { reward, label, mine: mineIds.has(reward.id), level: tier.kind === 'level' };
    });
  });

  protected readonly preview = computed(() => {
    const mine = this.mine();
    if (mine.length === 0) {
      return null;
    }
    return this.t('pass.seasonEnd.today', { rewards: mine.map((reward) => reward.title).join(' + ') });
  });

  protected readonly subtitle = computed(() => {
    const ends = this.pass().season?.ends_at;
    const date = ends ? new Date(ends) : null;
    if (!date || Number.isNaN(date.getTime())) {
      return this.t('pass.seasonEnd.subtitleNoDate');
    }
    const formatted = new Intl.DateTimeFormat(this.translate.locale(), { month: 'short', day: 'numeric' }).format(date);
    return this.t('pass.seasonEnd.subtitle', { date: formatted });
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected kindIcon(kind: string): IconName {
    return KIND_ICONS[kind] ?? 'gift';
  }

  protected iconUrl(identifier: string): string {
    return regearItemIconUrl(identifier, 1, 80);
  }

  protected rewardDetail(reward: SeasonRewardView): string | null {
    if (reward.kind === 'silver' && reward.silver_amount) {
      return this.t('pass.pop.silver', { amount: reward.silver_amount.toLocaleString(this.translate.locale()) });
    }
    if (reward.kind === 'buff' && reward.buff_name) {
      return reward.buff_duration_days
        ? `${reward.buff_name} · ${this.t('season.pass.buffDays', { days: reward.buff_duration_days })}`
        : reward.buff_name;
    }
    return reward.description ?? null;
  }

  protected holderText(holder: SeasonRewardHolderView): string {
    const name = holder.user_id === this.meId() ? this.t('pass.you') : holder.display_name;
    return this.t('pass.seasonEnd.holder', { name, level: holder.level });
  }

  protected names(holders: readonly SeasonRewardHolderView[]): string {
    return holders
      .map((holder) => (holder.user_id === this.meId() ? this.t('pass.you') : holder.display_name))
      .join(', ');
  }
}
