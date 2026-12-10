import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { GuildRankView, ProgressionPassView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { type Rival, etaDays, levelProgressPercent, rankLevel } from './season-pass';

/**
 * "Your season" hero on `/season`: the level ring, season XP with the bar to the next level and
 * a pace-based estimate, the guild position with the gap to the next place, then the guild rank,
 * the next rank with its ETA, the multiplier and lifetime XP. Presentational: the page hands in
 * the pass and the rival from the Season XP board.
 */
@Component({
  selector: 'app-season-hero',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <section class="hero" aria-labelledby="season-me-heading">
      <h2 id="season-me-heading" class="sr-only">{{ t('season.me.title') }}</h2>
      <div class="hero__main">
        <div class="ring" role="img" [attr.aria-label]="t('season.hero.myLevel', { level: me().level })">
          <span class="ring__caption" aria-hidden="true">{{ t('season.hero.lv') }}</span>
          <span class="ring__level num" aria-hidden="true">{{ me().level }}</span>
        </div>

        <div class="hero__xp">
          <p class="hero__value num">{{ t('season.earn.xpValue', { xp: format(me().xp) }) }}</p>
          <div
            class="bar"
            role="progressbar"
            [attr.aria-label]="t('season.me.levelProgress')"
            aria-valuemin="0"
            aria-valuemax="100"
            [attr.aria-valuenow]="levelPercent()"
            [attr.aria-valuetext]="levelBarText()"
          >
            <div class="bar__fill" [style.width.%]="levelPercent()"></div>
          </div>
          <p class="hero__line">{{ nextLevelText() }}<span aria-hidden="true"> · </span>{{ paceText() }}</p>
        </div>

        <div class="hero__place">
          @if (me().rank) {
            <p class="hero__rank num">
              <span class="sr-only">{{ t('season.me.position', { rank: me().rank! }) }}</span>
              <span aria-hidden="true">#{{ me().rank }}</span>
            </p>
            @if (rival(); as r) {
              <p class="hero__rival">
                {{ r.ahead
                  ? t('season.hero.ahead', { xp: format(r.gap), name: r.name })
                  : t('season.hero.behind', { xp: format(r.gap), name: r.name }) }}
              </p>
            }
          } @else {
            <p class="hero__rank hero__rank--none">{{ t('season.hero.unranked') }}</p>
          }
        </div>
      </div>

      <div class="hero__foot">
        @if (me().guild_rank; as rank) {
          <span class="rank-badge">
            <app-icon name="shield" size="0.875rem" />
            <span class="sr-only">{{ t('season.me.rankLabel') }}:</span>
            {{ rank.name }}
          </span>
        } @else {
          <span class="rank-badge rank-badge--none">{{ t('season.me.noRank') }}</span>
        }

        @if (nextRank(); as next) {
          <span class="hero__next">
            <span class="font-semibold">{{ t('season.me.nextRank', { rank: next.rank.name, level: next.level }) }}</span>
            <span aria-hidden="true"> · </span>{{ t('season.me.xpMissing', { xp: format(next.missing) }) }}
            @if (next.etaText) {
              <span aria-hidden="true"> · </span>{{ next.etaText }}
            }
          </span>
        } @else if (me().guild_rank) {
          <span class="hero__next">{{ t('season.me.topRank') }}</span>
        }

        <span class="hero__extra">
          @if (showMultiplier()) {
            <span class="chip chip--warning num">{{ multiplierText() }} {{ t('season.hero.multiplier') }}</span>
          }
          <span class="hint">{{ t('season.hero.lifetimeXp') }}</span>
          <span class="num font-semibold">{{ format(me().lifetime_xp) }}</span>
        </span>
      </div>
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }

      p {
        margin: 0;
      }

      .hero {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
        padding: 2rem;
        border-radius: var(--radius-panels, 1.25rem);
        background: var(--color-surface);
      }

      .hero__main {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 1.5rem 2.25rem;
      }

      .ring {
        display: flex;
        flex-direction: column;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        width: 7.5rem;
        height: 7.5rem;
        border: 0.375rem solid var(--color-warning);
        border-radius: var(--radius-full);
      }

      .ring__caption {
        color: var(--color-warning);
        font-size: var(--ui-text-xs);
        font-weight: 700;
        letter-spacing: 0.06em;
      }

      .ring__level {
        font-size: 2.75rem;
        font-weight: 800;
        line-height: 1;
        color: var(--color-text);
      }

      .hero__xp {
        display: flex;
        flex: 1 1 18rem;
        flex-direction: column;
        gap: 0.875rem;
        min-width: 0;
        max-width: 35rem;
      }

      .hero__value {
        font-size: 2.25rem;
        font-weight: 800;
        line-height: 1.1;
        color: var(--color-text);
      }

      .bar {
        height: 0.5rem;
        width: 100%;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
        overflow: hidden;
      }

      .bar__fill {
        height: 100%;
        border-radius: var(--radius-pills);
        background: var(--color-warning);
        transition: width 150ms ease;
      }

      .hero__line {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-lg);
        font-weight: 500;
      }

      .hero__place {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 0.375rem;
        margin-left: auto;
        text-align: right;
      }

      .hero__rank {
        color: var(--color-warning);
        font-size: var(--ui-text-display, 3.5rem);
        font-weight: 800;
        line-height: 1;
      }

      .hero__rank--none {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-lg);
        font-weight: 600;
      }

      .hero__rival {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 500;
      }

      .hero__foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 1rem;
        padding-top: 1.25rem;
        border-top: 1px solid var(--color-border);
        font-size: var(--ui-text-md);
      }

      .rank-badge {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        min-height: 1.75rem;
        padding: 0.125rem 0.75rem;
        border-radius: var(--radius-pills);
        background: var(--color-warning-container);
        color: var(--color-warning);
        font-size: var(--ui-text-sm);
        font-weight: 700;
      }

      .rank-badge--none {
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font-weight: 500;
      }

      .hero__next {
        color: var(--color-text-secondary);
      }

      .hero__extra {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.375rem 0.5rem;
        margin-left: auto;
      }

      @media (max-width: 40rem) {
        .hero {
          padding: 1.25rem;
        }

        .ring {
          width: 5.5rem;
          height: 5.5rem;
          border-width: 0.3125rem;
        }

        .ring__level {
          font-size: 2rem;
        }

        .hero__value {
          font-size: var(--ui-text-stat, 1.75rem);
        }

        .hero__place {
          align-items: flex-start;
          margin-left: 0;
          text-align: left;
        }

        .hero__rank {
          font-size: var(--ui-text-2xl);
        }

        .hero__extra {
          margin-left: 0;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .bar__fill {
          transition: none;
        }
      }
    `,
  ],
})
export class SeasonHero {
  private readonly translate = inject(TranslateService);

  /** The caller's pass, from `GET /api/progression/pass`. */
  readonly pass = input.required<ProgressionPassView>();
  /** The place just above the member on the Season XP board (or second place when they lead). */
  readonly rival = input<Rival | null>(null);

  protected readonly me = computed(() => this.pass().me);

  protected readonly atCap = computed(() => {
    const me = this.me();
    return me.level >= this.pass().max_level || me.next_level_at <= me.level_floor_xp;
  });

  protected readonly levelPercent = computed(() => {
    const me = this.me();
    return this.atCap() ? 100 : levelProgressPercent(me.xp, me.level_floor_xp, me.next_level_at);
  });

  protected readonly levelBarText = computed(() => {
    const me = this.me();
    if (this.atCap()) return this.t('season.me.maxLevel');
    return this.t('season.me.toNextLevel', {
      xp: this.format(me.xp),
      next: this.format(me.next_level_at),
      level: me.level + 1,
    });
  });

  /** Usable personal pace, or null for "no recent activity". */
  private readonly pace = computed<number | null>(() => {
    const pace = this.me().pace_xp_per_day;
    return pace != null && Number.isFinite(pace) && pace > 0 ? pace : null;
  });

  protected readonly nextLevelText = computed(() => {
    const me = this.me();
    if (this.atCap()) return this.t('season.me.maxLevel');
    const missing = Math.max(0, me.next_level_at - me.xp);
    const days = etaDays(missing, this.pace());
    const level = me.level + 1;
    if (days === null) return this.t('season.hero.nextLevelXp', { level, xp: this.format(missing) });
    if (days <= 1) return this.t('season.hero.nextLevelSoon', { level });
    return this.t('season.hero.nextLevelDays', { level, days });
  });

  protected readonly paceText = computed(() => {
    const pace = this.pace();
    const days = Math.max(1, Math.round(this.me().pace_window_days));
    if (pace === null) return this.t('season.hero.noPace', { days });
    return this.t('season.hero.pace', {
      xp: pace.toLocaleString(undefined, { maximumFractionDigits: 0 }),
      days,
    });
  });

  /** The next guild rank with the XP still missing and a pace-based ETA. */
  protected readonly nextRank = computed<{
    rank: GuildRankView;
    level: number;
    missing: number;
    etaText: string | null;
  } | null>(() => {
    const me = this.me();
    const rank = me.next_guild_rank;
    if (!rank) return null;
    const missing = Math.max(0, rank.min_xp - me.xp);
    const days = etaDays(missing, this.pace());
    let etaText: string | null = null;
    if (days !== null && missing > 0) {
      const daysLeft = this.pass().days_left;
      if (daysLeft != null && days > daysLeft) {
        etaText = this.t('season.me.etaAfterEnd', { days });
      } else if (days <= 1) {
        etaText = this.t('season.me.etaSoon');
      } else {
        etaText = this.t('season.me.eta', { days });
      }
    }
    return { rank, level: rankLevel(rank), missing, etaText };
  });

  private readonly multiplier = computed(() => {
    const parsed = Number(this.me().multiplier);
    return Number.isFinite(parsed) ? parsed : 1;
  });

  protected readonly showMultiplier = computed(() => Math.abs(this.multiplier() - 1) > 1e-9);
  protected readonly multiplierText = computed(() => `×${this.multiplier().toFixed(2)}`);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected format(value: number): string {
    return value.toLocaleString();
  }
}
