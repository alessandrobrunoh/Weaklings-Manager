import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import type { PassMemberView, PassRewardView, ProgressionPassView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { TooltipDirective } from '../../shared/directives/tooltip.directive';
import { regearItemIconUrl } from '../regears/regear-items';
import { etaDays } from '../leaderboards/season-pass';
import {
  type CardState,
  REWARD_FILTERS,
  type RewardDestination,
  type RewardFilter,
  type TrackLevel,
  buildTrack,
  cardState,
  claimableRewards,
  itemTier,
  levelAtShare,
  memberSpread,
  membersPerLevel,
  minimapPosition,
  minimapTicks,
  rewardDestination,
  rewardGroups,
  rewardMarkers,
  singleClaimLevel,
} from './pass-rules';

/** Width of one level column, in px; the CSS uses the same value. */
const COLUMN_PX = 168;
/** Avatars shown above a level before "+N". */
const CROWD_MAX = 3;
/** Locked rewards this many levels ahead or closer show an ETA instead of "Locked". */
const ETA_LEVELS = 3;
/** Room the popover needs below a card before it opens above it instead. */
const POPOVER_ROOM_PX = 280;
const POPOVER_WIDTH_PX = 304;
/** Levels a Page Up / Page Down on the minimap moves. */
const PAGE_LEVELS = 10;
/** Pixels one wheel "line" scrolls when the browser reports lines instead of pixels. */
const WHEEL_LINE_PX = 16;

export const KIND_ICONS: Readonly<Record<string, IconName>> = {
  silver: 'coins',
  item: 'package',
  regear: 'shield-plus',
  build: 'sword',
  title: 'sparkles',
  discord_role: 'discord',
  buff: 'zap',
  achievement: 'trophy',
  other: 'gift',
};

export const KIND_LABELS: Readonly<Record<string, TranslationKey>> = {
  silver: 'season.pass.kind.silver',
  item: 'season.pass.kind.item',
  regear: 'pass.kind.regear',
  build: 'pass.kind.build',
  title: 'season.pass.kind.title',
  discord_role: 'season.pass.kind.discordRole',
  buff: 'season.pass.kind.buff',
  achievement: 'season.pass.kind.achievement',
  other: 'season.pass.kind.other',
};

const FILTER_LABELS: Readonly<Record<RewardFilter, TranslationKey>> = {
  all: 'pass.filter.all',
  silver: 'pass.filter.silver',
  items: 'pass.filter.items',
  regear: 'pass.filter.regear',
  buffs: 'pass.filter.buffs',
};

const STATE_ICONS: Readonly<Record<CardState, IconName>> = {
  claimable: 'gift',
  claimed: 'backpack',
  delivered: 'check',
  granted: 'check',
  skipped: 'close',
  locked: 'lock',
};

const STEP_KEYS: Readonly<Record<RewardDestination, readonly TranslationKey[]>> = {
  inventory: ['pass.pop.stepClaim', 'pass.pop.stepRequest', 'pass.pop.stepSend'],
  balance: ['pass.pop.stepClaimSilver', 'pass.pop.stepBalance'],
  applied: ['pass.pop.stepClaimSilver', 'pass.pop.stepApplied'],
  automatic: ['pass.pop.stepAutomatic'],
};

const DESTINATION_KEYS: Readonly<Record<RewardDestination, TranslationKey>> = {
  inventory: 'pass.state.toInventory',
  balance: 'pass.state.toBalance',
  applied: 'pass.state.applied',
  automatic: 'pass.state.automatic',
};

const DESTINATION_ICONS: Readonly<Record<RewardDestination, IconName>> = {
  inventory: 'backpack',
  balance: 'wallet',
  applied: 'zap',
  automatic: 'sparkles',
};

type TrackView = 'track' | 'list';

interface Popover {
  readonly reward: PassRewardView;
  readonly left: number;
  readonly top: number | null;
  readonly bottom: number | null;
}

/**
 * The level track of `/pass`: filter pills, a Track / List switch and the claim button. The track
 * is a horizontal rail with one column per level (members standing on it, the level node, its
 * reward cards) and a popover that explains how each reward is claimed; the minimap under it is a
 * slider (drag, click or arrow keys) that scrolls the rail, with a mark for every level that has a
 * reward. The list shows every reward grouped by level, with its description and where it goes.
 */
@Component({
  selector: 'app-pass-track',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, TooltipDirective],
  host: {
    '(document:keydown.escape)': 'closePopover()',
    '(window:resize)': 'measure()',
  },
  template: `
    <section class="track" aria-labelledby="pass-track-heading">
      <div class="track__head">
        <div class="track__intro">
          <h2 id="pass-track-heading" class="track__title">{{ t('pass.track.title') }}</h2>
          <p class="hint">{{ subtitle() }}</p>
        </div>
        <div class="track__actions">
          @if (claimable().length > 0 && !pass().me.exempt) {
            <button
              type="button"
              class="btn claim"
              [disabled]="claiming()"
              [attr.aria-busy]="claiming()"
              (click)="claimAll()"
            >
              <app-icon name="gift" size="1rem" />
              {{ claimLabel() }}
            </button>
          }
        </div>
      </div>

      <div class="toolbar">
        <div class="pills" role="group" [attr.aria-label]="t('pass.filter.label')">
          @for (filter of filters; track filter) {
            <button
              type="button"
              class="filter-chip pill"
              [attr.aria-pressed]="activeFilter() === filter"
              (click)="activeFilter.set(filter)"
            >
              {{ t(filterLabel(filter)) }}
            </button>
          }
        </div>
        <div class="seg" role="group" [attr.aria-label]="t('pass.view.label')">
          <button type="button" class="seg__btn" [attr.aria-pressed]="view() === 'track'" (click)="setView('track')">
            <app-icon name="layers" size="0.875rem" />
            {{ t('pass.view.track') }}
          </button>
          <button type="button" class="seg__btn" [attr.aria-pressed]="view() === 'list'" (click)="setView('list')">
            <app-icon name="list" size="0.875rem" />
            {{ t('pass.view.list') }}
          </button>
        </div>
      </div>

      @if (view() === 'track') {
        <div class="rail-wrap">
          <button
            type="button"
            class="arrow arrow--left"
            [disabled]="atStart()"
            [attr.aria-label]="t('pass.track.earlier')"
            (click)="scrollByPage(-1)"
          >
            <app-icon name="chevron-left" size="1.125rem" />
          </button>

          <div
            #rail
            class="rail"
            tabindex="0"
            role="region"
            [attr.aria-label]="t('pass.track.railLabel')"
            (scroll)="onScroll()"
            (wheel)="onWheel($event)"
          >
            <div class="levels-wrap">
            <!-- One line under all the nodes, and its reached part: drawn whole, not per column,
                 so no seams show between columns. -->
            <span class="line" aria-hidden="true" [style.width]="lineWidth(track().length)"></span>
            <span class="line line--fill" aria-hidden="true" [style.width]="lineWidth(pass().me.level)"></span>
            <ol class="levels">
              @for (col of track(); track col.level) {
                <li
                  class="col"
                  [class.col--reached]="col.reached"
                  [class.col--current]="col.current"
                  [attr.aria-current]="col.current ? 'step' : null"
                  [attr.aria-label]="columnLabel(col)"
                >
                  <div class="col__crowd">
                    @if (col.members.length > 0) {
                      <span class="crowd" [appTooltip]="crowdNames(col.members)" tabindex="0"
                        [attr.aria-label]="t('pass.track.membersHere', { count: col.members.length, names: crowdNames(col.members) })">
                        @for (member of col.members.slice(0, crowdMax); track member.user_id) {
                          <app-avatar class="crowd__avatar" [username]="member.display_name" size="sm" />
                        }
                        @if (col.members.length > crowdMax) {
                          <span class="crowd__more num">+{{ col.members.length - crowdMax }}</span>
                        }
                      </span>
                    }
                  </div>

                  <div class="col__node">
                    <span class="node num">{{ col.level }}</span>
                  </div>

                  <div class="col__marker">
                    @if (col.current) {
                      <span class="you">{{ youText() }}</span>
                    } @else if (col.ranks.length > 0) {
                      <span class="rank-tag">
                        <app-icon name="shield" size="0.75rem" />
                        {{ col.ranks.join(', ') }}
                      </span>
                    }
                  </div>

                  <ul class="col__rewards">
                    @for (reward of col.rewards; track reward.id) {
                      <li>
                        <button
                          type="button"
                          class="rcard"
                          [class]="'rcard--' + stateOf(reward)"
                          [attr.aria-describedby]="popover()?.reward?.id === reward.id ? 'pass-popover' : null"
                          (mouseenter)="openPopover(reward, $event)"
                          (mouseleave)="closePopover()"
                          (focus)="openPopover(reward, $event)"
                          (blur)="closePopover()"
                        >
                          <span class="rcard__kind">{{ kindLabel(reward.kind) }}</span>
                          <span class="rcard__art" aria-hidden="true">
                            @if (iconUrl(reward); as url) {
                              <img [src]="url" alt="" width="64" height="64" loading="lazy" />
                            } @else {
                              <app-icon [name]="kindIcon(reward.kind)" size="2rem" />
                            }
                            @if (reward.quantity > 1) {
                              <span class="qty num">×{{ reward.quantity }}</span>
                            }
                          </span>
                          <span class="rcard__title">{{ reward.title }}</span>
                          @if (detailText(reward); as detail) {
                            <span class="rcard__detail">{{ detail }}</span>
                          }
                          <span class="dest" [class]="'dest--' + destinationOf(reward)">
                            <app-icon [name]="destinationIcon(reward)" size="0.6875rem" />
                            {{ destinationText(reward) }}
                          </span>
                          <span class="rcard__state">
                            <app-icon [name]="stateIcon(reward)" size="0.75rem" />
                            {{ stateText(reward) }}
                          </span>
                        </button>
                      </li>
                    }
                  </ul>
                </li>
              }
            </ol>
            </div>
          </div>

          <button
            type="button"
            class="arrow arrow--right"
            [disabled]="atEnd()"
            [attr.aria-label]="t('pass.track.later')"
            (click)="scrollByPage(1)"
          >
            <app-icon name="chevron-right" size="1.125rem" />
          </button>
        </div>

        <div class="minimap">
          <div
            class="minimap__bar"
            role="slider"
            tabindex="0"
            [class.minimap__bar--dragging]="dragging()"
            [attr.aria-label]="t('pass.track.scrubber')"
            [attr.aria-valuemin]="1"
            [attr.aria-valuemax]="lastLevel()"
            [attr.aria-valuenow]="centreLevel()"
            [attr.aria-valuetext]="t('pass.track.showing', { from: visible().first, to: visible().last })"
            (pointerdown)="scrubStart($event)"
            (pointermove)="scrubMove($event)"
            (pointerup)="scrubEnd($event)"
            (pointercancel)="scrubEnd($event)"
            (keydown)="scrubKey($event)"
          >
            <span class="minimap__line"></span>
            <span class="minimap__fill" [style.width.%]="youPosition()"></span>
            @for (marker of markers(); track marker.level) {
              <span
                class="minimap__reward"
                [class.minimap__reward--claimable]="marker.claimable"
                [style.left.%]="marker.position"
              ></span>
            }
            @for (dot of dots(); track dot.level) {
              <span
                class="minimap__dot"
                [style.left.%]="dot.position"
                [style.width.px]="dot.size"
                [style.height.px]="dot.size"
              ></span>
            }
            <span class="minimap__you" [style.left.%]="youPosition()"></span>
            <span class="minimap__window" [style.left.%]="windowStyle().left" [style.width.%]="windowStyle().width"></span>
          </div>
          <div class="minimap__ticks" aria-hidden="true">
            @for (tick of ticks(); track tick) {
              <span class="minimap__tick" [style.left.%]="tickPosition(tick)">{{ t('season.pass.level', { level: tick }) }}</span>
            }
            <span class="minimap__tick minimap__tick--end">{{ endLabel() }}</span>
          </div>
          <div class="minimap__foot">
            <p class="hint" aria-live="polite">{{ showingText() }}</p>
            @if (!meInView()) {
              <button type="button" class="btn btn--ghost btn--sm" (click)="jumpToMe()">
                <app-icon name="circle-dot" size="0.875rem" />
                {{ t('pass.track.jumpToMe') }}
              </button>
            }
          </div>
        </div>
      } @else {
        @if (groups().length === 0) {
          <p class="hint">{{ t('pass.list.empty') }}</p>
        } @else {
          <ol class="list">
            @for (group of groups(); track group.level) {
              <li
                class="lgroup"
                [class.lgroup--reached]="group.level <= pass().me.level"
                [class.lgroup--current]="group.level === pass().me.level"
              >
                <div class="lgroup__head">
                  <span class="node node--sm num">{{ group.level }}</span>
                  <span class="lgroup__label">{{ t('season.pass.level', { level: group.level }) }}</span>
                  <span class="lgroup__status">{{ levelStatus(group.level) }}</span>
                </div>
                <ul class="lgroup__rewards">
                  @for (reward of group.rewards; track reward.id) {
                    <li class="lcard" [class]="'lcard--' + stateOf(reward)">
                      <span class="lcard__art" aria-hidden="true">
                        @if (iconUrl(reward); as url) {
                          <img [src]="url" alt="" width="48" height="48" loading="lazy" />
                        } @else {
                          <app-icon [name]="kindIcon(reward.kind)" size="1.5rem" />
                        }
                        @if (reward.quantity > 1) {
                          <span class="qty num">×{{ reward.quantity }}</span>
                        }
                      </span>
                      <span class="lcard__body">
                        <span class="lcard__kind">{{ kindLabel(reward.kind) }}</span>
                        <span class="lcard__title">{{ reward.title }}</span>
                        @if (detailText(reward); as detail) {
                          <span class="lcard__meta">{{ detail }}</span>
                        }
                        @if (reward.description) {
                          <span class="lcard__meta">{{ reward.description }}</span>
                        }
                      </span>
                      <span class="lcard__aside">
                        <span class="dest" [class]="'dest--' + destinationOf(reward)" [appTooltip]="stepsText(reward)">
                          <app-icon [name]="destinationIcon(reward)" size="0.6875rem" />
                          {{ destinationText(reward) }}
                        </span>
                        <span class="rcard__state">
                          <app-icon [name]="stateIcon(reward)" size="0.75rem" />
                          {{ stateText(reward) }}
                        </span>
                      </span>
                    </li>
                  }
                </ul>
              </li>
            }
          </ol>
        }
      }
    </section>

    @if (popover(); as pop) {
      <div
        id="pass-popover"
        class="pop"
        role="tooltip"
        [style.left.px]="pop.left"
        [style.top.px]="pop.top"
        [style.bottom.px]="pop.bottom"
      >
        <p class="pop__eyebrow">{{ t('pass.pop.eyebrow', { kind: kindLabel(pop.reward.kind), level: pop.reward.level }) }}</p>
        <p class="pop__title">{{ pop.reward.title }}</p>
        @if (detailText(pop.reward); as detail) {
          <p class="pop__meta">{{ detail }}</p>
        }
        @if (pop.reward.description) {
          <p class="pop__desc">{{ pop.reward.description }}</p>
        }
        <ol class="pop__steps">
          @for (step of steps(pop.reward); track step; let i = $index) {
            <li><span class="pop__step num" aria-hidden="true">{{ i + 1 }}</span>{{ t(step) }}</li>
          }
        </ol>
        <p class="pop__foot">{{ footText(pop.reward) }}</p>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
        --col: 10.5rem;
        /* Height of the node row; every column uses it so the current level's larger node
           cannot push its cards lower than the neighbours'. */
        --node-row: 3.25rem;
        --crowd-row: 1.875rem;
        --row-gap: 0.5rem;
      }

      p,
      h2,
      ol,
      ul {
        margin: 0;
      }

      .track {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        min-width: 0;
        padding: 1.75rem 2rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }

      .track__head,
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 1rem 1.5rem;
      }

      .toolbar {
        align-items: center;
        gap: 0.75rem 1.5rem;
      }

      .track__intro {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        max-width: 36rem;
      }

      .track__title {
        font-size: var(--ui-text-xl);
        font-weight: 700;
      }

      .track__actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
      }

      .pills {
        display: flex;
        flex-wrap: wrap;
        gap: 0.375rem;
      }

      .pill {
        padding: 0.375rem 0.875rem;
        font-size: var(--ui-text-sm);
      }

      .pill:not([aria-pressed='true']) {
        background: var(--color-surface-2);
      }

      .seg {
        display: inline-flex;
        padding: 0.1875rem;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
      }

      .seg__btn {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.3125rem 0.875rem;
        border: 0;
        border-radius: var(--radius-pills);
        background: transparent;
        color: var(--color-text-secondary);
        font: inherit;
        font-size: var(--ui-text-sm);
        font-weight: 600;
        cursor: pointer;
      }

      .seg__btn[aria-pressed='true'] {
        background: var(--color-surface-3);
        color: var(--color-text);
      }

      .seg__btn:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .claim {
        background: var(--color-warning);
        color: var(--color-bg);
        font-weight: 700;
      }

      .claim:hover:not(:disabled) {
        background: color-mix(in oklab, var(--color-warning) 88%, white);
      }

      .claim:focus-visible {
        outline: 2px solid var(--color-warning);
        outline-offset: 3px;
      }

      /* Rail ------------------------------------------------------------------ */
      .rail-wrap {
        position: relative;
        margin: 0 -0.5rem;
      }

      .rail {
        overflow-x: auto;
        overscroll-behavior-x: contain;
        scroll-behavior: smooth;
        scrollbar-width: none;
        padding: 0 2.5rem 0.5rem;
        border-radius: var(--radius-lg);
      }

      .rail::-webkit-scrollbar {
        display: none;
      }

      .rail:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .levels-wrap {
        position: relative;
        width: max-content;
      }

      .levels {
        display: flex;
        align-items: flex-start;
        padding: 0;
        list-style: none;
      }

      /* From the centre of level 1's node; the width is set from the levels it spans. */
      .line {
        position: absolute;
        top: calc(var(--crowd-row) + var(--row-gap) + var(--node-row) / 2);
        left: calc(var(--col) / 2);
        height: 0.25rem;
        border-radius: var(--radius-full);
        background: var(--color-surface-2);
        transform: translateY(-50%);
      }

      .line--fill {
        background: var(--color-warning);
      }

      .col {
        display: flex;
        flex: 0 0 var(--col);
        flex-direction: column;
        align-items: center;
        gap: var(--row-gap);
        width: var(--col);
        padding: 0 0.375rem;
      }

      .col__crowd {
        display: flex;
        align-items: flex-end;
        justify-content: center;
        height: var(--crowd-row);
      }

      .crowd {
        display: inline-flex;
        align-items: center;
        border-radius: var(--radius-pills);
      }

      .crowd:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .crowd__avatar + .crowd__avatar {
        margin-left: -0.25rem;
      }

      .crowd__avatar {
        border-radius: var(--radius-full);
        box-shadow: 0 0 0 2px var(--color-surface);
      }

      .crowd__more {
        margin-left: 0.25rem;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        font-weight: 600;
      }

      .col__node {
        display: flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        height: var(--node-row);
      }

      .node {
        position: relative;
        z-index: 1;
        display: inline-flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        width: 2.25rem;
        height: 2.25rem;
        border: 2px solid var(--color-border-strong);
        border-radius: var(--radius-full);
        background: var(--color-surface);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
        font-weight: 700;
      }

      .col--reached .node,
      .lgroup--reached .node {
        border-color: var(--color-warning);
        background: var(--color-warning);
        color: var(--color-bg);
      }

      .col--current .node {
        width: 2.75rem;
        height: 2.75rem;
        box-shadow: 0 0 0 0.375rem color-mix(in oklab, var(--color-warning) 22%, transparent);
        font-size: var(--ui-text-md);
      }

      .col__marker {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 1.5rem;
      }

      .you {
        max-width: calc(var(--col) + 2rem);
        overflow: hidden;
        padding: 0.1875rem 0.625rem;
        border-radius: var(--radius-pills);
        background: color-mix(in oklab, var(--color-warning) 16%, transparent);
        color: var(--color-warning);
        font-size: var(--ui-text-xs);
        font-weight: 700;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .rank-tag {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        max-width: 100%;
        overflow: hidden;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .col__rewards {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        width: 100%;
        padding: 0;
        list-style: none;
      }

      /* Reward cards ---------------------------------------------------------- */
      .rcard {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.375rem;
        width: 100%;
        min-height: 12rem;
        padding: 0.75rem 0.625rem;
        border: 1px solid transparent;
        border-radius: var(--radius-cards);
        background: var(--color-surface-2);
        color: var(--color-text);
        font: inherit;
        text-align: center;
        cursor: pointer;
        transition: background-color var(--motion-fast), border-color var(--motion-fast);
      }

      .rcard:hover {
        background: var(--color-surface-3);
      }

      .rcard:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .rcard--claimable,
      .lcard--claimable {
        border-color: var(--color-warning);
        background: color-mix(in oklab, var(--color-warning) 10%, var(--color-surface-2));
      }

      .rcard--locked .rcard__art,
      .lcard--locked .lcard__art {
        opacity: 0.55;
      }

      .rcard__kind,
      .lcard__kind {
        color: var(--color-text-secondary);
        font-size: 0.6875rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }

      .rcard__art,
      .lcard__art {
        position: relative;
        display: flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        width: 4rem;
        height: 4rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface);
        color: var(--color-warning);
      }

      .rcard__art img,
      .lcard__art img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }

      .qty {
        position: absolute;
        right: -0.375rem;
        bottom: -0.375rem;
        padding: 0.0625rem 0.375rem;
        border: 2px solid var(--color-surface-2);
        border-radius: var(--radius-pills);
        background: var(--color-text);
        color: var(--color-bg);
        font-size: 0.6875rem;
        font-weight: 800;
      }

      .rcard__title {
        display: -webkit-box;
        overflow: hidden;
        font-size: var(--ui-text-sm);
        font-weight: 600;
        line-height: 1.25;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 3;
        overflow-wrap: anywhere;
      }

      .rcard__detail {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        line-height: 1.25;
      }

      .dest {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        padding: 0.125rem 0.5rem;
        border-radius: var(--radius-pills);
        background: var(--color-surface);
        color: var(--color-text-secondary);
        font-size: 0.6875rem;
        font-weight: 600;
        white-space: nowrap;
      }

      .dest--applied,
      .dest--automatic {
        color: var(--color-info);
      }

      .dest--balance {
        color: var(--color-warning);
      }

      .rcard__state {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        margin-top: auto;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        font-weight: 600;
      }

      .rcard--claimable .rcard__state,
      .lcard--claimable .rcard__state {
        color: var(--color-warning);
      }

      .rcard--claimed .rcard__state,
      .rcard--delivered .rcard__state,
      .rcard--granted .rcard__state,
      .lcard--claimed .rcard__state,
      .lcard--delivered .rcard__state,
      .lcard--granted .rcard__state {
        color: var(--color-success);
      }

      /* Level with the middle of the first reward card, clear of the level line and its labels. */
      .arrow {
        position: absolute;
        top: 11rem;
        z-index: 2;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 2.25rem;
        height: 2.25rem;
        border: 1px solid var(--color-border-strong);
        border-radius: var(--radius-full);
        background: var(--color-popover);
        color: var(--color-text);
        cursor: pointer;
        box-shadow: var(--shadow-menu);
      }

      .arrow:disabled {
        opacity: 0;
        pointer-events: none;
      }

      .arrow:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .arrow--left {
        left: 0.25rem;
      }

      .arrow--right {
        right: 0.25rem;
      }

      /* Minimap ---------------------------------------------------------------- */
      .minimap {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
      }

      .minimap__bar {
        position: relative;
        height: 2.5rem;
        border-radius: var(--radius-md);
        cursor: grab;
        touch-action: none;
        user-select: none;
      }

      .minimap__bar--dragging {
        cursor: grabbing;
      }

      .minimap__bar:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .minimap__line,
      .minimap__fill {
        position: absolute;
        top: 50%;
        left: 0;
        height: 0.25rem;
        border-radius: var(--radius-full);
        transform: translateY(-50%);
      }

      .minimap__line {
        right: 0;
        background: var(--color-surface-2);
      }

      .minimap__fill {
        background: var(--color-warning);
      }

      .minimap__reward {
        position: absolute;
        bottom: 0.25rem;
        width: 0.375rem;
        height: 0.375rem;
        border-radius: var(--radius-full);
        background: var(--color-border-strong);
        transform: translateX(-50%);
      }

      .minimap__reward--claimable {
        background: var(--color-warning);
      }

      .minimap__dot {
        position: absolute;
        top: 0.625rem;
        border-radius: var(--radius-full);
        background: var(--color-text-secondary);
        transform: translate(-50%, -50%);
      }

      .minimap__you {
        position: absolute;
        top: 50%;
        width: 0.875rem;
        height: 0.875rem;
        border: 2px solid var(--color-surface);
        border-radius: var(--radius-full);
        background: var(--color-warning);
        transform: translate(-50%, -50%);
      }

      .minimap__window {
        position: absolute;
        top: 0;
        bottom: 0;
        min-width: 1rem;
        border: 2px solid color-mix(in oklab, var(--color-warning) 70%, transparent);
        border-radius: var(--radius-md);
        background: color-mix(in oklab, var(--color-warning) 8%, transparent);
        transition: left 120ms ease, width 120ms ease;
      }

      .minimap__bar--dragging .minimap__window {
        transition: none;
      }

      .minimap__ticks {
        position: relative;
        height: 1rem;
        color: var(--color-text-tertiary);
        font-size: 0.6875rem;
        font-weight: 600;
      }

      .minimap__tick {
        position: absolute;
        transform: translateX(-50%);
        white-space: nowrap;
      }

      .minimap__tick:first-child {
        transform: none;
      }

      .minimap__tick--end {
        right: 0;
      }

      .minimap__foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem 1rem;
        min-height: 2rem;
      }

      /* List view -------------------------------------------------------------- */
      .list {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        padding: 0;
        list-style: none;
      }

      .lgroup {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
      }

      .lgroup__head {
        display: flex;
        align-items: center;
        gap: 0.625rem;
      }

      .node--sm {
        width: 2rem;
        height: 2rem;
        font-size: var(--ui-text-xs);
      }

      .lgroup--current .node {
        box-shadow: 0 0 0 0.25rem color-mix(in oklab, var(--color-warning) 22%, transparent);
      }

      .lgroup__label {
        font-weight: 700;
      }

      .lgroup__status {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        font-weight: 600;
      }

      .lgroup--current .lgroup__status {
        color: var(--color-warning);
      }

      .lgroup__rewards {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr));
        gap: 0.5rem;
        padding: 0 0 0 2.625rem;
        list-style: none;
      }

      .lcard {
        display: flex;
        align-items: flex-start;
        gap: 0.875rem;
        padding: 0.75rem;
        border: 1px solid transparent;
        border-radius: var(--radius-cards);
        background: var(--color-surface-2);
      }

      .lcard__art {
        width: 3rem;
        height: 3rem;
      }

      .lcard__body {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 0.125rem;
        min-width: 0;
      }

      .lcard__title {
        font-size: var(--ui-text-sm);
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .lcard__meta {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
      }

      .lcard__aside {
        display: flex;
        flex-direction: column;
        flex-shrink: 0;
        align-items: flex-end;
        gap: 0.375rem;
      }

      .lcard__aside .rcard__state {
        margin-top: 0;
      }

      /* Popover ---------------------------------------------------------------- */
      .pop {
        position: fixed;
        z-index: 60;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        width: min(19rem, calc(100vw - 1.5rem));
        padding: 1rem 1.125rem;
        border: 1px solid var(--color-border-popover);
        border-radius: var(--radius-menu);
        background: var(--color-popover);
        box-shadow: var(--shadow-menu);
        pointer-events: none;
      }

      .pop__eyebrow {
        color: var(--color-warning);
        font-size: 0.6875rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }

      .pop__title {
        font-size: var(--ui-text-md);
        font-weight: 700;
      }

      .pop__meta,
      .pop__desc {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
      }

      .pop__steps {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
        padding: 0.625rem 0 0;
        border-top: 1px solid var(--color-border);
        list-style: none;
        font-size: var(--ui-text-xs);
      }

      .pop__steps li {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
      }

      .pop__step {
        display: inline-flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        width: 1.125rem;
        height: 1.125rem;
        border-radius: var(--radius-full);
        background: var(--color-surface-3);
        font-size: 0.6875rem;
        font-weight: 700;
      }

      .pop__foot {
        padding-top: 0.5rem;
        border-top: 1px solid var(--color-border);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        font-weight: 600;
      }

      @media (max-width: 48rem) {
        .track {
          padding: 1.25rem;
        }

        .rail {
          padding: 0 0.5rem 0.5rem;
        }

        .arrow {
          display: none;
        }

        .lgroup__rewards {
          padding-left: 0;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .rail {
          scroll-behavior: auto;
        }

        .minimap__window {
          transition: none;
        }
      }
    `,
  ],
})
export class PassTrack {
  private readonly translate = inject(TranslateService);
  private readonly rail = viewChild<ElementRef<HTMLElement>>('rail');

