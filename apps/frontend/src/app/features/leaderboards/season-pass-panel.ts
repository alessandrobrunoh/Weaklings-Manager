import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import type { PassRewardView, ProgressionPassView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import {
  type PassMilestone,
  type PassRewardState,
  buildMilestones,
  levelProgressPercent,
  nextReward,
  rankLevel,
  rewardState,
  trackPosition,
  windowAround,
} from './season-pass';

/** Milestones shown before and after the member's level until "show all" is pressed. */
const WINDOW_BEFORE = 2;
const WINDOW_AFTER = 3;

const KIND_ICONS: Readonly<Record<string, IconName>> = {
  title: 'sparkles',
  discord_role: 'discord',
  silver: 'coins',
  item: 'package',
  buff: 'zap',
  achievement: 'trophy',
};

const KIND_LABELS: Readonly<Record<string, TranslationKey>> = {
  title: 'season.pass.kind.title',
  discord_role: 'season.pass.kind.discordRole',
  silver: 'season.pass.kind.silver',
  item: 'season.pass.kind.item',
  buff: 'season.pass.kind.buff',
  achievement: 'season.pass.kind.achievement',
};

interface StateChip {
  readonly tone: 'neutral' | 'success' | 'info';
  readonly icon: IconName;
  readonly labelKey: TranslationKey;
}

const STATE_CHIPS: Readonly<Record<PassRewardState, StateChip>> = {
  delivered: { tone: 'success', icon: 'check', labelKey: 'season.pass.state.delivered' },
  unlocked: { tone: 'info', icon: 'check', labelKey: 'season.pass.state.unlocked' },
  skipped: { tone: 'neutral', icon: 'close', labelKey: 'season.pass.state.skipped' },
  locked: { tone: 'neutral', icon: 'lock', labelKey: 'season.pass.state.locked' },
};

interface RailMark {
  readonly key: string;
  readonly position: number;
  readonly reached: boolean;
}

/**
 * The Guild Pass track on `/season`: a rail with rank and reward marks and a "you are here"
 * pointer, then the milestone list with each reward's state. Without a season covering now it
 * shows an empty state instead. Presentational: the page loads the pass and hands it in.
 */
@Component({
  selector: 'app-season-pass-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, Icon, StatusChip],
  template: `
    @if (pass().season) {
      <section class="block" aria-labelledby="season-pass-heading">
        <div class="block__head">
          <h2 id="season-pass-heading" class="block__title">{{ t('season.pass.title') }}</h2>
          <p class="hint">{{ trackSummary() }}</p>
          @if (upcomingReward(); as reward) {
            <p class="hint">{{ t('season.me.nextReward', { reward: reward.title, level: reward.level }) }}</p>
          }
        </div>

        <div class="rail" aria-hidden="true">
          <div class="rail__ends">
            <span>{{ t('season.pass.level', { level: 1 }) }}</span>
            <span>{{ t('season.pass.level', { level: pass().max_level }) }}</span>
          </div>
          <div class="rail__track">
            <div class="rail__fill" [style.width.%]="youPosition()"></div>
            @for (mark of rewardMarks(); track mark.key) {
              <span class="rail__reward" [class.rail__reward--reached]="mark.reached" [style.left.%]="mark.position"></span>
            }
            @for (mark of rankMarks(); track mark.key) {
              <span class="rail__rank" [class.rail__rank--reached]="mark.reached" [style.left.%]="mark.position"></span>
            }
            <span class="rail__pointer" [style.left.%]="youPosition()"></span>
            <span
              class="rail__you"
              [style.left.%]="youPosition()"
              [style.transform]="'translateX(-' + youPosition() + '%)'"
            >
              {{ t('season.pass.youShort', { level: me().level }) }}
            </span>
          </div>
        </div>

        <ol id="season-pass-milestones" class="track" [attr.aria-label]="t('season.pass.listLabel')">
          @for (m of visibleMilestones(); track m.level) {
            <li
              class="milestone"
              [class.milestone--reached]="m.reached"
              [class.milestone--current]="m.current"
              [attr.aria-current]="m.current ? 'step' : null"
            >
              <div class="milestone__head">
                <span class="milestone__level">{{ t('season.pass.level', { level: m.level }) }}</span>
                @if (m.current) {
                  <span class="milestone__state milestone__state--here">
                    <app-icon name="circle-dot" size="0.75rem" />
                    {{ t('season.pass.here') }}
                  </span>
                } @else if (m.reached) {
                  <span class="milestone__state">
                    <app-icon name="check" size="0.75rem" />
                    {{ t('season.pass.reached') }}
                  </span>
                } @else {
                  <span class="milestone__state">
                    <app-icon name="lock" size="0.75rem" />
                    {{ lockedText(m) }}
                  </span>
                }
              </div>

              @for (rank of m.ranks; track rank.name) {
                <p class="milestone__rank">
                  <app-icon name="shield" size="0.875rem" />
                  {{ t('season.pass.rank', { rank: rank.name }) }}
                </p>
              }

              @if (m.rewards.length > 0) {
                <ul class="rewards">
                  @for (reward of m.rewards; track reward.id) {
                    <li class="reward">
                      <p class="reward__title">
                        <app-icon [name]="kindIcon(reward.kind)" size="0.875rem" class="reward__icon" />
                        <span>{{ reward.title }}</span>
                      </p>
                      <p class="reward__meta">{{ kindText(reward) }}</p>
                      @if (reward.description) {
                        <p class="reward__meta">{{ reward.description }}</p>
                      }
                      <div class="reward__state">
                        <app-status-chip
                          [value]="stateOf(reward)"
                          [toneOverride]="chip(reward).tone"
                          [icon]="chip(reward).icon"
                          [label]="t(chip(reward).labelKey)"
                        />
                        @if (stateHint(reward); as hint) {
                          <span class="hint">{{ hint }}</span>
                        }
                      </div>
                    </li>
                  }
                </ul>
              }
            </li>
          }
        </ol>

        @if (hiddenCount() > 0 || showAll()) {
          <button
            type="button"
            class="track__toggle"
            aria-controls="season-pass-milestones"
            [attr.aria-expanded]="showAll()"
            (click)="toggleShowAll()"
          >
            {{ showAll() ? t('season.pass.showFewer') : t('season.pass.showAll', { count: milestones().length }) }}
            <app-icon [name]="showAll() ? 'chevron-up' : 'chevron-down'" size="0.875rem" />
          </button>
        }

        @if (pass().rewards.length === 0) {
          <app-empty-state
            compact
            icon="trophy"
            [message]="t('season.pass.noRewards')"
            [hint]="t('season.pass.noRewardsHint')"
          />
        }
      </section>
    } @else {
      <app-empty-state icon="calendar" [message]="t('season.pass.noSeason')" [hint]="t('season.pass.noSeasonHint')" />
    }
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }

      p,
      h2 {
        margin: 0;
      }

      .block {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        min-width: 0;
        padding: 1.75rem;
        border-radius: var(--radius-panels, 1.25rem);
        background: var(--color-surface);
      }

      .block__head {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .block__title {
        font-size: var(--ui-text-xl);
        font-weight: 700;
        color: var(--color-text);
      }

      /* Track rail: a visual summary; the list below carries the same facts for assistive tech. */
      .rail {
        padding: 0 0.375rem 2rem;
      }

      .rail__ends {
        display: flex;
        justify-content: space-between;
        margin: 0 -0.375rem 0.875rem;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
      }

      .rail__track {
        position: relative;
        height: 0.5rem;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
      }

      .rail__fill {
        height: 100%;
        border-radius: var(--radius-pills);
        background: var(--color-warning);
      }

      .rail__rank {
        position: absolute;
        top: 50%;
        width: 0.75rem;
        height: 0.75rem;
        border: 2px solid var(--color-text-secondary);
        background: var(--color-surface);
        transform: translate(-50%, -50%) rotate(45deg);
      }

      .rail__rank--reached {
        border-color: var(--color-warning);
        background: var(--color-warning);
      }

      .rail__reward {
        position: absolute;
        bottom: calc(100% + 0.3125rem);
        width: 0.375rem;
        height: 0.375rem;
        border-radius: var(--radius-pills);
        background: var(--color-text-secondary);
        transform: translateX(-50%);
      }

      .rail__reward--reached {
        background: var(--color-warning);
      }

      .rail__pointer {
        position: absolute;
        top: calc(100% + 0.25rem);
        width: 0;
        height: 0;
        border-right: 0.3125rem solid transparent;
        border-bottom: 0.375rem solid var(--color-text);
        border-left: 0.3125rem solid transparent;
        transform: translateX(-50%);
      }

      .rail__you {
        position: absolute;
        top: calc(100% + 0.75rem);
        font-size: var(--ui-text-xs);
        font-weight: 600;
        white-space: nowrap;
      }

      /* Milestones: a vertical list on phones, a grid from 640px. */
      .track {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }

      @media (min-width: 640px) {
        .track {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
          gap: 0.75rem;
        }
      }

      .milestone {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        min-width: 0;
        padding: 0.875rem 1rem;
        border-radius: var(--radius-lg, 0.75rem);
        background: var(--color-surface-2);
      }

      .milestone--reached {
        background: color-mix(in oklab, var(--color-warning) 8%, var(--color-surface-2));
      }

      .milestone--current {
        box-shadow: inset 0 0 0 2px var(--color-warning);
      }

      .milestone__head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.25rem 0.5rem;
      }

      .milestone__level {
        font-size: var(--ui-text-md);
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }

      .milestone__state {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
      }

      .milestone__state--here {
        color: var(--color-warning);
        font-weight: 700;
      }

      .milestone__rank {
        display: flex;
        align-items: center;
        gap: 0.375rem;
        font-size: var(--ui-text-sm);
        font-weight: 600;
      }

      .rewards {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .reward {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
        padding-top: 0.5rem;
        border-top: 1px solid var(--color-border);
      }

      .reward__title {
        display: flex;
        align-items: flex-start;
        gap: 0.375rem;
        font-size: var(--ui-text-sm);
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .reward__icon {
        margin-top: 0.125rem;
        flex-shrink: 0;
      }

      .reward__meta {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        overflow-wrap: anywhere;
      }

      .reward__state {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.25rem 0.5rem;
      }

      .track__toggle {
        display: inline-flex;
        align-self: flex-start;
        align-items: center;
        gap: 0.375rem;
        min-height: 2.25rem;
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--color-text-secondary);
        font: inherit;
        font-size: var(--ui-text-md);
        font-weight: 600;
        cursor: pointer;
      }

      .track__toggle:hover {
        color: var(--color-text);
      }

      .track__toggle:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        border-radius: var(--radius-xs, 0.25rem);
      }

      @media (max-width: 40rem) {
        .block {
          padding: 1.25rem;
        }
      }
    `,
  ],
})
export class SeasonPassPanel {
  private readonly translate = inject(TranslateService);

