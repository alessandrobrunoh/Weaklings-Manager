import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../../../shared/components/icon/icon';
import { Loading } from '../../../shared/components/loading/loading';
import { EventGlyph, roleGlyphName } from './event-glyph';
import { roleColorVar } from './roster-lobby';
import { MAX_SIGNUP_CHOICES, signupChoiceRank } from './signup-choices';

const RANK_SHORT_KEYS: readonly TranslationKey[] = [
  'events.signup.rank1',
  'events.signup.rank2',
  'events.signup.rank3',
];
const RANK_LONG_KEYS: readonly TranslationKey[] = [
  'events.lobby.firstChoice',
  'events.lobby.secondChoice',
  'events.lobby.thirdChoice',
];

/** A request to move the choice at `index` one rank up (`-1`) or down (`1`). */
export interface SignupChoiceMove {
  readonly index: number;
  readonly delta: -1 | 1;
}

/** One row of the "Your choices" list. */
interface SignupChoiceRow {
  readonly buildId: number;
  readonly name: string;
  readonly role: string;
  readonly roleLabel: string;
  readonly iconUrl: string;
}

/** One role card of step 1. `open`/`total` are `null` while the roster is not loaded. */
export interface SignupRoleOption {
  readonly role: string;
  readonly label: string;
  readonly open: number | null;
  readonly total: number | null;
  readonly builds: number;
}

/** One build card of step 2. */
export interface SignupBuildOption {
  readonly buildId: number;
  readonly name: string;
  readonly role: string;
  readonly iconUrl: string;
  /** The viewer's declared level on the build's weapon, when they declared one. */
  readonly fit: 'main' | 'basic' | null;
  /** Why the viewer cannot pick this build (locked or undeclared weapon), or `null`. */
  readonly blockReason: string | null;
}

/** One icon of the "You'll bring" strip. */
export interface SignupItem {
  readonly name: string;
  readonly iconUrl: string;
}

/**
 * The member's sign-up flow: step 1 picks a role (with the seats still open for it), step 2 up
 * to three builds in order of preference (or Fill), then the bar at the bottom confirms. Picked
 * cards carry a 1st/2nd/3rd badge; clicking one again drops it and the later choices move up.
 * The "Your choices" list reorders and removes them. The role only filters the build cards, so
 * the choices can span roles. Presentational: the page owns the drafts, the availability rules
 * and the request. A guild picker, when the tenant needs one, is projected at the top
 * (`[signupGuild]`).
 */