  readonly pass = input.required<ProgressionPassView>();
  readonly meId = input<number | null>(null);
  /** A claim is in flight. */
  readonly claiming = input(false);
  /** Ids of the rewards to claim. */
  readonly claim = output<number[]>();

  protected readonly filters = REWARD_FILTERS;
  protected readonly crowdMax = CROWD_MAX;
  protected readonly activeFilter = signal<RewardFilter>('all');
  protected readonly view = signal<TrackView>('track');
  protected readonly popover = signal<Popover | null>(null);
  protected readonly dragging = signal(false);
  /** First and last level whose column is in view. */
  protected readonly visible = signal<{ first: number; last: number }>({ first: 1, last: 1 });
  private readonly scrollState = signal<{ start: boolean; end: boolean }>({ start: true, end: true });

  protected readonly track = computed<TrackLevel[]>(() =>
    buildTrack(this.pass(), this.meId(), this.activeFilter()),
  );

  protected readonly groups = computed(() => rewardGroups(this.pass().rewards, this.activeFilter()));

  protected readonly claimable = computed(() => claimableRewards(this.pass().rewards));

  protected readonly claimLabel = computed(() => {
    const claimable = this.claimable();
    const level = singleClaimLevel(claimable);
    return level !== null
      ? this.t('pass.track.claimLevel', { level })
      : this.t('pass.track.claimCount', { count: claimable.length });
  });

