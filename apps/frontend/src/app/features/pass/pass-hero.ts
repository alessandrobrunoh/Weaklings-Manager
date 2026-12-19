import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { ProgressionPassView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { etaDays, levelProgressPercent, rivalFor } from '../leaderboards/season-pass';

/** Circumference of the level ring (r = 52 in a 120 viewBox). */
const RING_LENGTH = 2 * Math.PI * 52;

/**
 * Top card of `/pass`: the level ring filled to the next level, season XP with its bar, the ETA
 * at the member's pace and whether the track has a last level, the XP multiplier when it is not
 * ×1, and the guild position with the gap to the place above. Presentational.
 */
@Component({
  selector: 'app-pass-hero',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <section class="hero" aria-labelledby="pass-hero-heading">
      <h2 id="pass-hero-heading" class="sr-only">{{ t('pass.hero.title') }}</h2>

      <div class="level-ring" role="img" [attr.aria-label]="t('season.hero.myLevel', { level: me().level })">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle class="ring__track" cx="60" cy="60" r="52" />
          <circle
            class="ring__fill"
            cx="60"
            cy="60"
            r="52"
            [attr.stroke-dasharray]="ringLength"
            [attr.stroke-dashoffset]="ringOffset()"
          />
        </svg>
        <span class="ring__text" aria-hidden="true">
          <span class="ring__caption">{{ t('season.hero.lv') }}</span>
          <span class="ring__level num">{{ me().level }}</span>
        </span>
      </div>

      <div class="xp">
        <p class="xp__value num">{{ t('season.earn.xpValue', { xp: format(me().xp) }) }}</p>
        <div
          class="bar"
          role="progressbar"
          [attr.aria-label]="t('season.me.levelProgress')"
          aria-valuemin="0"
          aria-valuemax="100"
          [attr.aria-valuenow]="levelPercent()"
        >
          <div class="bar__fill" [style.width.%]="levelPercent()"></div>
        </div>
        <p class="xp__line">
          {{ nextLevelText() }}<span aria-hidden="true"> · </span>{{ paceText() }}<span aria-hidden="true"> · </span>{{ capText() }}
        </p>
        @if (boostText(); as boost) {
          <p class="boost">
            <app-icon name="zap" size="0.875rem" />
            {{ boost }}
          </p>
        }
      </div>

      <div class="place">
        @if (me().rank) {
          <p class="place__rank num">
            <span class="sr-only">{{ t('season.me.position', { rank: me().rank! }) }}</span>
            <span aria-hidden="true">#{{ me().rank }}</span>
          </p>
          <p class="place__gap">{{ rivalText() }}</p>
        } @else {
          <p class="place__rank place__rank--none">{{ t('season.hero.unranked') }}</p>
          <p class="place__gap">{{ t('pass.hero.unrankedHint') }}</p>
        }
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
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 1.5rem 2.25rem;
        padding: 1.75rem 2rem;
        border-radius: var(--radius-panels);
        background:
          radial-gradient(120% 140% at 0% 0%, color-mix(in oklab, var(--color-warning) 10%, transparent), transparent 55%),
          var(--color-surface);
      }

      /* Not ".ring": that is a global utility drawing a 1px box-shadow outline. */
      .level-ring {
        position: relative;
        width: 7.5rem;
        height: 7.5rem;
        flex-shrink: 0;
      }

      .level-ring svg {
        width: 100%;
        height: 100%;
        transform: rotate(-90deg);
      }

      .ring__track,
      .ring__fill {
        fill: none;
        stroke-width: 8;
      }

      .ring__track {
        stroke: var(--color-surface-2);
      }

      .ring__fill {
        stroke: var(--color-warning);
        stroke-linecap: round;
        transition: stroke-dashoffset 240ms ease;
      }

      .ring__text {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
      }

      .ring__caption {
        color: var(--color-warning);
        font-size: var(--ui-text-xs);
        font-weight: 700;
        letter-spacing: 0.06em;
      }

      .ring__level {
        font-size: 2.5rem;
        font-weight: 800;
        line-height: 1;
      }

      .xp {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
        min-width: 0;
      }

      .xp__value {
        font-size: 2rem;
        font-weight: 800;
        line-height: 1.1;
      }

      .bar {
        height: 0.625rem;
        overflow: hidden;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
      }

      .bar__fill {
        height: 100%;
        border-radius: var(--radius-pills);
        background: linear-gradient(90deg, color-mix(in oklab, var(--color-warning) 70%, #b45309), var(--color-warning));
      }

      .xp__line {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .boost {
        display: inline-flex;
        align-self: flex-start;
        align-items: center;
        gap: 0.375rem;
        padding: 0.25rem 0.75rem;
        border-radius: var(--radius-pills);
        background: color-mix(in oklab, var(--color-warning) 14%, transparent);
        color: var(--color-warning);
        font-size: var(--ui-text-xs);
        font-weight: 600;
      }

      .place {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 0.25rem;
        text-align: right;
      }

      .place__rank {
        font-size: 3rem;
        font-weight: 800;
        line-height: 1;
      }

      .place__rank--none {
        font-size: var(--ui-text-xl);
        color: var(--color-text-secondary);
      }

      .place__gap {
        max-width: 14rem;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      @media (max-width: 48rem) {
        .hero {
          grid-template-columns: auto minmax(0, 1fr);
          padding: 1.25rem;
        }

        .place {
          grid-column: 1 / -1;
          flex-direction: row;
          align-items: baseline;
          justify-content: flex-start;
          gap: 0.75rem;
          text-align: left;
        }

        .place__rank {
          font-size: 2rem;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .ring__fill {
          transition: none;
        }
      }
    `,
  ],
})
export class PassHero {
  private readonly translate = inject(TranslateService);

  readonly pass = input.required<ProgressionPassView>();
  /** The caller's user id, to find the member just above them. */
  readonly meId = input<number | null>(null);

  protected readonly ringLength = RING_LENGTH;
  protected readonly me = computed(() => this.pass().me);

  private readonly atCap = computed(() => {
    const pass = this.pass();
    const me = pass.me;
    return (pass.max_level > 0 && me.level >= pass.max_level) || me.next_level_at <= me.level_floor_xp;
  });

  protected readonly levelPercent = computed(() => {
    const me = this.me();
    return this.atCap() ? 100 : levelProgressPercent(me.xp, me.level_floor_xp, me.next_level_at);
  });

  protected readonly ringOffset = computed(() => RING_LENGTH * (1 - this.levelPercent() / 100));

  protected readonly nextLevelText = computed(() => {
    const me = this.me();
    if (this.atCap()) {
      return this.t('pass.hero.maxed');
    }
    const next = me.level + 1;
    const days = etaDays(me.xp_to_next, me.pace_xp_per_day);
    if (days === null) {
      return this.t('season.hero.nextLevelXp', { level: next, xp: this.format(me.xp_to_next) });
    }
    return days <= 1
      ? this.t('season.hero.nextLevelSoon', { level: next })
      : this.t('season.hero.nextLevelDays', { level: next, days });
  });

  protected readonly paceText = computed(() => {
    const pace = this.me().pace_xp_per_day;
    return pace && pace > 0
      ? this.t('pass.hero.pace', { xp: this.format(Math.round(pace)) })
      : this.t('season.hero.noPace');
  });

  protected readonly capText = computed(() => {
    const max = this.pass().max_level;
    return max > 0 ? this.t('pass.hero.cap', { max }) : this.t('pass.hero.noCap');
  });

  protected readonly boostText = computed(() => {
    const multiplier = Number(this.me().multiplier);
    if (!Number.isFinite(multiplier) || Math.abs(multiplier - 1) < 0.001) {
      return null;
    }
    const percent = Math.round((multiplier - 1) * 100);
    return percent > 0
      ? this.t('pass.hero.boost', { percent })
      : this.t('pass.hero.malus', { percent: Math.abs(percent) });
  });

  protected readonly rivalText = computed(() => {
    const rows = this.pass().members.map((member) => ({
      rank: member.rank,
      userId: member.user_id,
      name: member.display_name,
      value: member.xp,
    }));
    const rival = rivalFor(rows, this.meId());
    if (!rival) {
      return this.t('pass.hero.alone');
    }
    const key: TranslationKey = rival.ahead ? 'season.hero.ahead' : 'season.hero.behind';
    return this.t(key, { xp: this.format(rival.gap), name: rival.name });
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected format(value: number): string {
    return value.toLocaleString(this.translate.locale());
  }
}