@Component({
  selector: 'app-event-signup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EventGlyph, Icon, Loading, RouterLink],
  template: `
    <form class="signup" (submit)="onSubmit($event)" [attr.aria-label]="t('events.page.signupLabel')">
      <ng-content select="[signupGuild]" />

      @if (loading()) {
        <app-loading [label]="t('common.loading')" />
      } @else {
        <section class="signup__step" aria-labelledby="signup-step-role">
          <header class="signup__step-head">
            <span class="signup__dot" aria-hidden="true">1</span>
            <div>
              <h2 id="signup-step-role" class="signup__step-title">{{ t('events.page.step1Title') }}</h2>
              <p class="signup__step-hint">{{ t('events.page.step1Hint') }}</p>
            </div>
          </header>
          @if (roles().length > 0) {
            <div class="signup__roles">
              @for (option of roles(); track option.role) {
                <button
                  type="button"
                  class="role-card"
                  [style.--accent]="accent(option.role)"
                  [class.role-card--selected]="selectedRole() === option.role"
                  [class.role-card--full]="option.open === 0"
                  [attr.aria-pressed]="selectedRole() === option.role"
                  (click)="roleChange.emit(option.role)"
                >
                  <span class="role-card__top">
                    <span class="role-card__icon">
                      <app-event-glyph [name]="glyph(option.role)" size="1.375rem" />
                    </span>
                    @if (selectedRole() === option.role) {
                      <app-event-glyph class="role-card__check" name="circle-check" size="1.375rem" />
                    }
                  </span>
                  <span class="role-card__name">{{ option.label }}</span>
                  <span class="role-card__spots">{{ spotsLabel(option) }}</span>
                </button>
              }
            </div>
          } @else {
            <p class="signup__empty">{{ t('events.detail.no_builds') }}</p>
          }
        </section>

        <section class="signup__step" aria-labelledby="signup-step-build">
          <header class="signup__step-head">
            <span class="signup__dot" aria-hidden="true">2</span>
            <div>
              <h2 id="signup-step-build" class="signup__step-title">{{ t('events.page.step2Title') }}</h2>
              <p class="signup__step-hint">
                {{ weaponsLimited() ? t('events.page.step2HintLimited') : t('events.page.step2Hint') }}
              </p>
            </div>
          </header>

          <p id="signup-pick-hint" class="signup__pick-hint">
            {{ t('events.signup.pickHint', { max: maxChoices() }) }}
          </p>

          <div class="signup__builds">
            @for (build of visibleBuilds(); track build.buildId) {
              @let rank = rankOf(build.buildId);
              <button
                type="button"
                class="build-card"
                [style.--accent]="accent(build.role)"
                [class.build-card--selected]="rank !== null"
                [attr.aria-pressed]="rank !== null"
                aria-describedby="signup-pick-hint"
                [disabled]="build.blockReason !== null"
                (click)="buildToggle.emit(build.buildId)"
              >
                @if (build.iconUrl) {
                  <img class="build-card__icon" [src]="build.iconUrl" alt="" width="72" height="72" loading="lazy" />
                } @else {
                  <span class="build-card__icon build-card__icon--glyph">
                    <app-event-glyph [name]="glyph(build.role)" size="1.75rem" />
                  </span>
                }
                <span class="build-card__text">
                  <span class="build-card__name">{{ build.name }}</span>
                  @if (build.blockReason; as reason) {
                    <span class="build-card__level build-card__level--blocked">
                      <app-icon name="lock" size="0.875rem" />
                      {{ reason }}
                    </span>
                  } @else if (build.fit === 'main') {
                    <span class="build-card__level build-card__level--main">
                      <app-event-glyph name="star" size="0.875rem" />
                      {{ t('events.page.yourMain') }}
                    </span>
                  } @else if (build.fit === 'basic') {
                    <span class="build-card__level">
                      <app-icon name="check" size="0.875rem" />
                      {{ t('events.page.canPlay') }}
                    </span>
                  }
                </span>
                @if (rank !== null) {
                  <span class="build-card__rank">
                    <span aria-hidden="true">{{ rankShort(rank) }}</span>
                    <span class="sr-only">{{ rankLong(rank) }}</span>
                  </span>
                }
              </button>
            } @empty {
              @if (!selectedRole() && roles().length > 0) {
                <p class="signup__empty">{{ t('events.page.pickRoleFirst') }}</p>
              }
            }
            <button
              type="button"
              class="fill-card"
              [class.fill-card--selected]="fill()"
              [attr.aria-pressed]="fill()"
              (click)="fillToggle.emit()"
            >
              <span class="fill-card__head">
                <app-event-glyph name="shuffle" size="1.125rem" />
                {{ t('events.page.fillTitle') }}
              </span>
              <span class="fill-card__hint">{{ t('events.page.fillHint') }}</span>
            </button>
          </div>

          <p class="signup__note">
            <app-icon name="info" size="0.9375rem" />
            @if (showWeaponsHint()) {
              <span>{{ t('events.detail.weapons_hint') }}</span>
            } @else {
              <span>{{ t('events.page.missingWeapon') }}</span>
            }
            <a routerLink="/profile" [queryParams]="{ tab: 'weapons' }" class="signup__link">
              {{ t('events.page.updateWeapons') }}
            </a>
          </p>

          @if (bringItems().length > 0) {
            <div class="bring-strip">
              <span class="bring-strip__label">{{ t('events.page.youllBring') }}</span>
              <ul class="bring-strip__items">
                @for (item of bringItems(); track $index) {
                  <li>
                    <img [src]="item.iconUrl" [alt]="item.name" [title]="item.name" width="52" height="52" loading="lazy" />
                  </li>
                }
              </ul>
              @if (tierLabel()) {
                <span class="bring-strip__tier">{{ tierLabel() }}</span>
              }
            </div>
          }

          @if (!fill()) {
            <section class="choices" aria-labelledby="signup-choices-title">
              <header class="choices__head">
                <h3 id="signup-choices-title" class="choices__title" tabindex="-1">
                  {{ t('events.signup.yourChoices') }}
                </h3>
                <span class="choices__count" [class.choices__count--full]="choiceRows().length >= maxChoices()">
                  {{ t('events.signup.counter', { count: choiceRows().length, max: maxChoices() }) }}
                </span>
              </header>
              @if (choiceRows().length === 0) {
                <p class="signup__empty">{{ t('events.signup.noChoices') }}</p>
              } @else {
                <ol class="choices__list">
                  @for (row of choiceRows(); track row.buildId; let i = $index; let first = $first; let last = $last) {
                    <li class="choice-row" [style.--accent]="accent(row.role)">
                      <span class="choice-row__rank" aria-hidden="true">{{ rankShort(i + 1) }}</span>
                      <span class="choice-row__text">
                        <span class="choice-row__name">
                          <span class="sr-only">{{ rankLong(i + 1) }}:</span>
                          {{ row.name }}
                        </span>
                        @if (row.roleLabel) {
                          <span class="choice-row__role">{{ row.roleLabel }}</span>
                        }
                      </span>
                      <span class="choice-row__actions">
                        <button
                          type="button"
                          class="btn btn--ghost btn--icon btn--sm"
                          [id]="choiceButtonId('up', row.buildId)"
                          [disabled]="first"
                          [attr.aria-label]="t('events.signup.moveUp', { name: row.name })"
                          [title]="t('events.signup.moveUp', { name: row.name })"
                          (click)="move(i, -1, row.buildId)"
                        >
                          <app-icon name="chevron-up" size="0.875rem" />
                        </button>
                        <button
                          type="button"
                          class="btn btn--ghost btn--icon btn--sm"
                          [id]="choiceButtonId('down', row.buildId)"
                          [disabled]="last"
                          [attr.aria-label]="t('events.signup.moveDown', { name: row.name })"
                          [title]="t('events.signup.moveDown', { name: row.name })"
                          (click)="move(i, 1, row.buildId)"
                        >
                          <app-icon name="chevron-down" size="0.875rem" />
                        </button>
                        <button
                          type="button"
                          class="btn btn--ghost btn--icon btn--sm"
                          [id]="choiceButtonId('remove', row.buildId)"
                          [attr.aria-label]="t('events.signup.remove', { name: row.name })"
                          [title]="t('events.signup.remove', { name: row.name })"
                          (click)="remove(i, row.buildId)"
                        >
                          <app-icon name="close" size="0.875rem" />
                        </button>
                      </span>
                    </li>
                  }
                </ol>
              }
            </section>
          }
        </section>

        <div class="signup-bar">
          @if (summaryIcon()) {
            <img class="signup-bar__icon" [src]="summaryIcon()" alt="" width="48" height="48" />
          } @else {
            <span class="signup-bar__icon signup-bar__icon--glyph">
              <app-event-glyph [name]="fill() ? 'shuffle' : 'users'" size="1.375rem" />
            </span>
          }
          <div class="signup-bar__text" aria-live="polite">
            <p class="signup-bar__title">{{ summary() || t('events.page.nothingPicked') }}</p>
            @if (backupsLabel()) {
              <p class="signup-bar__backups">{{ t('events.signup.backups', { names: backupsLabel() }) }}</p>
            }
            <p class="signup-bar__hint">{{ t('events.page.barHint') }}</p>
            @if (error()) {
              <p class="signup-bar__error" role="alert">{{ error() }}</p>
            }
          </div>
          <div class="signup-bar__actions">
            @if (changing()) {
              <button type="button" class="btn btn--ghost" (click)="cancelled.emit()">
                {{ t('common.cancel') }}
              </button>
            }
            <button type="submit" class="btn btn--primary" [disabled]="!canSubmit()">
              <app-icon name="check" size="1.125rem" />
              {{ changing() ? t('events.page.saveChoice') : t('events.page.signMeUp') }}
            </button>
          </div>
        </div>
      }
    </form>
  `,
  styles: `
    :host {
      display: block;
    }
    .signup {
      display: grid;
      gap: 2.5rem;
    }
    .signup__step {
      display: grid;
      gap: 1.125rem;
      min-width: 0;
    }
    .signup__step-head {
      display: flex;
      align-items: center;
      gap: 0.875rem;
    }
    .signup__dot {
      display: grid;
      place-items: center;
      flex-shrink: 0;
      width: 2rem;
      height: 2rem;
      border-radius: 50%;
      background: var(--color-primary);
      color: var(--color-on-primary, #fff);
      font-size: 0.9375rem;
      font-weight: 800;
    }
    .signup__step-title {
      margin: 0;
      color: var(--color-text);
      font-size: 1.375rem;
      font-weight: 700;
    }
    .signup__step-hint {
      margin: 0.125rem 0 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .signup__roles {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
      gap: 1rem;
    }
    .role-card {
      display: grid;
      gap: 0.875rem;
      padding: 1.5rem;
      border: 2px solid transparent;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      color: var(--color-text);
      text-align: left;
      cursor: pointer;
      transition:
        border-color 120ms ease,
        background-color 120ms ease;
    }
    .role-card:hover {
      border-color: var(--color-border);
    }
    .role-card:focus-visible,
    .build-card:focus-visible,
    .fill-card:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .role-card--selected,
    .role-card--selected:hover {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 8%, var(--color-surface));
    }
    .role-card__top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
    }
    .role-card__icon {
      display: grid;
      place-items: center;
      width: 2.75rem;
      height: 2.75rem;
      border-radius: var(--radius-lg);
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      color: var(--accent);
    }
    .role-card__check,
    .build-card__check {
      color: var(--accent);
    }
    .role-card__name {
      font-size: 1.25rem;
      font-weight: 700;
    }
    .role-card__spots {
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 600;
    }
    .role-card--selected .role-card__spots {
      color: var(--accent);
    }
    .role-card--full .role-card__name,
    .role-card--full .role-card__icon {
      opacity: 0.55;
    }
    .role-card--full .role-card__spots {
      color: var(--color-text-tertiary);
    }
    .signup__builds {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
      gap: 1rem;
    }
    .build-card {
      display: flex;
      align-items: center;
      gap: 1rem;
      min-width: 0;
      padding: 1.125rem;
      border: 2px solid transparent;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      color: var(--color-text);
      text-align: left;
      cursor: pointer;
    }
    .build-card:hover:not(:disabled) {
      border-color: var(--color-border);
    }
    .build-card--selected,
    .build-card--selected:hover:not(:disabled) {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 8%, var(--color-surface));
    }
    .build-card:disabled {
      cursor: not-allowed;
      opacity: 0.6;
    }
    .build-card__icon {
      flex-shrink: 0;
      width: 4.5rem;
      height: 4.5rem;
      border-radius: var(--radius-lg);
      object-fit: contain;
    }
    .build-card__icon--glyph {
      display: grid;
      place-items: center;
      background: var(--color-surface-2);
      color: var(--accent);
    }
    .build-card__text {
      display: grid;
      gap: 0.375rem;
      min-width: 0;
      flex: 1;
    }
    .build-card__name {
      font-size: 1.0625rem;
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    .build-card__level {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 600;
    }
    .build-card__level--main {
      color: var(--color-warning);
    }
    .build-card__level--blocked {
      color: var(--color-text-tertiary);
    }
    .fill-card {
      display: grid;
      align-content: center;
      gap: 0.375rem;
      min-height: 6.75rem;
      padding: 1.125rem;
      border: 2px dashed var(--color-border);
      border-radius: var(--radius-cards);
      background: transparent;
      color: var(--color-text);
      text-align: left;
      cursor: pointer;
    }
    .fill-card--selected {
      border-style: solid;
      border-color: var(--color-text-secondary);
      background: var(--color-surface);
    }
    .fill-card__head {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 1.125rem;
      font-weight: 700;
    }
    .fill-card__hint {
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .signup__note {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
      color: var(--color-text-tertiary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .signup__link {
      color: var(--color-primary);
      font-weight: 600;
      text-decoration: none;
    }
    .signup__link:hover {
      text-decoration: underline;
    }
    .signup__empty {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
    }
    .bring-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1rem 1.5rem;
      padding: 1.5rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
    }
    .bring-strip__label,
    .bring-strip__tier {
      color: var(--color-text-tertiary);
      font-size: 0.875rem;
      font-weight: 600;
    }
    .bring-strip__tier {
      margin-left: auto;
      color: var(--color-text-secondary);
    }
    .bring-strip__items {
      display: flex;
      flex-wrap: wrap;
      gap: 0.625rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .bring-strip__items img {
      display: block;
      width: 3.25rem;
      height: 3.25rem;
      border-radius: var(--radius-md);
      object-fit: contain;
    }
    .signup__pick-hint {
      margin: -0.375rem 0 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .build-card__rank {
      display: inline-grid;
      place-items: center;
      flex-shrink: 0;
      min-width: 2.25rem;
      height: 1.75rem;
      padding: 0 0.5rem;
      border: 2px solid var(--accent);
      border-radius: var(--radius-badges);
      background: var(--color-surface);
      color: var(--color-text);
      font-size: 0.8125rem;
      font-weight: 800;
    }
    .choices {
      display: grid;
      gap: 0.75rem;
      padding: 1.25rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
    }
    .choices__head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.5rem 1rem;
    }
    .choices__title {
      margin: 0;
      color: var(--color-text);
      font-size: 1rem;
      font-weight: 700;
    }
    .choices__title:focus {
      outline: none;
    }
    .choices__count {
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 600;
    }
    .choices__count--full {
      color: var(--color-primary);
    }
    .choices__list {
      display: grid;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .choice-row {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
      padding: 0.5rem 0.5rem 0.5rem 0.75rem;
      border-radius: var(--radius-lg);
      background: var(--color-surface-2);
    }
    .choice-row__rank {
      display: inline-grid;
      place-items: center;
      flex-shrink: 0;
      min-width: 2.25rem;
      height: 1.75rem;
      padding: 0 0.5rem;
      border-radius: var(--radius-badges);
      border: 2px solid var(--accent);
      background: var(--color-surface);
      color: var(--color-text);
      font-size: 0.8125rem;
      font-weight: 800;
    }
    .choice-row__text {
      display: grid;
      flex: 1;
      min-width: 0;
    }
    .choice-row__name {
      color: var(--color-text);
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    .choice-row__role {
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 500;
    }
    .choice-row__actions {
      display: flex;
      flex-shrink: 0;
      gap: 0.25rem;
    }
    .signup-bar__backups {
      margin: 0.125rem 0 0;
      color: var(--color-text);
      font-size: 0.875rem;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .signup-bar {
      position: sticky;
      bottom: 1rem;
      z-index: 2;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1rem 1.25rem;
      padding: 1.25rem 1.5rem;
      border-radius: var(--radius-stat);
      background: var(--color-surface-2);
      box-shadow: var(--shadow-2, none);
    }
    .signup-bar__icon {
      flex-shrink: 0;
      width: 3rem;
      height: 3rem;
      border-radius: var(--radius-md);
      object-fit: contain;
    }
    .signup-bar__icon--glyph {
      display: grid;
      place-items: center;
      background: var(--color-surface);
      color: var(--color-text-secondary);
    }
    .signup-bar__text {
      flex: 1 1 14rem;
      min-width: 0;
    }
    .signup-bar__title {
      margin: 0;
      color: var(--color-text);
      font-size: 1.125rem;
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    .signup-bar__hint {
      margin: 0.125rem 0 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .signup-bar__error {
      margin: 0.375rem 0 0;
      color: var(--color-danger, var(--color-error));
      font-size: 0.875rem;
      font-weight: 600;
    }
    .signup-bar__actions {
      display: flex;
      gap: 0.625rem;
    }
    @media (max-width: 40rem) {
      .signup {
        gap: 2rem;
      }
      .signup__roles {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0.75rem;
      }
      .role-card {
        padding: 1rem;
        gap: 0.625rem;
      }
      .role-card__name {
        font-size: 1.0625rem;
      }
      .signup__builds {
        grid-template-columns: minmax(0, 1fr);
      }
      .build-card__icon {
        width: 3.5rem;
        height: 3.5rem;
      }
      .bring-strip {
        padding: 1rem;
      }
      .bring-strip__items img {
        width: 2.75rem;
        height: 2.75rem;
      }
      .signup-bar {
        bottom: 0.5rem;
        padding: 1rem;
      }
      .signup-bar__actions {
        width: 100%;
      }
      .signup-bar__actions .btn {
        flex: 1;
        justify-content: center;
      }
    }
  `,
})
export class EventSignup {
  private readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);

  readonly roles = input<readonly SignupRoleOption[]>([]);
  readonly selectedRole = input<string | null>(null);
  readonly builds = input<readonly SignupBuildOption[]>([]);
  /** Drafted builds, first choice first (at most `maxChoices`). */
  readonly choices = input<readonly number[]>([]);
  /** The member drafted the virtual Fill role instead of builds. */
  readonly fill = input(false);
  readonly maxChoices = input(MAX_SIGNUP_CHOICES);
  readonly bringItems = input<readonly SignupItem[]>([]);
  /** Tier of the first choice's weapon, e.g. "T8.2". */
  readonly tierLabel = input('');
  readonly loading = input(false);
  /** The viewer is already signed up and is changing their pick. */
  readonly changing = input(false);
  readonly canSubmit = input(false);
  readonly error = input<string | null>(null);
  readonly showWeaponsHint = input(false);
  readonly weaponsLimited = input(false);

  readonly roleChange = output<string>();
  /** A build card was clicked: pick it as the next choice, or drop it when already picked. */
  readonly buildToggle = output<number>();
  readonly fillToggle = output<void>();
  readonly choiceMove = output<SignupChoiceMove>();
  readonly choiceRemove = output<number>();
  readonly submitted = output<SubmitEvent>();
  readonly cancelled = output<void>();

  /** Builds of the selected role; none until a role is picked. */
  protected readonly visibleBuilds = computed(() => {
    const role = this.selectedRole();
    return role ? this.builds().filter((build) => build.role === role) : [];
  });

  /** The drafted choices in order, with the names and roles the list shows. */
  protected readonly choiceRows = computed<readonly SignupChoiceRow[]>(() => {
    const byId = new Map(this.builds().map((build) => [build.buildId, build]));
    const roleLabels = new Map(this.roles().map((option) => [option.role, option.label]));
    return this.choices().flatMap((buildId) => {
      const build = byId.get(buildId);
      if (!build) return [];
      return [
        {
          buildId,
          name: build.name,
          role: build.role,
          roleLabel: roleLabels.get(build.role) ?? '',
          iconUrl: build.iconUrl,
        },
      ];
    });
  });

  protected readonly summary = computed(() => {
    if (this.fill()) return this.t('events.page.fillTitle');
    const first = this.choiceRows()[0];
    if (!first) return '';
    return first.roleLabel ? `${first.roleLabel} · ${first.name}` : first.name;
  });

  /** "Healer · Support" for the 2nd and 3rd choice; empty when there are none. */
  protected readonly backupsLabel = computed(() =>
    this.fill()
      ? ''
      : this.choiceRows()
          .slice(1)
          .map((row) => row.name)
          .join(' · '),
  );

  protected readonly summaryIcon = computed(() => (this.fill() ? '' : (this.choiceRows()[0]?.iconUrl ?? '')));

  /** 1-based rank of a drafted build, or `null` when it is not picked. */
  protected rankOf(buildId: number): number | null {
    return this.fill() ? null : signupChoiceRank(this.choices(), buildId);
  }

  /** "1st", "2nd", "3rd" for the badges. */
  protected rankShort(rank: number): string {
    return this.t(RANK_SHORT_KEYS[rank - 1] ?? 'events.signup.rank3');
  }

  /** "1st choice", "2nd choice", "3rd choice" for screen readers. */
  protected rankLong(rank: number): string {
    return this.t(RANK_LONG_KEYS[rank - 1] ?? 'events.lobby.thirdChoice');
  }

  protected choiceButtonId(action: 'up' | 'down' | 'remove', buildId: number): string {
    return `signup-choice-${action}-${buildId}`;
  }

  /**
   * Moves a choice one rank and keeps focus on the same button of the moved row, or on its other
   * arrow once it reaches an end, so keyboard users can keep moving it.
   */
  protected move(index: number, delta: -1 | 1, buildId: number): void {
    this.choiceMove.emit({ index, delta });
    const same = delta === -1 ? 'up' : 'down';
    const other = delta === -1 ? 'down' : 'up';
    this.focusAfterRender([this.choiceButtonId(same, buildId), this.choiceButtonId(other, buildId)]);
  }

  /** Drops a choice; focus goes to the row that takes its place, else the list heading. */
  protected remove(index: number, buildId: number): void {
    const rows = this.choiceRows();
    const next = rows[index + 1] ?? rows[index - 1];
    this.choiceRemove.emit(buildId);
    this.focusAfterRender(next ? [this.choiceButtonId('remove', next.buildId)] : ['signup-choices-title']);
  }

  private focusAfterRender(ids: readonly string[]): void {
    afterNextRender(
      () => {
        for (const id of ids) {
          const element = document.getElementById(id) as HTMLButtonElement | null;
          if (element && !element.disabled) {
            element.focus();
            return;
          }
        }
      },
      { injector: this.injector },
    );
  }

  protected accent(role: string): string {
    return roleColorVar(role);
  }

  protected glyph(role: string) {
    return roleGlyphName(role);
  }

  protected spotsLabel(option: SignupRoleOption): string {
    if (option.open === null) return this.t('events.page.roleBuilds', { count: option.builds });
    if (option.open === 0) return this.t('events.page.roleFull');
    return option.open === 1
      ? this.t('events.page.spotLeft')
      : this.t('events.page.spotsLeft', { count: option.open });
  }

  protected onSubmit(event: SubmitEvent): void {
    event.preventDefault();
    this.submitted.emit(event);
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