  protected readonly lastLevel = computed(() => this.pass().levels.at(-1)?.level ?? 1);

  protected readonly subtitle = computed(() => {
    const max = this.pass().max_level;
    return max > 0
      ? this.t('pass.track.subtitleCapped', { max })
      : this.t('pass.track.subtitleUnlimited');
  });

  protected readonly youText = computed(() => {
    const me = this.pass().me;
    if (me.exempt) {
      return this.t('pass.track.youExempt');
    }
    const max = this.pass().max_level;
    if ((max > 0 && me.level >= max) || me.xp_to_next <= 0) {
      return this.t('pass.track.youTop');
    }
    return this.t('pass.track.you', { xp: this.format(me.xp_to_next), level: me.level + 1 });
  });

  protected readonly dots = computed(() => {
    const last = this.lastLevel();
    const others = this.pass().members.filter((member) => member.user_id !== this.meId());
    const counts = membersPerLevel(others);
    const top = Math.max(1, ...counts.map((row) => row.count));
    return counts.map((row) => ({
      level: row.level,
      position: minimapPosition(row.level, last),
      size: 5 + Math.round((row.count / top) * 6),
    }));
  });

  protected readonly markers = computed(() =>
    rewardMarkers(this.pass().rewards, this.lastLevel(), this.activeFilter()),
  );

