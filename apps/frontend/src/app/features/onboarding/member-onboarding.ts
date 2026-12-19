import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AlbionLinkRequest,
  AlbionLinkStatus,
  AlbionPlayer,
  AlbionSearchResult,
  EventSignupOptions,
  EventView,
  OnboardingStatus,
  ParticipateEventRequest,
  ParticipationGuildOption,
} from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { WhatIPlay } from '../settings/what-i-play';

/** One stop of the tutorial. `feature` hides it when the guild turned that module off. */
export type OnboardingStepId = 'name' | 'weapons' | 'events' | 'wallet' | 'builds' | 'done';

interface StepDef {
  readonly id: OnboardingStepId;
  readonly icon: IconName;
  readonly titleKey: TranslationKey;
  readonly feature?: string;
}

const STEPS: readonly StepDef[] = [
  { id: 'name', icon: 'user', titleKey: 'onboarding.step.name' },
  { id: 'weapons', icon: 'swords', titleKey: 'onboarding.step.weapons' },
  { id: 'events', icon: 'calendar', titleKey: 'onboarding.step.events', feature: 'events' },
  { id: 'wallet', icon: 'wallet', titleKey: 'onboarding.step.wallet', feature: 'bank' },
  { id: 'builds', icon: 'hammer', titleKey: 'onboarding.step.builds', feature: 'comps' },
  { id: 'done', icon: 'trophy', titleKey: 'onboarding.step.done' },
];

/** The steps a member sees: every step whose module is on in this guild. */
export function visibleSteps(features: readonly string[]): StepDef[] {
  return STEPS.filter((step) => !step.feature || features.includes(step.feature));
}

/** Upcoming events a member can sign up to here: organized (flash masses sign up in Discord). */
export function tryableEvents(events: readonly EventView[], limit = 3): EventView[] {
  return events.filter((event) => event.event_kind !== 'flash').slice(0, limit);
}

type TryState = 'idle' | 'joining' | 'joined' | 'needsGuild' | 'error';

/**
 * First-login tutorial, shown by the shell over everything while
 * `profile.onboarding_pending` is true. It walks a newcomer through linking their Albion
 * character (their name in the manager), the weapons they play, and how events, splits, the
 * wallet and builds work, with a real one-tap sign-up to an upcoming event. Finishing or
 * skipping stores `POST api/users/me/onboarding`, so it never shows again in this guild.
 *
 * Linking is required to go past the first step, like the Albion link gate it replaces while
 * it is open; skipping the tutorial leaves the gate to ask for the link.
 */