  /** The caller's pass, from `GET /api/progression/pass`. */
  readonly pass = input.required<ProgressionPassView>();

  protected readonly showAll = signal(false);

  protected readonly me = computed(() => this.pass().me);

  private readonly atCap = computed(() => {
    const me = this.me();
    return me.level >= this.pass().max_level || me.next_level_at <= me.level_floor_xp;
  });

  private readonly levelPercent = computed(() => {
    const me = this.me();
    return this.atCap() ? 100 : levelProgressPercent(me.xp, me.level_floor_xp, me.next_level_at);
  });

  protected readonly upcomingReward = computed(() =>
    nextReward(this.pass().rewards, this.me().level),
  );

  protected readonly milestones = computed<PassMilestone[]>(() => {
    const pass = this.pass();
    return buildMilestones(pass.ranks, pass.rewards, pass.levels, pass.me.level, pass.max_level);
  });

  private readonly milestoneWindow = computed(() => {
    const all = this.milestones();
    const focus = Math.max(0, all.findIndex((m) => m.current));
    return windowAround(all.length, focus, WINDOW_BEFORE, WINDOW_AFTER);
  });

  protected readonly visibleMilestones = computed<PassMilestone[]>(() => {
    const all = this.milestones();
    if (this.showAll()) {
      return all;
    }
    const { start, end } = this.milestoneWindow();
    return all.slice(start, end);
  });

