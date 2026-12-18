import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AllianceContext,
  CompSummary,
  CreateEventRequest,
  DiscordRoleView,
  EventView,
  PaginatedData,
  SplitIsland,
  SplitIslandTab,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DateInput } from '../../shared/components/date-input/date-input';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { OwnershipScopeToggle } from '../../shared/components/ownership-scope-toggle/ownership-scope-toggle';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { TimeInput } from '../../shared/components/time-input/time-input';
import {
  ownershipListParams,
  ownershipOptionLabel,
  type OwnershipScope,
} from '../../shared/data/ownership-scope';
import { locationLabel } from '../splits/split-location';
import {
  DEFAULT_MASS_TIME,
  DEFAULT_START_TIME,
  combineLocalDateTime,
  dateInDays,
  defaultEventDate,
  formatUtcTime,
  localTimezone,
  utcOffsetLabel,
} from './event-create-schedule';

/** Fields that can carry an inline validation message. */
export type CreateField = 'title' | 'date' | 'mass' | 'start' | 'comp' | 'playerCap' | 'island' | 'tab';

interface CreateFieldMeta {
  /** DOM id of the control (or of the radio group), used to move focus from the summary. */
  readonly id: string;
  readonly label: TranslationKey;
}

const CREATE_FIELDS: Readonly<Record<CreateField, CreateFieldMeta>> = {
  title: { id: 'event-title', label: 'common.name' },
  date: { id: 'event-date', label: 'common.date' },
  mass: { id: 'event-mass-time', label: 'events.create.mass' },
  start: { id: 'event-start-time', label: 'events.create.start' },
  comp: { id: 'event-comp', label: 'events.detail.comp' },
  playerCap: { id: 'event-player-cap', label: 'events.create.playerCap' },
  island: { id: 'event-island', label: 'events.create.split' },
  tab: { id: 'event-tab', label: 'splits.tab' },
};

/** Visual and focus order of the validated fields. */
const CREATE_FIELD_ORDER: readonly CreateField[] = [
  'date',
  'mass',
  'start',
  'island',
  'tab',
  'comp',
  'playerCap',
  'title',
];

interface CreateFieldError {
  readonly field: CreateField;
  readonly label: TranslationKey;
  readonly message: string;
}

/** A comp category offered in step 1, derived from the comps in the current list. */
interface CompCategoryChoice {
  readonly id: number;
  readonly name: string;
  readonly icon: IconName;
}

/** Comps per board party: a comp over 20 seats spans several parties. */
const PARTY_SIZE = 20;
/** Above this many comps, step 3 offers a search box. */
const COMP_SEARCH_THRESHOLD = 6;

/**
 * Post an event (`/events/new`): four numbered steps (what, when and where, who, anything else)
 * beside a live preview of the card members will see, with the one Post event action under it.
 */
