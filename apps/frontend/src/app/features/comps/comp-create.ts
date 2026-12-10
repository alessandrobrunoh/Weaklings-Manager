import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  BuildRole,
  BuildSummary,
  CompCategoryView,
  CompDetail,
  CompSummary,
  CreateCompRequest,
  PaginatedData,
  UpdateCompRequest,
} from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { canChangeAuthored } from './comp-access';
import { CompBuildPicker } from './comp-build-picker';
import { categoryIcon } from './comp-card-model';
import {
  addToComposition,
  addedFromEntries,
  compositionTotals,
  diffCompBuilds,
  MAX_COMP_NAME_LENGTH,
  overlapWithParent,
  roleMixText,
  setQuantity,
  validateCompDraft,
  versionClashes,
  type AddedBuild,
  type CompDraftError,
} from './comp-create-model';
import { LIST_FETCH_LIMIT, partyCount } from './comps-list-model';
import { onRadioCardKeydown, radioTabIndex } from './radio-cards';

/** "Start from": an empty composition, a copy of a recent one, or a copy of any other one. */
type StartChoice = 'empty' | 'other' | `copy:${number}`;

/** Fields that can carry an inline validation message. */
export type CompField = 'category' | 'source' | 'parent' | 'builds' | 'name';

interface CompFieldMeta {
  /** DOM id of the control (or of its group), used to move focus from the summary. */
  readonly id: string;
  readonly label: TranslationKey;
}

const COMP_FIELDS: Readonly<Record<CompField, CompFieldMeta>> = {
  category: { id: 'comp-style', label: 'compCreate.style' },
  source: { id: 'comp-start', label: 'compCreate.startFrom.legend' },
  parent: { id: 'comp-parent', label: 'comps.parent' },
  builds: { id: 'comp-builds', label: 'compCreate.step.builds' },
  name: { id: 'comp-name', label: 'common.name' },
};

/** Visual and focus order of the validated fields. */
const COMP_FIELD_ORDER: readonly CompField[] = ['category', 'source', 'parent', 'builds', 'name'];

interface CompFieldError {
  readonly field: CompField;
  readonly label: TranslationKey;
  readonly message: string;
}

/** A style (composition category) offered as a card in step 1. */
interface StyleChoice {
  readonly id: number;
  readonly name: string;
}

/** Recent compositions offered as one-click "Copy …" cards. */
const RECENT_COPIES = 2;

/** Elements a summary link can hand focus to. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]';

/**
 * New composition (`/comps/new`, `?parent=<id>` for "New variant of X") and Edit composition
 * (`/comps/:compId/edit`), laid out like Post an event: four numbered steps (style, where to start
 * or which parent, builds, name and notes) beside a sticky summary with the one primary action.
 *
 * Steps are card pickers (`role="radio"` buttons, see `radio-cards.ts`) and custom selects; there
 * are no native radios or selects. Nothing is validated until the officer leaves the name field or
 * tries to submit; from then on errors show next to their field and in a summary at the top whose
 * links move focus to the field.
 *
 * Create sends one `POST api/comps` with the builds picked here (a variant sends only the builds
 * added on top of its parent; the server merges the parent's). Edit sends `PATCH api/comps/:id`
 * for the details, then adds, re-counts and removes seats with the same per-build calls the
 * composition page uses, and opens the composition when everything saved.
 */