  protected readonly hiddenCount = computed(() => {
    const { start, end } = this.milestoneWindow();
    return this.milestones().length - (end - start);
  });

  protected readonly trackSummary = computed(() => {
    const pass = this.pass();
    const level = pass.me.level;
    const reachedRewards = pass.rewards.filter((reward) => reward.level <= level).length;
    const reachedRanks = pass.ranks.filter((rank) => rankLevel(rank) <= level).length;
    return this.t('season.pass.summary', {
      level,
      max: pass.max_level,
      ranks: reachedRanks,
      ranksTotal: pass.ranks.length,
      rewards: reachedRewards,
      rewardsTotal: pass.rewards.length,
    });
  });

  protected readonly youPosition = computed(() =>
    trackPosition(
      this.me().level,
      this.pass().max_level,
      this.atCap() ? 0 : this.levelPercent() / 100,
    ),
  );

  protected readonly rankMarks = computed<RailMark[]>(() => {
    const pass = this.pass();
    return pass.ranks.map((rank, index) => {
      const level = Math.min(pass.max_level, rankLevel(rank));
      return {
        key: `${index}-${rank.name}`,
        position: trackPosition(level, pass.max_level),
        reached: level <= pass.me.level,
      };
    });
  });

  protected readonly rewardMarks = computed<RailMark[]>(() => {
    const pass = this.pass();
    const levels = [...new Set(pass.rewards.map((reward) => Math.min(pass.max_level, reward.level)))];
    return levels.map((level) => ({
      key: `${level}`,
      position: trackPosition(level, pass.max_level),
      reached: level <= pass.me.level,
    }));
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected toggleShowAll(): void {
    this.showAll.update((value) => !value);
  }

  protected format(value: number): string {
    return value.toLocaleString();
  }

  protected lockedText(milestone: PassMilestone): string {
    if (milestone.xp === null) {
      return this.t('season.pass.state.locked');
    }
    return this.t('season.pass.xpNeeded', {
      xp: this.format(Math.max(0, milestone.xp - this.me().xp)),
    });
  }

  protected stateOf(reward: PassRewardView): PassRewardState {
    return rewardState(reward.state);
  }

  protected chip(reward: PassRewardView): StateChip {
    return STATE_CHIPS[this.stateOf(reward)];
  }

  protected stateHint(reward: PassRewardView): string | null {
    const state = this.stateOf(reward);
    if (state === 'unlocked' && !reward.automatic) {
      return this.t('season.pass.awaiting');
    }
    if (state === 'locked' && reward.automatic) {
      return this.t('season.pass.automatic');
    }
    return null;
  }

  protected kindIcon(kind: string): IconName {
    return KIND_ICONS[kind] ?? 'circle-dot';
  }

  protected kindText(reward: PassRewardView): string {
    const kind = this.t(KIND_LABELS[reward.kind] ?? 'season.pass.kind.other');
    if (reward.kind === 'buff' && reward.buff_name) {
      const days = reward.buff_duration_days
        ? ` · ${this.t('season.pass.buffDays', { days: reward.buff_duration_days })}`
        : '';
      return `${kind} · ${reward.buff_name}${days}`;
    }
    if (reward.kind === 'achievement' && reward.achievement_name) {
      return `${kind} · ${reward.achievement_name}`;
    }
    return kind;
  }
}
