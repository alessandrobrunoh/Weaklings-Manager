import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  PendingTasks,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  CreateSplitRequest,
  EventDetailView,
  EventView,
  MatchedParticipant,
  OcrResult,
  PaginatedData,
  SplitDetail,
  SplitIsland,
  SplitKpiSummary,
  SplitPreview,
  UserProfile,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { BuffChips } from '../../shared/components/buff-chips/buff-chips';
import {
  type BuffChipItem,
  formatSignedAmount,
  splitBuffChips,
} from '../../shared/components/buff-chips/buff-format';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { Icon } from '../../shared/components/icon/icon';
import { PageHeader } from '../../shared/components/page-header/page-header';
import {
  SearchDialog,
  type SearchDialogOption,
} from '../../shared/components/search-dialog/search-dialog';
import { participantShares, redistributedTotal } from './split-buffs';
import { locationFee, locationKind, locationPlace } from './split-location';
import {
  type SplitParticipantDraft,
  addCurrentUserToParticipants,
  evenParticipantWeight,
  parsePercentageInput,
  participantWeightsAreValid,
  redistributeWeights,
  toDraftParticipants,
} from './split-weights';

/** Fields that can carry an inline validation message. */
export type SplitCreateField = 'title' | 'fee' | 'marketTax' | 'participants';

interface SplitCreateFieldMeta {
  /** DOM id of the control, used to move focus from the summary. */
  readonly id: string;
  readonly label: TranslationKey;
}

const CREATE_FIELDS: Readonly<Record<SplitCreateField, SplitCreateFieldMeta>> = {
  title: { id: 'split-title', label: 'common.name' },
  fee: { id: 'split-fee', label: 'splits.fee' },
  marketTax: { id: 'split-market-tax', label: 'splits.market_tax' },
  participants: { id: 'split-roster', label: 'splits.participants' },
};

/** Visual and focus order of the validated fields. */
const CREATE_FIELD_ORDER: readonly SplitCreateField[] = ['title', 'fee', 'marketTax', 'participants'];

interface SplitCreateFieldError {
  readonly field: SplitCreateField;
  readonly label: TranslationKey;
  readonly message: string;
}

interface SplitBagDraft {
  readonly key: number;
  readonly amount: number;
}

/** One roster row with what completing the split now would pay. */
export interface SplitCreateRosterRow {
  readonly participant: SplitParticipantDraft;
  /** Silver credited on completion, rounded like the payout. */
  readonly share: number;
  /** Effective (buffed) weight over the sum of every effective weight, in percent. */
  readonly poolPct: number;
  readonly buffs: readonly BuffChipItem[];
  /** Share gained or given up because of buffs; `null` when nobody has one. */
  readonly buffDelta: number | null;
}

/** Wait after the last change before asking the server for the preview. */
const PREVIEW_DEBOUNCE_MS = 350;

/**
 * Create a split (`/splits/new`): four numbered steps (what, where, how much, who) beside a sticky
 * summary of the money flow with the one Create action under it.
 *
 * The guild fee and the market tax come from the guild settings and are read-only unless the
 * member holds `splits.fees.edit`; the request only carries them then (the server ignores them
 * otherwise). Shares, effective percentages and buff chips come from `POST /api/splits/preview`,
 * which runs the payout code itself, so what the roster shows is what completing the split pays.
 * Until it answers (or if it fails) the shares are computed locally without buffs.
 */