  protected readonly youPosition = computed(() => minimapPosition(this.pass().me.level, this.lastLevel()));

  protected readonly ticks = computed(() => minimapTicks(this.lastLevel()));

  protected readonly endLabel = computed(() =>
    this.pass().max_level > 0
      ? this.t('season.pass.level', { level: this.pass().max_level })
      : this.t('pass.track.infinite'),
  );

  protected readonly windowStyle = computed(() => {
    const last = this.lastLevel();
    const { first, last: end } = this.visible();
    const left = minimapPosition(first, last);
    const right = minimapPosition(end, last);
    return { left, width: Math.max(2, right - left) };
  });

  /** Level in the middle of the view: the minimap slider's value. */
  protected readonly centreLevel = computed(() => {
    const { first, last } = this.visible();
    return Math.round((first + last) / 2);
  });

  protected readonly meInView = computed(() => {
    const level = this.pass().me.level;
    const { first, last } = this.visible();
    return level >= first && level <= last;
  });

  protected readonly showingText = computed(() => {
    const { first, last } = this.visible();
    const members = this.pass().members;
    const spread = memberSpread(members);
    const showing = this.t('pass.track.showing', { from: first, to: last });
    if (!spread) {
      return showing;
    }
    const most = spread.low === spread.high
      ? this.t('pass.track.mostAt', { count: members.length, level: spread.low })
      : this.t('pass.track.mostBetween', { count: members.length, low: spread.low, high: spread.high });
    return `${showing} · ${most}`;
  });

