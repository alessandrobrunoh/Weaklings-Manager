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
  EventDiscordRoleView,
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
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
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
  flashDefaultStart,
  formatUtcTime,
  localTimezone,
  normalizeMinSets,
  utcOffsetLabel,
} from './event-create-schedule';

/** What is being posted, asked first: it decides every step after it. */
export type CreateKind = 'organized' | 'cta' | 'flash';
/** Who the event is for: it picks the channel, the voice category and the pings. */
export type CreateAudience = 'guild' | 'community';

/** Fields that can carry an inline validation message. */
export type CreateField =
  | 'title'
  | 'date'
  | 'mass'
  | 'start'
  | 'comp'
  | 'playerCap'
  | 'island'
  | 'tab'
  | 'minSets';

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
  minSets: { id: 'event-min-sets', label: 'events.create.minSets' },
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
  'minSets',
];

interface CreateFieldError {
  readonly field: CreateField;
  readonly label: TranslationKey;
  readonly message: string;
}

interface KindChoice {
  readonly id: CreateKind;
  readonly icon: IconName;
  readonly label: TranslationKey;
  readonly hint: TranslationKey;
}

const KINDS: readonly KindChoice[] = [
  { id: 'organized', icon: 'swords', label: 'events.create.kind.organized', hint: 'events.create.kind.organizedHint' },
  { id: 'cta', icon: 'bell', label: 'events.create.kind.cta', hint: 'events.create.kind.ctaHint' },
  { id: 'flash', icon: 'zap', label: 'events.create.kind.flash', hint: 'events.create.kind.flashHint' },
];

/** The steps of the form, in order; the comp step is skipped for a flash. */
type CreateStep = 'kind' | 'audience' | 'when' | 'comp' | 'details';

/** A comp category offered as a filter, derived from the comps in the current list. */
interface CompCategoryChoice {
  readonly id: number;
  readonly name: string;
}

/** Comps per board party: a comp over 20 seats spans several parties. */
const PARTY_SIZE = 20;
/** Above this many comps, the comp step offers a search box. */
const COMP_SEARCH_THRESHOLD = 6;
/** Minimum sets an organized event or a Call to Arms starts with. */
const DEFAULT_MIN_SETS = '1';

/**
 * Post an event (`/events/new`). The kind comes first (event, Call to Arms or flash), then who it
 * is for and who gets pinged, then when, the comp (not for a flash) and the details, beside a
 * live preview of the card members will see, with the one Post action under it.
 */