@Component({
  selector: 'app-member-onboarding',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Loading, WhatIPlay],
  template: `
    <div class="ob-backdrop">
      <section class="ob" role="dialog" aria-modal="true" aria-labelledby="ob-title">
        <header class="ob-top">
          <div class="ob-top__brand">
            <span class="ob-eyebrow">{{ t('onboarding.eyebrow') }}</span>
            <span class="ob-level">
              {{ t('onboarding.progress', { current: index() + 1, total: steps().length }) }}
            </span>
          </div>
          <div
            class="ob-bar"
            role="progressbar"
            aria-valuemin="0"
            [attr.aria-valuemax]="steps().length"
            [attr.aria-valuenow]="index() + 1"
            [attr.aria-label]="t('onboarding.progressLabel')"
          >
            <span class="ob-bar__fill" [style.width.%]="progress()"></span>
          </div>
          @if (!isLast()) {
            <button
              type="button"
              class="btn btn--ghost btn--sm ob-skip"
              [disabled]="finishing()"
              (click)="finish()"
            >
              {{ t('onboarding.skip') }}
            </button>
          }
        </header>

        <div class="ob-main">
          <nav class="ob-rail" [attr.aria-label]="t('onboarding.stepsLabel')">
            <ol>
              @for (step of steps(); track step.id; let i = $index) {
                <li
                  class="ob-quest"
                  [class.ob-quest--done]="i < index()"
                  [class.ob-quest--current]="i === index()"
                  [attr.aria-current]="i === index() ? 'step' : null"
                >
                  <span class="ob-quest__icon" aria-hidden="true">
                    @if (i < index()) {
                      <app-icon name="check" size="1rem" />
                    } @else {
                      <app-icon [name]="step.icon" size="1rem" />
                    }
                  </span>
                  <span class="ob-quest__title">{{ t(step.titleKey) }}</span>
                </li>
              }
            </ol>
          </nav>

          <div class="ob-body" [attr.data-step]="current().id">
            <div class="ob-hero">
              <span class="ob-hero__badge" aria-hidden="true">
                <app-icon [name]="current().icon" size="1.75rem" />
              </span>
              <div class="ob-hero__text">
                <h2 id="ob-title" class="ob-title" tabindex="-1" #heading>
                  {{ t(titleFor(current().id)) }}
                </h2>
                <p class="ob-lead">{{ t(leadFor(current().id)) }}</p>
              </div>
            </div>

            @switch (current().id) {
              @case ('name') {
                @if (linkLoading()) {
                  <app-loading [label]="t('common.loading')" />
                } @else if (link()?.linked) {
                  <div class="ob-hero-card ob-hero-card--success" data-testid="linked">
                    <span class="ob-hero-card__icon"
                      ><app-icon name="badge-check" size="1.5rem"
                    /></span>
                    <div>
                      <p class="ob-hero-card__label">{{ t('onboarding.name.linkedAs') }}</p>
                      <p class="ob-hero-card__value">{{ link()?.albion_player_name }}</p>
                      <p class="ob-hint">{{ t('onboarding.name.linkedHint') }}</p>
                    </div>
                  </div>
                } @else {
                  <form class="ob-search" (submit)="onSearchSubmit($event)">
                    <label class="sr-only" for="ob-name-search">{{
                      t('onboarding.name.searchLabel')
                    }}</label>
                    <input
                      id="ob-name-search"
                      type="text"
                      class="input"
                      autocomplete="off"
                      [placeholder]="t('onboarding.name.placeholder')"
                      [value]="query()"
                      (input)="onQuery($event)"
                    />
                    <button
                      type="submit"
                      class="btn btn--primary"
                      [disabled]="searching() || !query().trim()"
                    >
                      <app-icon name="search" size="1rem" />
                      {{ t('common.search') }}
                    </button>
                  </form>
                  @if (searching()) {
                    <app-loading />
                  } @else if (players().length > 0) {
                    <ul class="ob-players" [attr.aria-label]="t('onboarding.name.results')">
                      @for (player of players(); track player.id) {
                        <li>
                          <button
                            type="button"
                            class="ob-player"
                            [disabled]="linking()"
                            (click)="linkPlayer(player)"
                          >
                            <span class="ob-player__name">{{ player.name }}</span>
                            <span class="ob-player__guild">
                              {{ player.guild_name ?? t('albionSettings.lookup.noGuild') }}
                            </span>
                            <span class="ob-player__cta">
                              {{ t('onboarding.name.thisIsMe') }}
                              <app-icon name="chevron-right" size="1rem" />
                            </span>
                          </button>
                        </li>
                      }
                    </ul>
                  } @else if (searched()) {
                    <p class="ob-note">{{ t('onboarding.name.noResults') }}</p>
                  }
                  <p class="ob-hint">{{ t('onboarding.name.why') }}</p>
                }
              }

              @case ('weapons') {
                <div class="ob-weapons">
                  <app-what-i-play [embedded]="true" />
                </div>
              }

              @case ('events') {
                <ol class="ob-cards">
                  <li class="ob-card">
                    <span class="ob-card__num">1</span>
                    <p class="ob-card__title">{{ t('onboarding.events.find') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.events.findText') }}</p>
                  </li>
                  <li class="ob-card">
                    <span class="ob-card__num">2</span>
                    <p class="ob-card__title">{{ t('onboarding.events.pick') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.events.pickText') }}</p>
                  </li>
                  <li class="ob-card">
                    <span class="ob-card__num">3</span>
                    <p class="ob-card__title">{{ t('onboarding.events.split') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.events.splitText') }}</p>
                  </li>
                </ol>

                <section class="ob-try" aria-labelledby="ob-try-title">
                  <div class="ob-try__head">
                    <app-icon name="zap" size="1.125rem" />
                    <h3 id="ob-try-title" class="ob-try__title">{{ t('onboarding.try.title') }}</h3>
                  </div>
                  @if (eventsLoading()) {
                    <app-loading [label]="t('common.loading')" />
                  } @else if (eventsFailed()) {
                    <p class="ob-note">{{ t('onboarding.try.loadError') }}</p>
                  } @else if (events().length === 0) {
                    <p class="ob-note" data-testid="no-events">{{ t('onboarding.try.none') }}</p>
                  } @else {
                    <p class="ob-hint">{{ t('onboarding.try.lead') }}</p>
                    <div
                      class="ob-events"
                      role="radiogroup"
                      [attr.aria-label]="t('onboarding.try.pickEvent')"
                    >
                      @for (event of events(); track event.id) {
                        <button
                          type="button"
                          role="radio"
                          class="ob-event"
                          [class.ob-event--on]="selectedEventId() === event.id"
                          [attr.aria-checked]="selectedEventId() === event.id"
                          [disabled]="tryState() === 'joining'"
                          (click)="selectEvent(event.id)"
                        >
                          <span class="ob-event__when">{{ when(event) }}</span>
                          <span class="ob-event__title">{{ event.title }}</span>
                          @if (event.comp_name) {
                            <span class="ob-event__comp">{{ event.comp_name }}</span>
                          }
                        </button>
                      }
                    </div>

                    <div class="ob-try__action" aria-live="polite">
                      @if (alreadyJoined() || tryState() === 'joined') {
                        <p class="ob-success" data-testid="joined">
                          <app-icon name="circle-check" size="1.125rem" />
                          {{ t('onboarding.try.joined') }}
                        </p>
                        @if (tryState() === 'joined') {
                          <button type="button" class="btn btn--ghost btn--sm" (click)="undoJoin()">
                            {{ t('onboarding.try.undo') }}
                          </button>
                        }
                      } @else if (tryState() === 'needsGuild') {
                        <p class="ob-note">{{ t('onboarding.try.needsGuild') }}</p>
                      } @else {
                        <button
                          type="button"
                          class="btn btn--primary"
                          data-testid="join"
                          [disabled]="!selectedEventId() || tryState() === 'joining'"
                          (click)="join()"
                        >
                          <app-icon name="plus" size="1rem" />
                          {{
                            tryState() === 'joining'
                              ? t('onboarding.try.joining')
                              : t('onboarding.try.join')
                          }}
                        </button>
                        <p class="ob-hint">{{ t('onboarding.try.fillHint') }}</p>
                        @if (tryState() === 'error') {
                          <p class="ob-error" role="alert">{{ t('onboarding.try.error') }}</p>
                        }
                      }
                    </div>
                  }
                </section>
              }

              @case ('wallet') {
                <ol class="ob-flow">
                  <li class="ob-flow__item">
                    <span class="ob-flow__icon"><app-icon name="coins" size="1.25rem" /></span>
                    <p class="ob-card__title">{{ t('onboarding.wallet.earn') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.wallet.earnText') }}</p>
                  </li>
                  <li class="ob-flow__item">
                    <span class="ob-flow__icon"><app-icon name="send" size="1.25rem" /></span>
                    <p class="ob-card__title">{{ t('onboarding.wallet.request') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.wallet.requestText') }}</p>
                  </li>
                  <li class="ob-flow__item">
                    <span class="ob-flow__icon"><app-icon name="handshake" size="1.25rem" /></span>
                    <p class="ob-card__title">{{ t('onboarding.wallet.paid') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.wallet.paidText') }}</p>
                  </li>
                </ol>
              }

              @case ('builds') {
                <ol class="ob-cards">
                  <li class="ob-card">
                    <span class="ob-card__icon"><app-icon name="layers" size="1.125rem" /></span>
                    <p class="ob-card__title">{{ t('onboarding.builds.browse') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.builds.browseText') }}</p>
                  </li>
                  <li class="ob-card">
                    <span class="ob-card__icon"><app-icon name="backpack" size="1.125rem" /></span>
                    <p class="ob-card__title">{{ t('onboarding.builds.gear') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.builds.gearText') }}</p>
                  </li>
                  <li class="ob-card">
                    <span class="ob-card__icon"
                      ><app-icon name="shield-check" size="1.125rem"
                    /></span>
                    <p class="ob-card__title">{{ t('onboarding.builds.certify') }}</p>
                    <p class="ob-card__text">{{ t('onboarding.builds.certifyText') }}</p>
                  </li>
                </ol>
              }

              @case ('done') {
                <ul class="ob-goals">
                  @for (goal of goals(); track goal.path) {
                    <li>
                      <button
                        type="button"
                        class="ob-goal"
                        [disabled]="finishing()"
                        (click)="finish(goal.path)"
                      >
                        <span class="ob-goal__icon"
                          ><app-icon [name]="goal.icon" size="1.25rem"
                        /></span>
                        <span class="ob-goal__label">{{ t(goal.labelKey) }}</span>
                        <app-icon name="arrow-right" size="1rem" />
                      </button>
                    </li>
                  }
                </ul>
              }
            }
          </div>
        </div>

        <footer class="ob-foot">
          <button
            type="button"
            class="btn btn--ghost"
            [disabled]="index() === 0 || finishing()"
            (click)="back()"
          >
            <app-icon name="chevron-left" size="1rem" />
            {{ t('onboarding.back') }}
          </button>
          @if (isLast()) {
            <button
              type="button"
              class="btn btn--primary"
              data-testid="finish"
              [disabled]="finishing()"
              (click)="finish()"
            >
              {{ t('onboarding.finish') }}
              <app-icon name="sparkles" size="1rem" />
            </button>
          } @else {
            <button
              type="button"
              class="btn btn--primary"
              data-testid="next"
              [disabled]="!canContinue()"
              (click)="next()"
            >
              {{ t('onboarding.next') }}
              <app-icon name="chevron-right" size="1rem" />
            </button>
          }
        </footer>
      </section>
    </div>
  `,
  styles: [
    `
      .ob-backdrop {
        position: fixed;
        inset: 0;
        z-index: 60;
        display: grid;
        place-items: center;
        padding: 1rem;
        background:
          radial-gradient(
            60rem 40rem at 15% 0%,
            color-mix(in oklab, var(--color-primary) 22%, transparent),
            transparent 70%
          ),
          color-mix(in oklab, black 78%, transparent);
        backdrop-filter: blur(6px);
      }

      .ob {
        box-sizing: border-box;
        display: grid;
        grid-template-rows: auto minmax(0, 1fr) auto;
        width: min(100%, 64rem);
        height: min(100%, 46rem);
        overflow: hidden;
        border: 1px solid color-mix(in oklab, var(--color-primary) 35%, var(--color-border));
        border-radius: var(--radius-2xl);
        background: var(--color-surface);
        box-shadow: 0 2rem 5rem color-mix(in oklab, black 55%, transparent);
      }

      /* Header: eyebrow, level, XP-like bar, skip ------------------------------------- */

      .ob-top {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 1rem;
        padding: 1rem 1.5rem;
        border-bottom: 1px solid var(--color-border);
      }

      .ob-top__brand {
        display: grid;
        gap: 0.125rem;
      }

      .ob-eyebrow {
        font-size: var(--ui-text-xs);
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--color-primary-text, var(--color-primary));
      }

      .ob-level {
        font-size: var(--ui-text-sm);
        font-weight: 600;
        color: var(--color-text-secondary);
        font-variant-numeric: tabular-nums;
      }

      .ob-bar {
        height: 0.5rem;
        overflow: hidden;
        border-radius: var(--radius-full);
        background: var(--color-surface-2);
      }

      .ob-bar__fill {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: linear-gradient(
          90deg,
          var(--color-primary),
          color-mix(in oklab, var(--color-primary) 55%, var(--color-warning))
        );
        box-shadow: 0 0 0.75rem color-mix(in oklab, var(--color-primary) 60%, transparent);
        transition: width 300ms ease;
      }

      /* Body: quest rail + step ------------------------------------------------------- */

      .ob-main {
        display: grid;
        grid-template-columns: 15rem minmax(0, 1fr);
        min-height: 0;
      }

      .ob-rail {
        padding: 1.25rem 1rem;
        border-right: 1px solid var(--color-border);
        background: color-mix(in oklab, var(--color-surface-2) 55%, transparent);
      }

      .ob-rail ol {
        display: grid;
        gap: 0.375rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .ob-quest {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.5rem 0.625rem;
        border-radius: var(--radius-lg);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 600;
      }

      .ob-quest__icon {
        display: inline-grid;
        flex: none;
        place-items: center;
        width: 2rem;
        height: 2rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-full);
        background: var(--color-surface);
      }

      .ob-quest--current {
        background: color-mix(in oklab, var(--color-primary) 14%, transparent);
        color: var(--color-text);
      }

      .ob-quest--current .ob-quest__icon {
        border-color: var(--color-primary);
        background: var(--color-primary);
        color: var(--color-on-primary);
        box-shadow: 0 0 0.75rem color-mix(in oklab, var(--color-primary) 55%, transparent);
      }

      .ob-quest--done .ob-quest__icon {
        border-color: color-mix(in oklab, var(--color-success) 45%, transparent);
        background: var(--color-success-container);
        color: var(--color-success);
      }

      .ob-body {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        min-height: 0;
        overflow-y: auto;
        padding: 1.5rem 1.75rem;
      }

      .ob-hero {
        display: flex;
        align-items: center;
        gap: 1rem;
      }

      .ob-hero__badge {
        display: inline-grid;
        flex: none;
        place-items: center;
        width: 3.5rem;
        height: 3.5rem;
        border-radius: var(--radius-xl);
        background:
          radial-gradient(
            circle at 30% 25%,
            color-mix(in oklab, white 25%, transparent),
            transparent 60%
          ),
          var(--color-primary);
        color: var(--color-on-primary);
        box-shadow: 0 0.5rem 1.5rem color-mix(in oklab, var(--color-primary) 45%, transparent);
      }

      .ob-title {
        margin: 0;
        font-size: 1.5rem;
        font-weight: 800;
        line-height: 1.2;
        color: var(--color-text-heading, var(--color-text));
      }

      .ob-title:focus {
        outline: none;
      }

      .ob-lead {
        margin: 0.25rem 0 0;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
      }

      .ob-hint {
        margin: 0;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .ob-note {
        margin: 0;
        padding: 0.75rem 1rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .ob-error {
        margin: 0;
        color: var(--color-error);
        font-size: var(--ui-text-sm);
      }

      .ob-success {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        margin: 0;
        color: var(--color-success);
        font-weight: 700;
      }

      /* Name step */

      .ob-search {
        display: flex;
        gap: 0.5rem;
      }

      .ob-players {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .ob-player {
        display: grid;
        gap: 0.125rem;
        width: 100%;
        padding: 0.75rem 1rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        color: var(--color-text);
        font: inherit;
        text-align: left;
        cursor: pointer;
      }

      .ob-player:hover:not(:disabled) {
        border-color: var(--color-primary);
      }

      .ob-player:focus-visible,
      .ob-event:focus-visible,
      .ob-goal:focus-visible {
        outline: var(--focus-ring);
        outline-offset: 2px;
      }

      .ob-player__name {
        font-weight: 700;
      }

      .ob-player__guild {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .ob-player__cta {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        margin-top: 0.25rem;
        color: var(--color-primary-text, var(--color-primary));
        font-size: var(--ui-text-sm);
        font-weight: 700;
      }

      .ob-hero-card {
        display: flex;
        align-items: flex-start;
        gap: 1rem;
        padding: 1.25rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xl);
        background: var(--color-surface-2);
      }

      .ob-hero-card--success {
        border-color: color-mix(in oklab, var(--color-success) 45%, transparent);
        background: color-mix(in oklab, var(--color-success) 10%, var(--color-surface));
      }

      .ob-hero-card__icon {
        color: var(--color-success);
      }

      .ob-hero-card__label {
        margin: 0;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .ob-hero-card__value {
        margin: 0.125rem 0 0.5rem;
        font-size: 1.375rem;
        font-weight: 800;
        color: var(--color-text);
      }

      /* Weapons step: the embedded grid keeps its own search and tiles. */

      .ob-weapons {
        min-width: 0;
      }

      /* Explanation cards */

      .ob-cards,
      .ob-flow {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 0.75rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .ob-card,
      .ob-flow__item {
        position: relative;
        display: grid;
        align-content: start;
        gap: 0.375rem;
        padding: 1rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xl);
        background: var(--color-surface-2);
      }

      .ob-flow__item:not(:last-child)::after {
        content: '';
        position: absolute;
        top: 50%;
        right: -0.625rem;
        width: 0.5rem;
        height: 0.5rem;
        border-top: 2px solid var(--color-primary);
        border-right: 2px solid var(--color-primary);
        transform: translateY(-50%) rotate(45deg);
      }

      .ob-card__num,
      .ob-card__icon,
      .ob-flow__icon {
        display: inline-grid;
        place-items: center;
        width: 2.25rem;
        height: 2.25rem;
        border-radius: var(--radius-full);
        background: color-mix(in oklab, var(--color-primary) 16%, transparent);
        color: var(--color-primary-text, var(--color-primary));
        font-weight: 800;
      }

      .ob-card__title {
        margin: 0.25rem 0 0;
        font-weight: 700;
        color: var(--color-text);
      }

      .ob-card__text {
        margin: 0;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
        line-height: 1.45;
      }

      /* Try a sign-up */

      .ob-try {
        display: grid;
        gap: 0.75rem;
        padding: 1.25rem;
        border: 1px dashed color-mix(in oklab, var(--color-primary) 55%, var(--color-border));
        border-radius: var(--radius-xl);
        background: color-mix(in oklab, var(--color-primary) 6%, var(--color-surface));
      }

      .ob-try__head {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        color: var(--color-primary-text, var(--color-primary));
      }

      .ob-try__title {
        margin: 0;
        font-size: 1.0625rem;
        font-weight: 800;
        color: var(--color-text);
      }

      .ob-events {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
        gap: 0.5rem;
      }

      .ob-event {
        display: grid;
        gap: 0.125rem;
        padding: 0.75rem 1rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-lg);
        background: var(--color-surface);
        color: var(--color-text);
        font: inherit;
        text-align: left;
        cursor: pointer;
      }

      .ob-event--on {
        border-color: var(--color-primary);
        box-shadow: 0 0 0 1px var(--color-primary);
      }

      .ob-event__when {
        color: var(--color-primary-text, var(--color-primary));
        font-size: var(--ui-text-xs);
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }

      .ob-event__title {
        font-weight: 700;
      }

      .ob-event__comp {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .ob-try__action {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 1rem;
      }

      /* Done */

      .ob-goals {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
        gap: 0.75rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .ob-goal {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        width: 100%;
        padding: 1rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xl);
        background: var(--color-surface-2);
        color: var(--color-text);
        font: inherit;
        font-weight: 700;
        text-align: left;
        cursor: pointer;
      }

      .ob-goal:hover:not(:disabled) {
        border-color: var(--color-primary);
      }

      .ob-goal__icon {
        display: inline-grid;
        place-items: center;
        width: 2.5rem;
        height: 2.5rem;
        border-radius: var(--radius-lg);
        background: color-mix(in oklab, var(--color-primary) 16%, transparent);
        color: var(--color-primary-text, var(--color-primary));
      }

      .ob-goal__label {
        flex: 1;
      }

      .ob-foot {
        display: flex;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 1rem 1.5rem;
        border-top: 1px solid var(--color-border);
      }

      @media (max-width: 47.99rem) {
        .ob-backdrop {
          padding: 0;
        }

        .ob {
          width: 100%;
          height: 100%;
          border-radius: 0;
        }

        .ob-top {
          grid-template-columns: minmax(0, 1fr) auto;
          padding: 0.75rem 1rem;
        }

        .ob-bar {
          grid-column: 1 / -1;
          grid-row: 2;
        }

        .ob-main {
          grid-template-columns: minmax(0, 1fr);
        }

        .ob-rail {
          display: none;
        }

        .ob-body {
          padding: 1.25rem 1rem;
        }

        .ob-cards,
        .ob-flow {
          grid-template-columns: minmax(0, 1fr);
        }

        .ob-flow__item:not(:last-child)::after {
          display: none;
        }

        .ob-search {
          flex-direction: column;
        }

        .ob-foot {
          padding: 0.75rem 1rem;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .ob-bar__fill {
          transition: none;
        }
      }
    `,
  ],
})
export class MemberOnboarding {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  /** Emitted once the tutorial is closed, finished or skipped. */
  readonly completed = output<void>();

