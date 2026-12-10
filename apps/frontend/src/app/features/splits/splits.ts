import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  CompleteSplitsBatchResult,
  PaginatedData,
  SplitIsland,
  SplitIslandCity,
  SplitKpiSummary,
  SplitStatus,
  SplitSummary,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import {
  DataTable,
  type DataTableColumn,
  type DataTablePageChange,
  type SortState,
  parseDataTableQuery,
} from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { DataTableFooterCell } from '../../shared/components/data-table/data-table-footer-cell';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { actionablePendingSplits, canActOnSplit, needsTab } from './split-access';
import {
  locationKind,
  locationLabel as islandLocationLabel,
  locationPlace,
} from './split-location';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import { SplitGlyph } from './split-glyph';
import {
  ageInDays,
  formatAge,
  formatCompactSilver,
  formatShortDate,
  nextSplitAction,
  type SplitNextAction,
  splitNet,
  splitSteps,
  STALE_AFTER_DAYS,
} from './split-steps';

/** One open split in the "Needs you" queue. */
interface QueueItem {
  readonly split: SplitSummary;
  readonly name: string;
  readonly age: string;
  readonly stale: boolean;
  readonly steps: readonly { readonly key: string; readonly label: string; readonly done: boolean }[];
  readonly next: SplitNextAction;
}

/** Open splits fetched for the queue, per status; more than this is unusual for a guild. */
const OPEN_SPLITS_LIMIT = 100;
const RECENT_PAID_LIMIT = 5;
/** Query parameters that only make sense for the full table; any of them opens it. */
const ALL_VIEW_PARAMS = ['q', 'status', 'island', 'archived', 'page', 'sort'];

const SORT_WHITELIST = new Set(['created_at', 'status', 'note']);
const DEFAULT_PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 300;
const STATUS_ORDER: readonly SplitStatus[] = [
  'pending',
  'awaiting_event',
  'completed',
  'not_completed',
  'lost',
];
const NO_MENU_ITEMS: readonly MenuItem[] = [];

function sameSort(a: SortState | null, b: SortState | null): boolean {
  return (a?.columnKey ?? '') === (b?.columnKey ?? '') && (a?.direction ?? '') === (b?.direction ?? '');
}

/**
 * Splits home: three summary cards (silver to pay out, splits to finish, free tabs), the
 * "Needs you" queue of open splits with their steps and the one next action each, and the
 * splits paid out recently.
 *
 * "All" opens the full index below (`view=all`): a summary band, the batch strip, status tabs,
 * a filter bar and a server-paged table. The page owns search, status, island and archived
 * state; the URL carries it (`q`, `status`, `island`, `archived`) and the table carries page,
 * size and sort. Rows open the split detail. "New split" opens the create page (`/splits/new`,
 * `SplitCreatePage`). Island catalog management belongs to admin.
 */