@Component({
  selector: 'app-event-create',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The form's options (comps, roles, the default role pick) load asynchronously, so the server
  // render and the first client render differ: render it fresh on the client instead.
  host: { ngSkipHydration: 'true' },
  imports: [
    DateInput,
    Icon,
    OwnershipScopeToggle,
    PageHeader,
    RouterLink,
    SearchableSelect,
    Select,
    TimeInput,
  ],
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

    /* Radio cards (kind, audience, comps): buttons with role="radio" in a radiogroup. */
    .ec-cards {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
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
    .ec-card:hover:not(:disabled) {
      background: var(--color-surface-2, var(--color-surface-hover));
    }
    .ec-card:disabled {
      cursor: not-allowed;
      opacity: 0.4;
    }
    .ec-cards--choices {
      grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
    }
    .ec-card--choice {
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-rows: auto 1fr;
      align-items: start;
      align-content: start;
      column-gap: 0.875rem;
      row-gap: 0.25rem;
      padding: 1.125rem 1.25rem;
    }
    .ec-card--choice .ec-card__icon {
      grid-row: span 2;
      margin-block-start: 0.125rem;
    }
    .ec-card--on {
      background: color-mix(in oklab, var(--color-primary) 12%, var(--color-surface));
      box-shadow: inset 0 0 0 2px var(--color-primary);
      color: var(--color-text);
    }
    .ec-card--on:hover:not(:disabled) {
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

    /* Chips: day shortcuts, comp categories and the date/time inputs. */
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
    .ec-chip--sm {
      min-block-size: 2.25rem;
      padding: 0 0.875rem;
      font-size: 0.875rem;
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
    .textarea[aria-invalid='true'] {
      border-color: var(--color-error);
    }
    .ec-sets {
      inline-size: 8rem;
      font-weight: 700;
      text-align: center;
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

    /* Switch rows of the details step. */
    .ec-switch-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    .ec-switch-row--boxed {
      padding: 1rem 1.25rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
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

    /* Who gets pinged: the roles a Community event always pings, as chips. */
    .ec-pings {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.375rem 0.5rem;
      margin: 0;
    }
    .ec-pings__label {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--color-text-secondary);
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
    .ec-preview__chip--muted {
      background: var(--color-surface-2, var(--color-surface-hover));
      color: var(--color-text);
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

        <!-- What: event, Call to Arms or flash. Everything after follows it. -->
        <section class="ec-step" aria-labelledby="ec-step-kind">
          <h2 id="ec-step-kind" class="ec-step__title">
            <span class="ec-step__num" aria-hidden="true">{{ stepNumber('kind') }}</span>
            {{ t('events.create.step.type') }}
          </h2>
          <div id="event-kind" class="ec-cards ec-cards--choices" role="radiogroup" aria-labelledby="ec-step-kind">
            @for (kind of kinds; track kind.id) {
              <button
                type="button"
                role="radio"
                class="ec-card ec-card--choice"
                [class.ec-card--on]="draftKind() === kind.id"
                [attr.aria-checked]="draftKind() === kind.id"
                [attr.tabindex]="draftKind() === kind.id ? 0 : -1"
                [attr.data-kind]="kind.id"
                (click)="setKind(kind.id)"
                (keydown)="onRadioKeydown($event)"
              >
                <app-icon class="ec-card__icon" [name]="kind.icon" size="1.375rem" />
                <span class="ec-card__name">{{ t(kind.label) }}</span>
                <span class="ec-card__meta">{{ t(kind.hint) }}</span>
              </button>
            }
          </div>
        </section>

        <!-- Who it is for, and who gets pinged. -->
        <section class="ec-step" aria-labelledby="ec-step-audience">
          <h2 id="ec-step-audience" class="ec-step__title">
            <span class="ec-step__num" aria-hidden="true">{{ stepNumber('audience') }}</span>
            {{ t('events.create.step.audience') }}
          </h2>
          <div
            id="event-audience"
            class="ec-cards ec-cards--choices"
            role="radiogroup"
            aria-labelledby="ec-step-audience"
            aria-describedby="event-audience-note"
          >
            <button
              type="button"
              role="radio"
              class="ec-card ec-card--choice"
              data-audience="guild"
              [class.ec-card--on]="draftAudience() === 'guild'"
              [attr.aria-checked]="draftAudience() === 'guild'"
              [attr.tabindex]="draftAudience() === 'guild' ? 0 : -1"
              (click)="setAudience('guild')"
              (keydown)="onRadioKeydown($event)"
            >
              <app-icon class="ec-card__icon" name="shield" size="1.375rem" />
              <span class="ec-card__name">{{ t('events.audience.guild') }}</span>
              <span class="ec-card__meta">{{ t('events.audience.guildHint') }}</span>
            </button>
            <button
              type="button"
              role="radio"
              class="ec-card ec-card--choice"
              data-audience="community"
              [class.ec-card--on]="draftAudience() === 'community'"
              [attr.aria-checked]="draftAudience() === 'community'"
              [attr.tabindex]="draftAudience() === 'community' ? 0 : -1"
              [disabled]="!communityAllowed()"
              (click)="setAudience('community')"
              (keydown)="onRadioKeydown($event)"
            >
              <app-icon class="ec-card__icon" name="users" size="1.375rem" />
              <span class="ec-card__name">{{ t('events.audience.community') }}</span>
              <span class="ec-card__meta">{{ t('events.audience.communityHint') }}</span>
            </button>
          </div>
          <p id="event-audience-note" class="ec-note" aria-live="polite">
            @if (audienceNote(); as note) {
              <app-icon name="info" size="0.875rem" />
              <span>{{ t(note) }}</span>
            }
          </p>

          @if (roleError()) {
            <p class="ec-error" aria-live="polite">
              <app-icon name="alert" size="0.875rem" />
              <span>{{ roleError() }}</span>
            </p>
          } @else {
            @if (fixedPings().length > 0) {
              <p class="ec-pings">
                <span class="ec-pings__label">{{ t('events.create.audience.pings') }}</span>
                @for (role of fixedPings(); track role.id) {
                  <span class="chip chip--neutral chip--sm">&#64;{{ role.name }}</span>
                }
              </p>
            }
            <div class="ec-field">
              <span id="event-roles-label" class="ec-label">
                {{ isCommunity() ? t('events.create.pingExtra') : t('events.create.pingLabel') }}
              </span>
              <app-searchable-select
                id="event-roles"
                [multiple]="true"
                [options]="roleOptions()"
                [values]="pickedRoleIds()"
                [emptyLabel]="'+ ' + t('events.create.addRole')"
                [searchPlaceholder]="t('events.discordRoles.search')"
                [noMatchesLabel]="t('events.discordRoles.noMatches')"
                [emptyOptionsLabel]="t('events.discordRoles.empty')"
                [clearLabel]="t('common.delete')"
                [ariaLabel]="isCommunity() ? t('events.create.pingExtra') : t('events.create.pingLabel')"
                (valuesChange)="draftDiscordRoleIds.set($event)"
              />
              <p class="ec-hint">{{ t('events.discordRoles.hint') }}</p>
            </div>
          }

          @if (canPingAlliance() && !isFlash() && !isCommunity()) {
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
        </section>

        <!-- When (and where the loot goes). A flash has one time: its start. -->
        <section class="ec-step" aria-labelledby="ec-step-when">
          <h2 id="ec-step-when" class="ec-step__title">
            <span class="ec-step__num" aria-hidden="true">{{ stepNumber('when') }}</span>
            {{ isFlash() ? t('events.create.step.whenFlash') : t('events.create.step.when') }}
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
                [min]="isFlash() ? today : minEventDate"
                [value]="draftEventDate()"
                [invalid]="!!errorFor('date')"
                [ariaDescribedBy]="describedBy('date') ?? ''"
                (valueChange)="draftEventDate.set($event)"
              />
            </div>
            @if (!isFlash()) {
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
            }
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

          @if (canCreateSplit() && !isFlash()) {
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

        <!-- The comp: organized events and Calls to Arms. -->
        @if (!isFlash()) {
          <section class="ec-step" aria-labelledby="ec-step-who">
            <div class="ec-step__head">
              <h2 id="ec-step-who" class="ec-step__title">
                <span class="ec-step__num" aria-hidden="true">{{ stepNumber('comp') }}</span>
                {{ t('events.create.step.who') }}
              </h2>
              <app-ownership-scope-toggle [scope]="compScope()" (scopeChange)="setCompScope($event)" />
            </div>
            @if (categories().length > 1) {
              <div
                class="ec-chips"
                role="radiogroup"
                [attr.aria-label]="t('events.create.compCategory')"
                aria-describedby="ec-type-hint"
              >
                <button
                  type="button"
                  role="radio"
                  class="ec-chip ec-chip--sm ec-category"
                  [class.ec-chip--on]="draftCategory() === null"
                  [attr.aria-checked]="draftCategory() === null"
                  [attr.tabindex]="draftCategory() === null ? 0 : -1"
                  (click)="setCategory(null)"
                  (keydown)="onRadioKeydown($event)"
                >
                  {{ t('events.create.typeAny') }}
                </button>
                @for (category of categories(); track category.id) {
                  <button
                    type="button"
                    role="radio"
                    class="ec-chip ec-chip--sm ec-category"
                    [class.ec-chip--on]="draftCategory() === category.id"
                    [attr.aria-checked]="draftCategory() === category.id"
                    [attr.tabindex]="draftCategory() === category.id ? 0 : -1"
                    (click)="setCategory(category.id)"
                    (keydown)="onRadioKeydown($event)"
                  >
                    {{ category.name }}
                  </button>
                }
              </div>
              <p id="ec-type-hint" class="sr-only">{{ t('events.create.typeHint') }}</p>
            }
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
        }

        <!-- Details -->
        <section class="ec-step" aria-labelledby="ec-step-else">
          <h2 id="ec-step-else" class="ec-step__title">
            <span class="ec-step__num" aria-hidden="true">{{ stepNumber('details') }}</span>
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
              [value]="draftTitle()"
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

          @if (!isFlash()) {
            <div class="ec-field">
              <label class="ec-label" for="event-min-sets">{{ t('events.create.minSets') }}</label>
              <input
                id="event-min-sets"
                class="input ec-sets"
                type="text"
                inputmode="text"
                autocomplete="off"
                maxlength="16"
                placeholder="1+2"
                [value]="draftMinSets()"
                [attr.aria-invalid]="errorFor('minSets') ? 'true' : null"
                [attr.aria-describedby]="describedBy('minSets', 'event-min-sets-hint')"
                (input)="onMinSetsInput($event)"
                (blur)="markTouched('minSets')"
              />
              <p id="event-min-sets-hint" class="ec-hint">{{ t('events.create.minSetsHint') }}</p>
              @if (errorFor('minSets'); as message) {
                <p [id]="errorId('minSets')" class="ec-error">
                  <app-icon name="alert" size="0.875rem" />
                  <span>{{ message }}</span>
                </p>
              }
            </div>

            <div class="ec-switch-row ec-switch-row--boxed">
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
          } @else {
            <p class="ec-note">
              <app-icon name="zap" size="0.875rem" />
              <span>{{ t('events.create.flashNote') }}</span>
            </p>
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
            @if (draftKind() !== 'organized') {
              <span class="ec-preview__chip">
                <app-icon [name]="isFlash() ? 'zap' : 'bell'" size="0.875rem" />
                {{ isFlash() ? t('events.create.kind.flash') : t('events.create.kind.cta') }}
              </span>
            }
            <span class="ec-preview__chip ec-preview__chip--muted">
              {{ isCommunity() ? t('events.audience.community') : t('events.audience.guild') }}
            </span>
          </div>
          <p class="ec-preview__title" [class.ec-preview__title--empty]="!draftTitle().trim()">
            {{ draftTitle().trim() || t('events.create.previewUntitled') }}
          </p>
          @if (previewMeta()) {
            <p class="ec-preview__meta">{{ previewMeta() }}</p>
          }
          @if (previewSeats() > 0) {
            <p class="ec-preview__meta">{{ t('events.list.going', { going: 0, seats: previewSeats() }) }}</p>
          }
          @if (previewMinSets(); as sets) {
            <p class="ec-preview__meta">{{ t('events.create.minSetsPreview', { sets }) }}</p>
          }
          @if (!isFlash() && draftRegear()) {
            <p class="ec-preview__meta">{{ t('events.create.regearAllowed') }}</p>
          }
          @if (previewPings()) {
            <p class="ec-preview__meta">{{ previewPings() }}</p>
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
          {{ saving() ? t('events.create.posting') : isFlash() ? t('events.create.postFlash') : t('events.create.post') }}
        </button>
        <p class="ec-hint">{{ isFlash() ? t('events.create.flashPostHint') : t('events.create.postHint') }}</p>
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

  protected readonly kinds = KINDS;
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
  protected readonly discordRoles = signal<EventDiscordRoleView[]>([]);
  /** Set once the role list answered, so Community is not refused while it loads. */
  protected readonly rolesLoaded = signal(false);
  protected readonly roleError = signal<string | null>(null);
  protected readonly allianceId = signal<string | null>(null);
  protected readonly allianceMembershipStatus = signal<string | null>(null);

  protected readonly draftKind = signal<CreateKind>('organized');
  protected readonly draftAudience = signal<CreateAudience>('guild');
  protected readonly draftCategory = signal<number | null>(null);
  protected readonly draftEventDate = signal(this.minEventDate);
  protected readonly draftMassTime = signal(DEFAULT_MASS_TIME);
  protected readonly draftStartTime = signal(DEFAULT_START_TIME);
  protected readonly draftIslandId = signal('');
  protected readonly draftTabId = signal('');
  protected readonly draftCompId = signal<number | null>(null);
  protected readonly draftPlayerCap = signal('');
  /** The event's name: typed by the member, never taken from the comp. */
  protected readonly draftTitle = signal('');
  protected readonly draftDescription = signal('');
  protected readonly draftMinSets = signal(DEFAULT_MIN_SETS);
  protected readonly draftRegear = signal(false);
  protected readonly draftPingAlliance = signal(false);
  protected readonly draftVodForumPost = signal(false);
  /** Roles picked in the role picker. A Community event pings its fixed roles on top of them. */
  protected readonly draftDiscordRoleIds = signal<string[]>([]);

  /** Set by the first submit attempt; from then on every field error is shown live. */
  protected readonly submitAttempted = signal(false);
  private readonly touched = signal<ReadonlySet<CreateField>>(new Set());

  protected readonly isFlash = computed(() => this.draftKind() === 'flash');
  protected readonly isCommunity = computed(() => this.draftAudience() === 'community');

  protected readonly canPingAlliance = computed(
    () =>
      this.auth.profile()?.tenant_kind === 'guild' &&
      Boolean(this.allianceId()) &&
      this.allianceMembershipStatus() === 'active',
  );

  /** The steps shown, in order: a flash has no comp step. */
  private readonly steps = computed<readonly CreateStep[]>(() =>
    this.isFlash()
      ? ['kind', 'audience', 'when', 'details']
      : ['kind', 'audience', 'when', 'comp', 'details'],
  );

  private readonly communityRole = computed(
    () => this.discordRoles().find((role) => role.community) ?? null,
  );

  /**
   * Community is offered once a Community role is known (or the role list could not be read:
   * the server has the last word), and never for a Call to Arms, which is guild only.
   */
  protected readonly communityAllowed = computed(
    () =>
      this.draftKind() !== 'cta' &&
      (!this.rolesLoaded() || Boolean(this.roleError()) || this.communityRole() !== null),
  );

  /** Why Community cannot be picked, or what a Community event pings. */
  protected readonly audienceNote = computed<TranslationKey | null>(() => {
    if (this.draftKind() === 'cta') return 'events.create.audience.ctaGuildOnly';
    if (!this.communityAllowed()) return 'events.create.audience.noCommunity';
    return this.isCommunity() ? 'events.create.audience.communityPings' : null;
  });

  /** Roles a Community event always pings, in the server's order: Guild, Alliance, Community. */
  protected readonly fixedPings = computed<readonly EventDiscordRoleView[]>(() => {
    if (!this.isCommunity()) return [];
    const roles = this.discordRoles();
    return [
      roles.find((role) => role.guild),
      roles.find((role) => role.alliance),
      roles.find((role) => role.community),
    ].filter((role): role is EventDiscordRoleView => Boolean(role));
  });

  /**
   * Roles the picker offers: never the Community role (picking the audience does that), nor a
   * role a Community event already pings.
   */
  protected readonly roleOptions = computed<SearchableSelectOption[]>(() => {
    const fixed = new Set(this.fixedPings().map((role) => role.id));
    return this.discordRoles()
      .filter((role) => !role.managed && !role.community && !fixed.has(role.id))
      .map((role) => ({ id: role.id, label: `@${role.name}` }));
  });

  /** The picked roles the picker still offers (a role switched to fixed drops out). */
  protected readonly pickedRoleIds = computed(() => {
    const offered = new Set(this.roleOptions().map((option) => option.id));
    return this.draftDiscordRoleIds().filter((id) => offered.has(id));
  });

  /** Categories of the comps in the current list, alphabetical. */
  protected readonly categories = computed<readonly CompCategoryChoice[]>(() => {
    this.translate.dict();
    const byId = new Map<number, CompCategoryChoice>();
    for (const comp of this.comps()) {
      if (!byId.has(comp.category_id)) {
        const name = comp.category_name?.trim() || this.t('events.create.typeOther');
        byId.set(comp.category_id, { id: comp.category_id, name });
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

  /** Validation message per invalid field; empty when the draft can be posted. */
  protected readonly fieldErrors = computed<Partial<Record<CreateField, string>>>(() => {
    const errors: Partial<Record<CreateField, string>> = {};
    const required = this.t('validation.required');
    const flash = this.isFlash();
    if (!this.draftTitle().trim()) {
      errors.title = required;
    }
    const date = this.draftEventDate();
    if (!date) {
      errors.date = required;
    } else if (date < (flash ? this.today : this.minEventDate)) {
      errors.date = this.t('events.create.dateInPast');
    }
    const startAt = combineLocalDateTime(date, this.draftStartTime());
    if (!this.draftStartTime()) {
      errors.start = required;
    } else if (flash && startAt && startAt.getTime() <= Date.now()) {
      errors.start = this.t('events.create.startInPast');
    }
    if (!flash) {
      const massAt = combineLocalDateTime(date, this.draftMassTime());
      if (!this.draftMassTime()) {
        errors.mass = required;
      } else if (massAt && startAt && massAt > startAt) {
        errors.mass = this.t('events.create.massAfterStart');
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
      if (this.canCreateSplit() && this.draftIslandId() && !this.draftTabId()) {
        errors.tab = required;
      }
      if (normalizeMinSets(this.draftMinSets()) === null) {
        errors.minSets = this.t('events.create.minSetsInvalid');
      }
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

  /** Local timezone and the UTC equivalent of the chosen times. */
  protected readonly scheduleNote = computed(() => {
    const date = this.draftEventDate();
    const startAt = combineLocalDateTime(date, this.draftStartTime());
    const massAt = this.isFlash() ? startAt : combineLocalDateTime(date, this.draftMassTime());
    const note = this.t('events.create.timezoneNote', {
      zone: localTimezone(),
      offset: utcOffsetLabel(startAt ?? new Date()),
    });
    if (!massAt || !startAt) return note;
    if (this.isFlash()) {
      return `${note} ${this.t('events.create.utcPreviewFlash', { start: formatUtcTime(startAt) })}`;
    }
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
    const comp = this.isFlash() ? undefined : this.selectedComp()?.name;
    if (comp && name) return this.t('events.list.byline', { comp, name });
    return name ? this.t('events.list.bylineCreator', { name }) : (comp ?? '');
  });

  /** Seats members will see: the comp's size. A flash has none. */
  protected readonly previewSeats = computed(() =>
    this.isFlash() ? 0 : (this.selectedComp()?.total_quantity ?? 0),
  );

  protected readonly previewMinSets = computed(() =>
    this.isFlash() ? '' : (normalizeMinSets(this.draftMinSets()) ?? ''),
  );

  /** "@Weak @Alliance @Homies": every role the announcement will ping. */
  protected readonly previewPings = computed(() => {
    const names = new Map(this.discordRoles().map((role) => [role.id, role.name]));
    return this.pingedRoleIds()
      .map((id) => names.get(id))
      .filter((name): name is string => Boolean(name))
      .map((name) => `@${name}`)
      .join(' ');
  });

  /** Fixed pings first, then the picked roles the audience allows. */
  private readonly pingedRoleIds = computed(() => {
    const ids = [...this.fixedPings().map((role) => role.id), ...this.pickedRoleIds()];
    return [...new Set(ids)];
  });

  constructor() {
    void this.loadOptions();
  }

  protected stepNumber(step: CreateStep): number {
    return this.steps().indexOf(step) + 1;
  }

  /**
   * Picks what is posted. A Call to Arms is for the guild and regears by default; a flash has
   * one time, soon, and none of the comp options.
   */
  protected setKind(kind: CreateKind): void {
    const previous = this.draftKind();
    if (previous === kind) return;
    this.draftKind.set(kind);
    this.draftRegear.set(kind === 'cta');
    if (kind === 'cta') this.draftAudience.set('guild');
    if (kind === 'flash') {
      const start = flashDefaultStart();
      this.draftEventDate.set(start.date);
      this.draftStartTime.set(start.time);
    } else if (previous === 'flash') {
      this.draftEventDate.set(this.minEventDate);
      this.draftMassTime.set(DEFAULT_MASS_TIME);
      this.draftStartTime.set(DEFAULT_START_TIME);
    }
  }

  protected setAudience(audience: CreateAudience): void {
    if (audience === 'community' && !this.communityAllowed()) return;
    this.draftAudience.set(audience);
    if (audience === 'community') this.draftPingAlliance.set(false);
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
   * Arrow keys, Home and End move the choice through a radio group and focus the new choice,
   * as the radio group pattern prescribes; the whole group is one Tab stop. Disabled choices
   * are skipped.
   */
  protected onRadioKeydown(event: KeyboardEvent): void {
    const current = event.currentTarget as HTMLElement;
    const group = current.closest('[role="radiogroup"]');
    if (!group) return;
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)')];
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
    this.draftTitle.set((event.target as HTMLInputElement).value);
  }

  protected onDescriptionInput(event: Event): void {
    this.draftDescription.set((event.target as HTMLTextAreaElement).value);
  }

  protected onMinSetsInput(event: Event): void {
    this.draftMinSets.set((event.target as HTMLInputElement).value);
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
    const request = this.buildRequest();
    if (!request) return;

    this.saving.set(true);
    try {
      const created = await firstValueFrom(this.api.post<EventView>('api/events', request));
      this.toasts.success(this.t(this.isFlash() ? 'events.create.postedFlash' : 'events.create.posted'));
      void this.router.navigate(['/events', created.id]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  /** The create request for the draft; `null` when a required value is missing. */
  private buildRequest(): CreateEventRequest | null {
    const startAt = combineLocalDateTime(this.draftEventDate(), this.draftStartTime());
    if (!startAt) return null;
    const audience = this.draftAudience();
    const base: CreateEventRequest = {
      title: this.draftTitle().trim(),
      audience,
      event_date_utc: startAt.toISOString(),
      start_time_utc: startAt.toISOString(),
      // A Community event pings its fixed roles server-side; only the extra picks are sent.
      discord_role_ids: this.pickedRoleIds(),
      vod_forum_post_enabled: this.draftVodForumPost(),
    };
    const description = this.draftDescription().trim();
    if (description) base.description = description;

    if (this.isFlash()) {
      // A flash has one timer, its start: the rally and the voice channel come with it.
      return { ...base, event_kind: 'flash', mass_time_utc: startAt.toISOString() };
    }

    const comp = this.selectedComp();
    const massAt = combineLocalDateTime(this.draftEventDate(), this.draftMassTime());
    if (!comp || !massAt) return null;
    const cap = this.draftPlayerCap().trim();
    const createSplit = this.canCreateSplit() && Boolean(this.draftIslandId());
    const request: CreateEventRequest = {
      ...base,
      event_kind: 'organized',
      comp_id: comp.id,
      player_cap: cap ? Number(cap) : undefined,
      mass_time_utc: massAt.toISOString(),
      call_to_arms: this.draftKind() === 'cta',
      regear: this.draftRegear(),
      ping_alliance: audience === 'guild' && this.canPingAlliance() && this.draftPingAlliance(),
      create_split: createSplit,
      island_tab_id: createSplit ? Number(this.draftTabId()) : undefined,
    };
    const minSets = normalizeMinSets(this.draftMinSets());
    if (minSets) request.min_sets = minSets;
    const originGuildId = createSplit ? this.draftIsland()?.source_guild_tenant_id : undefined;
    if (originGuildId) request.origin_guild_id = originGuildId;
    return request;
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
      const roles = await firstValueFrom(this.api.get<EventDiscordRoleView[]>('api/events/discord-roles'));
      this.discordRoles.set(roles);
      this.roleError.set(null);
      // A Guild event pings the guild's event role unless the member picks otherwise.
      const guildRole = roles.find((role) => role.guild);
      if (guildRole && this.draftDiscordRoleIds().length === 0) {
        this.draftDiscordRoleIds.set([guildRole.id]);
      }
    } catch (error) {
      this.roleError.set(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.rolesLoaded.set(true);
    }
    // No Community role after all: a Community pick made while loading falls back to Guild.
    if (!this.communityAllowed() && this.isCommunity()) this.draftAudience.set('guild');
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