  protected readonly steps = computed(() => visibleSteps(this.auth.profile()?.features ?? []));
  protected readonly index = signal(0);
  protected readonly current = computed(
    () => this.steps()[Math.min(this.index(), this.steps().length - 1)],
  );
  protected readonly isLast = computed(() => this.index() >= this.steps().length - 1);
  protected readonly progress = computed(() => ((this.index() + 1) / this.steps().length) * 100);
  protected readonly finishing = signal(false);

  // Name step
  protected readonly link = signal<AlbionLinkStatus | null>(null);
  protected readonly linkLoading = signal(true);
  protected readonly query = signal('');
  protected readonly players = signal<AlbionPlayer[]>([]);
  protected readonly searching = signal(false);
  protected readonly searched = signal(false);
  protected readonly linking = signal(false);

  // Events step
  protected readonly events = signal<EventView[]>([]);
  protected readonly eventsLoading = signal(false);
  protected readonly eventsFailed = signal(false);
  protected readonly selectedEventId = signal<number | null>(null);
  protected readonly alreadyJoined = signal(false);
  protected readonly tryState = signal<TryState>('idle');
  private eventsRequested = false;
  private joinedEventId: number | null = null;

  protected readonly canContinue = computed(
    () => this.current().id !== 'name' || this.link()?.linked === true,
  );