@Component({
  selector: 'app-comp-create',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CompBuildPicker, EmptyState, ErrorState, Icon, PageHeader, SearchableSelect, WeaponIcon],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .cc-layout {
      display: grid;
      gap: 2rem;
      align-items: start;
    }
    @media (min-width: 64rem) {
      .cc-layout {
        grid-template-columns: minmax(0, 1fr) minmax(18rem, 22.5rem);
        gap: 3rem;
      }
      .cc-side {
        position: sticky;
        top: 1.5rem;
      }
    }
    .cc-form {
      display: grid;
      gap: 2.25rem;
      min-inline-size: 0;
    }
    .cc-step {
      display: grid;
      gap: 1rem;
      min-inline-size: 0;
    }
    .cc-step__title {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin: 0;
      font-size: 1.25rem;
      font-weight: 700;
      line-height: 1.3;
      color: var(--color-text-heading, var(--color-text));
    }
    .cc-step__num {
      display: inline-grid;
      place-items: center;
      flex-shrink: 0;
      inline-size: 1.75rem;
      block-size: 1.75rem;
      border-radius: var(--radius-full);
      background: var(--color-surface-2, var(--color-surface-hover));
      font-size: 0.8125rem;
      font-weight: 700;
      color: var(--color-text-secondary);
    }

    /* Card pickers: role="radio" buttons in a role="radiogroup". */
    .cc-cards {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
    }
    .cc-cards--start {
      grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
    }
    .cc-cards:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 4px;
    }
    .cc-card {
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
    .cc-card:hover {
      background: var(--color-surface-2, var(--color-surface-hover));
    }
    .cc-card--type {
      justify-items: center;
      align-content: center;
      min-block-size: 5.5rem;
      font-size: 1rem;
      font-weight: 600;
      text-align: center;
    }
    .cc-card--start {
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      gap: 0.75rem;
      font-size: 0.9375rem;
      font-weight: 600;
    }
    .cc-card[aria-checked='true'],
    .cc-card--static {
      background: color-mix(in oklab, var(--color-primary) 12%, var(--color-surface));
      box-shadow: inset 0 0 0 2px var(--color-primary);
      color: var(--color-text);
    }
    .cc-card[aria-checked='true']:hover {
      background: color-mix(in oklab, var(--color-primary) 16%, var(--color-surface));
    }
    .cc-card--static {
      cursor: default;
    }
    .cc-card[aria-checked='true'] .cc-card__icon,
    .cc-card--static .cc-card__icon {
      color: var(--color-primary);
    }
    .cc-card:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .cc-card__label {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .cc-cards--invalid .cc-card {
      box-shadow: inset 0 0 0 1px var(--color-error);
    }

    .cc-field {
      display: grid;
      gap: 0.375rem;
      min-inline-size: 0;
    }
    .cc-label {
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--color-text);
    }
    .cc-hint,
    .cc-note {
      margin: 0;
      font-size: 0.8125rem;
      line-height: 1.45;
      color: var(--color-text-secondary);
    }
    .cc-note {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
    }
    .cc-note app-icon,
    .cc-error app-icon {
      flex-shrink: 0;
      margin-block-start: 0.1875rem;
    }
    .cc-error {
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

    /* Step 3: build picker beside the builds in the composition. */
    .cc-builds {
      display: grid;
      gap: 1.25rem;
      grid-template-columns: minmax(0, 1fr);
    }
    @media (min-width: 48rem) {
      .cc-builds {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }
    }
    .cc-builds app-comp-build-picker {
      --cbp-list-height: 20rem;
    }
    .cc-added {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      min-inline-size: 0;
      padding: 1rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .cc-added:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .cc-added--invalid {
      box-shadow: inset 0 0 0 1px var(--color-error);
    }
    .cc-added__title {
      margin: 0;
      font-size: 1rem;
      font-weight: 700;
    }
    .cc-list {
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .cc-item {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-block-size: 3rem;
      padding: 0.375rem 0.5rem;
      border-radius: var(--radius-md);
      background: var(--color-surface-2, var(--color-surface-hover));
    }
    .cc-item__name {
      flex: 1 1 auto;
      min-inline-size: 0;
      font-size: 0.875rem;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .cc-item__name small {
      display: block;
      font-weight: 500;
      color: var(--color-text-muted);
    }
    .cc-stepper {
      display: inline-flex;
      align-items: center;
    }
    .cc-step-btn,
    .cc-icon-btn {
      display: inline-grid;
      place-items: center;
      inline-size: 2rem;
      block-size: 2rem;
      border: 0;
      border-radius: var(--radius-sm);
      background: none;
      color: var(--color-text-secondary);
      font: inherit;
      font-size: 1.125rem;
      cursor: pointer;
    }
    .cc-step-btn:hover:not(:disabled),
    .cc-icon-btn:hover {
      background: var(--color-surface);
      color: var(--color-text);
    }
    .cc-step-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .cc-step-btn:focus-visible,
    .cc-icon-btn:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 1px;
    }
    .cc-qty {
      min-inline-size: 1.75rem;
      text-align: center;
      font-weight: 700;
    }
    .cc-warn {
      display: grid;
      gap: 0.25rem;
      margin: 0;
      padding: 0.75rem 1rem;
      border-radius: var(--radius-md);
      background: color-mix(in oklab, var(--color-warning) 12%, transparent);
      color: var(--color-warning);
      font-size: 0.8125rem;
      list-style: none;
    }

    .cc-summary {
      display: grid;
      gap: 0.375rem;
      padding: 0.75rem 1rem;
      border: 1px solid color-mix(in oklab, var(--color-error) 45%, transparent);
      border-radius: var(--radius-cards);
      background: var(--color-error-container);
      color: var(--color-text);
    }
    .cc-summary:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .cc-summary__title {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
      font-size: 0.875rem;
      font-weight: 700;
    }
    .cc-summary__list {
      display: grid;
      gap: 0.125rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .cc-summary__link {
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
    .cc-summary__link:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    /* Summary column. */
    .cc-side {
      display: grid;
      gap: 1rem;
    }
    .cc-eyebrow {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      color: var(--color-text-tertiary);
    }
    .cc-preview {
      display: grid;
      gap: 0.75rem;
      padding: 1.5rem;
      border-radius: var(--radius-dialogs);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
    }
    .cc-preview__chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .cc-preview__chip {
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
    .cc-preview__chip--muted {
      background: var(--color-surface-2, var(--color-surface-hover));
      color: var(--color-text-secondary);
    }
    .cc-preview__title {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 800;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .cc-preview__title--empty {
      color: var(--color-text-tertiary);
    }
    .cc-preview__meta {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .cc-submit {
      inline-size: 100%;
      justify-content: center;
    }
  `,
  template: `
    <app-page-header [title]="title()" [subtitle]="subtitle()" [backLink]="backLink()" [backLabel]="backLabel()" [actions]="false" />

    @if (!allowed()) {
      <app-empty-state icon="lock" [message]="t('compCreate.noAccess')" />
    } @else if (loading()) {
      <p class="cc-hint" role="status">{{ t('common.loading') }}</p>
    } @else if (notFound()) {
      <app-empty-state icon="package" [message]="t('comps.notFound')" [hint]="t('compDetail.notFound.hint')" />
    } @else if (loadFailed()) {
      <app-error-state
        [message]="t('common.error')"
        [hint]="t('compDetail.error.load')"
        [retryLabel]="t('common.retry')"
        (retry)="retryLoad()"
      />
    } @else {
      <div class="cc-layout">
        <form id="comp-create-form" class="cc-form" novalidate (submit)="onSubmit($event)">
          @if (submitAttempted() && errorList().length > 0) {
            <section id="comp-error-summary" class="cc-summary" tabindex="-1" aria-labelledby="comp-error-summary-title">
              <p id="comp-error-summary-title" class="cc-summary__title">
                <app-icon name="alert" size="1rem" />
                {{ isEdit() ? t('compCreate.summary.titleEdit') : t('compCreate.summary.title') }}
              </p>
              <ul class="cc-summary__list">
                @for (item of errorList(); track item.field) {
                  <li>
                    <button type="button" class="cc-summary__link" (click)="focusField(item.field)">
                      {{ t(item.label) }}: {{ item.message }}
                    </button>
                  </li>
                }
              </ul>
            </section>
          }

          <!-- 1. Style -->
          <section class="cc-step" aria-labelledby="cc-step-style">
            <h2 id="cc-step-style" class="cc-step__title">
              <span class="cc-step__num" aria-hidden="true">1</span>
              {{ t('compCreate.step.style') }}
            </h2>
            @if (styles().length === 0) {
              <p class="cc-hint">{{ t('compsList.cat.emptyComps') }}</p>
            } @else {
              <div
                id="comp-style"
                class="cc-cards"
                role="radiogroup"
                aria-labelledby="cc-step-style"
                aria-required="true"
                [class.cc-cards--invalid]="!!errorFor('category')"
                [attr.aria-invalid]="errorFor('category') ? 'true' : null"
                [attr.aria-describedby]="describedBy('category', 'cc-style-hint')"
              >
                @for (style of styles(); track style.id; let first = $first) {
                  <button
                    type="button"
                    role="radio"
                    class="cc-card cc-card--type"
                    [attr.aria-checked]="categoryId() === style.id"
                    [attr.tabindex]="radioTabIndex(categoryId() === style.id, categoryId() === null && first)"
                    (click)="categoryId.set(style.id)"
                    (keydown)="onRadioKeydown($event)"
                  >
                    <app-icon class="cc-card__icon" [name]="styleIcon(style)" size="1.5rem" />
                    <span>{{ style.name }}</span>
                  </button>
                }
              </div>
            }
            <p id="cc-style-hint" class="cc-hint">{{ t('compCreate.styleHint') }}</p>
            @if (errorFor('category'); as message) {
              <p [id]="errorId('category')" class="cc-error">
                <app-icon name="alert" size="0.875rem" />
                <span>{{ message }}</span>
              </p>
            }
          </section>

          <!-- 2. Start from (create) / Parent (edit) -->
          @if (isEdit()) {
            <section class="cc-step" aria-labelledby="cc-step-parent">
              <h2 id="cc-step-parent" class="cc-step__title">
                <span class="cc-step__num" aria-hidden="true">2</span>
                {{ t('compCreate.step.parent') }}
              </h2>
              <app-searchable-select
                id="comp-parent"
                [options]="parentOptions()"
                [value]="parentId()"
                [allowEmpty]="true"
                [emptyLabel]="t('comps.noParent')"
                [loading]="compsLoading()"
                [ariaLabel]="t('comps.parent')"
                [searchPlaceholder]="t('common.search')"
                [noMatchesLabel]="t('picker.noMatches')"
                [emptyOptionsLabel]="t('compCreate.startFrom.noParents')"
                (valueChange)="parentId.set($event)"
              />
              <p class="cc-hint">{{ t('compCreate.parentHint') }}</p>
            </section>
          } @else if (variantParentId() !== null) {
            <section class="cc-step" aria-labelledby="cc-step-start">
              <h2 id="cc-step-start" class="cc-step__title">
                <span class="cc-step__num" aria-hidden="true">2</span>
                {{ t('compCreate.step.start') }}
              </h2>
              <div class="cc-cards cc-cards--start">
                <div id="comp-parent" class="cc-card cc-card--start cc-card--static" tabindex="-1">
                  <app-icon class="cc-card__icon" name="layers" size="1.25rem" />
                  <span class="cc-card__label">
                    {{ t('compCreate.startFrom.expand', { name: parentDetail()?.name ?? '' }) }}
                  </span>
                </div>
              </div>
              <p class="cc-hint">{{ t('compCreate.startFrom.variantHint') }}</p>
              @if (parentLoadFailed()) {
                <p class="cc-error" role="alert">
                  <app-icon name="alert" size="0.875rem" />
                  <span>{{ t('compCreate.startFrom.loadFailed') }}</span>
                </p>
              }
              @if (errorFor('parent'); as message) {
                <p [id]="errorId('parent')" class="cc-error">
                  <app-icon name="alert" size="0.875rem" />
                  <span>{{ message }}</span>
                </p>
              }
            </section>
          } @else {
            <section class="cc-step" aria-labelledby="cc-step-start">
              <h2 id="cc-step-start" class="cc-step__title">
                <span class="cc-step__num" aria-hidden="true">2</span>
                {{ t('compCreate.step.start') }}
              </h2>
              <div
                id="comp-start"
                class="cc-cards cc-cards--start"
                role="radiogroup"
                aria-labelledby="cc-step-start"
                [class.cc-cards--invalid]="!!errorFor('source')"
                [attr.aria-invalid]="errorFor('source') ? 'true' : null"
                [attr.aria-describedby]="describedBy('source', sourceDetail() ? 'cc-copy-summary' : null)"
              >
                <button
                  type="button"
                  role="radio"
                  class="cc-card cc-card--start"
                  [attr.aria-checked]="start() === 'empty'"
                  [attr.tabindex]="radioTabIndex(start() === 'empty', false)"
                  (click)="setStart('empty')"
                  (keydown)="onRadioKeydown($event)"
                >
                  <app-icon class="cc-card__icon" name="plus" size="1.25rem" />
                  <span class="cc-card__label">{{ t('compCreate.startFrom.empty') }}</span>
                </button>
                @for (comp of recentComps(); track comp.id) {
                  <button
                    type="button"
                    role="radio"
                    class="cc-card cc-card--start"
                    [attr.aria-checked]="start() === 'copy:' + comp.id"
                    [attr.tabindex]="radioTabIndex(start() === 'copy:' + comp.id, false)"
                    (click)="setStart('copy:' + comp.id)"
                    (keydown)="onRadioKeydown($event)"
                  >
                    <app-icon class="cc-card__icon" name="list" size="1.25rem" />
                    <span class="cc-card__label">{{ t('compCreate.startFrom.copy', { name: comp.name }) }}</span>
                  </button>
                }
                @if (allComps().length > recentComps().length) {
                  <button
                    type="button"
                    role="radio"
                    class="cc-card cc-card--start"
                    [attr.aria-checked]="start() === 'other'"
                    [attr.tabindex]="radioTabIndex(start() === 'other', false)"
                    (click)="setStart('other')"
                    (keydown)="onRadioKeydown($event)"
                  >
                    <app-icon class="cc-card__icon" name="search" size="1.25rem" />
                    <span class="cc-card__label">{{ t('compCreate.startFrom.other') }}</span>
                  </button>
                }
              </div>
              @if (start() === 'other') {
                <app-searchable-select
                  [options]="sourceOptions()"
                  [value]="otherSourceId()"
                  [allowEmpty]="false"
                  [loading]="compsLoading()"
                  [ariaLabel]="t('compCreate.startFrom.source')"
                  [searchPlaceholder]="t('common.search')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('compCreate.startFrom.noParents')"
                  (valueChange)="setOtherSource($event)"
                />
              }
              @if (sourceDetail(); as source) {
                <p id="cc-copy-summary" class="cc-note">
                  <app-icon name="info" size="0.875rem" />
                  <span>{{ copySummary(source) }}</span>
                </p>
              }
              @if (errorFor('source'); as message) {
                <p [id]="errorId('source')" class="cc-error">
                  <app-icon name="alert" size="0.875rem" />
                  <span>{{ message }}</span>
                </p>
              }
            </section>
          }

          <!-- 3. Builds -->
          <section class="cc-step" aria-labelledby="cc-step-builds">
            <h2 id="cc-step-builds" class="cc-step__title">
              <span class="cc-step__num" aria-hidden="true">3</span>
              {{ t('compCreate.step.builds') }}
            </h2>
            <p class="cc-hint">{{ buildsHint() }}</p>
            <div class="cc-builds">
              <app-comp-build-picker
                [role]="pickerRole()"
                [seatCounts]="addedCounts()"
                [saving]="saving()"
                (pick)="add($event)"
                (roleChange)="pickerRole.set($event)"
              />
              <div
                id="comp-builds"
                class="cc-added"
                tabindex="-1"
                role="group"
                aria-labelledby="cc-added-title"
                [class.cc-added--invalid]="!!errorFor('builds')"
                [attr.aria-describedby]="describedBy('builds', 'cc-totals')"
              >
                <h3 id="cc-added-title" class="cc-added__title">
                  {{ isVariantCreate() ? t('compCreate.comp.additions') : t('compCreate.comp.title') }}
                </h3>
                @if (added().length === 0) {
                  <p class="cc-hint">{{ t('compCreate.comp.empty') }}</p>
                } @else {
                  <ul class="cc-list">
                    @for (entry of added(); track entry.build.id) {
                      @let b = entry.build;
                      <li class="cc-item">
                        <app-weapon-icon size="sm" [weaponKey]="b.weapon_key" [fallback]="glyph(b.role)" />
                        <span class="cc-item__name">
                          {{ b.name }}
                          <small>v{{ b.version }} · {{ t(roleKey(b.role)) }}</small>
                        </span>
                        <span class="cc-stepper" role="group" [attr.aria-label]="t('compDetail.quantity.of', { name: b.name })">
                          <button
                            type="button"
                            class="cc-step-btn"
                            [disabled]="entry.quantity <= 1"
                            [attr.aria-label]="t('compDetail.quantity.decreaseNamed', { name: b.name })"
                            (click)="changeQuantity(b.id, entry.quantity - 1)"
                          >
                            <span aria-hidden="true">−</span>
                          </button>
                          <output class="cc-qty">{{ entry.quantity }}</output>
                          <button
                            type="button"
                            class="cc-step-btn"
                            [attr.aria-label]="t('compDetail.quantity.increaseNamed', { name: b.name })"
                            (click)="changeQuantity(b.id, entry.quantity + 1)"
                          >
                            <span aria-hidden="true">+</span>
                          </button>
                        </span>
                        <button
                          type="button"
                          class="cc-icon-btn"
                          [attr.aria-label]="t('compDetail.remove', { name: b.name })"
                          (click)="changeQuantity(b.id, 0)"
                        >
                          <app-icon name="close" size="0.875rem" />
                        </button>
                      </li>
                    }
                  </ul>
                }
                <p id="cc-totals" class="cc-hint">{{ totalsText() }}</p>
                @if (warnings().length > 0) {
                  <ul class="cc-warn" [attr.aria-label]="t('compCreate.warn.label')">
                    @for (warning of warnings(); track warning) {
                      <li>{{ warning }}</li>
                    }
                  </ul>
                }
              </div>
            </div>
            @if (errorFor('builds'); as message) {
              <p [id]="errorId('builds')" class="cc-error">
                <app-icon name="alert" size="0.875rem" />
                <span>{{ message }}</span>
              </p>
            }
          </section>

          <!-- 4. Name and notes -->
          <section class="cc-step" aria-labelledby="cc-step-details">
            <h2 id="cc-step-details" class="cc-step__title">
              <span class="cc-step__num" aria-hidden="true">4</span>
              {{ t('compCreate.step.details') }}
            </h2>
            <div class="cc-field">
              <label class="cc-label" for="comp-name">
                {{ t('common.name') }} <span class="text-error" aria-hidden="true">*</span>
              </label>
              <input
                id="comp-name"
                class="input"
                type="text"
                required
                autocomplete="off"
                [placeholder]="t('compCreate.namePlaceholder')"
                [value]="name()"
                [attr.aria-invalid]="errorFor('name') ? 'true' : null"
                [attr.aria-describedby]="describedBy('name')"
                (input)="onNameInput($event)"
                (blur)="nameTouched.set(true)"
              />
              @if (errorFor('name'); as message) {
                <p [id]="errorId('name')" class="cc-error">
                  <app-icon name="alert" size="0.875rem" />
                  <span>{{ message }}</span>
                </p>
              }
            </div>
            <div class="cc-field">
              <label class="cc-label" for="comp-description">
                {{ t('common.description') }} <span class="cc-hint">({{ t('common.optional') }})</span>
              </label>
              <textarea
                id="comp-description"
                class="textarea"
                rows="3"
                [placeholder]="t('compCreate.notesPlaceholder')"
                [value]="description()"
                (input)="onDescriptionInput($event)"
              ></textarea>
            </div>
          </section>

          <p class="sr-only" role="status" aria-live="polite">{{ announcement() }}</p>
        </form>

        <aside class="cc-side" aria-labelledby="cc-preview-label">
          <p id="cc-preview-label" class="cc-eyebrow">{{ t('compCreate.previewLabel') }}</p>
          <div class="cc-preview">
            <div class="cc-preview__chips">
              @if (selectedStyle(); as style) {
                <span class="cc-preview__chip">
                  <app-icon [name]="styleIcon(style)" size="0.875rem" />
                  {{ style.name }}
                </span>
              } @else {
                <span class="cc-preview__chip cc-preview__chip--muted">{{ t('compCreate.previewNoStyle') }}</span>
              }
              @if (isVariantCreate()) {
                @if (parentDetail(); as parent) {
                  <span class="cc-preview__chip cc-preview__chip--muted">
                    <app-icon name="layers" size="0.875rem" />
                    {{ parent.name }}
                  </span>
                }
              }
            </div>
            <p class="cc-preview__title" [class.cc-preview__title--empty]="!name().trim()">
              {{ name().trim() || t('compCreate.previewUntitled') }}
            </p>
            <p class="cc-preview__meta">{{ totalsText() }}</p>
            @if (mixText()) {
              <p class="cc-preview__meta">{{ mixText() }}</p>
            }
          </div>
          <button
            type="submit"
            form="comp-create-form"
            class="btn btn--primary btn--lg cc-submit"
            [disabled]="saving() || copyLoading()"
            [attr.aria-busy]="saving() ? 'true' : null"
          >
            <app-icon [name]="isEdit() ? 'check' : 'arrow-right'" size="1.125rem" />
            {{ submitLabel() }}
          </button>
          <p class="cc-hint">{{ isEdit() ? t('compCreate.editHint') : t('compCreate.createHint') }}</p>
        </aside>
      </div>
    }
  `,
})
export class CompCreatePage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly roleKey = roleLabelKey;
  protected readonly glyph = roleGlyph;
  protected readonly onRadioKeydown = onRadioCardKeydown;
  protected readonly radioTabIndex = radioTabIndex;
  protected readonly styleIcon = (style: StyleChoice) => categoryIcon(style);

  /** The composition being edited (`/comps/:compId/edit`); `null` when creating. */
  private readonly editId = numberOrNull(this.route.snapshot.paramMap.get('compId'));
  /** "New variant of X" (`/comps/new?parent=X`). */
  protected readonly variantParentId = signal<number | null>(
    this.editId === null ? numberOrNull(this.route.snapshot.queryParamMap.get('parent')) : null,
  );
  protected readonly isEdit = signal(this.editId !== null).asReadonly();
  protected readonly isVariantCreate = computed(() => !this.isEdit() && this.variantParentId() !== null);

  // ---- loaded data ------------------------------------------------------------
  protected readonly loading = signal(this.editId !== null);
  protected readonly loadFailed = signal(false);
  protected readonly notFound = signal(false);
  protected readonly categories = signal<readonly CompCategoryView[]>([]);
  protected readonly allComps = signal<readonly CompSummary[]>([]);
  protected readonly compsLoading = signal(false);
  /** The composition being edited, as last loaded from the server. */
  protected readonly original = signal<CompDetail | null>(null);
  protected readonly parentDetail = signal<CompDetail | null>(null);
  protected readonly parentLoadFailed = signal(false);
  protected readonly sourceDetail = signal<CompDetail | null>(null);
  protected readonly sourceLoadFailed = signal(false);

  // ---- draft ------------------------------------------------------------------
  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly categoryId = signal<number | null>(null);
  protected readonly parentId = signal('');
  protected readonly start = signal<StartChoice>('empty');
  protected readonly otherSourceId = signal('');
  protected readonly added = signal<readonly AddedBuild[]>([]);
  protected readonly pickerRole = signal<BuildRole | null>(null);
  /** The description still holds the copied composition's notes, so a new copy may replace them. */
  private descriptionFromSource = true;

  protected readonly saving = signal(false);
  protected readonly submitAttempted = signal(false);
  protected readonly nameTouched = signal(false);
  protected readonly announcement = signal('');

  private sourceSeq = 0;

  // ---- permissions ------------------------------------------------------------
  protected readonly allowed = computed(() => {
    if (!this.isEdit()) {
      return this.auth.hasPermission('comps.comps.create');
    }
    const comp = this.original();
    // Until the composition arrives there is nothing to judge; the load states take over.
    return (
      comp === null ||
      canChangeAuthored(
        comp,
        this.auth.profile()?.user_id,
        this.auth.hasPermission('comps.comps.edit'),
        this.auth.hasPermission('comps.comps.manage'),
      )
    );
  });

  // ---- header -----------------------------------------------------------------
  protected readonly title = computed(() => {
    if (this.isEdit()) {
      return this.t('comps.editComp');
    }
    const parent = this.parentDetail();
    return this.variantParentId() !== null
      ? this.t('compCreate.titleVariant', { name: parent?.name ?? '' })
      : this.t('compCreate.title');
  });

  protected readonly subtitle = computed(() =>
    this.isVariantCreate() ? this.t('compCreate.subtitleVariant') : undefined,
  );

  protected readonly backLink = computed<readonly unknown[]>(() =>
    this.editId !== null ? ['/comps', this.editId] : ['/comps'],
  );

  protected readonly backLabel = computed(() => this.original()?.name ?? this.t('comps.title'));

  protected readonly submitLabel = computed(() => {
    if (this.isEdit()) {
      return this.saving() ? this.t('compCreate.saving') : this.t('common.save');
    }
    if (this.saving()) {
      return this.t('compCreate.creating');
    }
    return this.isVariantCreate() ? this.t('compCreate.submitVariant') : this.t('compCreate.submitCreate');
  });

  // ---- step 1: styles ---------------------------------------------------------
  /** The categories, plus the edited composition's own when the list does not have it. */
  protected readonly styles = computed<readonly StyleChoice[]>(() => {
    const list: StyleChoice[] = this.categories().map((category) => ({ id: category.id, name: category.name }));
    const comp = this.original();
    if (comp && !list.some((style) => style.id === comp.category_id)) {
      list.unshift({
        id: comp.category_id,
        name: comp.category_name ?? `${this.t('common.category')} #${comp.category_id}`,
      });
    }
    return list;
  });

  protected readonly selectedStyle = computed(
    () => this.styles().find((style) => style.id === this.categoryId()) ?? null,
  );

  // ---- step 2: start from / parent -------------------------------------------
  /** The newest compositions (one per name), offered as one-click copy cards. */
  protected readonly recentComps = computed(() => {
    const seen = new Set<string>();
    const recent: CompSummary[] = [];
    for (const comp of [...this.allComps()].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
      const key = comp.name.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      recent.push(comp);
      if (recent.length === RECENT_COPIES) break;
    }
    return recent;
  });

  protected readonly sourceOptions = computed<SearchableSelectOption[]>(() => this.compOptions(this.allComps()));

  /** Every composition but the edited one, plus its current parent when the list lacks it. */
  protected readonly parentOptions = computed<SearchableSelectOption[]>(() => {
    const comp = this.original();
    const options = this.compOptions(this.allComps().filter((candidate) => candidate.id !== comp?.id));
    if (comp?.parent_id != null && !options.some((option) => option.id === String(comp.parent_id))) {
      options.unshift({ id: String(comp.parent_id), label: `${this.t('comps.parent')} #${comp.parent_id}` });
    }
    return options;
  });

  /** The composition being copied, if any. */
  private readonly sourceId = computed<number | null>(() => {
    const start = this.start();
    if (start.startsWith('copy:')) {
      return Number(start.slice('copy:'.length));
    }
    if (start === 'other' && this.otherSourceId()) {
      return Number(this.otherSourceId());
    }
    return null;
  });

  /** A copy source is chosen but its builds have not arrived yet. */
  protected readonly copyLoading = computed(
    () => this.sourceId() !== null && !this.sourceDetail() && !this.sourceLoadFailed(),
  );

  // ---- step 3: builds ---------------------------------------------------------
  protected readonly addedCounts = computed(
    () => new Map(this.added().map((entry) => [entry.build.id, entry.quantity])),
  );

  /** Builds a variant inherits from its parent (only while creating one). */
  private readonly inherited = computed(() => (this.isVariantCreate() ? (this.parentDetail()?.builds ?? []) : []));
  private readonly totals = computed(() => compositionTotals(this.inherited(), this.added()));

  protected readonly totalsText = computed(() => {
    const totals = this.totals();
    return this.isVariantCreate()
      ? this.t('compCreate.totals.summary', {
          players: totals.players,
          parent: totals.inheritedPlayers,
          parties: totals.parties,
        })
      : this.t('compCreate.totals.plain', { players: totals.players, parties: totals.parties });
  });

  protected readonly mixText = computed(() =>
    roleMixText(this.totals().mix, (role) => this.t(roleLabelKey(role))),
  );

  protected readonly buildsHint = computed(() => {
    if (this.isVariantCreate()) return this.t('compCreate.subtitleVariant');
    return this.isEdit() ? this.t('compCreate.buildsHintEdit') : this.t('compCreate.buildsHint');
  });

  protected readonly warnings = computed<string[]>(() => {
    const all = [...this.inherited(), ...this.added().map((entry) => ({ build: entry.build }))];
    const out = versionClashes(all).map((clash) =>
      this.t('compCreate.warn.versions', {
        name: clash.name,
        versions: clash.versions.map((version) => `v${version}`).join(', '),
      }),
    );
    if (this.isVariantCreate()) {
      for (const entry of overlapWithParent(this.added(), this.inherited())) {
        out.push(this.t('compCreate.warn.inParent', { name: entry.build.name, parent: this.parentDetail()?.name ?? '' }));
      }
    }
    return out;
  });

  // ---- validation -------------------------------------------------------------
  /** Names a new (or renamed) composition must not take; editing keeps its own name. */
  private readonly takenNames = computed(() => {
    const own = this.original()?.name.trim().toLowerCase();
    return this.allComps()
      .map((comp) => comp.name)
      .filter((name) => own === undefined || name.trim().toLowerCase() !== own);
  });

  private readonly draftErrors = computed<CompDraftError[]>(() =>
    validateCompDraft(
      {
        name: this.name(),
        categoryId: this.categoryId(),
        variant: this.isVariantCreate(),
        parentId: this.variantParentId(),
        buildCount: this.added().length,
      },
      this.takenNames(),
    ),
  );

  /** Validation message per invalid field; empty when the draft can be saved. */
  protected readonly fieldErrors = computed<Partial<Record<CompField, string>>>(() => {
    const errors: Partial<Record<CompField, string>> = {};
    for (const error of this.draftErrors()) {
      errors[error.field] ??= this.message(error);
    }
    if (!this.isEdit() && !this.isVariantCreate() && this.start() !== 'empty') {
      if (this.sourceId() === null) {
        errors.source = this.t('compCreate.err.source');
      } else if (this.sourceLoadFailed()) {
        errors.source = this.t('compCreate.err.sourceFailed');
      }
    }
    return errors;
  });

  protected readonly errorList = computed<readonly CompFieldError[]>(() => {
    const errors = this.fieldErrors();
    return COMP_FIELD_ORDER.flatMap((field) => {
      const message = errors[field];
      return message ? [{ field, label: COMP_FIELDS[field].label, message }] : [];
    });
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.sourceSeq += 1;
    });
    void this.loadCategories();
    void this.loadComps();
    if (this.editId !== null) {
      void this.loadEdited(this.editId);
    } else if (this.variantParentId() !== null) {
      void this.loadParent(this.variantParentId()!);
    }
  }

  // ---- template helpers -------------------------------------------------------

  protected copySummary(source: CompDetail): string {
    const players = source.builds.reduce((sum, entry) => sum + entry.quantity, 0);
    return this.t('compCreate.startFrom.copySummary', {
      players,
      parties: partyCount(players),
      builds: source.builds.length,
    });
  }

  /** The inline message for a field: the name once left, everything after a submit attempt. */
  protected errorFor(field: CompField): string | null {
    const message = this.fieldErrors()[field];
    if (!message) return null;
    return this.submitAttempted() || (field === 'name' && this.nameTouched()) ? message : null;
  }

  protected errorId(field: CompField): string {
    return `${COMP_FIELDS[field].id}-error`;
  }

  /** `aria-describedby` for a control: its hint, then its error when one is shown. */
  protected describedBy(field: CompField, ...ids: (string | null)[]): string | null {
    const described = ids.filter((id): id is string => Boolean(id));
    if (this.errorFor(field)) described.push(this.errorId(field));
    return described.length > 0 ? described.join(' ') : null;
  }

  /** Focuses a field from the summary; a card group hands focus to its checked (or first) card. */
  protected focusField(field: CompField): void {
    const element = document.getElementById(COMP_FIELDS[field].id);
    if (!element) return;
    if (element.getAttribute('role') === 'radiogroup') {
      const card =
        element.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
        element.querySelector<HTMLElement>('[role="radio"]');
      (card ?? element).focus();
      return;
    }
    const target = element.matches(FOCUSABLE) ? element : element.querySelector<HTMLElement>(FOCUSABLE);
    (target ?? element).focus();
  }

  // ---- draft changes ----------------------------------------------------------

  protected onNameInput(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
  }

  protected onDescriptionInput(event: Event): void {
    this.descriptionFromSource = false;
    this.description.set((event.target as HTMLTextAreaElement).value);
  }

  /** Choosing where to start replaces the builds with the copied composition's (or none). */
  protected setStart(choice: string): void {
    this.start.set(choice as StartChoice);
    void this.loadSource();
  }

  protected setOtherSource(id: string): void {
    this.otherSourceId.set(id);
    void this.loadSource();
  }

  protected add(build: BuildSummary): void {
    this.added.update((list) => addToComposition(list, build));
    const count = this.added().find((entry) => entry.build.id === build.id)?.quantity ?? 0;
    this.announcement.set(this.t('compCreate.announce.added', { name: build.name, count }));
  }

  protected changeQuantity(buildId: number, quantity: number): void {
    const name = this.added().find((entry) => entry.build.id === buildId)?.build.name ?? '';
    this.added.update((list) => setQuantity(list, buildId, quantity));
    this.announcement.set(
      quantity <= 0
        ? this.t('compCreate.announce.removed', { name })
        : this.t('compCreate.announce.added', { name, count: quantity }),
    );
  }

  protected retryLoad(): void {
    if (this.editId !== null) {
      void this.loadEdited(this.editId);
    }
  }

  // ---- submit -----------------------------------------------------------------

  protected async onSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    this.submitAttempted.set(true);
    if (this.errorList().length > 0) {
      this.focusErrorSummary();
      return;
    }
    if (this.copyLoading() || this.saving()) {
      // The copy is still loading; the officer can submit again in a moment.
      return;
    }
    if (this.isEdit()) {
      await this.saveEdit();
    } else {
      await this.create();
    }
  }

  private async create(): Promise<void> {
    const request: CreateCompRequest = {
      name: this.name().trim(),
      category_id: Number(this.categoryId()),
      builds: this.added().map((entry) => ({ build_id: entry.build.id, quantity: entry.quantity })),
    };
    const parentId = this.variantParentId();
    if (parentId !== null) {
      request.parent_id = parentId;
    }
    const description = this.description().trim();
    if (description) {
      request.description = description;
    }
    this.saving.set(true);
    try {
      const created = await firstValueFrom(this.api.post<CompDetail>('api/comps', request));
      this.toasts.success(this.t('compCreate.created'));
      // An empty composition opens straight in the seat editor.
      await this.router.navigate(
        ['/comps', created.id],
        created.builds.length === 0 ? { queryParams: { edit: 1 } } : {},
      );
    } catch {
      this.toasts.error(this.t('compDetail.error.save'));
    } finally {
      this.saving.set(false);
    }
  }

  private async saveEdit(): Promise<void> {
    const comp = this.original();
    if (!comp) return;

    const request: UpdateCompRequest = {};
    const name = this.name().trim();
    if (name !== comp.name) request.name = name;
    // Compared with the stored value rather than tested for truthiness, so an emptied description
    // clears instead of being dropped.
    const description = this.description().trim();
    if (description !== (comp.description ?? '').trim()) request.description = description;
    const categoryId = this.categoryId();
    if (categoryId !== null && categoryId !== comp.category_id) request.category_id = categoryId;
    const parentId = this.parentId() ? Number(this.parentId()) : null;
    if (parentId !== (comp.parent_id ?? null)) request.parent_id = parentId;

    const changes = diffCompBuilds(comp.builds, this.added());
    const base = `api/comps/${comp.id}`;

    this.saving.set(true);
    try {
      if (Object.keys(request).length > 0) {
        await firstValueFrom(this.api.patch<CompDetail>(base, request));
      }
      // Additions first and removals last, so a variant never dips below its parent while saving.
      for (const addition of changes.add) {
        await firstValueFrom(this.api.post<CompDetail>(`${base}/builds`, addition));
      }
      for (const update of changes.update) {
        await firstValueFrom(
          this.api.patch<CompDetail>(`${base}/builds/${update.build_id}`, { quantity: update.quantity }),
        );
      }
      for (const buildId of changes.remove) {
        await firstValueFrom(this.api.delete(`${base}/builds/${buildId}`));
      }
      this.toasts.success(this.t('compCreate.saved'));
      await this.router.navigate(['/comps', comp.id]);
    } catch {
      this.toasts.error(this.t('compDetail.error.save'));
      // Part of the save may have landed: diff the draft against the server's state from now on.
      await this.refreshOriginal(comp.id);
    } finally {
      this.saving.set(false);
    }
  }

  // ---- loading ----------------------------------------------------------------

  private async loadCategories(): Promise<void> {
    try {
      this.categories.set(
        await firstValueFrom(this.api.get<CompCategoryView[]>('api/comps/comp-categories')),
      );
    } catch {
      this.categories.set([]);
    }
  }

  /** Every composition: the copy sources and parents, and the names a new one must not take. */
  private async loadComps(): Promise<void> {
    this.compsLoading.set(true);
    try {
      const response = await firstValueFrom(
        this.api.get<PaginatedData<CompSummary>>('api/comps', {
          page: 1,
          limit: LIST_FETCH_LIMIT,
          sort: 'name',
          order: 'asc',
        }),
      );
      this.allComps.set(response.items);
    } catch {
      this.allComps.set([]);
    } finally {
      this.compsLoading.set(false);
    }
  }

  private async loadEdited(id: number): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    this.notFound.set(false);
    try {
      const comp = await firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`));
      this.original.set(comp);
      this.name.set(comp.name);
      this.description.set(comp.description ?? '');
      this.categoryId.set(comp.category_id);
      this.parentId.set(comp.parent_id != null ? String(comp.parent_id) : '');
      this.added.set(addedFromEntries(comp.builds));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        this.notFound.set(true);
      } else {
        this.loadFailed.set(true);
      }
    } finally {
      this.loading.set(false);
    }
  }

  private async refreshOriginal(id: number): Promise<void> {
    try {
      this.original.set(await firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`)));
    } catch {
      // Keep the last known state; the next save reports its own failure.
    }
  }

  private async loadParent(id: number): Promise<void> {
    try {
      const parent = await firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`));
      this.parentDetail.set(parent);
      if (this.categoryId() === null) {
        this.categoryId.set(parent.category_id);
      }
    } catch {
      this.parentLoadFailed.set(true);
    }
  }

  private async loadSource(): Promise<void> {
    const seq = ++this.sourceSeq;
    const id = this.sourceId();
    const previous = this.sourceDetail();
    this.sourceDetail.set(null);
    this.sourceLoadFailed.set(false);
    if (previous && this.descriptionFromSource && this.description() === (previous.description ?? '')) {
      this.description.set('');
    }
    if (id === null) {
      this.added.set([]);
      return;
    }
    const summary = this.allComps().find((comp) => comp.id === id);
    if (summary && this.categoryId() === null) {
      this.categoryId.set(summary.category_id);
    }
    try {
      const detail = await firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`));
      if (seq !== this.sourceSeq) return;
      this.sourceDetail.set(detail);
      this.added.set(addedFromEntries(detail.builds));
      if (this.descriptionFromSource && !this.description().trim()) {
        this.description.set(detail.description ?? '');
      }
    } catch {
      if (seq === this.sourceSeq) {
        this.sourceLoadFailed.set(true);
      }
    }
  }

  // ---- private helpers --------------------------------------------------------

  private compOptions(comps: readonly CompSummary[]): SearchableSelectOption[] {
    const locale = this.translate.locale();
    return [...comps]
      .sort((left, right) => left.name.localeCompare(right.name, locale) || right.version - left.version)
      .map((comp) => ({
        id: String(comp.id),
        label: `${comp.name} v${comp.version}`,
        hint: `${comp.category_name ?? this.t('comps.noCategory')} · ${comp.created_by_username}`,
      }));
  }

  private message(error: CompDraftError): string {
    switch (error.field) {
      case 'name':
        return error.code === 'tooLong'
          ? this.t('compDetail.validation.nameLong', { max: MAX_COMP_NAME_LENGTH })
          : error.code === 'taken'
            ? this.t('compDetail.validation.nameTaken')
            : this.t('compCreate.err.name');
      case 'category':
        return this.t('compCreate.err.category');
      case 'parent':
        return this.t('compCreate.err.parent');
      case 'builds':
        return this.t('compCreate.err.builds');
    }
  }

  private focusErrorSummary(): void {
    const focus = (): void => document.getElementById('comp-error-summary')?.focus();
    if (document.getElementById('comp-error-summary')) {
      focus();
    } else {
      afterNextRender(focus, { injector: this.injector });
    }
  }
}

function numberOrNull(value: string | null): number | null {
  if (value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