@Component({
  selector: 'app-event-create',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DateInput, Icon, OwnershipScopeToggle, PageHeader, RouterLink, Select, TimeInput],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .ec-layout {
      display: grid;
      gap: 2rem;
      align-items: start;
    }
    @media (min-width: 64rem) {
      .ec-layout {
        grid-template-columns: minmax(0, 1fr) minmax(18rem, 22.5rem);
        gap: 3rem;
      }
      .ec-side {
        position: sticky;
        top: 1.5rem;
      }
    }
    .ec-form {
      display: grid;
      gap: 2.25rem;
      min-inline-size: 0;
    }
    .ec-step {
      display: grid;
      gap: 1rem;
      min-inline-size: 0;
    }
    .ec-step__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 1rem;
    }
    .ec-step__title {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin: 0;
      font-size: 1.25rem;
      font-weight: 700;
      line-height: 1.3;
      color: var(--color-text-heading, var(--color-text));
    }
    .ec-step__num {
      display: inline-grid;
      place-items: center;
      flex-shrink: 0;
      inline-size: 1.75rem;
      block-size: 1.75rem;
      border-radius: 50%;
      background: var(--color-surface-2, var(--color-surface-hover));
      font-size: 0.8125rem;
      font-weight: 700;
      color: var(--color-text-secondary);
    }

    /* Radio cards (step 1 categories, step 3 comps): buttons with role="radio" in a radiogroup. */
    .ec-cards {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
    }
    .ec-cards--comps {
      grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
    }
    .ec-card {
      position: relative;
      display: grid;
      gap: 0.5rem;
      min-inline-size: 0;
      padding: 1rem 1.125rem;
      border: 0;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px transparent;
      color: var(--color-text-secondary);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .ec-card:hover {
      background: var(--color-surface-2, var(--color-surface-hover));
    }
    .ec-card--type {
      justify-items: center;
      align-content: center;
      min-block-size: 5.5rem;
      font-size: 1rem;
      font-weight: 600;
      text-align: center;
    }
    .ec-card--on {
      background: color-mix(in oklab, var(--color-primary) 12%, var(--color-surface));
      box-shadow: inset 0 0 0 2px var(--color-primary);
      color: var(--color-text);
    }
    .ec-card--on:hover {
      background: color-mix(in oklab, var(--color-primary) 16%, var(--color-surface));
    }
    .ec-card--on .ec-card__icon {
      color: var(--color-primary);
    }
    .ec-card:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .ec-card__name {
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .ec-card__meta {
      font-size: 0.875rem;
      font-weight: 500;
    }
    .ec-card--cap {
      justify-self: start;
      max-inline-size: 100%;
      cursor: default;
      background: transparent;
      border: 1px dashed var(--color-border);
    }
    .ec-card--cap:hover {
      background: transparent;
    }

    /* Chips of step 2: day shortcuts and the date/time inputs. */
    .ec-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.625rem;
    }
    .ec-chip {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      min-block-size: 2.75rem;
      padding: 0 1.125rem;
      border: 0;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      color: var(--color-text-secondary);
      font: inherit;
      font-size: 1rem;
      font-weight: 600;
      cursor: pointer;
    }
    .ec-chip:hover {
      background: var(--color-surface-2, var(--color-surface-hover));
    }
    .ec-chip:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .ec-chip--on {
      background: var(--color-text);
      color: var(--color-bg, var(--color-surface));
    }
    .ec-chip--on:hover {
      background: var(--color-text);
    }
    .ec-chip--invalid {
      box-shadow: inset 0 0 0 1px var(--color-error);
    }
    .ec-chip__label {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--color-text-tertiary);
    }
    /* The date and time pickers sit in a labelled field beside the day shortcuts. */
    .ec-picker {
      display: grid;
      gap: 0.25rem;
      min-inline-size: 9.5rem;
    }
    .ec-picker--time {
      min-inline-size: 7.5rem;
    }

    .ec-row-2 {
      display: grid;
      gap: 0.625rem;
    }
    @media (min-width: 40rem) {
      .ec-row-2 {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .ec-label-row {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
    }
    .ec-label-row app-icon {
      color: var(--color-text-secondary);
    }
    .ec-empty {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.75rem;
      padding: 0.75rem 1rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
      font-size: 0.875rem;
      color: var(--color-text-secondary);
    }
    .ec-empty app-icon {
      flex-shrink: 0;
      color: var(--color-warning);
    }
    .ec-empty__text {
      flex: 1 1 14rem;
      margin: 0;
    }

    .ec-field {
      display: grid;
      gap: 0.375rem;
      min-inline-size: 0;
    }
    .ec-label {
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--color-text);
    }
    .ec-hint,
    .ec-note {
      margin: 0;
      font-size: 0.8125rem;
      line-height: 1.45;
      color: var(--color-text-secondary);
    }
    .ec-note {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
    }
    .ec-note app-icon,
    .ec-error app-icon {
      flex-shrink: 0;
      margin-block-start: 0.1875rem;
    }
    .ec-error {
      display: flex;
      align-items: flex-start;
      gap: 0.375rem;
      margin: 0;
      font-size: 0.8125rem;
      line-height: 1.4;
      color: var(--color-error);
    }
    .input[aria-invalid='true'],
    .select[aria-invalid='true'],
    .textarea[aria-invalid='true'] {
      border-color: var(--color-error);
    }

    .ec-stepper {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .ec-stepper__btn {
      display: inline-grid;
      place-items: center;
      inline-size: 2.25rem;
      block-size: 2.25rem;
      border: 0;
      border-radius: var(--radius-buttons);
      background: transparent;
      color: var(--color-text-secondary);
      font: inherit;
      font-size: 1.25rem;
      font-weight: 600;
      cursor: pointer;
    }
    .ec-stepper__btn:hover {
      background: var(--color-surface-2, var(--color-surface-hover));
      color: var(--color-text);
    }
    .ec-stepper__btn:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .ec-stepper .input {
      inline-size: 6.5rem;
      text-align: center;
      font-weight: 700;
    }

    /* Call to arms card and switch rows of step 4. */
    .ec-cta {
      display: flex;
      align-items: center;
      gap: 1rem;
      padding: 1rem 1.25rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
    }
    .ec-cta--on {
      background: color-mix(in oklab, var(--color-primary) 10%, var(--color-surface));
      box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-primary) 45%, transparent);
    }
    .ec-cta__icon {
      flex-shrink: 0;
      color: var(--color-text-secondary);
    }
    .ec-cta--on .ec-cta__icon {
      color: var(--color-primary);
    }
    .ec-switch-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    .ec-switch-row__text {
      display: grid;
      gap: 0.125rem;
      flex: 1 1 auto;
      min-inline-size: 0;
    }
    .ec-switch-row__title {
      margin: 0;
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--color-text);
    }
    .ec-switch {
      position: relative;
      flex-shrink: 0;
      inline-size: 2.75rem;
      block-size: 1.625rem;
      padding: 0;
      border: 0;
      border-radius: var(--radius-full);
      background: var(--color-surface-2, var(--color-surface-hover));
      box-shadow: inset 0 0 0 1px var(--color-border);
      cursor: pointer;
      transition: background-color 120ms ease;
    }
    .ec-switch::after {
      content: '';
      position: absolute;
      inset-block-start: 0.1875rem;
      inset-inline-start: 0.1875rem;
      inline-size: 1.25rem;
      block-size: 1.25rem;
      border-radius: 50%;
      background: var(--color-text-secondary);
      transition: transform 120ms ease;
    }
    .ec-switch[aria-checked='true'] {
      background: var(--color-primary);
      box-shadow: none;
    }
    .ec-switch[aria-checked='true']::after {
      background: #fff;
      transform: translateX(1.125rem);
    }
    .ec-switch:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: reduce) {
      .ec-switch,
      .ec-switch::after {
        transition: none;
      }
    }

    .ec-roles {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      padding: 0.625rem 0.75rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
    }
    .ec-role {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.25rem 0.375rem 0.25rem 0.625rem;
      border-radius: var(--radius-badges);
      background: var(--color-surface-2, var(--color-surface-hover));
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--color-text);
    }
    .ec-role__remove {
      display: inline-grid;
      place-items: center;
      inline-size: 1.5rem;
      block-size: 1.5rem;
      border: 0;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--color-text-secondary);
      cursor: pointer;
    }
    .ec-role__remove:hover {
      color: var(--color-text);
    }
    .ec-role__remove:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 1px;
    }
    .ec-role-add {
      min-inline-size: 11rem;
      max-inline-size: 100%;
    }

    .ec-summary {
      display: grid;
      gap: 0.375rem;
      padding: 0.75rem 1rem;
      border: 1px solid color-mix(in oklab, var(--color-error) 45%, transparent);
      border-radius: var(--radius-cards);
      background: var(--color-error-container);
      color: var(--color-text);
    }
    .ec-summary:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .ec-summary__title {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
      font-size: 0.875rem;
      font-weight: 700;
    }
    .ec-summary__list {
      display: grid;
      gap: 0.125rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .ec-summary__link {
      padding: 0.125rem 0;
      border: 0;
      background: transparent;
      color: var(--color-text);
      font: inherit;
      font-size: 0.8125rem;
      text-align: start;
      text-decoration: underline;
      cursor: pointer;
    }
    .ec-summary__link:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    /* Preview column. */
    .ec-side {
      display: grid;
      gap: 1rem;
    }
    .ec-eyebrow {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      color: var(--color-text-tertiary);
    }
    .ec-preview {
      display: grid;
      gap: 0.75rem;
      padding: 1.5rem;
      border-radius: var(--radius-dialogs);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
    }
    .ec-preview__chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .ec-preview__chip {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.3125rem 0.625rem;
      border-radius: var(--radius-badges);
      background: color-mix(in oklab, var(--color-primary) 14%, transparent);
      font-size: 0.8125rem;
      font-weight: 700;
      color: var(--color-primary);
      text-transform: uppercase;
    }
    .ec-preview__title {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 800;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .ec-preview__title--empty {
      color: var(--color-text-tertiary);
    }
    .ec-preview__meta {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .ec-preview__signup {
      display: grid;
      place-items: center;
      min-block-size: 3rem;
      margin-block-start: 0.25rem;
      border-radius: var(--radius-cards);
      background: var(--color-primary);
      color: #fff;
      font-weight: 700;
    }
    .ec-submit {
      inline-size: 100%;
      justify-content: center;
    }
  `,
  template: `
    <app-page-header
      [title]="t('events.create.title')"
      [backLink]="['/events']"
      [backLabel]="t('events.title')"
      [actions]="false"
    />

    <div class="ec-layout">
      <form id="create-event-form" class="ec-form" novalidate (submit)="onSubmit($event)">
        @if (submitAttempted() && errorList().length > 0) {
          <section id="event-error-summary" class="ec-summary" tabindex="-1" aria-labelledby="event-error-summary-title">
            <p id="event-error-summary-title" class="ec-summary__title">
              <app-icon name="alert" size="1rem" />
              {{ t('events.create.errorSummary') }}
            </p>
            <ul class="ec-summary__list">
              @for (item of errorList(); track item.field) {
                <li>
                  <button type="button" class="ec-summary__link" (click)="focusField(item.field)">
                    {{ t(item.label) }}: {{ item.message }}
                  </button>
                </li>
              }
            </ul>
          </section>
        }

        <!-- 1. What -->
        <section class="ec-step" aria-labelledby="ec-step-type">
          <h2 id="ec-step-type" class="ec-step__title">
            <span class="ec-step__num" aria-hidden="true">1</span>
            {{ t('events.create.step.type') }}
          </h2>
          <div class="ec-cards" role="radiogroup" aria-labelledby="ec-step-type" aria-describedby="ec-type-hint">
            <button
              type="button"
              role="radio"
              class="ec-card ec-card--type"
              [class.ec-card--on]="draftCategory() === null"
              [attr.aria-checked]="draftCategory() === null"
              [attr.tabindex]="draftCategory() === null ? 0 : -1"
              (click)="setCategory(null)"
              (keydown)="onRadioKeydown($event)"
            >
              <app-icon class="ec-card__icon" name="sparkles" size="1.5rem" />
              <span>{{ t('events.create.typeAny') }}</span>
            </button>
            @for (category of categories(); track category.id) {
              <button
                type="button"
                role="radio"
                class="ec-card ec-card--type"
                [class.ec-card--on]="draftCategory() === category.id"
                [attr.aria-checked]="draftCategory() === category.id"
                [attr.tabindex]="draftCategory() === category.id ? 0 : -1"
                (click)="setCategory(category.id)"
                (keydown)="onRadioKeydown($event)"
              >
                <app-icon class="ec-card__icon" [name]="category.icon" size="1.5rem" />
                <span>{{ category.name }}</span>
              </button>
            }
          </div>
          <p id="ec-type-hint" class="ec-hint">{{ t('events.create.typeHint') }}</p>
        </section>

        <!-- 2. When and where -->
        <section class="ec-step" aria-labelledby="ec-step-when">
          <h2 id="ec-step-when" class="ec-step__title">
            <span class="ec-step__num" aria-hidden="true">2</span>
            {{ t('events.create.step.when') }}
          </h2>
          <div class="ec-chips">
            <button
              type="button"
              class="ec-chip"
              [class.ec-chip--on]="draftEventDate() === today"
              [attr.aria-pressed]="draftEventDate() === today"
              (click)="pickDate(today)"
            >
              {{ t('events.list.today') }}
            </button>
            <button
              type="button"
              class="ec-chip"
              [class.ec-chip--on]="draftEventDate() === tomorrow"
              [attr.aria-pressed]="draftEventDate() === tomorrow"
              (click)="pickDate(tomorrow)"
            >
              {{ t('events.list.tomorrow') }}
            </button>
          </div>
          <div class="ec-chips">
            <div class="ec-picker" (focusout)="markTouched('date')">
              <label class="ec-chip__label ec-label-row" for="event-date">
                <app-icon name="calendar" size="0.875rem" />
                {{ t('events.create.pickDate') }}
              </label>
              <app-date-input
                inputId="event-date"
                [required]="true"
                [min]="minEventDate"
                [value]="draftEventDate()"
                [invalid]="!!errorFor('date')"
                [ariaDescribedBy]="describedBy('date') ?? ''"
                (valueChange)="draftEventDate.set($event)"
              />
            </div>
            <div class="ec-picker ec-picker--time" (focusout)="markTouched('mass')">
              <label class="ec-chip__label" for="event-mass-time">{{ t('events.flashMass.mass') }}</label>
              <app-time-input
                inputId="event-mass-time"
                [required]="true"
                [ariaLabel]="t('events.create.mass')"
                [value]="draftMassTime()"
                [invalid]="!!errorFor('mass')"
                [ariaDescribedBy]="describedBy('mass', 'event-schedule-note') ?? ''"
                (valueChange)="draftMassTime.set($event)"
              />
            </div>
            <div class="ec-picker ec-picker--time" (focusout)="markTouched('start')">
              <label class="ec-chip__label" for="event-start-time">{{ t('events.flashMass.start') }}</label>
              <app-time-input
                inputId="event-start-time"
                [required]="true"
                [ariaLabel]="t('events.create.start')"
                [value]="draftStartTime()"
                [invalid]="!!errorFor('start')"
                [ariaDescribedBy]="describedBy('start', 'event-schedule-note') ?? ''"
                (valueChange)="draftStartTime.set($event)"
              />
            </div>
          </div>
          @for (field of scheduleFields; track field) {
            @if (errorFor(field); as message) {
              <p [id]="errorId(field)" class="ec-error">
                <app-icon name="alert" size="0.875rem" />
                <span>{{ message }}</span>
              </p>
            }
          }
          <p id="event-schedule-note" class="ec-note">
            <app-icon name="info" size="0.875rem" />
            <span>{{ scheduleNote() }}</span>
          </p>

          @if (canCreateSplit()) {
          <div class="ec-row-2">
            <div class="ec-field">
              <span id="event-island-label" class="ec-label ec-label-row">
                <app-icon name="package" size="1rem" />
                {{ t('events.create.split') }}
              </span>
              <app-select
                id="event-island"
                [options]="islandOptions()"
                [value]="draftIslandId()"
                [placeholder]="t('events.create.noSplit')"
                ariaLabelledBy="event-island-label"
                [ariaDescribedBy]="describedBy('island', 'event-split-hint') ?? ''"
                (valueChange)="onIslandChange($event)"
              />
            </div>
            @if (draftIslandId()) {
              <div class="ec-field" (focusout)="markTouched('tab')">
                <span id="event-tab-label" class="ec-label ec-label-row">
                  <app-icon name="hash" size="1rem" />
                  {{ t('splits.tab') }}
                </span>
                <app-select
                  id="event-tab"
                  [options]="tabOptions()"
                  [value]="draftTabId()"
                  [placeholder]="t('splits.pick_tab')"
                  [required]="true"
                  ariaLabelledBy="event-tab-label"
                  [ariaDescribedBy]="describedBy('tab', 'event-tab-free-hint') ?? ''"
                  (valueChange)="onTabChange($event)"
                />
                <p id="event-tab-free-hint" class="ec-hint">{{ t('events.create.freeTabsOnly') }}</p>
                @if (errorFor('tab'); as message) {
                  <p [id]="errorId('tab')" class="ec-error">
                    <app-icon name="alert" size="0.875rem" />
                    <span>{{ message }}</span>
                  </p>
                }
              </div>
            }
          </div>
          @if (noFreeTabs()) {
            <div class="ec-empty" role="status">
              <app-icon name="package" size="1rem" />
              <p class="ec-empty__text">{{ t('events.create.noFreeTabs') }}</p>
              <a class="btn btn--ghost btn--sm" routerLink="/tabs">{{ t('events.create.manageTabs') }}</a>
            </div>
          }
          <p id="event-split-hint" class="ec-hint">{{ t('events.createSplitHint') }}</p>
          }
        </section>

        <!-- 3. Who -->
        <section class="ec-step" aria-labelledby="ec-step-who">
          <div class="ec-step__head">
            <h2 id="ec-step-who" class="ec-step__title">
              <span class="ec-step__num" aria-hidden="true">3</span>
              {{ t('events.create.step.who') }}
            </h2>
            <app-ownership-scope-toggle [scope]="compScope()" (scopeChange)="setCompScope($event)" />
          </div>
          @if (comps().length > compSearchThreshold) {
            <div class="ec-field">
              <label class="sr-only" for="event-comp-search">{{ t('events.create.compSearch') }}</label>
              <input
                id="event-comp-search"
                class="input"
                type="search"
                autocomplete="off"
                [placeholder]="t('events.create.compSearch')"
                [value]="compQuery()"
                (input)="onCompQuery($event)"
              />
            </div>
          }
          <div
            id="event-comp"
            class="ec-cards ec-cards--comps"
            role="radiogroup"
            tabindex="-1"
            aria-labelledby="ec-step-who"
            aria-required="true"
            [attr.aria-invalid]="errorFor('comp') ? 'true' : null"
            [attr.aria-describedby]="describedBy('comp', showCompNone() ? 'event-comp-hint' : null)"
            [attr.aria-busy]="compsLoading() ? 'true' : null"
          >
            @for (comp of visibleComps(); track comp.id; let first = $first) {
              <button
                type="button"
                role="radio"
                class="ec-card"
                [class.ec-card--on]="draftCompId() === comp.id"
                [attr.aria-checked]="draftCompId() === comp.id"
                [attr.tabindex]="draftCompId() === comp.id || (first && !compInView()) ? 0 : -1"
                (click)="pickComp(comp.id)"
                (keydown)="onRadioKeydown($event)"
                (blur)="markTouched('comp')"
              >
                <span class="ec-card__name">{{ ownershipLabel(comp) }}</span>
                <span class="ec-card__meta">{{ compSize(comp) }}</span>
              </button>
            }
          </div>
          @if (showCompNone()) {
            <p id="event-comp-hint" class="ec-hint">{{ t('events.create.compNone') }}</p>
          }
          @if (errorFor('comp'); as message) {
            <p [id]="errorId('comp')" class="ec-error">
              <app-icon name="alert" size="0.875rem" />
              <span>{{ message }}</span>
            </p>
          }
          <div class="ec-card ec-card--cap">
              <label class="ec-card__name" for="event-player-cap">
                {{ t('events.create.playerCap') }}
                <span class="ec-card__meta">({{ t('common.optional') }})</span>
              </label>
              <span id="event-player-cap-hint" class="ec-card__meta">{{ t('events.create.playerCapShort') }}</span>
              <div class="ec-stepper">
                <button type="button" class="ec-stepper__btn" [attr.aria-label]="t('events.create.capDecrease')" (click)="stepCap(-1)">
                  <span aria-hidden="true">−</span>
                </button>
                <input
                  id="event-player-cap"
                  class="input"
                  type="number"
                  min="1"
                  step="1"
                  inputmode="numeric"
                  [placeholder]="t('events.create.playerCapNone')"
                  [value]="draftPlayerCap()"
                  [attr.aria-invalid]="errorFor('playerCap') ? 'true' : null"
                  [attr.aria-describedby]="describedBy('playerCap', 'event-player-cap-hint')"
                  (input)="onPlayerCapInput($event)"
                  (blur)="markTouched('playerCap')"
                />
                <button type="button" class="ec-stepper__btn" [attr.aria-label]="t('events.create.capIncrease')" (click)="stepCap(1)">
                  <span aria-hidden="true">+</span>
                </button>
              </div>
          </div>
          @if (errorFor('playerCap'); as message) {
            <p [id]="errorId('playerCap')" class="ec-error">
              <app-icon name="alert" size="0.875rem" />
              <span>{{ message }}</span>
            </p>
          }
        </section>

        <!-- 4. Anything else -->
        <section class="ec-step" aria-labelledby="ec-step-else">
          <h2 id="ec-step-else" class="ec-step__title">
            <span class="ec-step__num" aria-hidden="true">4</span>
            {{ t('events.create.step.else') }}
          </h2>
          <div class="ec-field">
            <label class="sr-only" for="event-title">{{ t('common.name') }}</label>
            <input
              id="event-title"
              class="input"
              type="text"
              required
              autocomplete="off"
              [placeholder]="t('events.create.namePlaceholder')"
              [value]="effectiveTitle()"
              [attr.aria-invalid]="errorFor('title') ? 'true' : null"
              [attr.aria-describedby]="describedBy('title')"
              (input)="onTitleInput($event)"
              (blur)="markTouched('title')"
            />
            @if (errorFor('title'); as message) {
              <p [id]="errorId('title')" class="ec-error">
                <app-icon name="alert" size="0.875rem" />
                <span>{{ message }}</span>
              </p>
            }
          </div>
          <div class="ec-field">
            <label class="sr-only" for="event-description">{{ t('common.description') }}</label>
            <textarea
              id="event-description"
              class="textarea"
              rows="3"
              [placeholder]="t('events.create.notesPlaceholder')"
              [value]="draftDescription()"
              (input)="onDescriptionInput($event)"
            ></textarea>
          </div>

          <div class="ec-cta" [class.ec-cta--on]="draftCallToArms()">
            <app-icon class="ec-cta__icon" name="bell" size="1.25rem" />
            <div class="ec-switch-row__text">
              <p id="event-cta-label" class="ec-switch-row__title">{{ t('events.call_to_arms') }}</p>
              <p id="event-cta-hint" class="ec-hint">{{ t('events.callToArmsHint') }}</p>
            </div>
            <button
              id="event-call-to-arms"
              type="button"
              role="switch"
              class="ec-switch"
              aria-labelledby="event-cta-label"
              aria-describedby="event-cta-hint"
              [attr.aria-checked]="draftCallToArms()"
              (click)="draftCallToArms.set(!draftCallToArms())"
            ></button>
          </div>

          <div class="ec-field">
            <span id="event-roles-label" class="ec-label">{{ t('events.create.pingLabel') }}</span>
            @if (roleError()) {
              <p class="ec-error" aria-live="polite">
                <app-icon name="alert" size="0.875rem" />
                <span>{{ roleError() }}</span>
              </p>
            } @else {
              <div class="ec-roles" role="group" aria-labelledby="event-roles-label">
                @for (role of selectedRoles(); track role.id) {
                  <span class="ec-role">
                    &#64;{{ role.name }}
                    <button
                      type="button"
                      class="ec-role__remove"
                      [attr.aria-label]="t('events.create.removeRole', { role: role.name })"
                      (click)="removeRole(role.id)"
                    >
                      <app-icon name="close" size="0.75rem" />
                    </button>
                  </span>
                }
                @if (availableRoles().length > 0) {
                  <app-select
                    id="event-role-add"
                    class="ec-role-add"
                    size="sm"
                    value=""
                    [options]="roleOptions()"
                    [placeholder]="'+ ' + t('events.create.addRole')"
                    [ariaLabel]="t('events.create.addRole')"
                    (valueChange)="addRole($event)"
                  />
                } @else if (selectedRoles().length === 0) {
                  <span class="ec-hint">{{ t('events.discordRoles.empty') }}</span>
                }
              </div>
              <p class="ec-hint">{{ t('events.discordRoles.hint') }}</p>
            }
          </div>

          <div class="ec-switch-row">
            <div class="ec-switch-row__text">
              <p id="event-regear-label" class="ec-switch-row__title">{{ t('events.create.regearAllowed') }}</p>
              <p id="event-regear-hint" class="ec-hint">{{ t('events.regearHint') }}</p>
            </div>
            <button
              id="event-regear"
              type="button"
              role="switch"
              class="ec-switch"
              aria-labelledby="event-regear-label"
              aria-describedby="event-regear-hint"
              [attr.aria-checked]="draftRegear()"
              (click)="draftRegear.set(!draftRegear())"
            ></button>
          </div>
          @if (canPingAlliance()) {
            <div class="ec-switch-row">
              <div class="ec-switch-row__text">
                <p id="event-alliance-label" class="ec-switch-row__title">{{ t('events.pingAlliance') }}</p>
                <p id="event-alliance-hint" class="ec-hint">{{ t('events.pingAllianceHint') }}</p>
              </div>
              <button
                id="event-ping-alliance"
                type="button"
                role="switch"
                class="ec-switch"
                aria-labelledby="event-alliance-label"
                aria-describedby="event-alliance-hint"
                [attr.aria-checked]="draftPingAlliance()"
                (click)="draftPingAlliance.set(!draftPingAlliance())"
              ></button>
            </div>
          }
          <div class="ec-switch-row">
            <div class="ec-switch-row__text">
              <p id="event-vod-label" class="ec-switch-row__title">{{ t('events.vodForumPost') }}</p>
              <p id="event-vod-hint" class="ec-hint">{{ t('events.vodForumPostHint') }}</p>
            </div>
            <button
              id="event-vod-forum-post"
              type="button"
              role="switch"
              class="ec-switch"
              aria-labelledby="event-vod-label"
              aria-describedby="event-vod-hint"
              [attr.aria-checked]="draftVodForumPost()"
              (click)="draftVodForumPost.set(!draftVodForumPost())"
            ></button>
          </div>
        </section>
      </form>

      <aside class="ec-side" aria-labelledby="ec-preview-label">
        <p id="ec-preview-label" class="ec-eyebrow">{{ t('events.create.previewLabel') }}</p>
        <div class="ec-preview">
          <div class="ec-preview__chips">
            @if (previewWhen()) {
              <span class="ec-preview__chip">
                <app-icon name="calendar" size="0.875rem" />
                {{ previewWhen() }}
              </span>
            }
            @if (draftCallToArms()) {
              <span class="ec-preview__chip">
                <app-icon name="bell" size="0.875rem" />
                {{ t('events.call_to_arms') }}
              </span>
            }
          </div>
          <p class="ec-preview__title" [class.ec-preview__title--empty]="!effectiveTitle().trim()">
            {{ effectiveTitle().trim() || t('events.create.previewUntitled') }}
          </p>
          <p class="ec-preview__meta">{{ previewMeta() }}</p>
          @if (previewSeats() > 0) {
            <p class="ec-preview__meta">{{ t('events.list.going', { going: 0, seats: previewSeats() }) }}</p>
          }
          <span class="ec-preview__signup" aria-hidden="true">{{ t('events.list.signUp') }}</span>
        </div>
        <button
          type="submit"
          form="create-event-form"
          class="btn btn--primary btn--lg ec-submit"
          [disabled]="saving()"
          [attr.aria-busy]="saving() ? 'true' : null"
        >
          <app-icon name="arrow-right" size="1.125rem" />
          {{ saving() ? t('events.create.posting') : t('events.create.post') }}
        </button>
        <p class="ec-hint">{{ t('events.create.postHint') }}</p>
      </aside>
    </div>
  `,
})
export class EventCreatePage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly today = dateInDays(0);
  protected readonly tomorrow = dateInDays(1);
  protected readonly minEventDate = defaultEventDate();
  protected readonly compSearchThreshold = COMP_SEARCH_THRESHOLD;
  protected readonly scheduleFields: readonly CreateField[] = ['date', 'mass', 'start'];

  protected readonly saving = signal(false);
  protected readonly compsLoading = signal(false);
  protected readonly comps = signal<CompSummary[]>([]);
  protected readonly compScope = signal<OwnershipScope>('mine');
  protected readonly compQuery = signal('');
  protected readonly islands = signal<SplitIsland[]>([]);
  /** Set once the location list answered, so "no free tab" is not shown while it loads. */
  protected readonly islandsLoaded = signal(false);
  protected readonly discordRoles = signal<DiscordRoleView[]>([]);
  protected readonly roleError = signal<string | null>(null);
  protected readonly allianceId = signal<string | null>(null);
  protected readonly allianceMembershipStatus = signal<string | null>(null);

  protected readonly draftCategory = signal<number | null>(null);
  protected readonly draftEventDate = signal(this.minEventDate);
  protected readonly draftMassTime = signal(DEFAULT_MASS_TIME);
  protected readonly draftStartTime = signal(DEFAULT_START_TIME);
  protected readonly draftIslandId = signal('');
  protected readonly draftTabId = signal('');
  protected readonly draftCompId = signal<number | null>(null);
  protected readonly draftPlayerCap = signal('');
  protected readonly draftTitle = signal('');
  /** Once the member types a name, it stops following the picked comp. */
  protected readonly titleEdited = signal(false);
  protected readonly draftDescription = signal('');
  protected readonly draftCallToArms = signal(false);
  protected readonly draftRegear = signal(false);
  protected readonly draftPingAlliance = signal(false);
  protected readonly draftVodForumPost = signal(false);
  protected readonly draftDiscordRoleIds = signal<string[]>([]);

  /** Set by the first submit attempt; from then on every field error is shown live. */
  protected readonly submitAttempted = signal(false);
  private readonly touched = signal<ReadonlySet<CreateField>>(new Set());

  protected readonly canPingAlliance = computed(
    () =>
      this.auth.profile()?.tenant_kind === 'guild' &&
      Boolean(this.allianceId()) &&
      this.allianceMembershipStatus() === 'active',
  );

  /** Categories of the comps in the current list, alphabetical. */
  protected readonly categories = computed<readonly CompCategoryChoice[]>(() => {
    this.translate.dict();
    const byId = new Map<number, CompCategoryChoice>();
    for (const comp of this.comps()) {
      if (!byId.has(comp.category_id)) {
        const name = comp.category_name?.trim() || this.t('events.create.typeOther');
        byId.set(comp.category_id, { id: comp.category_id, name, icon: categoryIcon(name) });
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  protected readonly visibleComps = computed(() => {
    const category = this.draftCategory();
    const query = this.compQuery().trim().toLocaleLowerCase();
    return this.comps().filter(
      (comp) =>
        (category === null || comp.category_id === category) &&
        (!query || comp.name.toLocaleLowerCase().includes(query)),
    );
  });

  protected readonly selectedComp = computed(
    () => this.comps().find((comp) => comp.id === this.draftCompId()) ?? null,
  );

  protected readonly showCompNone = computed(
    () => !this.compsLoading() && this.visibleComps().length === 0,
  );

  /** Name proposed from the picked comp (and category) until the member types their own. */
  protected readonly suggestedTitle = computed(() => {
    const comp = this.selectedComp();
    if (!comp) return '';
    const category = comp.category_name?.trim();
    return category && !comp.name.toLocaleLowerCase().includes(category.toLocaleLowerCase())
      ? `${comp.name} · ${category}`
      : comp.name;
  });

  protected readonly effectiveTitle = computed(() =>
    this.titleEdited() ? this.draftTitle() : this.suggestedTitle(),
  );

  /** The event's split is a split like any other: offering one needs `splits.create`. */
  protected readonly canCreateSplit = computed(() => this.auth.hasPermission('splits.create'));

  /** Locations with at least one free tab: an event's split needs a free one. */
  protected readonly freeIslands = computed(() =>
    this.islands().filter((island) => freeIslandTabs(island).length > 0),
  );

  /** Locations exist but every tab is occupied: the split picker has nothing to offer. */
  protected readonly noFreeTabs = computed(
    () => this.islandsLoaded() && this.islands().length > 0 && this.freeIslands().length === 0,
  );

  protected readonly draftIsland = computed(() =>
    this.freeIslands().find((island) => this.islandKey(island) === this.draftIslandId()),
  );
  /** Only the free tabs of the picked location, as the server reports them. */
  protected readonly draftTabs = computed(() => {
    const island = this.draftIsland();
    return island ? freeIslandTabs(island) : [];
  });

  protected readonly islandOptions = computed<readonly SelectOption[]>(() => [
    { value: '', label: this.t('events.create.noSplit') },
    ...this.freeIslands().map((island) => ({
      value: this.islandKey(island),
      label: this.islandLabel(island),
    })),
  ]);

  protected readonly tabOptions = computed<readonly SelectOption[]>(() =>
    this.draftTabs().map((tab) => ({ value: String(tab.id), label: tab.name })),
  );

  /** False when the picked comp is filtered out, so the first visible card takes the tab stop. */
  protected readonly compInView = computed(() =>
    this.visibleComps().some((comp) => comp.id === this.draftCompId()),
  );

  protected readonly selectedRoles = computed(() => {
    const byId = new Map(this.discordRoles().map((role) => [role.id, role]));
    return this.draftDiscordRoleIds().map(
      (id) => byId.get(id) ?? { id, name: id, position: 0, managed: false },
    );
  });

  protected readonly availableRoles = computed(() => {
    const picked = new Set(this.draftDiscordRoleIds());
    return this.discordRoles().filter((role) => !role.managed && !picked.has(role.id));
  });

  protected readonly roleOptions = computed<readonly SelectOption[]>(() =>
    this.availableRoles().map((role) => ({ value: role.id, label: `@${role.name}` })),
  );

  /** Validation message per invalid field; empty when the draft can be posted. */
  protected readonly fieldErrors = computed<Partial<Record<CreateField, string>>>(() => {
    const errors: Partial<Record<CreateField, string>> = {};
    const required = this.t('validation.required');
    if (!this.effectiveTitle().trim()) {
      errors.title = required;
    }
    const date = this.draftEventDate();
    if (!date) {
      errors.date = required;
    } else if (date < this.minEventDate) {
      errors.date = this.t('events.create.dateInPast');
    }
    const massAt = combineLocalDateTime(date, this.draftMassTime());
    const startAt = combineLocalDateTime(date, this.draftStartTime());
    if (!this.draftMassTime()) {
      errors.mass = required;
    } else if (massAt && startAt && massAt > startAt) {
      errors.mass = this.t('events.create.massAfterStart');
    }
    if (!this.draftStartTime()) {
      errors.start = required;
    }
    if (!this.selectedComp()) {
      errors.comp = this.t('events.create.comp_required');
    }
    const cap = this.draftPlayerCap().trim();
    if (cap) {
      const value = Number(cap);
      if (!Number.isSafeInteger(value) || value <= 0) {
        errors.playerCap = this.t('events.create.playerCapInvalid');
      }
    }
    if (this.draftIslandId() && !this.draftTabId()) {
      errors.tab = required;
    }
    return errors;
  });

  protected readonly errorList = computed<readonly CreateFieldError[]>(() => {
    const errors = this.fieldErrors();
    return CREATE_FIELD_ORDER.flatMap((field) => {
      const message = errors[field];
      return message ? [{ field, label: CREATE_FIELDS[field].label, message }] : [];
    });
  });

  /** Local timezone and the UTC equivalent of the chosen mass and start times. */
  protected readonly scheduleNote = computed(() => {
    const date = this.draftEventDate();
    const massAt = combineLocalDateTime(date, this.draftMassTime());
    const startAt = combineLocalDateTime(date, this.draftStartTime());
    const note = this.t('events.create.timezoneNote', {
      zone: localTimezone(),
      offset: utcOffsetLabel(startAt ?? new Date()),
    });
    if (!massAt || !startAt) return note;
    return `${note} ${this.t('events.create.utcPreview', {
      mass: formatUtcTime(massAt),
      start: formatUtcTime(startAt),
    })}`;
  });

  /** "SAT 12 · 20:00" for the preview card. */
  protected readonly previewWhen = computed(() => {
    const startAt = combineLocalDateTime(this.draftEventDate(), this.draftStartTime());
    if (!startAt) return '';
    const locale = this.translate.locale();
    const day = startAt.toLocaleDateString(locale, { weekday: 'short', day: 'numeric' });
    const time = startAt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return `${day} · ${time}`;
  });

  protected readonly previewMeta = computed(() => {
    const name = this.auth.profile()?.username ?? '';
    const comp = this.selectedComp()?.name;
    if (comp && name) return this.t('events.list.byline', { comp, name });
    return name ? this.t('events.list.bylineCreator', { name }) : (comp ?? '');
  });

  /** Seats members will see: the comp's size. */
  protected readonly previewSeats = computed(() => this.selectedComp()?.total_quantity ?? 0);

  constructor() {
    void this.loadOptions();
  }

  protected islandKey(island: SplitIsland): string {
    // Island ids are only unique inside one guild's catalog; an alliance lists every member's.
    return island.source_guild_tenant_id
      ? `${island.source_guild_tenant_id}|${island.id}`
      : String(island.id);
  }

  protected islandLabel(island: SplitIsland): string {
    const label = locationLabel(this.t, island);
    return island.source_guild_name ? `${label} (${island.source_guild_name})` : label;
  }

  protected ownershipLabel(comp: CompSummary): string {
    return ownershipOptionLabel(comp.name, comp.created_by_username, this.compScope());
  }

  protected compSize(comp: CompSummary): string {
    const parties = Math.max(1, Math.ceil(comp.total_quantity / PARTY_SIZE));
    return parties === 1
      ? this.t('events.create.compSize.one', { players: comp.total_quantity })
      : this.t('events.create.compSize.many', { players: comp.total_quantity, parties });
  }

  protected setCategory(id: number | null): void {
    this.draftCategory.set(id);
    const comp = this.selectedComp();
    if (comp && id !== null && comp.category_id !== id) {
      this.draftCompId.set(null);
    }
  }

  protected setCompScope(scope: OwnershipScope): void {
    if (this.compScope() === scope) return;
    this.compScope.set(scope);
    void this.loadComps();
  }

  protected onCompQuery(event: Event): void {
    this.compQuery.set((event.target as HTMLInputElement).value);
  }

  protected pickComp(id: number): void {
    this.draftCompId.set(id);
  }

  protected pickDate(date: string): void {
    this.draftEventDate.set(date);
    this.markTouched('date');
  }

  protected onIslandChange(islandKey: string): void {
    this.draftIslandId.set(islandKey);
    this.draftTabId.set('');
  }

  protected onTabChange(tabId: string): void {
    this.draftTabId.set(tabId);
    this.markTouched('tab');
  }

  /**
   * Arrow keys, Home and End move the choice through a card radio group and focus the new card,
   * as the radio group pattern prescribes; the whole group is one Tab stop.
   */
  protected onRadioKeydown(event: KeyboardEvent): void {
    const current = event.currentTarget as HTMLElement;
    const group = current.closest('[role="radiogroup"]');
    if (!group) return;
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    const index = radios.indexOf(current);
    let next = -1;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % radios.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + radios.length) % radios.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = radios.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    radios[next]?.focus();
    radios[next]?.click();
  }

  protected onPlayerCapInput(event: Event): void {
    this.draftPlayerCap.set((event.target as HTMLInputElement).value);
  }

  /** Steps the cap by one; from empty it starts at the comp's size. Below 1 means no cap. */
  protected stepCap(delta: number): void {
    const raw = this.draftPlayerCap().trim();
    const current = Number(raw);
    if (!raw || !Number.isSafeInteger(current) || current <= 0) {
      if (delta > 0) {
        this.draftPlayerCap.set(String(Math.max(1, this.selectedComp()?.total_quantity ?? 1)));
      }
      return;
    }
    const next = current + delta;
    this.draftPlayerCap.set(next >= 1 ? String(next) : '');
  }

  protected onTitleInput(event: Event): void {
    this.titleEdited.set(true);
    this.draftTitle.set((event.target as HTMLInputElement).value);
  }

  protected onDescriptionInput(event: Event): void {
    this.draftDescription.set((event.target as HTMLTextAreaElement).value);
  }

  /** Adds a picked role; the picker stays on its "+ Add role" placeholder. */
  protected addRole(id: string): void {
    if (id && !this.draftDiscordRoleIds().includes(id)) {
      this.draftDiscordRoleIds.update((ids) => [...ids, id]);
    }
  }

  protected removeRole(id: string): void {
    this.draftDiscordRoleIds.update((ids) => ids.filter((roleId) => roleId !== id));
    afterNextRender(() => focusInside(document.getElementById('event-role-add')), {
      injector: this.injector,
    });
  }

  protected markTouched(field: CreateField): void {
    if (!this.touched().has(field)) {
      this.touched.update((fields) => new Set(fields).add(field));
    }
  }

  /** The inline message for a field, once it was left or a submit was attempted. */
  protected errorFor(field: CreateField): string | null {
    const message = this.fieldErrors()[field];
    if (!message) return null;
    const touched = this.touched();
    const seen =
      this.submitAttempted() || touched.has(field) || (field === 'mass' && touched.has('start'));
    return seen ? message : null;
  }

  protected errorId(field: CreateField): string {
    return `${CREATE_FIELDS[field].id}-error`;
  }

  /** `aria-describedby` for a control: its hint or note, then its error when one is shown. */
  protected describedBy(field: CreateField, ...ids: (string | null)[]): string | null {
    const described = ids.filter((id): id is string => Boolean(id));
    if (this.errorFor(field)) described.push(this.errorId(field));
    return described.length > 0 ? described.join(' ') : null;
  }

  /**
   * Focuses a field from the summary. A radio group hands focus to its checked or first card; a
   * custom picker (its host carries the id) to its own control.
   */
  protected focusField(field: CreateField): void {
    const element = document.getElementById(CREATE_FIELDS[field].id);
    if (!element) return;
    if (element.getAttribute('role') === 'radiogroup') {
      const radio =
        element.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
        element.querySelector<HTMLElement>('[role="radio"]');
      (radio ?? element).focus();
      return;
    }
    focusInside(element);
  }

  protected async onSubmit(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    this.submitAttempted.set(true);
    if (this.errorList().length > 0) {
      this.focusErrorSummary();
      return;
    }
    const comp = this.selectedComp();
    const massAt = combineLocalDateTime(this.draftEventDate(), this.draftMassTime());
    const startAt = combineLocalDateTime(this.draftEventDate(), this.draftStartTime());
    if (!comp || !massAt || !startAt) return;

    const cap = this.draftPlayerCap().trim();
    const createSplit = this.canCreateSplit() && Boolean(this.draftIslandId());
    const request: CreateEventRequest = {
      title: this.effectiveTitle().trim(),
      comp_id: comp.id,
      player_cap: cap ? Number(cap) : undefined,
      event_date_utc: startAt.toISOString(),
      mass_time_utc: massAt.toISOString(),
      start_time_utc: startAt.toISOString(),
      call_to_arms: this.draftCallToArms(),
      regear: this.draftRegear(),
      ping_alliance: this.canPingAlliance() && this.draftPingAlliance(),
      vod_forum_post_enabled: this.draftVodForumPost(),
      discord_role_ids: this.draftDiscordRoleIds(),
      create_split: createSplit,
      island_tab_id: createSplit ? Number(this.draftTabId()) : undefined,
    };
    const originGuildId = createSplit ? this.draftIsland()?.source_guild_tenant_id : undefined;
    if (originGuildId) request.origin_guild_id = originGuildId;
    const description = this.draftDescription().trim();
    if (description) request.description = description;

    this.saving.set(true);
    try {
      const created = await firstValueFrom(this.api.post<EventView>('api/events', request));
      this.toasts.success(this.t('events.create.posted'));
      void this.router.navigate(['/events', created.id]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  private focusErrorSummary(): void {
    const focus = (): void => document.getElementById('event-error-summary')?.focus();
    if (document.getElementById('event-error-summary')) {
      focus();
    } else {
      afterNextRender(focus, { injector: this.injector });
    }
  }

  private compsRequest() {
    return firstValueFrom(
      this.api.get<PaginatedData<CompSummary>>('api/comps', {
        page: 1,
        limit: 100,
        sort: 'name',
        order: 'asc',
        ...ownershipListParams(this.compScope()),
      }),
    );
  }

  /** Applies a freshly loaded comp list, dropping a category or comp it no longer has. */
  private applyComps(comps: CompSummary[]): void {
    this.comps.set(comps);
    const category = this.draftCategory();
    if (category !== null && !comps.some((comp) => comp.category_id === category)) {
      this.draftCategory.set(null);
    }
    if (this.draftCompId() !== null && !comps.some((comp) => comp.id === this.draftCompId())) {
      this.draftCompId.set(null);
    }
  }

  private async loadComps(): Promise<void> {
    this.compsLoading.set(true);
    try {
      this.applyComps((await this.compsRequest()).items);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.compsLoading.set(false);
    }
  }

  private async loadOptions(): Promise<void> {
    this.compsLoading.set(true);
    try {
      const [comps, islands, alliance] = await Promise.all([
        this.compsRequest(),
        firstValueFrom(this.api.get<SplitIsland[]>('api/splits/islands')),
        firstValueFrom(this.api.get<AllianceContext>('api/alliances/me')).catch(() => null),
      ]);
      this.applyComps(comps.items);
      this.islands.set(islands);
      this.islandsLoaded.set(true);
      this.allianceId.set(alliance?.alliance_id ?? null);
      this.allianceMembershipStatus.set(alliance?.membership_status ?? null);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.compsLoading.set(false);
    }

    try {
      this.discordRoles.set(
        await firstValueFrom(this.api.get<DiscordRoleView[]>('api/events/discord-roles')),
      );
      this.roleError.set(null);
    } catch (error) {
      this.roleError.set(error instanceof Error ? error.message : this.t('common.error'));
    }
  }
}

/**
 * Tabs of a location the server reports as free: not holding loot and not reserved by another
 * event's split. The server refuses an occupied tab anyway; the form just never offers one.
 */
export function freeIslandTabs(island: SplitIsland): SplitIslandTab[] {
  return island.tabs.filter((tab) => !tab.occupied);
}

/**
 * Focuses an element, or the first focusable control inside it when it is a component host
 * (a custom picker carries the field id on its host, not on its button).
 */
function focusInside(element: HTMLElement | null): void {
  if (!element) return;
  if (element.tabIndex >= 0 || element.matches('button, input, textarea, a[href]')) {
    element.focus();
    return;
  }
  const inner = element.querySelector<HTMLElement>(
    'button:not([disabled]), input:not([type="hidden"]):not([tabindex="-1"]), textarea, [tabindex="0"]',
  );
  (inner ?? element).focus();
}

/** Icon for a comp category, guessed from its name; categories are defined by each guild. */
export function categoryIcon(name: string): IconName {
  const value = name.toLocaleLowerCase();
  if (/zvz|zerg|mass|large|big/.test(value)) return 'swords';
  if (/castle|outpost|territor|siege|defen/.test(value)) return 'shield';
  if (/hell|hg|corrupt|arena|crystal|abyss/.test(value)) return 'zap';
  if (/small|gank|roam|mist|solo|duo|trio/.test(value)) return 'users';
  if (/gather|farm|dungeon|avalon|road|fame|pve/.test(value)) return 'trophy';
  return 'circle-dot';
}