  protected readonly atStart = computed(() => this.scrollState().start);
  protected readonly atEnd = computed(() => this.scrollState().end);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    // Centre the member's level once the rail is laid out (an effect would run before layout and,
    // after hydration, leave the rail at level 1); later refreshes keep the scroll where it is.
    afterNextRender(() => this.centreOnMe());
  }

  protected setView(view: TrackView): void {
    if (this.view() === view) {
      return;
    }
    this.closePopover();
    this.view.set(view);
    if (view === 'track') {
      // The rail is created again: put it back on the member once it is laid out.
      requestAnimationFrame(() => this.centreOnMe());
    }
  }

  private centreOnMe(): void {
    const rail = this.rail()?.nativeElement;
    if (rail) {
      this.centreOn(rail, this.pass().me.level, 'instant');
    }
    this.measure();
  }

  private centreOn(rail: HTMLElement, level: number, behavior: ScrollBehavior = 'smooth'): void {
    const column = this.columnWidth(rail);
    rail.scrollTo({ left: Math.max(0, (level - 1) * column - rail.clientWidth / 2 + column / 2), behavior });
  }

  /** Recomputes which levels are in view and whether the arrows can move. */
  protected measure(): void {
    const rail = this.rail()?.nativeElement;
    if (!rail) {
      return;
    }
    const column = this.columnWidth(rail);
    const levels = this.track().length;
    const first = Math.min(levels, Math.floor(rail.scrollLeft / column) + 1);
    const last = Math.min(levels, Math.max(first, Math.floor((rail.scrollLeft + rail.clientWidth) / column)));
    this.visible.set({ first, last });
    this.scrollState.set({
      start: rail.scrollLeft <= 1,
      end: rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 1,
    });
  }

  protected onScroll(): void {
    this.closePopover();
    this.measure();
  }

  /**
   * A vertical wheel over the rail scrolls it sideways, until the rail reaches its end in that
   * direction: then the page scrolls as usual, so the rail never traps the wheel.
   */
  protected onWheel(event: WheelEvent): void {
    const rail = this.rail()?.nativeElement;
    if (!rail || event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) {
      return;
    }
    const max = rail.scrollWidth - rail.clientWidth;
    const delta = event.deltaMode === 1 ? event.deltaY * WHEEL_LINE_PX : event.deltaY;
    if (max <= 0 || (delta < 0 && rail.scrollLeft <= 0) || (delta > 0 && rail.scrollLeft >= max - 1)) {
      return;
    }
    event.preventDefault();
    rail.scrollBy({ left: delta, behavior: 'instant' });
  }

  protected scrollByPage(direction: 1 | -1): void {
    const rail = this.rail()?.nativeElement;
    if (rail) {
      rail.scrollBy({ left: direction * Math.max(this.columnWidth(rail), rail.clientWidth - 2 * this.columnWidth(rail)) });
    }
  }

  protected jumpToMe(): void {
    const rail = this.rail()?.nativeElement;
    if (rail) {
      this.centreOn(rail, this.pass().me.level);
    }
  }

  /** Pressing on the minimap centres the rail there; dragging keeps it following the pointer. */
  protected scrubStart(event: PointerEvent): void {
    if (event.button !== 0) {
      return;
    }
    const bar = event.currentTarget as HTMLElement;
    bar.setPointerCapture?.(event.pointerId);
    bar.focus({ preventScroll: true });
    this.dragging.set(true);
    this.scrubTo(event, bar);
  }

  protected scrubMove(event: PointerEvent): void {
    if (this.dragging()) {
      this.scrubTo(event, event.currentTarget as HTMLElement);
    }
  }

  protected scrubEnd(event: PointerEvent): void {
    if (!this.dragging()) {
      return;
    }
    const bar = event.currentTarget as HTMLElement;
    if (bar.hasPointerCapture?.(event.pointerId)) {
      bar.releasePointerCapture(event.pointerId);
    }
    this.dragging.set(false);
  }

  private scrubTo(event: PointerEvent, bar: HTMLElement): void {
    const rail = this.rail()?.nativeElement;
    if (!rail) {
      return;
    }
    const box = bar.getBoundingClientRect();
    const share = (event.clientX - box.left) / Math.max(1, box.width);
    this.centreOn(rail, levelAtShare(share, this.lastLevel()), 'instant');
  }

  /** Arrow keys move the view a level, Page Up / Down ten, Home / End to either end. */
  protected scrubKey(event: KeyboardEvent): void {
    const rail = this.rail()?.nativeElement;
    if (!rail) {
      return;
    }
    const current = this.centreLevel();
    const steps: Record<string, number> = {
      ArrowRight: current + 1,
      ArrowUp: current + 1,
      ArrowLeft: current - 1,
      ArrowDown: current - 1,
      PageUp: current + PAGE_LEVELS,
      PageDown: current - PAGE_LEVELS,
      Home: 1,
      End: this.lastLevel(),
    };
    const target = steps[event.key];
    if (target === undefined) {
      return;
    }
    event.preventDefault();
    this.centreOn(rail, Math.min(this.lastLevel(), Math.max(1, target)), 'instant');
  }

  /** Width of the level line from level 1's node to `level`'s. */
  protected lineWidth(level: number): string {
    const capped = Math.min(level, this.track().length);
    return `calc(${Math.max(0, capped - 1)} * var(--col))`;
  }

  protected tickPosition(level: number): number {
    return minimapPosition(level, this.lastLevel());
  }

  protected claimAll(): void {
    const ids = this.claimable().map((reward) => reward.id);
    if (ids.length > 0) {
      this.claim.emit(ids);
    }
  }

  protected openPopover(reward: PassRewardView, event: Event): void {
    const card = event.currentTarget as HTMLElement | null;
    if (!card || typeof window === 'undefined') {
      return;
    }
    const box = card.getBoundingClientRect();
    const width = Math.min(POPOVER_WIDTH_PX, window.innerWidth - 24);
    const left = Math.min(window.innerWidth - width - 12, Math.max(12, box.left + box.width / 2 - width / 2));
    const below = box.bottom + POPOVER_ROOM_PX <= window.innerHeight;
    this.popover.set({
      reward,
      left,
      top: below ? box.bottom + 8 : null,
      bottom: below ? null : window.innerHeight - box.top + 8,
    });
  }

  /** Hover and focus open the popover; a tap focuses the card, so touch screens get it too. */
  protected closePopover(): void {
    if (this.popover()) {
      this.popover.set(null);
    }
  }

  protected filterLabel(filter: RewardFilter): TranslationKey {
    return FILTER_LABELS[filter];
  }

  protected kindLabel(kind: string): string {
    return this.t(KIND_LABELS[kind] ?? 'season.pass.kind.other');
  }

  protected kindIcon(kind: string): IconName {
    return KIND_ICONS[kind] ?? 'gift';
  }

  protected iconUrl(reward: PassRewardView): string | null {
    return reward.item_identifier ? regearItemIconUrl(reward.item_identifier, 1, 128) : null;
  }

  protected stateOf(reward: PassRewardView): CardState {
    return cardState(reward);
  }

  protected destinationOf(reward: PassRewardView): RewardDestination {
    return rewardDestination(reward);
  }

  protected destinationText(reward: PassRewardView): string {
    return this.t(DESTINATION_KEYS[this.destinationOf(reward)]);
  }

  protected destinationIcon(reward: PassRewardView): IconName {
    return DESTINATION_ICONS[this.destinationOf(reward)];
  }

  protected stateIcon(reward: PassRewardView): IconName {
    const state = this.stateOf(reward);
    if (state === 'locked') {
      return this.etaFor(reward) !== null ? 'clock' : 'lock';
    }
    return STATE_ICONS[state];
  }

  protected stateText(reward: PassRewardView): string {
    switch (this.stateOf(reward)) {
      case 'claimable':
        return this.t('pass.state.claimNow');
      case 'claimed':
        return this.t('pass.state.claimed');
      case 'delivered':
        return this.t('pass.state.delivered');
      case 'granted':
        return this.t('pass.state.granted');
      case 'skipped':
        return this.t('season.pass.state.skipped');
      case 'locked': {
        const days = this.etaFor(reward);
        if (days !== null) {
          return days <= 1 ? this.t('pass.state.tomorrow') : this.t('pass.state.days', { days });
        }
        return this.t('season.pass.state.locked');
      }
    }
  }

  protected detailText(reward: PassRewardView): string | null {
    const parts: string[] = [];
    const tier = itemTier(reward.item_identifier);
    if (tier) {
      parts.push(this.t('pass.pop.tier', { tier }));
    }
    if (reward.kind === 'silver' && reward.silver_amount) {
      parts.push(this.t('pass.pop.silver', { amount: this.format(reward.silver_amount) }));
    }
    if (reward.kind === 'buff' && reward.buff_name) {
      parts.push(reward.buff_duration_days
        ? `${reward.buff_name} · ${this.t('season.pass.buffDays', { days: reward.buff_duration_days })}`
        : reward.buff_name);
    }
    if (reward.kind === 'achievement' && reward.achievement_name) {
      parts.push(reward.achievement_name);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  protected steps(reward: PassRewardView): readonly TranslationKey[] {
    return STEP_KEYS[rewardDestination(reward)];
  }

  protected stepsText(reward: PassRewardView): string {
    return this.steps(reward).map((step) => this.t(step)).join(' → ');
  }

  protected footText(reward: PassRewardView): string {
    switch (this.stateOf(reward)) {
      case 'claimable':
        return this.t('pass.pop.ready');
      case 'claimed':
        return this.t('pass.pop.inInventory');
      case 'delivered':
        return this.t('pass.pop.delivered');
      case 'granted':
        return this.t('pass.pop.granted');
      case 'skipped':
        return this.t('season.pass.state.skipped');
      case 'locked':
        return this.unlockText(reward.level);
    }
  }

  /** "Reached", "You are here", or how far the level is, for the list's level headers. */
  protected levelStatus(level: number): string {
    const here = this.pass().me.level;
    if (level === here) {
      return this.t('season.pass.here');
    }
    return level < here ? this.t('season.pass.reached') : this.unlockText(level);
  }

  private unlockText(level: number): string {
    const me = this.pass().me;
    const target = this.pass().levels.find((row) => row.level === level)?.xp ?? null;
    if (target === null) {
      return this.t('pass.pop.unlocksAt', { level });
    }
    const missing = Math.max(0, target - me.xp);
    const days = etaDays(missing, me.pace_xp_per_day);
    return days === null
      ? this.t('pass.pop.unlocksIn', { level, xp: this.format(missing) })
      : this.t('pass.pop.unlocksInDays', { level, xp: this.format(missing), days });
  }

  protected columnLabel(col: TrackLevel): string {
    const parts = [this.t('season.pass.level', { level: col.level })];
    if (col.current) {
      parts.push(this.t('season.pass.here'));
    } else if (col.reached) {
      parts.push(this.t('season.pass.reached'));
    }
    return parts.join(' · ');
  }

  protected crowdNames(members: readonly PassMemberView[]): string {
    return members.map((member) => member.display_name).join(', ');
  }

  protected format(value: number): string {
    return value.toLocaleString(this.translate.locale());
  }

  /** Days until a locked reward a few levels ahead unlocks, at the member's pace. */
  private etaFor(reward: PassRewardView): number | null {
    const me = this.pass().me;
    if (reward.level > me.level + ETA_LEVELS) {
      return null;
    }
    const target = this.pass().levels.find((row) => row.level === reward.level)?.xp;
    if (target === undefined) {
      return null;
    }
    const days = etaDays(Math.max(0, target - me.xp), me.pace_xp_per_day);
    return days !== null && days > 0 ? days : null;
  }

  private columnWidth(rail: HTMLElement): number {
    const column = rail.querySelector<HTMLElement>('.col');
    return column?.offsetWidth || COLUMN_PX;
  }
}