@Component({
  selector: 'app-splits',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Checkbox,
    DataTable,
    DataTableCell,
    DataTableFooterCell,
    Dialog,
    EmptyState,
    ErrorState,
    FilterBar,
    Icon,
    Loading,
    Menu,
    PageHeader,
    PageStack,
    RouterLink,
    Select,
    SplitGlyph,
    StatusChip,
    SummaryBand,
    Tabs,
  ],
  styles: `
    :host {
      display: block;
      width: 100%;
    }
    .splits-page {
      min-width: 0;
    }
    .splits-page > section {
      min-width: 0;
    }

    /* Summary cards */
    .sp-stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
      gap: 1rem;
    }
    .sp-stat {
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
      min-width: 0;
      padding: 1.5rem;
      border-radius: var(--radius-xl);
      background: var(--color-surface);
      color: inherit;
      text-decoration: none;
    }
    a.sp-stat:hover {
      background: var(--color-surface-hover, var(--color-surface-2));
    }
    a.sp-stat:focus-visible {
      outline: var(--focus-ring, 2px solid var(--color-primary));
      outline-offset: 2px;
    }
    .sp-stat__line {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.25rem 0.625rem;
      margin: 0;
    }
    .sp-stat__value {
      font-size: 2rem;
      font-weight: 800;
      line-height: 1.1;
      color: var(--color-text);
      font-variant-numeric: tabular-nums;
    }
    .sp-stat__value--success {
      color: var(--color-success);
    }
    .sp-stat__value--warning {
      color: var(--color-warning);
    }
    .sp-stat__label {
      font-size: var(--ui-text-md, 1rem);
      font-weight: 600;
      color: var(--color-text);
    }
    .sp-stat__hint {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
    }

    /* Section headings */
    .sp-section {
      display: grid;
      gap: 1rem;
    }
    .sp-section__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 1rem;
    }
    .sp-section__title {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .sp-link {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.25rem 0;
      border: 0;
      background: none;
      color: var(--color-text-secondary);
      font: inherit;
      font-size: var(--ui-text-sm);
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
    }
    .sp-link:hover {
      color: var(--color-text);
    }
    .sp-link:focus-visible {
      outline: var(--focus-ring, 2px solid var(--color-primary));
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }

    /* Needs you queue */
    .sp-queue {
      display: grid;
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sp-row {
      display: grid;
      grid-template-columns: minmax(0, 16rem) minmax(0, 1fr) auto;
      align-items: center;
      gap: 1rem 1.5rem;
      padding: 1.25rem 1.5rem;
      border: 1px solid transparent;
      border-radius: var(--radius-xl);
      background: var(--color-surface);
    }
    .sp-row--stale {
      border-color: color-mix(in srgb, var(--color-warning) 40%, transparent);
    }
    .sp-row__text {
      display: grid;
      gap: 0.375rem;
      min-width: 0;
    }
    .sp-row__name {
      overflow: hidden;
      color: var(--color-text);
      font-size: 1.125rem;
      font-weight: 700;
      text-decoration: none;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sp-row__name:hover {
      text-decoration: underline;
    }
    .sp-row__name:focus-visible {
      outline: var(--focus-ring, 2px solid var(--color-primary));
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .sp-row__meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.5rem;
      margin: 0;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
    }
    .sp-row__age {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      color: var(--color-text-muted, var(--color-text-secondary));
    }
    .sp-row__age--stale {
      color: var(--color-warning);
      font-weight: 700;
    }
    .sp-steps {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sp-step {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.375rem 0.625rem;
      border-radius: var(--radius-pills);
      background: var(--color-surface-2);
      color: var(--color-text-muted, var(--color-text-secondary));
      font-size: var(--ui-text-xs);
      font-weight: 600;
      white-space: nowrap;
    }
    .sp-step--done {
      background: color-mix(in srgb, var(--color-success) 10%, transparent);
      color: var(--color-success);
    }
    .sp-row__action {
      display: flex;
      justify-content: flex-end;
    }
    .sp-row__action .btn {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      white-space: nowrap;
    }
    .sp-row__waiting {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      color: var(--color-text-muted, var(--color-text-secondary));
      font-size: var(--ui-text-sm);
      font-weight: 500;
    }
    @media (max-width: 64rem) {
      .sp-row {
        grid-template-columns: minmax(0, 1fr) auto;
      }
      .sp-steps {
        grid-column: 1 / -1;
        grid-row: 2;
      }
      .sp-row__action {
        grid-column: 2;
        grid-row: 1;
      }
    }
    @media (max-width: 36rem) {
      .sp-row {
        grid-template-columns: minmax(0, 1fr);
        padding: 1rem;
      }
      .sp-steps,
      .sp-row__action {
        grid-column: 1;
        grid-row: auto;
      }
      .sp-row__action {
        justify-content: stretch;
      }
      .sp-row__action .btn {
        flex: 1;
        justify-content: center;
      }
    }

    /* Paid out recently */
    .sp-paid {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sp-paid__row {
      display: flex;
      align-items: center;
      gap: 1rem;
      padding: 0.875rem 0;
      border-bottom: 1px solid var(--color-border);
    }
    .sp-paid__icon {
      color: var(--color-success);
    }
    .sp-paid__name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      color: var(--color-text);
      font-weight: 600;
      text-decoration: none;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sp-paid__name:hover {
      text-decoration: underline;
    }
    .sp-paid__name:focus-visible {
      outline: var(--focus-ring, 2px solid var(--color-primary));
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .sp-paid__amount {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .sp-paid__date {
      min-width: 3.5rem;
      color: var(--color-text-muted, var(--color-text-secondary));
      font-size: var(--ui-text-sm);
      text-align: right;
      white-space: nowrap;
    }
    @media (max-width: 36rem) {
      .sp-paid__row {
        flex-wrap: wrap;
        gap: 0.25rem 0.75rem;
      }
      .sp-paid__name {
        flex-basis: calc(100% - 2.5rem);
      }
      .sp-paid__amount {
        margin-inline-start: 1.875rem;
      }
      .sp-paid__date {
        margin-inline-start: auto;
      }
    }

    /* All splits */
    .sp-all {
      display: grid;
      gap: 1rem;
      min-width: 0;
      padding-top: 1.5rem;
      border-top: 1px solid var(--color-border);
    }
    .sp-all > * {
      min-width: 0;
    }

    .batch-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 1rem;
      padding: 0.5rem 0.75rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-md);
      background: var(--color-surface);
    }
    .batch-bar--active {
      border-color: var(--color-primary);
    }
    .batch-bar__main {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.875rem;
      min-width: 0;
      font-size: var(--ui-text-sm);
    }
    .batch-bar__all {
      display: inline-flex;
      font-weight: 500;
    }
    .batch-bar__count {
      font-weight: 600;
    }
    .batch-bar__sum {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs);
    }
    .batch-bar__actions {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      margin-inline-start: auto;
    }
    .batch-bar__note {
      display: flex;
      flex-basis: 100%;
      align-items: center;
      gap: 0.375rem;
      margin: 0;
      color: var(--color-warning);
      font-size: var(--ui-text-xs);
    }

    .split-name {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      min-width: 0;
    }
    .split-name__check {
      /* The checkbox row is as tall as a control; keep the title on the meta line's rhythm. */
      margin-block: -0.4375rem;
    }
    .split-name__body {
      display: flex;
      flex-direction: column;
      gap: 0.125rem;
      min-width: 0;
    }
    .split-name__title {
      overflow-wrap: anywhere;
      font-weight: 600;
      color: var(--color-text);
    }
    .split-name__meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.5rem;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs);
    }
    .split-name__event {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      color: var(--color-primary);
      text-decoration: none;
    }
    .split-name__event:hover {
      text-decoration: underline;
    }
    .split-name__tags {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
    }
    .split-sub {
      display: block;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs);
    }
  `,
  template: `
    <app-page-header
      [title]="t('nav.splits')"
      [subtitle]="t('splits.subtitle')"
      [menuItems]="headerMenuItems()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onHeaderMenu($event)"
    >
      @if (canCreate()) {
        <a class="btn btn--primary inline-flex items-center gap-1.5" routerLink="/splits/new">
          <app-icon name="plus" size="1rem" />
          <span>{{ t('splits.new') }}</span>
        </a>
      }
    </app-page-header>

    <app-page-stack class="splits-page">
      <section class="sp-stats" [attr.aria-label]="t('splits.home.statsLabel')">
        <div class="sp-stat">
          <p class="sp-stat__line">
            <span class="sp-stat__value sp-stat__value--success">{{ compact(openNetTotal()) }}</span>
            <span class="sp-stat__label">{{ t('splits.home.toPayOut') }}</span>
          </p>
          <p class="sp-stat__hint">{{ t('splits.home.payoutsWaiting', { count: openPayoutCount() }) }}</p>
        </div>
        <div class="sp-stat">
          <p class="sp-stat__line">
            <span class="sp-stat__value" [class.sp-stat__value--warning]="openSplits().length > 0">
              {{ openSplits().length }}
            </span>
            <span class="sp-stat__label">{{ t('splits.home.toFinish') }}</span>
          </p>
          <p class="sp-stat__hint">
            @if (oldestOpen(); as oldest) {
              {{ t('splits.home.oldest', { age: age(oldest.created_at) }) }}
            } @else {
              {{ t('splits.home.nothingOpen') }}
            }
          </p>
        </div>
        <a class="sp-stat" routerLink="/tabs">
          <p class="sp-stat__line">
            <span class="sp-stat__value">
              {{ t('splits.home.tabsOf', { free: tabStats().free, total: tabStats().total }) }}
            </span>
            <span class="sp-stat__label">{{ t('splits.home.tabsFree') }}</span>
          </p>
          <p class="sp-stat__hint">
            {{ t('splits.home.tabsByKind', { city: tabStats().freeCity, hideout: tabStats().freeHideout }) }}
          </p>
        </a>
      </section>

      <section class="sp-section" aria-labelledby="sp-needs-h">
        <h2 id="sp-needs-h" class="sp-section__title">{{ t('splits.home.needsYou') }}</h2>
        @if (openLoading() && openSplits().length === 0) {
          <app-loading />
        } @else if (openFailed()) {
          <app-error-state [message]="t('splits.home.openError')" (retry)="loadOverview()" />
        } @else if (needsYou().length === 0) {
          <app-empty-state icon="check" [message]="t('splits.home.needsYouEmpty')" />
        } @else {
          <ul class="sp-queue">
            @for (item of needsYou(); track item.split.id) {
              <li class="sp-row" [class.sp-row--stale]="item.stale">
                <div class="sp-row__text">
                  <a class="sp-row__name" [routerLink]="['/splits', item.split.id]">{{ item.name }}</a>
                  <p class="sp-row__meta">
                    <span>{{ item.split.created_by_username }} · {{ shortDate(item.split.created_at) }}</span>
                    <span class="sp-row__age" [class.sp-row__age--stale]="item.stale">
                      @if (item.stale) {
                        <app-icon name="alert" size="0.875rem" />
                        <span class="sr-only">{{ t('splits.home.stale') }}</span>
                      } @else {
                        <span aria-hidden="true">·</span>
                      }
                      {{ item.age }}
                    </span>
                  </p>
                </div>
                <ul class="sp-steps" [attr.aria-label]="t('splits.home.stepsLabel', { name: item.name })">
                  @for (step of item.steps; track step.key) {
                    <li class="sp-step" [class.sp-step--done]="step.done">
                      @if (step.done) {
                        <app-icon name="check" size="0.875rem" />
                      } @else {
                        <app-split-glyph name="circle" size="0.875rem" />
                      }
                      <span>{{ step.label }}</span>
                      <span class="sr-only">{{ ' ' + (step.done ? t('splits.step.done') : t('splits.step.todo')) }}</span>
                    </li>
                  }
                </ul>
                <div class="sp-row__action">
                  @switch (item.next) {
                    @case ('wait-event') {
                      <span class="sp-row__waiting">
                        <app-split-glyph name="hourglass" />
                        {{ t('splits.next.waitEvent') }}
                      </span>
                    }
                    @case ('finish') {
                      <button
                        type="button"
                        class="btn btn--primary"
                        [disabled]="batchRunning()"
                        (click)="openSingleAccept(item.split)"
                      >
                        <app-icon name="check" size="1rem" />
                        {{ t('splits.next.finish') }}
                      </button>
                    }
                    @case ('open') {
                      <a class="btn btn--ghost" [routerLink]="['/splits', item.split.id]">
                        {{ t('splits.next.open') }}
                        <app-icon name="arrow-right" size="1rem" />
                      </a>
                    }
                    @default {
                      <a
                        class="btn btn--soft"
                        [routerLink]="['/splits', item.split.id]"
                        [queryParams]="{ edit: item.next }"
                      >
                        @if (item.next === 'set-value') {
                          <app-icon name="coins" size="1rem" />
                        } @else {
                          <app-split-glyph [name]="item.next === 'assign-tab' ? 'map-pin' : 'user-search'" />
                        }
                        {{ nextLabel(item.next) }}
                      </a>
                    }
                  }
                </div>
              </li>
            }
          </ul>
        }
      </section>

      <section class="sp-section" aria-labelledby="sp-paid-h">
        <div class="sp-section__head">
          <h2 id="sp-paid-h" class="sp-section__title">{{ t('splits.home.paidRecently') }}</h2>
          <button
            type="button"
            class="sp-link"
            aria-controls="sp-all"
            [attr.aria-expanded]="allOpen()"
            (click)="toggleAll()"
          >
            {{ allOpen() ? t('splits.home.hideAll') : t('splits.home.all') }}
            <app-icon [name]="allOpen() ? 'chevron-up' : 'arrow-right'" size="1rem" />
          </button>
        </div>
        @if (recentPaid().length === 0) {
          <p class="sp-stat__hint">{{ openLoading() ? t('common.loading') : t('splits.home.paidEmpty') }}</p>
        } @else {
          <ul class="sp-paid">
            @for (split of recentPaid(); track split.id) {
              <li class="sp-paid__row">
                <app-split-glyph class="sp-paid__icon" name="circle-check" size="1.125rem" />
                <a class="sp-paid__name" [routerLink]="['/splits', split.id]">
                  {{ split.note || t('splits.untitled', { id: split.id }) }}
                </a>
                <span class="sp-paid__amount">
                  {{ t('splits.home.amountPeople', { amount: compact(netOf(split)), count: split.participant_count }) }}
                </span>
                <span class="sp-paid__date">{{ shortDate(split.finalized_at || split.created_at) }}</span>
              </li>
            }
          </ul>
        }
      </section>

      @if (allOpen()) {
      <section id="sp-all" class="sp-all" aria-labelledby="sp-all-h">
      <h2 id="sp-all-h" class="sp-section__title">{{ t('splits.home.allTitle') }}</h2>
      <app-summary-band [ariaLabel]="t('splits.kpi.label')" [items]="summaryItems()" />

      @if (actionablePendingSplits().length > 0) {
        <section
          class="batch-bar"
          [class.batch-bar--active]="selectedCount() > 0"
          [attr.aria-label]="t('splits.batch.selected', { count: selectedCount() })"
        >
          <div class="batch-bar__main">
            <app-checkbox
              class="batch-bar__all"
              inputId="splits-select-all-pending"
              [label]="t('splits.batch.select')"
              [checked]="allPendingSelected()"
              (checkedChange)="toggleAllPending($event)"
            />

            @if (selectedCount() > 0) {
              <span class="batch-bar__count">{{ t('splits.batch.selected', { count: selectedCount() }) }}</span>
              <span class="batch-bar__sum">
                {{ t('splits.batch.totalNetPayout') }}:
                <strong class="num">{{ formatAmount(selectedTotalNet()) }}</strong>
                &middot; {{ selectedTotalParticipants() }} {{ t('splits.participants') }}
              </span>
            }
          </div>

          <div class="batch-bar__actions">
            @if (selectedCount() > 0) {
              <button type="button" class="btn btn--ghost btn--sm" (click)="clearSelection()">
                {{ t('common.clear') }}
              </button>
            }
            <button
              type="button"
              class="btn btn--soft btn--sm inline-flex items-center gap-1.5"
              [disabled]="selectedCount() === 0 || batchRunning()"
              (click)="completeSelected()"
            >
              <app-icon name="check" size="0.875rem" />
              <span>{{ t('splits.batch.complete') }}</span>
              @if (selectedCount() > 0) {
                <span class="num">({{ selectedCount() }})</span>
              }
            </button>
          </div>

          @if (awaitingEventSplits().length > 0) {
            <p class="batch-bar__note">
              <app-icon name="alert" size="0.875rem" class="shrink-0" />
              <span>{{ t('splits.awaiting_event.message') }}</span>
            </p>
          }
        </section>
      }

      <app-tabs
        [options]="statusTabs()"
        [active]="activeStatusTab()"
        [ariaLabel]="t('splits.list.statusTabs')"
        (activeChange)="onStatusTab($event)"
      />

      <app-filter-bar
        [searchLabel]="t('common.search')"
        [searchPlaceholder]="t('splits.search_splits')"
        [query]="searchInput()"
        [activeCount]="activeFilterCount()"
        (queryChange)="onSearchInput($event)"
        (clear)="clearFilters()"
      >
        <div class="filter-field">
          <span id="splits-island-filter-label" class="filter-field__label">{{ t('splits.island') }}</span>
          <app-select
            size="sm"
            ariaLabelledBy="splits-island-filter-label"
            [options]="islandFilterOptions()"
            [value]="islandFilter()"
            (valueChange)="onIslandChange($event)"
          />
        </div>
        @if (canDelete()) {
          <app-checkbox
            class="filter-check"
            inputId="splits-show-archived"
            [label]="t('splits.showArchived')"
            [checked]="showArchived()"
            (checkedChange)="onArchivedChange($event)"
          />
        }
      </app-filter-bar>

      <app-data-table
        [columns]="columns()"
        [rows]="splits()"
        [serverMode]="true"
        [exportRows]="exportAll"
        exportFileName="splits"
        [totalItems]="totalItems()"
        [pageSize]="pageSize()"
        [loading]="loading()"
        [error]="loadFailed()"
        (retry)="load()"
        [trackBy]="trackById"
        [rowClickable]="true"
        (rowClick)="openSplit($event)"
        (pageChange)="onPageChange($event)"
        [hideSearch]="true"
        [stickyFirstColumn]="true"
        [ariaLabel]="t('nav.splits')"
        [itemLabel]="t('nav.splits')"
        [footerLabel]="t('splits.list.pageTotal')"
        emptyIcon="swords"
        [emptyTitle]="t('splits.list.emptyTitle')"
        [emptySubtitle]="filtersActive() ? t('splits.list.emptyFiltered') : t('splits.list.emptyNone')"
      >
        <ng-template dataTableCell="note" let-row>
          <div class="split-name">
            <span class="split-name__body">
              @if (canActOn(row) && row.status === 'pending' && !row.archived_at && row.island_tab_id) {
                <!-- The split name is the checkbox label: selecting it picks the split for the batch. -->
                <app-checkbox
                  class="split-name__title split-name__check"
                  [inputId]="'split-select-' + row.id"
                  [label]="row.note || t('splits.untitled', { id: row.id })"
                  [checked]="isSelected(row.id)"
                  (checkedChange)="toggleSelected(row.id, $event)"
                />
              } @else {
                <span class="split-name__title">{{ row.note || t('splits.untitled', { id: row.id }) }}</span>
              }
              <span class="split-name__meta">
                @if (row.event_id && row.event_title) {
                  <a
                    class="split-name__event"
                    [routerLink]="['/events', row.event_id]"
                    (click)="$event.stopPropagation()"
                  >
                    <app-icon name="swords" size="0.75rem" />
                    <span>{{ row.event_title }}</span>
                  </a>
                } @else {
                  <span>{{ t('splits.no_event') }}</span>
                }
              </span>
              @if (row.origin_read_only || row.archived_at || needsTab(row)) {
                <span class="split-name__tags">
                  @if (needsTab(row)) {
                    <span class="chip chip--warning">{{ t('splits.needs_tab') }}</span>
                  }
                  @if (row.origin_read_only) {
                    <span class="chip chip--neutral">{{ t('splits.readOnlyCopy') }}</span>
                  }
                  @if (row.archived_at) {
                    <span class="chip chip--neutral">{{ t('splits.archived') }}</span>
                  }
                </span>
              }
            </span>
          </div>
        </ng-template>

        <ng-template dataTableCell="created_at" let-row>
          <span class="text-sm">{{ formatDate(row.created_at) }}</span>
        </ng-template>

        <ng-template dataTableCell="net" let-row>
          <span class="num font-semibold">{{ formatAmount(netOf(row)) }}</span>
        </ng-template>

        <ng-template dataTableCell="perMember" let-row>
          <span class="num">{{ perMemberText(row) }}</span>
          <span class="split-sub">{{ t('splits.list.membersCount', { count: row.participant_count }) }}</span>
        </ng-template>

        <ng-template dataTableCell="status" let-row>
          <app-status-chip
            [value]="row.status"
            [label]="statusLabel(row.status)"
            [toneOverride]="statusTone(row.status)"
          />
        </ng-template>

        <ng-template dataTableCell="created_by" let-row>
          <span class="text-sm">{{ row.created_by_username }}</span>
        </ng-template>

        <ng-template dataTableCell="actions" let-row>
          <app-menu
            appearance="ghost"
            align="end"
            [items]="rowMenus().get(row.id) ?? noMenuItems"
            [label]="t('splits.list.rowMenu')"
            (itemSelect)="onRowMenu($event, row)"
          />
        </ng-template>

        <ng-template dataTableFooterCell="net">
          <span class="num font-semibold">{{ formatAmount(pageNetTotal()) }}</span>
        </ng-template>
      </app-data-table>
      </section>
      }
    </app-page-stack>

    @if (archiveTarget(); as split) {
      <app-dialog [title]="t('splits.archive')" size="sm" (closed)="archiveTarget.set(null)">
        <p>{{ t('splits.confirm_delete') }}</p>
        <p class="mt-2 font-medium">{{ split.note || t('splits.untitled', { id: split.id }) }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="archiveTarget.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--danger" [disabled]="saving()" (click)="confirmArchive()">
            {{ t('splits.archive') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (showBatchConfirmDialog()) {
      <app-dialog
        [title]="t('splits.batch.confirmTitle')"
        [subtitle]="t('splits.batch.confirmSubtitle')"
        size="lg"
        (closed)="showBatchConfirmDialog.set(false)"
      >
        <div class="space-y-4">
          <app-summary-band [ariaLabel]="t('splits.batch.splitsList')" [items]="batchSummaryItems()" />

          <div class="table-scroll">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">{{ t('common.name') }}</th>
                  <th scope="col" class="text-right">{{ t('splits.net_value') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (split of selectedSplits(); track split.id) {
                  <tr>
                    <td>
                      <span class="font-medium">{{ split.note || t('splits.untitled', { id: split.id }) }}</span>
                      <span class="split-sub">
                        {{ locationLabel(split) }} &middot; {{ split.participant_count }} {{ t('splits.participants') }}
                      </span>
                    </td>
                    <td class="text-right num">{{ formatAmount(netOf(split)) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>

          <p class="hint">{{ t('splits.batch.confirmWarning') }}</p>
        </div>

        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="showBatchConfirmDialog.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--primary inline-flex items-center gap-2"
            [disabled]="batchRunning() || selectedSplits().length === 0"
            (click)="runBatchComplete()"
          >
            <app-icon name="check" size="1rem" />
            <span>
              {{ batchRunning() ? t('common.loading') : t('splits.batch.acceptAndPay') }}
              ({{ selectedSplits().length }})
            </span>
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Splits {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly noMenuItems = NO_MENU_ITEMS;

  private readonly initialQuery = parseDataTableQuery(this.route.snapshot.queryParamMap, {
    defaultPageSize: DEFAULT_PAGE_SIZE,
  });
  private readonly initialParams = this.route.snapshot.queryParamMap;

  protected readonly splits = signal<SplitSummary[]>([]);
  protected readonly kpi = signal<SplitKpiSummary | null>(null);
  protected readonly totalItems = signal(0);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly islands = signal<SplitIsland[]>([]);
  protected readonly page = signal(this.initialQuery.page);
  protected readonly pageSize = signal(this.initialQuery.pageSize);
  protected readonly sort = signal<SortState | null>(this.initialQuery.sort);

  /** Filter state owned by the page. `searchInput` is what the officer typed; `searchQuery` is applied. */
  protected readonly searchInput = signal(this.initialParams.get('q') ?? '');
  protected readonly searchQuery = signal(this.initialParams.get('q') ?? '');
  protected readonly statusFilter = signal<SplitStatus | ''>(
    isSplitStatus(this.initialParams.get('status') ?? '')
      ? (this.initialParams.get('status') as SplitStatus)
      : '',
  );
  protected readonly islandFilter = signal(this.initialParams.get('island') ?? '');
  protected readonly showArchived = signal(this.initialParams.get('archived') === 'true');
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private loadRequest = 0;

  /** The full table is behind "All"; a link carrying table state opens it directly. */
  protected readonly allOpen = signal(
    this.initialParams.get('view') === 'all' ||
      ALL_VIEW_PARAMS.some((key) => this.initialParams.has(key)),
  );
  private allLoaded = false;

  /** Open splits (pending and awaiting the event), oldest first, for the queue and the cards. */
  protected readonly openSplits = signal<SplitSummary[]>([]);
  protected readonly openLoading = signal(false);
  protected readonly openFailed = signal(false);
  protected readonly recentPaid = signal<SplitSummary[]>([]);

  private readonly selectedIds = signal<ReadonlySet<number>>(new Set());
  protected readonly batchRunning = signal(false);
  protected readonly showBatchConfirmDialog = signal(false);
  protected readonly archiveTarget = signal<SplitSummary | null>(null);
  protected readonly saving = signal(false);

  protected readonly trackById = (row: SplitSummary): number => row.id;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly actionablePendingSplits = computed(() =>
    actionablePendingSplits(
      this.splits(),
      this.auth.profile()?.user_id,
      this.auth.hasPermission('splits.edit'),
      this.isAllianceTenant(),
    ),
  );
  protected readonly awaitingEventSplits = computed(() =>
    this.splits().filter((split) => isSplitAwaitingEvent(split.status)),
  );
  /** Every split the page knows about: the table page plus the open queue, without duplicates. */
  private readonly knownSplits = computed(() => {
    const byId = new Map<number, SplitSummary>();
    for (const split of [...this.openSplits(), ...this.splits()]) {
      byId.set(split.id, split);
    }
    return [...byId.values()];
  });
  protected readonly selectedSplits = computed(() =>
    this.knownSplits().filter(
      (split) =>
        split.status === 'pending' &&
        !split.archived_at &&
        this.canActOn(split) &&
        this.selectedIds().has(split.id),
    ),
  );
  protected readonly selectedCount = computed(() => this.selectedSplits().length);
  protected readonly selectedTotalNet = computed(() =>
    this.selectedSplits().reduce((sum, split) => sum + this.netOf(split), 0),
  );
  protected readonly selectedTotalParticipants = computed(() =>
    this.selectedSplits().reduce((sum, split) => sum + split.participant_count, 0),
  );
  protected readonly allPendingSelected = computed(() => {
    const pending = this.actionablePendingSplits();
    return pending.length > 0 && pending.every((split) => this.selectedIds().has(split.id));
  });
  protected readonly pageNetTotal = computed(() =>
    this.splits().reduce((sum, split) => sum + this.netOf(split), 0),
  );

  protected readonly islandFilterOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return [
      { value: '', label: this.t('splits.all_islands') },
      ...this.islands().map((island) => ({ value: String(island.id), label: this.islandLabel(island) })),
    ];
  });
  protected readonly isAllianceTenant = computed(
    () => this.auth.profile()?.tenant_kind === 'alliance',
  );
  protected canActOn(split: SplitSummary): boolean {
    return (
      !this.isAllianceTenant() &&
      !split.origin_read_only &&
      canActOnSplit(split, this.auth.profile()?.user_id, this.auth.hasPermission('splits.edit'))
    );
  }
  protected readonly canDelete = computed(
    () => this.auth.hasPermission('splits.delete') && !this.isAllianceTenant(),
  );
  protected canDeleteOn(split: SplitSummary): boolean {
    return (
      !this.isAllianceTenant() &&
      !split.origin_read_only &&
      canActOnSplit(split, this.auth.profile()?.user_id, this.auth.hasPermission('splits.delete'))
    );
  }
  protected readonly canCreate = computed(
    () => this.auth.hasPermission('splits.create') && !this.isAllianceTenant(),
  );
  protected readonly canManageIslands = computed(
    () => this.auth.hasPermission('splits.islands.manage') && !this.isAllianceTenant(),
  );

  protected readonly activeFilterCount = computed(
    () =>
      (this.searchQuery() ? 1 : 0) +
      (this.statusFilter() ? 1 : 0) +
      (this.islandFilter() ? 1 : 0) +
      (this.showArchived() ? 1 : 0),
  );
  protected readonly filtersActive = computed(() => this.activeFilterCount() > 0);

  /** Silver still to pay out across the open splits. */
  protected readonly openNetTotal = computed(() =>
    this.openSplits().reduce((sum, split) => sum + this.netOf(split), 0),
  );
  /** One payout per participant per open split (a member in two splits counts twice). */
  protected readonly openPayoutCount = computed(() =>
    this.openSplits().reduce((sum, split) => sum + split.participant_count, 0),
  );
  protected readonly oldestOpen = computed<SplitSummary | null>(() => this.openSplits()[0] ?? null);

  /** Free tabs out of all tabs, and the free ones per location kind. */
  protected readonly tabStats = computed(() => {
    let total = 0;
    let freeCity = 0;
    let freeHideout = 0;
    for (const island of this.islands()) {
      const hideout = locationKind(island) === 'hideout';
      for (const tab of island.tabs) {
        total += 1;
        if (!tab.occupied) {
          if (hideout) freeHideout += 1;
          else freeCity += 1;
        }
      }
    }
    return { total, free: freeCity + freeHideout, freeCity, freeHideout };
  });

  /** The queue: every open split, oldest first, with its steps and the one next action. */
  protected readonly needsYou = computed<QueueItem[]>(() => {
    this.translate.dict();
    const locale = this.translate.locale();
    const now = Date.now();
    return this.openSplits().map((split) => {
      const steps = splitSteps(split);
      return {
        split,
        name: split.note || this.t('splits.untitled', { id: split.id }),
        age: formatAge(split.created_at, locale, now),
        stale: ageInDays(split.created_at, now) >= STALE_AFTER_DAYS,
        steps: [
          { key: 'tab', label: this.t('splits.step.tab'), done: steps.tab },
          { key: 'value', label: this.t('splits.step.value'), done: steps.value },
          { key: 'people', label: this.t('splits.step.people'), done: steps.people },
          { key: 'event', label: this.t('splits.step.event'), done: steps.event },
        ],
        next: nextSplitAction(steps, this.canActOn(split)),
      };
    });
  });

  protected readonly summaryItems = computed<SummaryItem[]>(() => {
    this.translate.dict();
    const kpi = this.kpi();
    return [
      {
        label: this.t('splits.total_distributed'),
        value: kpi ? this.formatCompact(kpi.total_net_distributed) : null,
        hint: kpi ? this.t('splits.kpi.completed_across', { count: kpi.completed_count }) : undefined,
      },
      {
        label: this.t('splits.pending_splits'),
        value: kpi ? kpi.pending_count : null,
        hint: this.t('splits.kpi.pending_sub'),
        tone: kpi && kpi.pending_count > 0 ? 'warning' : 'default',
      },
      {
        label: this.t('splits.total_silver_volume'),
        value: kpi ? this.formatCompact(kpi.total_estimated_volume) : null,
        hint: this.t('splits.kpi.volume_sub'),
      },
      {
        label: this.t('splits.participants'),
        value: kpi ? kpi.total_participants : null,
        hint: this.t('splits.kpi.recipients_sub'),
      },
    ];
  });

  protected readonly batchSummaryItems = computed<SummaryItem[]>(() => {
    this.translate.dict();
    return [
      { label: this.t('splits.batch.selectedSplits'), value: this.selectedSplits().length },
      { label: this.t('splits.batch.totalNetPayout'), value: this.formatAmount(this.selectedTotalNet()) },
      { label: this.t('splits.batch.totalRecipients'), value: this.selectedTotalParticipants() },
    ];
  });

  protected readonly statusTabs = computed<TabOption[]>(() => {
    this.translate.dict();
    return [
      { id: 'all', label: this.t('common.all') },
      ...STATUS_ORDER.map((status) => ({ id: status, label: this.statusLabel(status) })),
    ];
  });
  protected readonly activeStatusTab = computed(() => this.statusFilter() || 'all');

  protected readonly headerMenuItems = computed<MenuItem[]>(() => {
    this.translate.dict();
    const items: MenuItem[] = [
      { id: 'refresh', label: this.t('common.refreshNow'), disabled: this.loading() },
    ];
    if (this.canManageIslands()) {
      items.push({ id: 'islands', label: this.t('splits.catalog.manage') });
    }
    return items;
  });

  /** Row menus are built once per data change so the template bindings keep stable references. */
  protected readonly rowMenus = computed(() => {
    this.translate.dict();
    const menus = new Map<number, MenuItem[]>();
    for (const split of this.splits()) {
      const items: MenuItem[] = [];
      if (this.canActOn(split) && split.status === 'pending' && !split.archived_at) {
        items.push(
          split.island_tab_id
            ? { id: 'complete', label: this.t('splits.payout_complete'), icon: 'check' }
            : { id: 'assign-tab', label: this.t('splits.assign_tab'), icon: 'package' },
        );
      }
      if (this.canDeleteOn(split)) {
        items.push(
          split.archived_at
            ? { id: 'unarchive', label: this.t('splits.unarchive') }
            : {
                id: 'archive',
                label: this.t('splits.archive'),
                danger: true,
                separatorBefore: items.length > 0,
              },
        );
      }
      menus.set(split.id, items);
    }
    return menus;
  });

  protected readonly columns = computed<readonly DataTableColumn<SplitSummary>[]>(() => {
    this.translate.dict();
    return [
      {
        key: 'note',
        label: 'common.name',
        sortable: true,
        accessor: (row) => row.note ?? '',
      },
      {
        key: 'created_at',
        label: 'common.date',
        sortable: true,
        accessor: (row) => row.created_at,
      },
      {
        key: 'net',
        label: 'splits.list.total',
        align: 'right',
        accessor: (row) => this.netOf(row),
      },
      {
        key: 'perMember',
        label: 'splits.list.perMember',
        align: 'right',
        accessor: (row) => this.perMemberShare(row),
      },
      {
        key: 'status',
        label: 'common.status',
        sortable: true,
        accessor: (row) => row.status,
      },
      {
        key: 'created_by',
        label: 'splits.list.createdBy',
        accessor: (row) => row.created_by_username,
      },
      { key: 'actions', label: 'common.actions', align: 'right' },
    ];
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.searchTimer) {
        clearTimeout(this.searchTimer);
      }
    });
    void this.loadIslands();
    void this.loadKpi();
    void this.loadOverview();
    if (this.allOpen()) {
      void this.loadAll();
    }
  }

  protected async refreshNow(): Promise<void> {
    if (this.allOpen()) {
      this.allLoaded = true;
    }
    await Promise.all([
      this.loadKpi(),
      this.loadIslands(),
      this.loadOverview(),
      this.allOpen() ? this.load() : Promise.resolve(),
    ]);
  }

  /** Opens or closes the full table; opening it loads the first page once. */
  protected toggleAll(): void {
    const open = !this.allOpen();
    this.allOpen.set(open);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { view: open ? 'all' : null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
    if (open) {
      void this.loadAll();
    }
  }

  /** After a create, archive or payout: the cards, the queue, and the table when it is open. */
  private async refreshAfterChange(): Promise<void> {
    await Promise.all([
      this.loadKpi(),
      this.loadIslands(),
      this.loadOverview(),
      this.allLoaded ? this.load() : Promise.resolve(),
    ]);
  }

  private async loadAll(): Promise<void> {
    if (this.allLoaded) {
      return;
    }
    this.allLoaded = true;
    await this.load();
  }

  /** Open splits (pending and awaiting the event, oldest first) and the latest paid ones. */
  protected async loadOverview(): Promise<void> {
    this.openLoading.set(true);
    this.openFailed.set(false);
    const open = (status: SplitStatus) =>
      firstValueFrom(
        this.api.get<PaginatedData<SplitSummary>>('api/splits', {
          page: 1,
          limit: OPEN_SPLITS_LIMIT,
          status,
          sort: 'created_at',
          order: 'asc',
        }),
      );
    try {
      const [pending, awaiting] = await Promise.all([open('pending'), open('awaiting_event')]);
      this.openSplits.set(
        [...(pending.items ?? []), ...(awaiting.items ?? [])]
          .filter((split) => !split.archived_at)
          .sort((a, b) => a.created_at.localeCompare(b.created_at)),
      );
    } catch {
      this.openFailed.set(true);
    }
    try {
      const paid = await firstValueFrom(
        this.api.get<PaginatedData<SplitSummary>>('api/splits', {
          page: 1,
          limit: RECENT_PAID_LIMIT,
          status: 'completed',
          sort: 'created_at',
          order: 'desc',
        }),
      );
      this.recentPaid.set(paid.items ?? []);
    } catch {
      this.recentPaid.set([]);
    } finally {
      this.openLoading.set(false);
    }
  }

  protected compact(value: number): string {
    return formatCompactSilver(value, this.translate.locale());
  }

  protected age(iso: string): string {
    return formatAge(iso, this.translate.locale());
  }

  protected shortDate(iso: string | null | undefined): string {
    return formatShortDate(iso, this.translate.locale());
  }

  protected nextLabel(action: SplitNextAction): string {
    switch (action) {
      case 'assign-tab':
        return this.t('splits.next.assignTab');
      case 'set-value':
        return this.t('splits.next.setValue');
      case 'add-people':
        return this.t('splits.next.addPeople');
      case 'finish':
        return this.t('splits.next.finish');
      case 'wait-event':
        return this.t('splits.next.waitEvent');
      default:
        return this.t('splits.next.open');
    }
  }

  protected onHeaderMenu(id: string): void {
    if (id === 'refresh') {
      void this.refreshNow();
    } else if (id === 'islands') {
      void this.router.navigate(['/admin/islands']);
    }
  }

  protected onRowMenu(id: string, row: SplitSummary): void {
    switch (id) {
      case 'complete':
        this.openSingleAccept(row);
        break;
      case 'assign-tab':
        this.openSplit(row);
        break;
      case 'archive':
        this.askArchive(row);
        break;
      case 'unarchive':
        void this.unarchiveSplit(row);
        break;
    }
  }

  protected onStatusTab(id: string): void {
    const next: SplitStatus | '' = id === 'all' ? '' : isSplitStatus(id) ? id : '';
    if (next === this.statusFilter()) {
      return;
    }
    this.statusFilter.set(next);
    this.applyFilters();
  }

  protected onIslandChange(value: string): void {
    if (value === this.islandFilter()) {
      return;
    }
    this.islandFilter.set(value);
    this.applyFilters();
  }

  protected onArchivedChange(checked: boolean): void {
    this.showArchived.set(checked);
    this.applyFilters();
  }

  protected onSearchInput(value: string): void {
    this.searchInput.set(value);
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.applyFilters();
    }, SEARCH_DEBOUNCE_MS);
  }

  protected clearFilters(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.searchInput.set('');
    this.statusFilter.set('');
    this.islandFilter.set('');
    this.showArchived.set(false);
    this.applyFilters();
  }

  protected cityLabel(city: SplitIslandCity): string {
    return this.t(`splits.city.${city}` as TranslationKey);
  }

  protected statusLabel(status: SplitStatus): string {
    return this.t(`splits.status.${status}` as TranslationKey);
  }

  protected statusTone(status: SplitStatus): 'warning' | 'success' | 'neutral' | 'error' | 'info' {
    switch (status) {
      case 'pending':
        return 'warning';
      case 'awaiting_event':
        return 'info';
      case 'completed':
        return 'success';
      case 'lost':
        return 'error';
      default:
        return 'neutral';
    }
  }

  protected locationLabel(split: SplitSummary): string {
    if (!split.island_tab_id || !split.island_name || !split.island_tab_name) {
      return this.t('splits.no_location');
    }
    const place = locationPlace(this.t, {
      kind: split.island_kind,
      city: split.island_city,
    });
    return `${place} · ${split.island_name} · ${split.island_tab_name}`;
  }

  protected netOf(split: SplitSummary): number {
    return splitNet(split);
  }

  /** Net divided evenly by participants. Weighted shares are shown in the split detail. */
  protected perMemberShare(split: SplitSummary): number {
    return split.participant_count > 0 ? Math.round(this.netOf(split) / split.participant_count) : 0;
  }

  protected perMemberText(split: SplitSummary): string {
    return split.participant_count > 0 ? this.formatAmount(this.perMemberShare(split)) : '—';
  }

  protected openSplit(row: SplitSummary): void {
    void this.router.navigate(['/splits', row.id]);
  }

  protected askArchive(row: SplitSummary): void {
    this.archiveTarget.set(row);
  }

  protected async confirmArchive(): Promise<void> {
    const target = this.archiveTarget();
    if (!target) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/splits/${target.id}/archive`, {}));
      this.archiveTarget.set(null);
      this.toasts.success(this.t('splits.archiveSuccess'));
      await this.refreshAfterChange();
    } catch {
      this.toasts.error(this.t('splits.list.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async unarchiveSplit(row: SplitSummary): Promise<void> {
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/splits/${row.id}/unarchive`, {}));
      this.toasts.success(this.t('splits.unarchiveSuccess'));
      await this.refreshAfterChange();
    } catch {
      this.toasts.error(this.t('splits.list.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Table emitted a page, size or sort change. Search and filters are not read from here: the
   * page owns them. The reload is skipped when nothing the server needs has changed, which is the
   * echo of a filter change that already reloaded.
   */
  protected onPageChange(event: DataTablePageChange): void {
    const sort = event.sort && SORT_WHITELIST.has(event.sort.columnKey) ? event.sort : null;
    const changed =
      event.page !== this.page() ||
      event.pageSize !== this.pageSize() ||
      !sameSort(sort, this.sort());
    this.page.set(event.page);
    this.pageSize.set(event.pageSize);
    this.sort.set(sort);
    if (changed) {
      void this.load();
    }
  }

  protected islandLabel(island: SplitIsland): string {
    return islandLocationLabel(this.t, island);
  }

  protected needsTab(split: SplitSummary): boolean {
    return needsTab(split);
  }

  protected isSelected(id: number): boolean {
    return this.selectedIds().has(id);
  }

  protected toggleSelected(id: number, checked: boolean): void {
    const split = this.splits().find((item) => item.id === id);
    if (!split || !this.canActOn(split) || split.status !== 'pending' || split.archived_at) {
      return;
    }
    this.selectedIds.update((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  protected toggleAllPending(checked: boolean): void {
    this.selectedIds.set(
      checked
        ? new Set(this.actionablePendingSplits().map((split) => split.id))
        : new Set<number>(),
    );
  }

  protected clearSelection(): void {
    this.selectedIds.set(new Set<number>());
  }

  protected completeSelected(): void {
    if (this.selectedCount() === 0) {
      return;
    }
    this.showBatchConfirmDialog.set(true);
  }

  protected openSingleAccept(row: SplitSummary): void {
    if (!this.canActOn(row) || row.status !== 'pending' || row.archived_at) {
      return;
    }
    if (!row.island_tab_id) {
      this.toasts.error(this.t('splits.complete_needs_tab'));
      return;
    }
    this.selectedIds.set(new Set([row.id]));
    this.showBatchConfirmDialog.set(true);
  }

  protected async runBatchComplete(): Promise<void> {
    const ids = this.selectedSplits().map((split) => split.id);
    if (ids.length === 0) {
      return;
    }
    this.batchRunning.set(true);
    try {
      const result = await firstValueFrom(
        this.api.post<CompleteSplitsBatchResult>('api/splits/complete-batch', { split_ids: ids }),
      );
      this.selectedIds.set(new Set<number>());
      this.showBatchConfirmDialog.set(false);
      if (result.completed.length > 0) {
        this.toasts.success(this.t('splits.list.batchDone', { count: result.completed.length }));
      }
      for (const failure of result.failed) {
        this.toasts.error(this.t('splits.list.batchFailed', { id: failure.split_id }));
      }
      await this.refreshAfterChange();
    } catch {
      this.toasts.error(this.t('splits.list.error.action'));
    } finally {
      this.batchRunning.set(false);
    }
  }

  protected formatAmount(value: number | string | null | undefined): string {
    if (value === null || value === undefined) {
      return '—';
    }
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: 0 });
  }

  protected formatCompact(value: number | string | null | undefined): string {
    if (value === null || value === undefined || value === '') {
      return '0';
    }
    const num = Number(value);
    if (Number.isNaN(num)) return '0';
    const abs = Math.abs(num);
    if (abs >= 1_000_000_000) {
      return `${(num / 1_000_000_000).toFixed(2)}B`;
    }
    if (abs >= 1_000_000) {
      return `${(num / 1_000_000).toFixed(2)}M`;
    }
    if (abs >= 1_000) {
      return `${(num / 1_000).toFixed(1)}k`;
    }
    return num.toLocaleString(undefined, { maximumFractionDigits: 0 });
  }

  protected formatDate(iso: string): string {
    return new Date(iso).toLocaleString();
  }

  /** Pushes the page-owned filters into the URL, and resets the table to page 1. */
  private applyFilters(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.searchQuery.set(this.searchInput().trim());
    this.page.set(1);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        q: this.searchQuery() || null,
        status: this.statusFilter() || null,
        island: this.islandFilter() || null,
        archived: this.showArchived() ? 'true' : null,
        page: '1',
      },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
    void this.load();
  }

  private async loadKpi(): Promise<void> {
    try {
      this.kpi.set(await firstValueFrom(this.api.get<SplitKpiSummary>('api/splits/summary')));
    } catch {
      this.kpi.set(null);
    }
  }

  /** Every split matching the current filters and sort, for the CSV export. */
  protected readonly exportAll = (): Promise<readonly SplitSummary[]> =>
    fetchAllPages((page, limit) =>
      firstValueFrom(
        this.api.get<PaginatedData<SplitSummary>>('api/splits', this.splitParams(page, limit)),
      ),
    );

  private splitParams(page: number, limit: number): Record<string, string | number> {
    const params: Record<string, string | number> = { page, limit };
    if (this.statusFilter()) {
      params['status'] = this.statusFilter();
    }
    if (this.islandFilter()) {
      params['island_id'] = Number(this.islandFilter());
    }
    if (this.searchQuery()) {
      params['search'] = this.searchQuery();
    }
    if (this.showArchived() && this.canDelete()) {
      params['archived'] = 'true';
    }
    const sort = this.sort();
    if (sort) {
      params['sort'] = sort.columnKey;
      params['order'] = sort.direction;
    }
    return params;
  }

  protected async load(): Promise<void> {
    const request = ++this.loadRequest;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const data = await firstValueFrom(
        this.api.get<PaginatedData<SplitSummary>>(
          'api/splits',
          this.splitParams(this.page(), this.pageSize()),
        ),
      );
      if (request !== this.loadRequest) {
        return;
      }
      this.splits.set(data.items);
      this.totalItems.set(data.total_items);
    } catch {
      if (request === this.loadRequest) {
        this.loadFailed.set(true);
      }
    } finally {
      if (request === this.loadRequest) {
        this.loading.set(false);
      }
    }
  }

  private async loadIslands(): Promise<void> {
    try {
      const islands = await firstValueFrom(this.api.get<SplitIsland[]>('api/splits/islands'));
      this.islands.set(islands);
    } catch {
      this.toasts.error(this.t('splits.list.error.islands'));
    }
  }
}

export function isSplitBatchSelectable(status: SplitStatus): boolean {
  return status === 'pending';
}

export function isSplitAwaitingEvent(status: SplitStatus): boolean {
  return status === 'awaiting_event';
}

function isSplitStatus(value: string): value is SplitStatus {
  return (
    value === 'pending' ||
    value === 'awaiting_event' ||
    value === 'completed' ||
    value === 'not_completed' ||
    value === 'lost'
  );
}

// The roster weight helpers moved to `split-weights.ts`; re-exported for existing imports.
export {
  addCurrentUserToParticipants,
  evenParticipantWeight,
  participantWeightsAreValid,
  redistributeWeights,
  upgradeLegacyUnitShares,
} from './split-weights';
