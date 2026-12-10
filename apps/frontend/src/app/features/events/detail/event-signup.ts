import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../../../shared/components/icon/icon';
import { Loading } from '../../../shared/components/loading/loading';
import { Select, type SelectOption } from '../../../shared/components/select/select';
import { EventGlyph, roleGlyphName } from './event-glyph';
import { roleColorVar } from './roster-lobby';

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
 * The member's sign-up flow: step 1 picks a role (with the seats still open for it), step 2 a
 * build of that role (or Fill), then the bar at the bottom confirms. Presentational: the page
 * owns the drafts, the availability rules and the request. A guild picker, when the tenant needs
 * one, is projected at the top (`[signupGuild]`).
 */
@Component({
  selector: 'app-event-signup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EventGlyph, Icon, Loading, RouterLink, Select],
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

          <div class="signup__builds">
            @for (build of visibleBuilds(); track build.buildId) {
              <button
                type="button"
                class="build-card"
                [style.--accent]="accent(build.role)"
                [class.build-card--selected]="isSelected(build.buildId)"
                [attr.aria-pressed]="isSelected(build.buildId)"
                [disabled]="build.blockReason !== null"
                (click)="buildChange.emit('' + build.buildId)"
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
                @if (isSelected(build.buildId)) {
                  <app-event-glyph class="build-card__check" name="circle-check" size="1.5rem" />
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
              [class.fill-card--selected]="selectedBuild() === fillValue()"
              [attr.aria-pressed]="selectedBuild() === fillValue()"
              (click)="buildChange.emit(fillValue())"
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

          @if (secondaryOptions().length > 1 && selectedBuild() && selectedBuild() !== fillValue()) {
            <div class="signup__secondary">
              <span id="signup-secondary-label" class="label">{{ t('events.page.secondChoice') }}</span>
              <app-select
                size="sm"
                [options]="secondaryOptions()"
                [value]="secondary()"
                ariaLabelledBy="signup-secondary-label"
                (valueChange)="secondaryChange.emit($event)"
              />
            </div>
          }
        </section>

        <div class="signup-bar">
          @if (summaryIcon()) {
            <img class="signup-bar__icon" [src]="summaryIcon()" alt="" width="48" height="48" />
          } @else {
            <span class="signup-bar__icon signup-bar__icon--glyph">
              <app-event-glyph [name]="selectedBuild() === fillValue() ? 'shuffle' : 'users'" size="1.375rem" />
            </span>
          }
          <div class="signup-bar__text" aria-live="polite">
            <p class="signup-bar__title">{{ summary() || t('events.page.nothingPicked') }}</p>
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
    .signup__secondary {
      display: grid;
      gap: 0.375rem;
      max-width: 24rem;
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

  readonly roles = input<readonly SignupRoleOption[]>([]);
  readonly selectedRole = input<string | null>(null);
  readonly builds = input<readonly SignupBuildOption[]>([]);
  /** Draft primary build: a build id, the Fill value, or `''`. */
  readonly selectedBuild = input('');
  readonly fillValue = input.required<string>();
  readonly bringItems = input<readonly SignupItem[]>([]);
  /** Tier of the selected build's weapon, e.g. "T8.2". */
  readonly tierLabel = input('');
  /** Second choice options; the first is "none". */
  readonly secondaryOptions = input<readonly SelectOption[]>([]);
  readonly secondary = input('');
  readonly loading = input(false);
  /** The viewer is already signed up and is changing their pick. */
  readonly changing = input(false);
  readonly canSubmit = input(false);
  readonly error = input<string | null>(null);
  readonly showWeaponsHint = input(false);
  readonly weaponsLimited = input(false);

  readonly roleChange = output<string>();
  readonly buildChange = output<string>();
  readonly secondaryChange = output<string>();
  readonly submitted = output<SubmitEvent>();
  readonly cancelled = output<void>();

  /** Builds of the selected role; none until a role is picked. */
  protected readonly visibleBuilds = computed(() => {
    const role = this.selectedRole();
    return role ? this.builds().filter((build) => build.role === role) : [];
  });

  protected readonly selectedOption = computed(
    () => this.builds().find((build) => this.isSelected(build.buildId)) ?? null,
  );

  protected readonly summary = computed(() => {
    if (this.selectedBuild() === this.fillValue()) return this.t('events.page.fillTitle');
    const build = this.selectedOption();
    if (!build) return '';
    const role = this.roles().find((option) => option.role === build.role)?.label;
    return role ? `${role} · ${build.name}` : build.name;
  });

  protected readonly summaryIcon = computed(() => this.selectedOption()?.iconUrl ?? '');

  protected isSelected(buildId: number): boolean {
    return this.selectedBuild() === String(buildId);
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