  /** Shortcuts on the last step, limited to the modules this guild uses. */
  protected readonly goals = computed(() => {
    const features = this.auth.profile()?.features ?? [];
    const all: { path: string; icon: IconName; labelKey: TranslationKey; feature?: string }[] = [
      { path: '/events', icon: 'calendar', labelKey: 'onboarding.goal.events', feature: 'events' },
      { path: '/bank', icon: 'wallet', labelKey: 'onboarding.goal.wallet', feature: 'bank' },
      { path: '/builds', icon: 'hammer', labelKey: 'onboarding.goal.builds', feature: 'comps' },
      { path: '/profile/weapons', icon: 'swords', labelKey: 'onboarding.goal.weapons' },
    ];
    return all.filter((goal) => !goal.feature || features.includes(goal.feature));
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.loadLink();
    let first = true;
    effect(() => {
      const step = this.current().id;
      if (step === 'events') void this.loadEvents();
      // Move focus to the new step's title so screen readers announce it; not on first paint.
      const heading = this.heading()?.nativeElement;
      if (!first) heading?.focus();
      first = false;
    });
  }

  protected titleFor(id: OnboardingStepId): TranslationKey {
    return `onboarding.${id}.title` as TranslationKey;
  }

  protected leadFor(id: OnboardingStepId): TranslationKey {
    return `onboarding.${id}.lead` as TranslationKey;
  }

  protected next(): void {
    if (!this.canContinue() || this.isLast()) return;
    this.index.update((value) => value + 1);
  }

  protected back(): void {
    this.index.update((value) => Math.max(0, value - 1));
  }

  /** Stores that the tutorial is done, refreshes the session, then optionally opens a page. */
  protected async finish(path?: string): Promise<void> {
    if (this.finishing()) return;
    this.finishing.set(true);
    try {
      await firstValueFrom(this.api.post<OnboardingStatus>('api/users/me/onboarding', {}));
    } catch {
      // Closing it locally still lets the member in; it shows again on the next visit.
      this.toasts.error(this.t('onboarding.saveError'));
    }
    const profile = this.auth.profile();
    if (profile) this.auth.setProfile({ ...profile, onboarding_pending: false });
    this.finishing.set(false);
    this.completed.emit();
    if (path) void this.router.navigateByUrl(path);
  }

  // ---- Name step ----------------------------------------------------------------------

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected onSearchSubmit(event: SubmitEvent): void {
    event.preventDefault();
    void this.search();
  }

  private async search(): Promise<void> {
    const query = this.query().trim();
    if (!query || this.searching()) return;
    this.searching.set(true);
    try {
      const result = await firstValueFrom(
        this.api.get<AlbionSearchResult>('api/albion/search', { q: query }),
      );
      this.players.set(result.players);
      this.searched.set(true);
    } catch {
      this.toasts.error(this.t('onboarding.name.searchError'));
    } finally {
      this.searching.set(false);
    }
  }

  protected async linkPlayer(player: AlbionPlayer): Promise<void> {
    if (this.linking()) return;
    this.linking.set(true);
    const request: AlbionLinkRequest = {
      albion_player_id: player.id,
      albion_player_name: player.name,
    };
    try {
      const status = await firstValueFrom(
        this.api.post<AlbionLinkStatus>('api/albion/link', request),
      );
      this.link.set(status);
      if (status.linked) {
        this.players.set([]);
        this.toasts.success(
          this.t('albion.linked', { name: status.albion_player_name ?? player.name }),
        );
        // The manager shows the character name from now on.
        const profile = this.auth.profile();
        if (profile) {
          this.auth.setProfile({ ...profile, username: status.albion_player_name ?? player.name });
        }
      }
    } catch (error) {
      this.toasts.error(
        error instanceof ApiError && error.status === 409
          ? this.t('onboarding.name.taken')
          : this.t('onboarding.name.linkError'),
      );
    } finally {
      this.linking.set(false);
    }
  }

  private async loadLink(): Promise<void> {
    this.linkLoading.set(true);
    try {
      this.link.set(await firstValueFrom(this.api.get<AlbionLinkStatus>('api/albion/link/me')));
    } catch {
      this.link.set({ linked: false });
    } finally {
      this.linkLoading.set(false);
    }
  }

  // ---- Events step --------------------------------------------------------------------

  private async loadEvents(): Promise<void> {
    if (this.eventsRequested) return;
    this.eventsRequested = true;
    this.eventsLoading.set(true);
    this.eventsFailed.set(false);
    try {
      const page = await firstValueFrom(
        this.api.get<{ items: EventView[] }>('api/events', {
          page: 1,
          limit: 10,
          status: 'scheduled',
          sort: 'mass_time_utc',
          order: 'asc',
        }),
      );
      const events = tryableEvents(page.items ?? []);
      this.events.set(events);
      if (events.length > 0) this.selectEvent(events[0].id);
    } catch {
      this.eventsFailed.set(true);
    } finally {
      this.eventsLoading.set(false);
    }
  }

  protected selectEvent(id: number): void {
    if (this.selectedEventId() === id) return;
    this.selectedEventId.set(id);
    this.alreadyJoined.set(false);
    this.tryState.set(this.joinedEventId === id ? 'joined' : 'idle');
    void this.checkRegistration(id);
  }

  private async checkRegistration(id: number): Promise<void> {
    try {
      const options = await firstValueFrom(
        this.api.get<EventSignupOptions>(`api/events/${id}/signup-options`),
      );
      if (this.selectedEventId() === id) this.alreadyJoined.set(options.is_already_registered);
    } catch {
      // Unknown: the join button stays; the backend answers if it is a duplicate.
    }
  }

  /** Signs up as Fill, the one choice that never needs a build. */
  protected async join(): Promise<void> {
    const id = this.selectedEventId();
    if (id === null || this.tryState() === 'joining') return;
    this.tryState.set('joining');
    try {
      let path = `api/events/${id}/participate`;
      if (this.auth.profile()?.tenant_kind === 'alliance') {
        const guilds = await firstValueFrom(
          this.api.get<ParticipationGuildOption[]>(`api/events/${id}/participation-guilds`),
        );
        if (!guilds || guilds.length !== 1) {
          this.tryState.set('needsGuild');
          return;
        }
        path += `?guild_tenant_id=${encodeURIComponent(guilds[0].tenant_id)}`;
      }
      const request: ParticipateEventRequest = { build_ids: [] };
      await firstValueFrom(this.api.post(path, request));
      this.joinedEventId = id;
      this.tryState.set('joined');
      this.toasts.success(this.t('onboarding.try.joinedToast'));
    } catch {
      this.tryState.set('error');
    }
  }

  protected async undoJoin(): Promise<void> {
    const id = this.joinedEventId;
    if (id === null) return;
    try {
      await firstValueFrom(this.api.delete(`api/events/${id}/participate`));
      this.joinedEventId = null;
      this.alreadyJoined.set(false);
      this.tryState.set('idle');
    } catch {
      this.toasts.error(this.t('onboarding.try.undoError'));
    }
  }

  protected when(event: EventView): string {
    const iso = event.mass_time_utc ?? event.start_time_utc;
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    const locale = this.translate.locale();
    const day = date.toLocaleDateString(locale, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
    const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    return `${day} · ${time}`;
  }
}