@Component({
  selector: 'app-split-create',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BuffChips, EmptyState, Icon, PageHeader, SearchDialog],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .sc-layout {
      display: grid;
      gap: 2rem;
      align-items: start;
    }
    @media (min-width: 64rem) {
      .sc-layout {
        grid-template-columns: minmax(0, 1fr) minmax(18rem, 22.5rem);
        gap: 3rem;
      }
      .sc-side {
        position: sticky;
        top: 1.5rem;
      }
    }
    .sc-form {
      display: grid;
      gap: 2.25rem;
      min-inline-size: 0;
    }
    .sc-step {
      display: grid;
      gap: 1rem;
      min-inline-size: 0;
    }
    .sc-step__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 1rem;
    }
    .sc-step__title {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin: 0;
      font-size: 1.25rem;
      font-weight: 700;
      line-height: 1.3;
      color: var(--color-text-heading);
    }
    .sc-step__num {
      display: inline-grid;
      place-items: center;
      flex-shrink: 0;
      inline-size: 1.75rem;
      block-size: 1.75rem;
      border-radius: var(--radius-full);
      background: var(--color-surface-2);
      font-size: 0.8125rem;
      font-weight: 700;
      color: var(--color-text-secondary);
    }
    .sc-step__actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    /* Card pickers (location and tab): pressed buttons. */
    .sc-cards {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
    }
    .sc-cards--tabs {
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
    }
    .sc-card {
      display: grid;
      gap: 0.375rem;
      align-content: start;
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
    .sc-card:hover {
      background: var(--color-surface-2);
    }
    .sc-card:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .sc-card--on {
      background: color-mix(in oklab, var(--color-primary) 12%, var(--color-surface));
      box-shadow: inset 0 0 0 2px var(--color-primary);
      color: var(--color-text);
    }
    .sc-card--on:hover {
      background: color-mix(in oklab, var(--color-primary) 16%, var(--color-surface));
    }
    .sc-card--on .sc-card__icon {
      color: var(--color-primary);
    }
    .sc-card__name {
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .sc-card__meta {
      font-size: 0.875rem;
      font-weight: 500;
    }
    .sc-card__meta--warn {
      color: var(--color-warning);
    }

    .sc-row {
      display: grid;
      gap: 0.75rem;
    }
    @media (min-width: 40rem) {
      .sc-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .sc-field {
      display: grid;
      gap: 0.375rem;
      align-content: start;
      min-inline-size: 0;
    }
    .sc-label {
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--color-text);
    }
    .sc-label__optional {
      font-weight: 500;
      color: var(--color-text-secondary);
    }
    .sc-suffix {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .sc-suffix .input {
      flex: 1 1 auto;
      min-inline-size: 0;
    }
    .sc-suffix__unit {
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--color-text-secondary);
    }
    .sc-hint,
    .sc-note {
      margin: 0;
      font-size: 0.8125rem;
      line-height: 1.45;
      color: var(--color-text-secondary);
    }
    .sc-note {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
    }
    .sc-note app-icon,
    .sc-error app-icon {
      flex-shrink: 0;
      margin-block-start: 0.1875rem;
    }
    .sc-note--warn {
      color: var(--color-warning);
    }
    .sc-error {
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

    /* Linked event. */
    .sc-event {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem;
      padding: 0.875rem 1rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
    }
    .sc-event__icon {
      flex-shrink: 0;
      color: var(--color-text-secondary);
    }
    .sc-event__text {
      flex: 1 1 12rem;
      min-inline-size: 0;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .sc-event__text--empty {
      font-weight: 500;
      color: var(--color-text-secondary);
    }

    /* Read-only fees. */
    .sc-locked {
      display: grid;
      gap: 0.5rem;
      padding: 0.875rem 1rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
    }
    .sc-locked__row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 1rem;
      margin: 0;
      font-size: 0.9375rem;
    }
    .sc-locked__label {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      color: var(--color-text-secondary);
    }
    .sc-locked__value {
      font-weight: 700;
    }

    /* Bags. */
    .sc-bags {
      display: grid;
      gap: 0.5rem;
    }
    .sc-bag {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .sc-bag .input {
      flex: 1 1 auto;
      min-inline-size: 0;
    }

    /* Roster. */
    .sc-ocr {
      display: grid;
      gap: 0.75rem;
      padding: 1rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
    }
    .sc-ocr__actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .sc-roster {
      display: grid;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sc-roster:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
      border-radius: var(--radius-cards);
    }
    .sc-person {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 0.5rem 1rem;
      align-items: center;
      padding: 0.75rem 1rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
    }
    .sc-person__who {
      display: grid;
      gap: 0.25rem;
      min-inline-size: 0;
    }
    .sc-person__name {
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    .sc-person__meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.75rem;
      font-size: 0.8125rem;
      color: var(--color-text-secondary);
    }
    .sc-person__share {
      font-weight: 700;
      color: var(--color-success);
    }
    .sc-person__delta--up {
      color: var(--color-success);
    }
    .sc-person__delta--down {
      color: var(--color-text-secondary);
    }
    .sc-person__controls {
      display: flex;
      align-items: center;
      gap: 0.375rem;
    }
    .sc-person__weight {
      inline-size: 5.5rem;
      text-align: end;
    }
    .sc-person__buffs {
      grid-column: 1 / -1;
    }

    .sc-summary {
      display: grid;
      gap: 0.375rem;
      padding: 0.75rem 1rem;
      border: 1px solid color-mix(in oklab, var(--color-error) 45%, transparent);
      border-radius: var(--radius-cards);
      background: var(--color-error-container);
      color: var(--color-text);
    }
    .sc-summary:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .sc-summary__title {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
      font-size: 0.875rem;
      font-weight: 700;
    }
    .sc-summary__list {
      display: grid;
      gap: 0.125rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sc-summary__link {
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
    .sc-summary__link:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    /* Summary column. */
    .sc-side {
      display: grid;
      gap: 1rem;
    }
    .sc-eyebrow {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      color: var(--color-text-tertiary);
    }
    .sc-flow {
      display: grid;
      gap: 0.75rem;
      padding: 1.5rem;
      border-radius: var(--radius-dialogs);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px var(--color-border);
    }
    .sc-flow__title {
      margin: 0;
      font-size: 1.25rem;
      font-weight: 800;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .sc-flow__title--empty {
      color: var(--color-text-tertiary);
    }
    .sc-flow__meta {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .sc-flow__lines {
      display: grid;
      gap: 0.375rem;
      margin: 0;
    }
    .sc-flow__line {
      display: flex;
      justify-content: space-between;
      gap: 1rem;
      font-size: 0.875rem;
    }
    .sc-flow__line dt {
      color: var(--color-text-secondary);
    }
    .sc-flow__line dd {
      margin: 0;
      font-weight: 600;
    }
    .sc-flow__net {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 1rem;
      padding-block-start: 0.75rem;
      border-block-start: 1px solid var(--color-border);
    }
    .sc-flow__net-label {
      font-weight: 600;
    }
    .sc-flow__net-value {
      font-size: 1.5rem;
      font-weight: 800;
      color: var(--color-success);
    }
    .sc-submit {
      inline-size: 100%;
      justify-content: center;
    }
  `,
  template: `
    <app-page-header
      [title]="t('splits.new')"
      [backLink]="['/splits']"
      [backLabel]="t('nav.splits')"
      [actions]="false"
    />

    <div class="sc-layout">
      <form id="create-split-form" class="sc-form" novalidate (submit)="onSubmit($event)">
        @if (submitAttempted() && errorList().length > 0) {
          <section id="split-error-summary" class="sc-summary" tabindex="-1" aria-labelledby="split-error-summary-title">
            <p id="split-error-summary-title" class="sc-summary__title">
              <app-icon name="alert" size="1rem" />
              {{ t('splits.create.errorSummary') }}
            </p>
            <ul class="sc-summary__list">
              @for (item of errorList(); track item.field) {
                <li>
                  <button type="button" class="sc-summary__link" (click)="focusField(item.field)">
                    {{ t(item.label) }}: {{ item.message }}
                  </button>
                </li>
              }
            </ul>
          </section>
        }

        <!-- 1. What -->
        <section class="sc-step" aria-labelledby="sc-step-what">
          <h2 id="sc-step-what" class="sc-step__title">
            <span class="sc-step__num" aria-hidden="true">1</span>
            {{ t('splits.create.step.what') }}
          </h2>
          <div class="sc-field">
            <label class="sc-label" for="split-title">{{ t('common.name') }}</label>
            <input
              id="split-title"
              class="input"
              type="text"
              required
              autocomplete="off"
              [placeholder]="t('splits.create.namePlaceholder')"
              [value]="draftTitle()"
              [attr.aria-invalid]="errorFor('title') ? 'true' : null"
              [attr.aria-describedby]="describedBy('title')"
              (input)="onTitleInput($event)"
              (blur)="markTouched('title')"
            />
            @if (errorFor('title'); as message) {
              <p [id]="errorId('title')" class="sc-error">
                <app-icon name="alert" size="0.875rem" />
                <span>{{ message }}</span>
              </p>
            }
          </div>
          <div class="sc-field">
            <span id="split-event-label" class="sc-label">
              {{ t('splits.event_linked') }}
              <span class="sc-label__optional">({{ t('common.optional') }})</span>
            </span>
            <div class="sc-event" role="group" aria-labelledby="split-event-label" aria-describedby="split-event-hint">
              <app-icon class="sc-event__icon" name="swords" size="1.125rem" />
              <span class="sc-event__text" [class.sc-event__text--empty]="!draftEventId()">
                {{ draftEventTitle() || t('splits.no_event') }}
              </span>
              <button type="button" class="btn btn--soft btn--sm" (click)="openEventSearch()">
                <app-icon name="link" size="0.875rem" />
                {{ t('splits.link_event') }}
              </button>
              @if (draftEventId()) {
                <button type="button" class="btn btn--ghost btn--sm" (click)="unlinkEvent()">
                  <app-icon name="close" size="0.875rem" />
                  {{ t('splits.unlink_event') }}
                </button>
              }
            </div>
            <p id="split-event-hint" class="sc-hint">{{ t('splits.create.eventHint') }}</p>
          </div>
        </section>

        <!-- 2. Where -->
        <section class="sc-step" aria-labelledby="sc-step-where">
          <h2 id="sc-step-where" class="sc-step__title">
            <span class="sc-step__num" aria-hidden="true">2</span>
            {{ t('splits.create.step.where') }}
          </h2>
          @if (islands().length === 0) {
            <p class="sc-note sc-note--warn">
              <app-icon name="alert" size="0.875rem" />
              <span>{{ t('splits.catalog.empty') }}</span>
            </p>
          } @else {
            <div id="split-island" class="sc-cards" role="group" aria-labelledby="sc-step-where">
              <button
                type="button"
                class="sc-card"
                [class.sc-card--on]="!draftIslandId()"
                [attr.aria-pressed]="!draftIslandId()"
                (click)="pickIsland('')"
              >
                <app-icon class="sc-card__icon" name="hourglass" size="1.25rem" />
                <span class="sc-card__name">{{ t('splits.create.noLocation') }}</span>
                <span class="sc-card__meta">{{ t('splits.create.noLocationMeta') }}</span>
              </button>
              @for (island of islands(); track island.id) {
                <button
                  type="button"
                  class="sc-card"
                  [class.sc-card--on]="draftIslandId() === islandKey(island)"
                  [attr.aria-pressed]="draftIslandId() === islandKey(island)"
                  (click)="pickIsland(islandKey(island))"
                >
                  <app-icon class="sc-card__icon" [name]="islandIcon(island)" size="1.25rem" />
                  <span class="sc-card__name">{{ island.name }}</span>
                  <span class="sc-card__meta">{{ islandPlace(island) }}</span>
                </button>
              }
            </div>
            @if (draftIsland(); as island) {
              <div class="sc-field">
                <span id="split-tab-label" class="sc-label">{{ t('splits.tab') }}</span>
                @if (draftTabs().length === 0) {
                  <p class="sc-hint">{{ t('splits.create.tabsEmpty') }}</p>
                } @else {
                  <div id="split-tab" class="sc-cards sc-cards--tabs" role="group" aria-labelledby="split-tab-label">
                    @for (tab of draftTabs(); track tab.id) {
                      <button
                        type="button"
                        class="sc-card"
                        [class.sc-card--on]="draftTabId() === tab.id"
                        [attr.aria-pressed]="draftTabId() === tab.id"
                        (click)="pickTab(tab.id)"
                      >
                        <span class="sc-card__name">{{ tab.name }}</span>
                        @if (tab.occupied) {
                          <span class="sc-card__meta sc-card__meta--warn">{{ t('tabs.occupied') }}</span>
                        }
                      </button>
                    }
                  </div>
                }
              </div>
            }
            <p class="sc-hint">{{ t('splits.tab_optional_hint') }}</p>
          }
        </section>

        <!-- 3. How much -->
        <section class="sc-step" aria-labelledby="sc-step-amounts">
          <h2 id="sc-step-amounts" class="sc-step__title">
            <span class="sc-step__num" aria-hidden="true">3</span>
            {{ t('splits.create.step.amounts') }}
          </h2>
          <div class="sc-row">
            <div class="sc-field">
              <label class="sc-label" for="split-estimated">{{ t('splits.estimated') }}</label>
              <input
                id="split-estimated"
                class="input num"
                type="number"
                min="0"
                step="1"
                inputmode="numeric"
                [value]="draftEstimated()"
                (input)="onEstimatedInput($event)"
              />
            </div>
            <div class="sc-field">
              <label class="sc-label" for="split-repair">{{ t('splits.repair_cost') }}</label>
              <input
                id="split-repair"
                class="input num"
                type="number"
                min="0"
                step="1"
                inputmode="numeric"
                [value]="draftRepair()"
                (input)="onRepairInput($event)"
              />
            </div>
          </div>

          <div class="sc-field">
            <div class="sc-step__head">
              <span id="split-bags-label" class="sc-label">{{ t('splits.bags_value') }}</span>
              <button type="button" class="btn btn--soft btn--sm" (click)="addBag()">
                <app-icon name="plus" size="0.875rem" />
                {{ t('splits.add_bag') }}
              </button>
            </div>
            <div class="sc-bags" role="group" aria-labelledby="split-bags-label">
              @for (bag of draftBagRows(); track bag.key; let index = $index) {
                <div class="sc-bag">
                  <input
                    class="input num"
                    type="number"
                    min="0"
                    step="1"
                    inputmode="numeric"
                    [id]="'split-bag-' + bag.key"
                    [value]="bag.amount"
                    [attr.aria-label]="t('splits.create.bagLabel', { n: index + 1 })"
                    (input)="onBagInput(bag.key, $event)"
                  />
                  <button
                    type="button"
                    class="btn btn--ghost btn--sm"
                    [attr.aria-label]="t('splits.remove_bag')"
                    (click)="removeBag(bag.key)"
                  >
                    <app-icon name="close" size="0.875rem" />
                  </button>
                </div>
              } @empty {
                <p class="sc-hint">{{ t('splits.bags_empty') }}</p>
              }
            </div>
          </div>

          @if (feesEditable()) {
            <div class="sc-row">
              <div class="sc-field">
                <label class="sc-label" for="split-fee">{{ t('splits.fee') }}</label>
                <div class="sc-suffix">
                  <input
                    id="split-fee"
                    class="input num"
                    type="text"
                    inputmode="decimal"
                    autocomplete="off"
                    [value]="draftFeeInput()"
                    [attr.aria-invalid]="errorFor('fee') ? 'true' : null"
                    [attr.aria-describedby]="describedBy('fee', 'split-fee-hint')"
                    (input)="onFeeInput($event)"
                    (blur)="markTouched('fee')"
                  />
                  <span class="sc-suffix__unit" aria-hidden="true">%</span>
                </div>
                <p id="split-fee-hint" class="sc-hint">{{ t('splits.create.feeEditableHint') }}</p>
                @if (errorFor('fee'); as message) {
                  <p [id]="errorId('fee')" class="sc-error">
                    <app-icon name="alert" size="0.875rem" />
                    <span>{{ message }}</span>
                  </p>
                }
              </div>
              <div class="sc-field">
                <label class="sc-label" for="split-market-tax">{{ t('splits.market_tax') }}</label>
                <div class="sc-suffix">
                  <input
                    id="split-market-tax"
                    class="input num"
                    type="text"
                    inputmode="decimal"
                    autocomplete="off"
                    [value]="draftMarketTaxInput()"
                    [attr.aria-invalid]="errorFor('marketTax') ? 'true' : null"
                    [attr.aria-describedby]="describedBy('marketTax', 'split-market-tax-hint')"
                    (input)="onMarketTaxInput($event)"
                    (blur)="markTouched('marketTax')"
                  />
                  <span class="sc-suffix__unit" aria-hidden="true">%</span>
                </div>
                <p id="split-market-tax-hint" class="sc-hint">{{ t('splits.market_tax_hint') }}</p>
                @if (errorFor('marketTax'); as message) {
                  <p [id]="errorId('marketTax')" class="sc-error">
                    <app-icon name="alert" size="0.875rem" />
                    <span>{{ message }}</span>
                  </p>
                }
              </div>
            </div>
          } @else {
            <div class="sc-locked" role="group" aria-labelledby="split-fees-locked-label" aria-describedby="split-fees-locked-hint">
              <span id="split-fees-locked-label" class="sr-only">{{ t('splits.create.feesLockedLabel') }}</span>
              <p class="sc-locked__row">
                <span class="sc-locked__label">
                  <app-icon name="lock" size="0.875rem" />
                  {{ t('splits.fee') }}
                </span>
                <span id="split-fee" class="sc-locked__value num">{{ formatPercent(effectiveFee()) }}</span>
              </p>
              <p class="sc-locked__row">
                <span class="sc-locked__label">
                  <app-icon name="lock" size="0.875rem" />
                  {{ t('splits.market_tax') }}
                </span>
                <span id="split-market-tax" class="sc-locked__value num">{{ formatPercent(effectiveMarketTax()) }}</span>
              </p>
              <p id="split-fees-locked-hint" class="sc-hint">{{ t('splits.create.feesLocked') }}</p>
            </div>
          }
        </section>

        <!-- 4. Who -->
        <section class="sc-step" aria-labelledby="sc-step-who">
          <div class="sc-step__head">
            <h2 id="sc-step-who" class="sc-step__title">
              <span class="sc-step__num" aria-hidden="true">4</span>
              {{ t('splits.create.step.who') }}
            </h2>
            <div class="sc-step__actions">
              @if (participants().length > 1) {
                <button type="button" class="btn btn--soft btn--sm" (click)="distributeEvenly()">
                  {{ t('splits.distribute_evenly') }}
                </button>
              }
              <button type="button" class="btn btn--soft btn--sm" (click)="showParticipantSearch.set(true)">
                <app-icon name="plus" size="0.875rem" />
                {{ t('splits.add_participant') }}
              </button>
              @if (participants().length > 0) {
                <button type="button" class="btn btn--ghost btn--sm" (click)="clearParticipants()">
                  {{ t('splits.clear_roster') }}
                </button>
              }
            </div>
          </div>

          <div class="sc-ocr">
            <div class="sc-field">
              <label class="sc-label" for="split-names">{{ t('splits.ocr_names') }}</label>
              <textarea
                id="split-names"
                class="textarea num"
                rows="3"
                [placeholder]="t('splits.create.rosterPlaceholder')"
                [value]="rawNames()"
                aria-describedby="split-names-hint"
                (input)="onRawNamesInput($event)"
              ></textarea>
              <p id="split-names-hint" class="sc-hint">{{ t('splits.create.screenshotHint') }}</p>
            </div>
            <div class="sc-ocr__actions">
              <button
                type="button"
                class="btn btn--soft btn--sm"
                [disabled]="matching()"
                [attr.aria-busy]="matching() ? 'true' : null"
                (click)="pickScreenshot()"
              >
                <app-icon name="image" size="0.875rem" />
                {{ t('splits.create.uploadScreenshot') }}
              </button>
              <button
                type="button"
                class="btn btn--soft btn--sm"
                [disabled]="matching() || !rawNames().trim()"
                (click)="matchParticipants()"
              >
                <app-icon name="scan" size="0.875rem" />
                {{ matching() ? t('common.loading') : t('splits.create.matchNames') }}
              </button>
            </div>
          </div>

          @if (participants().length === 0) {
            <div id="split-roster" tabindex="-1" [attr.aria-describedby]="describedBy('participants')">
              <app-empty-state [message]="t('splits.roster_empty')" icon="users" />
            </div>
          } @else {
            <ul
              id="split-roster"
              class="sc-roster"
              tabindex="-1"
              [attr.aria-label]="t('splits.participants')"
              [attr.aria-describedby]="describedBy('participants', 'split-roster-note')"
            >
              @for (row of rosterRows(); track row.participant.user_id) {
                <li class="sc-person">
                  <div class="sc-person__who">
                    <span class="sc-person__name">{{ row.participant.username }}</span>
                    <span class="sc-person__meta">
                      @if (row.participant.raw_name !== row.participant.username) {
                        <span>{{ row.participant.raw_name }}</span>
                      }
                      <span class="sc-person__share num">{{ formatAmount(row.share) }}</span>
                      <span>{{ t('splits.create.poolShare', { pct: formatPct(row.poolPct) }) }}</span>
                      @if (row.buffDelta; as delta) {
                        <span
                          class="num"
                          [class.sc-person__delta--up]="delta > 0"
                          [class.sc-person__delta--down]="delta < 0"
                        >
                          {{ t('splits.create.buffDelta', { amount: formatSigned(delta) }) }}
                        </span>
                      }
                    </span>
                  </div>
                  <div class="sc-person__controls">
                    <input
                      class="input num sc-person__weight"
                      type="number"
                      min="0.01"
                      step="0.01"
                      [value]="row.participant.weight"
                      [attr.aria-label]="t('splits.detail.weightLabel', { name: row.participant.username })"
                      (input)="onWeightInput(row.participant.user_id, $event)"
                    />
                    <span class="sc-suffix__unit" aria-hidden="true">%</span>
                    <button
                      type="button"
                      class="btn btn--ghost btn--sm"
                      [attr.aria-label]="t('splits.create.removeNamed', { name: row.participant.username })"
                      (click)="removeParticipant(row.participant.user_id)"
                    >
                      <app-icon name="close" size="0.875rem" />
                    </button>
                  </div>
                  @if (row.buffs.length > 0) {
                    <app-buff-chips
                      class="sc-person__buffs"
                      [buffs]="row.buffs"
                      [ariaLabel]="t('splits.buffs.listLabel', { name: row.participant.username })"
                    />
                  }
                </li>
              }
            </ul>
          }
          @if (errorFor('participants'); as message) {
            <p [id]="errorId('participants')" class="sc-error">
              <app-icon name="alert" size="0.875rem" />
              <span>{{ message }}</span>
            </p>
          }
          @if (participants().length > 0) {
            <p id="split-roster-note" class="sc-note" [class.sc-note--warn]="previewFailed()" aria-live="polite">
              <app-icon [name]="previewFailed() ? 'alert' : 'info'" size="0.875rem" />
              <span>{{ previewFailed() ? t('splits.create.previewOffline') : t('splits.create.previewNote') }}</span>
            </p>
          }
        </section>
      </form>

      <aside class="sc-side" aria-labelledby="sc-summary-label">
        <p id="sc-summary-label" class="sc-eyebrow">{{ t('splits.create.summaryLabel') }}</p>
        <div class="sc-flow">
          <p class="sc-flow__title" [class.sc-flow__title--empty]="!draftTitle().trim()">
            {{ draftTitle().trim() || t('splits.create.untitled') }}
          </p>
          <p class="sc-flow__meta">{{ summaryMeta() }}</p>
          <dl class="sc-flow__lines">
            <div class="sc-flow__line">
              <dt>{{ t('splits.estimated') }}</dt>
              <dd class="num">{{ formatAmount(draftEstimated()) }}</dd>
            </div>
            <div class="sc-flow__line">
              <dt>{{ t('splits.market_tax') }} ({{ formatPercent(effectiveMarketTax()) }})</dt>
              <dd class="num">{{ formatSigned(-marketTaxAmount()) }}</dd>
            </div>
            <div class="sc-flow__line">
              <dt>{{ t('splits.repair_cost') }}</dt>
              <dd class="num">{{ formatSigned(-draftRepair()) }}</dd>
            </div>
            <div class="sc-flow__line">
              <dt>{{ t('splits.bags_value') }}</dt>
              <dd class="num">{{ formatSigned(draftBags()) }}</dd>
            </div>
            <div class="sc-flow__line">
              <dt>{{ t('splits.fee') }} ({{ formatPercent(effectiveFee()) }})</dt>
              <dd class="num">{{ formatSigned(-feeAmount()) }}</dd>
            </div>
          </dl>
          <div class="sc-flow__net">
            <span class="sc-flow__net-label">{{ t('splits.net_value') }}</span>
            <span class="sc-flow__net-value num">{{ formatAmount(netValue()) }}</span>
          </div>
          @if (redistributed() > 0) {
            <p class="sc-flow__meta">{{ t('splits.buffs.redistributed', { amount: formatAmount(redistributed()) }) }}</p>
            <p class="sc-hint">{{ t('splits.buffs.explainer') }}</p>
          }
        </div>
        <button
          type="submit"
          form="create-split-form"
          class="btn btn--primary btn--lg sc-submit"
          [disabled]="saving()"
          [attr.aria-busy]="saving() ? 'true' : null"
        >
          <app-icon name="arrow-right" size="1.125rem" />
          {{ saving() ? t('splits.create.creating') : t('splits.create.submit') }}
        </button>
        <p class="sc-hint">{{ t('splits.create.submitHint') }}</p>
      </aside>
    </div>

    @if (showEventSearch()) {
      <app-search-dialog
        [title]="t('splits.link_event')"
        [options]="eventSearchOptions()"
        [loading]="eventSearchLoading()"
        [showDateFilters]="true"
        (filterChange)="onEventSearchFilter($event)"
        (select)="onEventSelect($event)"
        (close)="showEventSearch.set(false)"
      />
    }

    @if (showParticipantSearch()) {
      <app-search-dialog
        [title]="t('splits.add_participant')"
        [placeholder]="t('splits.search_users')"
        [options]="participantSearchOptions()"
        [loading]="searchingRoster()"
        (filterChange)="onParticipantSearchFilter($event)"
        (select)="onParticipantSelect($event)"
        (close)="showParticipantSearch.set(false)"
      />
    }
  `,
})
export class SplitCreatePage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly kpi = signal<SplitKpiSummary | null>(null);
  protected readonly islands = signal<SplitIsland[]>([]);
  protected readonly saving = signal(false);
  protected readonly matching = signal(false);

  protected readonly draftTitle = signal('');
  protected readonly draftEventId = signal<number | null>(null);
  protected readonly draftEventTitle = signal('');
  protected readonly draftIslandId = signal('');
  protected readonly draftTabId = signal<number | null>(null);
  protected readonly draftEstimated = signal(0);
  protected readonly draftRepair = signal(0);
  protected readonly draftBagRows = signal<SplitBagDraft[]>([]);
  protected readonly draftFeeInput = signal('');
  protected readonly draftMarketTaxInput = signal('');
  /** Once typed, the fee stops following the guild defaults and the picked location. */
  private feeEdited = false;
  private marketTaxEdited = false;
  protected readonly rawNames = signal('');
  protected readonly participants = signal<SplitParticipantDraft[]>([]);
  private readonly weightsCustomized = signal(false);
  private nextBagKey = 1;

  protected readonly showEventSearch = signal(false);
  protected readonly eventSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly eventSearchLoading = signal(false);
  private eventSearchRequest = 0;

  protected readonly showParticipantSearch = signal(false);
  protected readonly participantSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly searchingRoster = signal(false);
  private participantSearchRequest = 0;

  /** Last server preview, keyed by the request it answers. */
  private readonly preview = signal<{ readonly key: string; readonly data: SplitPreview } | null>(null);
  protected readonly previewFailed = signal(false);
  private previewRequest = 0;

  /** Set by the first submit attempt; from then on every field error is shown live. */
  protected readonly submitAttempted = signal(false);
  private readonly touched = signal<ReadonlySet<SplitCreateField>>(new Set());

  /** Typing a fee or a market tax needs `splits.fees.edit`; otherwise the guild settings apply. */
  protected readonly feesEditable = computed(() => this.auth.hasPermission('splits.fees.edit'));

  protected readonly draftIsland = computed(
    () => this.islands().find((island) => this.islandKey(island) === this.draftIslandId()) ?? null,
  );
  protected readonly draftTabs = computed(() => this.draftIsland()?.tabs ?? []);
  protected readonly draftBags = computed(() =>
    this.draftBagRows().reduce((sum, bag) => sum + (Number(bag.amount) || 0), 0),
  );

  /** The guild fee of the picked location, or the guild default: what the server applies. */
  private readonly guildFee = computed(() => {
    const kpi = this.kpi();
    const island = this.draftIsland();
    const tabFee = island && this.draftTabId() !== null ? locationFee(kpi, locationKind(island)) : null;
    return toNumber(tabFee ?? kpi?.default_split_fee);
  });
  private readonly guildMarketTax = computed(() => toNumber(this.kpi()?.default_market_tax));

  private readonly typedFee = computed(() => parsePercentageInput(this.draftFeeInput()));
  private readonly typedMarketTax = computed(() => parsePercentageInput(this.draftMarketTaxInput()));
  private readonly feeValid = computed(() => isPercent(this.typedFee()));
  private readonly marketTaxValid = computed(() => isPercent(this.typedMarketTax()));

  /** The preview answering the current draft, or `null` while it is stale or loading. */
  private readonly currentPreview = computed(() => {
    const preview = this.preview();
    const body = this.previewBody();
    return preview && body && preview.key === JSON.stringify(body) ? preview.data : null;
  });

  protected readonly effectiveFee = computed(() => {
    if (this.feesEditable()) return this.typedFee() ?? 0;
    const preview = this.currentPreview();
    return preview ? toNumber(preview.fee) : this.guildFee();
  });
  protected readonly effectiveMarketTax = computed(() => {
    if (this.feesEditable()) return this.typedMarketTax() ?? 0;
    const preview = this.currentPreview();
    return preview ? toNumber(preview.market_tax) : this.guildMarketTax();
  });

  /** Silver the seller pays the market on the loot (repairs and bags are not taxed). */
  protected readonly marketTaxAmount = computed(
    () => (Math.max(0, this.draftEstimated()) * this.effectiveMarketTax()) / 100,
  );
  /** Loot after market tax, minus repairs, plus bags: the base the guild fee applies to. */
  private readonly valueBeforeFee = computed(
    () => this.draftEstimated() - this.marketTaxAmount() - this.draftRepair() + this.draftBags(),
  );
  protected readonly feeAmount = computed(
    () => (Math.max(0, this.valueBeforeFee()) * this.effectiveFee()) / 100,
  );
  protected readonly netValue = computed(() => {
    const preview = this.currentPreview();
    if (preview) return toNumber(preview.net_value);
    return Math.max(0, Math.round(this.valueBeforeFee() * (1 - this.effectiveFee() / 100) * 100) / 100);
  });

  /** Roster with the server's shares and buffs when the preview is current, else a local split. */
  protected readonly rosterRows = computed<readonly SplitCreateRosterRow[]>(() => {
    const preview = this.currentPreview();
    const participants = this.participants();
    if (preview) {
      const byUser = new Map(preview.participants.map((row) => [row.user_id, row]));
      const totalEffective = preview.participants.reduce((sum, row) => sum + toNumber(row.effective_weight), 0);
      return participants.map((participant) => {
        const row = byUser.get(participant.user_id);
        const effective = row ? toNumber(row.effective_weight) : participant.weight;
        return {
          participant,
          share: row ? toNumber(row.share_amount) : 0,
          poolPct: totalEffective > 0 ? (effective / totalEffective) * 100 : 0,
          buffs: splitBuffChips(row?.buffs),
          buffDelta: row?.buff_delta == null ? null : toNumber(row.buff_delta),
        };
      });
    }
    const shares = participantShares(
      this.netValue(),
      participants.map((participant) => ({ user_id: participant.user_id, weight: participant.weight })),
    );
    const total = participants.reduce((sum, participant) => sum + participant.weight, 0);
    return participants.map((participant) => ({
      participant,
      share: shares.get(participant.user_id) ?? 0,
      poolPct: total > 0 ? (participant.weight / total) * 100 : 0,
      buffs: [],
      buffDelta: null,
    }));
  });

  protected readonly redistributed = computed(() =>
    redistributedTotal(this.rosterRows().map((row) => row.buffDelta)),
  );

  /** "Lymhurst · Island · Tab · 5 participants" under the title in the summary. */
  protected readonly summaryMeta = computed(() => {
    const parts: string[] = [];
    const island = this.draftIsland();
    if (island) {
      parts.push(`${this.islandPlace(island)} · ${island.name}`);
      const tab = this.draftTabs().find((item) => item.id === this.draftTabId());
      if (tab) parts.push(tab.name);
    } else {
      parts.push(this.t('splits.create.noLocation'));
    }
    parts.push(this.t('splits.create.participantCount', { count: this.participants().length }));
    return parts.join(' · ');
  });

  /** Validation message per invalid field; empty when the split can be created. */
  protected readonly fieldErrors = computed<Partial<Record<SplitCreateField, string>>>(() => {
    const errors: Partial<Record<SplitCreateField, string>> = {};
    if (!this.draftTitle().trim()) {
      errors.title = this.t('validation.required');
    }
    if (this.feesEditable()) {
      if (!this.feeValid()) errors.fee = this.t('splits.fee_invalid');
      if (!this.marketTaxValid()) errors.marketTax = this.t('splits.market_tax_invalid');
    }
    const participants = this.participants();
    if (participants.length === 0) {
      errors.participants = this.t('splits.create.rosterRequired');
    } else if (!participantWeightsAreValid(participants.map((participant) => participant.weight))) {
      errors.participants = this.t('splits.weight_sum_invalid');
    }
    return errors;
  });

  protected readonly errorList = computed<readonly SplitCreateFieldError[]>(() => {
    const errors = this.fieldErrors();
    return CREATE_FIELD_ORDER.flatMap((field) => {
      const message = errors[field];
      return message ? [{ field, label: CREATE_FIELDS[field].label, message }] : [];
    });
  });

  /** The body sent to the preview: the create request, once it has a roster and valid numbers. */
  private readonly previewBody = computed<CreateSplitRequest | null>(() => {
    const participants = this.participants();
    if (participants.length === 0 || !participantWeightsAreValid(participants.map((p) => p.weight))) {
      return null;
    }
    if (this.feesEditable() && (!this.feeValid() || !this.marketTaxValid())) {
      return null;
    }
    // The name does not change the numbers, so typing it does not ask for a new preview.
    const request = this.buildRequest();
    delete request.note;
    return request;
  });

  constructor() {
    this.participants.set(addCurrentUserToParticipants([], this.auth.profile()));
    // A pending task, so SSR and whenStable() wait for the guild fees and the islands.
    void inject(PendingTasks).run(() => this.loadOptions());

    // Ask the server for the exact shares (buffs included) a moment after the last change.
    effect((onCleanup) => {
      const body = this.previewBody();
      if (!body) return;
      const key = JSON.stringify(body);
      if (untracked(this.preview)?.key === key) return;
      const timer = setTimeout(() => void this.loadPreview(body, key), PREVIEW_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected islandKey(island: SplitIsland): string {
    return String(island.id);
  }

  protected islandPlace(island: SplitIsland): string {
    return locationPlace(this.t, island);
  }

  protected islandIcon(island: SplitIsland): 'house' | 'map-pin' {
    return locationKind(island) === 'hideout' ? 'house' : 'map-pin';
  }

  protected onTitleInput(event: Event): void {
    this.draftTitle.set((event.target as HTMLInputElement).value);
  }

  protected pickIsland(key: string): void {
    if (this.draftIslandId() === key) return;
    this.draftIslandId.set(key);
    this.draftTabId.set(null);
    this.syncFeeWithLocation();
  }

  protected pickTab(id: number): void {
    this.draftTabId.set(this.draftTabId() === id ? null : id);
    this.syncFeeWithLocation();
  }

  protected onEstimatedInput(event: Event): void {
    this.draftEstimated.set(nonNegative((event.target as HTMLInputElement).value));
  }

  protected onRepairInput(event: Event): void {
    this.draftRepair.set(nonNegative((event.target as HTMLInputElement).value));
  }

  protected addBag(): void {
    const key = this.nextBagKey++;
    this.draftBagRows.update((rows) => [...rows, { key, amount: 0 }]);
    afterNextRender(() => document.getElementById(`split-bag-${key}`)?.focus(), { injector: this.injector });
  }

  protected removeBag(key: number): void {
    this.draftBagRows.update((rows) => rows.filter((bag) => bag.key !== key));
  }

  protected onBagInput(key: number, event: Event): void {
    const amount = nonNegative((event.target as HTMLInputElement).value);
    this.draftBagRows.update((rows) => rows.map((bag) => (bag.key === key ? { ...bag, amount } : bag)));
  }

  protected onFeeInput(event: Event): void {
    this.feeEdited = true;
    this.draftFeeInput.set((event.target as HTMLInputElement).value);
  }

  protected onMarketTaxInput(event: Event): void {
    this.marketTaxEdited = true;
    this.draftMarketTaxInput.set((event.target as HTMLInputElement).value);
  }

  protected onRawNamesInput(event: Event): void {
    this.rawNames.set((event.target as HTMLTextAreaElement).value);
  }

  protected onWeightInput(userId: number, event: Event): void {
    const weight = Math.max(0.01, Number((event.target as HTMLInputElement).value) || 1);
    this.weightsCustomized.set(true);
    this.participants.update((list) =>
      list.map((participant) => (participant.user_id === userId ? { ...participant, weight } : participant)),
    );
  }

  protected distributeEvenly(): void {
    this.weightsCustomized.set(false);
    this.participants.set(redistributeWeights(this.participants()));
  }

  protected removeParticipant(userId: number): void {
    const next = this.participants().filter((participant) => participant.user_id !== userId);
    this.participants.set(this.weightsCustomized() ? next : redistributeWeights(next));
  }

  protected clearParticipants(): void {
    this.rawNames.set('');
    this.participants.set([]);
    this.weightsCustomized.set(false);
  }

  /** Opens the system file picker for a party screenshot; there is no file input in the page. */
  protected pickScreenshot(): void {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'image/*';
    picker.addEventListener(
      'change',
      () => {
        const file = picker.files?.item(0);
        if (file) void this.readScreenshot(file);
      },
      { once: true },
    );
    picker.click();
  }

  /** Reads the names off a screenshot, then matches them to members. */
  protected async readScreenshot(file: File): Promise<void> {
    const formData = new FormData();
    formData.append('image', file);
    this.matching.set(true);
    try {
      const result = await firstValueFrom(this.api.post<OcrResult>('api/utils/ocr', formData));
      this.rawNames.set(result.lines.join('\n'));
      await this.matchParticipants();
    } catch {
      this.toasts.error(this.t('splits.list.error.screenshot'));
    } finally {
      this.matching.set(false);
    }
  }

  /** Replaces the roster with the members matched from the typed or read names. */
  protected async matchParticipants(): Promise<void> {
    const names = this.rawNames()
      .split(/\r?\n|,/)
      .map((name) => name.trim())
      .filter(Boolean);
    if (names.length === 0) {
      this.toasts.error(this.t('validation.required'));
      return;
    }
    this.matching.set(true);
    try {
      const matched = await firstValueFrom(
        this.api.post<MatchedParticipant[]>('api/splits/match-participants', { names }),
      );
      this.weightsCustomized.set(false);
      this.participants.set(redistributeWeights(toDraftParticipants(matched)));
      this.markTouched('participants');
    } catch {
      this.toasts.error(this.t('splits.list.error.match'));
    } finally {
      this.matching.set(false);
    }
  }

  protected openEventSearch(): void {
    this.showEventSearch.set(true);
    void this.onEventSearchFilter({ search: '', dateFrom: '', dateTo: '' });
  }

  protected unlinkEvent(): void {
    this.draftEventId.set(null);
    this.draftEventTitle.set('');
  }

  protected onEventSelect(option: SearchDialogOption): void {
    const eventId = Number(option.id);
    this.draftEventId.set(eventId);
    this.draftEventTitle.set(option.title);
    if (!this.draftTitle().trim()) {
      this.draftTitle.set(option.title);
    }
    this.showEventSearch.set(false);
    void this.loadEventRoster(eventId);
  }

  /**
   * A split linked to an event takes the event's sign-ups as its roster when it is created, so
   * show that roster here instead of letting the officer build one that would be replaced.
   * Members already on the draft keep their weight.
   */
  private async loadEventRoster(eventId: number): Promise<void> {
    try {
      const detail = await firstValueFrom(this.api.get<EventDetailView>(`api/events/${eventId}`));
      if (this.draftEventId() !== eventId) {
        return;
      }
      const current = new Map(this.participants().map((participant) => [participant.user_id, participant]));
      const next: SplitParticipantDraft[] = detail.participants.map(
        (participant) =>
          current.get(participant.user_id) ?? {
            raw_name: participant.username,
            user_id: participant.user_id,
            username: participant.username,
            weight: evenParticipantWeight(1),
          },
      );
      this.participants.set(this.weightsCustomized() ? next : redistributeWeights(next));
    } catch {
      // Keep the draft roster; the server still syncs it to the event on create.
    }
  }

  protected async onEventSearchFilter(filters: {
    search: string;
    dateFrom: string;
    dateTo: string;
  }): Promise<void> {
    const request = ++this.eventSearchRequest;
    this.eventSearchLoading.set(true);
    try {
      const params: Record<string, string> = { page: '1', limit: '50' };
      if (filters.search) params['search'] = filters.search;
      if (filters.dateFrom) params['date_from'] = filters.dateFrom;
      if (filters.dateTo) params['date_to'] = filters.dateTo;
      const res = await firstValueFrom(this.api.get<PaginatedData<EventView>>('api/events', params));
      if (request === this.eventSearchRequest) {
        this.eventSearchOptions.set(
          res.items.map((event) => ({
            id: event.id,
            title: event.title,
            subtitle: new Date(event.event_date_utc).toLocaleString(this.translate.locale()),
            chip: event.status,
          })),
        );
      }
    } catch {
      if (request === this.eventSearchRequest) {
        this.toasts.error(this.t('splits.list.error.events'));
      }
    } finally {
      if (request === this.eventSearchRequest) {
        this.eventSearchLoading.set(false);
      }
    }
  }

  protected async onParticipantSearchFilter(filters: {
    search: string;
    dateFrom: string;
    dateTo: string;
  }): Promise<void> {
    const request = ++this.participantSearchRequest;
    const query = filters.search.trim();
    if (!query) {
      this.participantSearchOptions.set([]);
      this.searchingRoster.set(false);
      return;
    }
    this.searchingRoster.set(true);
    try {
      // Anyone with an account can be paid, not only guild members.
      const page = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', { page: 1, limit: 25, username: query }),
      );
      if (request === this.participantSearchRequest) {
        this.participantSearchOptions.set(
          page.items.map((user) => ({ id: user.id, title: user.username, chip: user.role })),
        );
      }
    } catch {
      if (request === this.participantSearchRequest) {
        this.toasts.error(this.t('splits.list.error.users'));
      }
    } finally {
      if (request === this.participantSearchRequest) {
        this.searchingRoster.set(false);
      }
    }
  }

  protected onParticipantSelect(option: SearchDialogOption): void {
    this.showParticipantSearch.set(false);
    const userId = Number(option.id);
    if (this.participants().some((participant) => participant.user_id === userId)) {
      this.toasts.info(this.t('splits.already_in_roster', { name: option.title }));
      return;
    }
    const draft: SplitParticipantDraft = {
      raw_name: option.title,
      user_id: userId,
      username: option.title,
      weight: evenParticipantWeight(1),
    };
    const next = [...this.participants(), draft];
    this.participants.set(this.weightsCustomized() ? next : redistributeWeights(next));
  }

  protected markTouched(field: SplitCreateField): void {
    if (!this.touched().has(field)) {
      this.touched.update((fields) => new Set(fields).add(field));
    }
  }

  /** The inline message for a field, once it was left or a submit was attempted. */
  protected errorFor(field: SplitCreateField): string | null {
    const message = this.fieldErrors()[field];
    if (!message) return null;
    return this.submitAttempted() || this.touched().has(field) ? message : null;
  }

  protected errorId(field: SplitCreateField): string {
    return `${CREATE_FIELDS[field].id}-error`;
  }

  /** `aria-describedby` for a control: its hint, then its error when one is shown. */
  protected describedBy(field: SplitCreateField, ...ids: (string | null)[]): string | null {
    const described = ids.filter((id): id is string => Boolean(id));
    if (this.errorFor(field)) described.push(this.errorId(field));
    return described.length > 0 ? described.join(' ') : null;
  }

  protected focusField(field: SplitCreateField): void {
    document.getElementById(CREATE_FIELDS[field].id)?.focus();
  }

  /** Whole silver: Albion has no fractions of silver. */
  protected formatAmount(value: number): string {
    return value.toLocaleString(this.translate.locale(), { maximumFractionDigits: 0 });
  }

  protected formatSigned(value: number): string {
    return formatSignedAmount(value, this.translate.locale());
  }

  protected formatPercent(value: number): string {
    return `${value.toLocaleString(this.translate.locale(), { maximumFractionDigits: 2 })}%`;
  }

  protected formatPct(value: number): string {
    return this.formatPercent(Math.round(value * 100) / 100);
  }

  protected async onSubmit(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    this.submitAttempted.set(true);
    if (this.errorList().length > 0) {
      this.focusErrorSummary();
      return;
    }
    this.saving.set(true);
    try {
      const created = await firstValueFrom(this.api.post<SplitDetail>('api/splits', this.buildRequest()));
      this.toasts.success(this.t('splits.list.created'));
      void this.router.navigate(['/splits', created.id]);
    } catch {
      this.toasts.error(this.t('splits.list.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  /** The create request; the fees are only sent by members allowed to override them. */
  private buildRequest(): CreateSplitRequest {
    const request: CreateSplitRequest = {
      note: this.draftTitle().trim(),
      estimated_market_value: this.draftEstimated(),
      repair_value: this.draftRepair(),
      bags_value: this.draftBags(),
      bags: this.draftBagRows()
        .map((bag) => bag.amount)
        .filter((amount) => amount > 0),
      event_id: this.draftEventId() ?? undefined,
      island_tab_id: this.draftTabId() ?? undefined,
      participants: this.participants().map((participant) => ({
        user_id: participant.user_id,
        weight: participant.weight,
      })),
    };
    if (this.feesEditable()) {
      request.fee = this.typedFee() ?? 0;
      request.market_tax = this.typedMarketTax() ?? 0;
    }
    return request;
  }

  private async loadPreview(body: CreateSplitRequest, key: string): Promise<void> {
    const request = ++this.previewRequest;
    try {
      const data = await firstValueFrom(this.api.post<SplitPreview>('api/splits/preview', body));
      if (request !== this.previewRequest) return;
      if (!Array.isArray(data?.participants)) throw new Error('Malformed split preview');
      this.preview.set({ key, data });
      this.previewFailed.set(false);
    } catch {
      if (request === this.previewRequest) this.previewFailed.set(true);
    }
  }

  /** Keeps a fee nobody typed on the guild value for the picked location. */
  private syncFeeWithLocation(): void {
    if (!this.feeEdited) this.draftFeeInput.set(String(this.guildFee()));
  }

  private focusErrorSummary(): void {
    const focus = (): void => document.getElementById('split-error-summary')?.focus();
    if (document.getElementById('split-error-summary')) {
      focus();
    } else {
      afterNextRender(focus, { injector: this.injector });
    }
  }

  private async loadOptions(): Promise<void> {
    const [kpi, islands] = await Promise.all([
      firstValueFrom(this.api.get<SplitKpiSummary>('api/splits/summary')).catch(() => null),
      firstValueFrom(this.api.get<SplitIsland[]>('api/splits/islands')).catch(() => {
        this.toasts.error(this.t('splits.list.error.islands'));
        return [] as SplitIsland[];
      }),
    ]);
    this.kpi.set(kpi);
    this.islands.set(islands);
    if (!this.feeEdited) this.draftFeeInput.set(String(this.guildFee()));
    if (!this.marketTaxEdited) this.draftMarketTaxInput.set(String(this.guildMarketTax()));
  }
}

function toNumber(value: number | string | null | undefined): number {
  const parsed = Number(value);
  return value != null && Number.isFinite(parsed) ? parsed : 0;
}

function isPercent(value: number | null): boolean {
  return value !== null && value >= 0 && value <= 100;
}

function nonNegative(raw: string): number {
  return Math.max(0, Number(raw) || 0);
}
