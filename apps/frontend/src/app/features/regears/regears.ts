import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AcceptRegearRequest,
  PaginatedData,
  RegearBreakdownRow,
  RegearBudgetSummary,
  RegearDeathView,
  RegearStatus,
  RejectRegearRequest,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import {
  DataTable,
  type DataTableColumn,
  type DataTablePageChange,
  parseDataTableQuery,
} from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import { formatSilver, relativeDay } from '../bank/money';
import {
  REGEAR_SLOT_LABEL_KEYS,
  regearGearItems,
  regearIsVerified,
  regearItemIconUrl,
} from './regear-items';

/** Section tab inside the Regears page. Settings live on `/admin/regears`. */
type RegearTab = 'mine' | 'queue' | 'history';

/** Status filter applied on top of the section tab; `all` means no status narrowing. */
type StatusFilter = 'all' | RegearStatus;

function isRegearTab(value: string): value is RegearTab {
  return value === 'mine' || value === 'queue' || value === 'history';
}

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 250;

/** Queue cards loaded at first, and added by every "Show more". */
const QUEUE_PAGE = 20;

/** Rows of "Paid back recently". */
const RECENT_PAID = 5;

/**
 * Backend exposes no guild-wide regear stats/summary endpoint (only the
 * paginated `/deaths` list and the per-user `/me/summary` budget). The summary
 * band needs a full, unfiltered-by-status picture, so a separate fetch pulls
 * a large enough page of the same section-scoped dataset — independent of the
 * table's own small page size — to aggregate from and to count the status tabs.
 */
const STATS_FETCH_LIMIT = 1000;

/**
 * Regears: the officer queue ("Waiting for you") and the member's own deaths.
 *
 * Officers land on the queue: one card per pending request with the lost gear, whether the death
 * was verified on the killboard, the amount, and Reject / Pay back (both confirmed). Below it,
 * the last few paid-back regears and a link to the full history. History and "Mine" keep the
 * searchable table. Guild settings are an admin page linked from the overflow menu.
 */
@Component({
  selector: 'app-regears',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    Dialog,
    DataTable,
    DataTableCell,
    EmptyState,
    ErrorState,
    FilterBar,
    Icon,
    Loading,
    Menu,
    PageHeader,
    PageStack,
    StatusChip,
    SummaryBand,
    Tabs,
  ],
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .workbench-page > * {
      min-width: 0;
    }
    .rg-section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-block-end: 1rem;
    }
    .rg-section-title {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .rg-link {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      font-size: var(--ui-text-sm);
      font-weight: 600;
      color: var(--color-text-secondary);
      cursor: pointer;
    }
    .rg-link:hover {
      color: var(--color-text);
    }
    .rg-link:focus-visible {
      outline: var(--focus-ring);
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .rg-cards {
      display: grid;
      gap: 1rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .rg-card {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1rem 1.5rem;
      padding: 1.5rem;
      border-radius: var(--radius-panels, 1.25rem);
      background: var(--color-surface);
    }
    .rg-avatar {
      display: inline-grid;
      flex: none;
      place-items: center;
      width: 3rem;
      height: 3rem;
      border-radius: var(--radius-full);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: 1.1875rem;
      font-weight: 700;
      text-transform: uppercase;
    }
    .rg-card__who {
      display: grid;
      flex: 1 1 12rem;
      gap: 0.25rem;
      min-width: 0;
    }
    @media (min-width: 80rem) {
      .rg-card__who {
        flex: 0 0 17.5rem;
      }
    }
    .rg-card__name {
      font-size: 1.125rem;
      font-weight: 700;
      color: var(--color-text);
      text-decoration: none;
      overflow-wrap: anywhere;
    }
    .rg-card__name:hover {
      text-decoration: underline;
    }
    .rg-card__meta {
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .rg-items {
      display: flex;
      flex: 1 1 auto;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .rg-items img {
      display: block;
      width: 3.25rem;
      height: 3.25rem;
      border-radius: var(--radius-sm, 0.625rem);
      background: var(--color-surface-2);
      object-fit: contain;
    }
    .rg-proof {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.5rem 0.75rem;
      border-radius: var(--radius-sm, 0.625rem);
      font-size: 0.8125rem;
      font-weight: 700;
      white-space: nowrap;
    }
    .rg-proof[data-tone='success'] {
      background: color-mix(in srgb, var(--color-success) 8%, transparent);
      color: var(--color-success);
    }
    .rg-proof[data-tone='warning'] {
      background: color-mix(in srgb, var(--color-warning) 8%, transparent);
      color: var(--color-warning);
    }
    .rg-value {
      display: grid;
      gap: 0.125rem;
      min-width: 7rem;
      text-align: right;
    }
    .rg-value__amount {
      font-size: 1.125rem;
      font-weight: 800;
      color: var(--color-text);
      white-space: nowrap;
    }
    .rg-value__unit {
      font-size: 0.8125rem;
      font-weight: 500;
      color: var(--color-text-muted);
    }
    .rg-card__actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.625rem;
      margin-inline-start: auto;
    }
    .rg-more {
      display: flex;
      justify-content: center;
      margin-block-start: 1rem;
    }
    .rg-paid {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .rg-paid__row {
      display: flex;
      align-items: center;
      gap: 1rem;
      padding-block: 0.875rem;
      border-bottom: 1px solid var(--color-border);
      color: inherit;
      text-decoration: none;
    }
    .rg-paid__row:hover .rg-paid__name {
      text-decoration: underline;
    }
    .rg-paid__row:focus-visible {
      outline: var(--focus-ring);
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .rg-paid__icon {
      flex: none;
      color: var(--color-success);
    }
    .rg-paid__name {
      flex: 0 1 12.5rem;
      min-width: 0;
      font-size: 1rem;
      font-weight: 600;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .rg-paid__event {
      flex: 1;
      min-width: 0;
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .rg-paid__amount {
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
      white-space: nowrap;
    }
    .rg-paid__empty {
      margin: 0;
      font-size: var(--ui-text-sm);
      color: var(--color-text-secondary);
    }
    .regear-member {
      display: flex;
      flex-direction: column;
      gap: 0.125rem;
      min-width: 0;
    }
    .regear-member__name {
      font-weight: 600;
      color: var(--color-text);
      text-decoration: none;
    }
    .regear-member__name:hover {
      text-decoration: underline;
    }
    .regear-member__build,
    .regear-value__paid {
      font-size: var(--ui-text-xs);
      color: var(--color-text-secondary);
    }
    .regear-actions {
      display: inline-flex;
      align-items: center;
      justify-content: flex-end;
      gap: 0.375rem;
    }
  `,
  template: `
    <app-page-header
      [title]="t('regears.title')"
      [subtitle]="t('regears.subtitle')"
      [menuItems]="headerMenu()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onHeaderMenu($event)"
    >
      @if (canOpenNewRequest()) {
        <a
          class="btn btn--sm"
          [class.btn--primary]="tab() === 'mine'"
          [class.btn--soft]="tab() !== 'mine'"
          routerLink="/regears/new"
        >
          <app-icon name="plus" size="0.875rem" />
          {{ t('regears.newRequest') }}
        </a>
      }
      @if (tabOptions().length > 1) {
        <app-tabs
          pageTabs
          [ariaLabel]="t('regears.views')"
          [options]="tabOptions()"
          [active]="tab()"
          (activeChange)="switchTab($event)"
        />
      }
    </app-page-header>

    <app-page-stack class="workbench-page">
      @if (tab() === 'queue') {
        <section aria-labelledby="rg-waiting-title">
          <div class="rg-section-head">
            <h2 id="rg-waiting-title" class="rg-section-title">
              {{ t('regears.waiting', { count: totalItems() }) }}
            </h2>
          </div>

          @if (loading() && deaths().length === 0) {
            <app-loading variant="lines" [rows]="3" [label]="t('common.loading')" />
          } @else if (loadFailed()) {
            <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
          } @else if (deaths().length === 0) {
            <app-empty-state icon="shield" compact [message]="t('regears.waitingEmpty')" />
          } @else {
            <ul class="rg-cards">
              @for (death of deaths(); track death.id; let first = $first) {
                <li class="rg-card">
                  <span class="rg-avatar" aria-hidden="true">{{ initial(death.player_name) }}</span>
                  <div class="rg-card__who">
                    <a
                      class="rg-card__name"
                      [routerLink]="['/regears', death.id]"
                      [attr.aria-label]="t('regears.open', { name: death.player_name })"
                    >{{ death.player_name }}</a>
                    <span class="rg-card__meta">{{ cardMeta(death) }}</span>
                  </div>
                  @if (gearItems(death).length > 0) {
                    <ul class="rg-items" [attr.aria-label]="t('regears.lostItems')">
                      @for (item of gearItems(death); track item.slot) {
                        <li>
                          <img
                            [src]="itemIcon(item)"
                            [alt]="slotLabel(item)"
                            [title]="slotLabel(item)"
                            width="52"
                            height="52"
                            loading="lazy"
                          />
                        </li>
                      }
                    </ul>
                  }
                  <span class="rg-proof" [attr.data-tone]="isVerified(death) ? 'success' : 'warning'">
                    <app-icon [name]="isVerified(death) ? 'shield-check' : 'alert'" size="0.9375rem" />
                    {{ isVerified(death) ? t('regears.proof.verified') : t('regears.source.selfReported') }}
                  </span>
                  <span class="rg-value">
                    <span class="rg-value__amount num">{{ formatAmount(death.auto_estimate_total) }}</span>
                    <span class="rg-value__unit">{{ t('regears.silver') }}</span>
                  </span>
                  <div class="rg-card__actions">
                    <button type="button" class="btn btn--outline" [disabled]="acting()" (click)="openReject(death)">
                      {{ t('regears.reject') }}
                    </button>
                    <button
                      type="button"
                      class="btn"
                      [class.btn--primary]="first"
                      [class.btn--soft]="!first"
                      [disabled]="acting()"
                      (click)="askApprove(death)"
                    >
                      <app-icon name="check" size="1.125rem" />
                      {{ t('regears.payBack') }}
                    </button>
                  </div>
                </li>
              }
            </ul>
            @if (totalItems() > deaths().length) {
              <div class="rg-more">
                <button type="button" class="btn btn--ghost btn--sm" [disabled]="loading()" (click)="showMoreQueue()">
                  {{ t('regears.showMore', { count: totalItems() - deaths().length }) }}
                </button>
              </div>
            }
          }
        </section>

        <section aria-labelledby="rg-paid-title">
          <div class="rg-section-head">
            <h2 id="rg-paid-title" class="rg-section-title">{{ t('regears.paidRecently') }}</h2>
            <button type="button" class="rg-link" (click)="switchTab('history')">
              {{ t('regears.seeAll') }}
              <app-icon name="arrow-right" size="1rem" />
            </button>
          </div>
          @if (recentPaid().length === 0) {
            <p class="rg-paid__empty">{{ t('regears.noneRecent') }}</p>
          } @else {
            <ul class="rg-paid">
              @for (death of recentPaid(); track death.id) {
                <li>
                  <a class="rg-paid__row" [routerLink]="['/regears', death.id]">
                    <app-icon class="rg-paid__icon" name="check" size="1.125rem" />
                    <span class="rg-paid__name">{{ death.player_name }}</span>
                    <span class="rg-paid__event">{{ death.event_title }}</span>
                    <span class="rg-paid__amount num">{{ formatAmount(death.final_amount) }}</span>
                  </a>
                </li>
              }
            </ul>
          }
        </section>
      } @else {
        @if (loading() && deaths().length === 0) {
          <app-loading variant="summary" [label]="t('common.loading')" />
        } @else if (!loadFailed()) {
          <app-summary-band [items]="summaryItems()" [ariaLabel]="t('regears.summary.label')" />
        }

        <app-filter-bar
          [searchLabel]="t('regears.searchLabel')"
          [searchPlaceholder]="t('regears.searchPlaceholder')"
          [query]="search()"
          [activeCount]="activeFilterCount()"
          (queryChange)="onSearch($event)"
          (clear)="clearFilters()"
        >
          @if (statusOptions().length > 0) {
            <app-tabs
              filterPrimary
              variant="segmented"
              [ariaLabel]="t('regears.statusFilter')"
              [options]="statusOptions()"
              [active]="statusFilter()"
              (activeChange)="setStatus($event)"
            />
          }
        </app-filter-bar>

        <app-data-table
          [columns]="columns()"
          [rows]="deaths()"
          [loading]="loading()"
          [error]="loadFailed()"
          (retry)="load()"
          [trackBy]="trackById"
          [pageSize]="pageSize"
          [serverMode]="true"
          [totalItems]="totalItems()"
          [hideSearch]="true"
          [stickyFirstColumn]="true"
          [ariaLabel]="t('regears.tableLabel')"
          emptyIcon="shield"
          emptyLabel="regears.empty"
          [rowClickable]="true"
          (rowClick)="openDeath($event)"
          exportFileName="regears"
          [exportRows]="exportAll"
          mobileLayout="stack"
          (pageChange)="onTableChange($event)"
        >
          <ng-template dataTableCell="player_name" let-row>
            <div class="regear-member">
              <a class="regear-member__name" [routerLink]="['/regears', row.id]">{{ row.player_name }}</a>
              <span class="inline-flex flex-wrap items-center gap-1.5">
                @if (row.primary_build_name) {
                  <span class="regear-member__build">{{ row.primary_build_name }}</span>
                }
                @if (row.source === 'self_reported') {
                  <span class="chip chip--neutral">{{ t('regears.source.selfReported') }}</span>
                }
              </span>
            </div>
          </ng-template>

          <ng-template dataTableCell="event" let-row>
            <span class="text-sm">{{ row.event_title }}</span>
          </ng-template>

          <ng-template dataTableCell="status" let-row>
            <app-status-chip [value]="row.status" [label]="statusLabel(row.status)" />
          </ng-template>

          <ng-template dataTableCell="estimate" let-row>
            <div class="regear-value">
              <span class="num text-sm font-semibold">{{ formatSilverLabel(row.auto_estimate_total) }}</span>
              @if (row.status === 'approved' && row.final_amount !== null) {
                <span class="regear-value__paid num">
                  {{ t('regears.final') }}: {{ formatSilverLabel(row.final_amount) }}
                </span>
              }
            </div>
          </ng-template>

          <ng-template dataTableCell="killed" let-row>
            <span class="num text-sm">{{ formatDate(row.killed_at) }}</span>
          </ng-template>

          <ng-template dataTableCell="actions" let-row>
            <div class="regear-actions">
              @if (canRequest(row)) {
                <button
                  type="button"
                  class="btn btn--primary btn--sm"
                  (click)="requestRegear(row.id, $event)"
                  [disabled]="acting()"
                >
                  {{ t('regears.request') }}
                </button>
              } @else if (canAdjudicateRow(row)) {
                <button
                  type="button"
                  class="btn btn--soft btn--sm"
                  (click)="askApprove(row)"
                  [disabled]="acting()"
                >
                  {{ t('regears.payBack') }}
                </button>
              }
              <app-menu
                [items]="rowMenu(row)"
                [label]="t('regears.rowMenu', { name: row.player_name })"
                (itemSelect)="onRowMenu($event, row)"
              />
            </div>
          </ng-template>
        </app-data-table>
      }
    </app-page-stack>

    @if (approveTarget(); as target) {
      <app-dialog [title]="t('regears.approveTitle')" icon="check" size="sm" (closed)="closeApprove()">
        <div class="grid gap-3">
          <p class="text-sm">
            <span class="font-semibold">{{ target.player_name }}</span>
            · {{ target.event_title }}
          </p>
          <p class="text-sm text-[var(--color-text-secondary)]">{{ t('regears.approveBody') }}</p>
          <p class="text-sm">
            {{ t('regears.approveTotal') }}:
            <span class="num font-semibold">{{ formatSilverLabel(approveTotal(target)) }}</span>
          </p>
        </div>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeApprove()">{{ t('common.cancel') }}</button>
          <button
            type="button"
            class="btn btn--primary"
            (click)="confirmApprove()"
            [disabled]="acting()"
          >
            {{ t('regears.approveConfirm') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (rejectTarget(); as target) {
      <app-dialog [title]="t('regears.rejectTitle')" icon="alert" size="sm" (closed)="closeReject()">
        <form id="regear-reject-form" class="grid gap-3" (submit)="confirmReject($event)">
          <p class="text-sm">
            <span class="font-semibold">{{ target.player_name }}</span>
            · {{ target.event_title }}
          </p>
          <p class="text-sm text-[var(--color-text-secondary)]">{{ t('regears.rejectWarning') }}</p>
          <label class="grid gap-1">
            <span class="label">{{ t('regears.rejectReason') }}</span>
            <textarea
              class="textarea"
              rows="3"
              required
              [value]="rejectNote()"
              (input)="onRejectNote($event)"
            ></textarea>
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeReject()">{{ t('common.cancel') }}</button>
          <button
            type="submit"
            form="regear-reject-form"
            class="btn btn--danger"
            [disabled]="acting() || rejectNote().trim().length === 0"
          >
            {{ t('regears.reject') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Regears {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly pageSize = PAGE_SIZE;
  protected readonly tab = signal<RegearTab>('mine');
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly acting = signal(false);
  protected readonly deaths = signal<RegearDeathView[]>([]);
  protected readonly totalItems = signal(0);
  protected readonly summary = signal<RegearBudgetSummary | null>(null);

  /** Queue cards shown; "Show more" raises it. */
  private readonly queueLimit = signal(QUEUE_PAGE);
  /** Newest approved regears, for "Paid back recently" under the queue. */
  protected readonly recentPaid = signal<RegearDeathView[]>([]);

  /** Officer decisions in progress (the dialogs render while these are set). */
  protected readonly approveTarget = signal<RegearDeathView | null>(null);
  protected readonly rejectTarget = signal<RegearDeathView | null>(null);
  protected readonly rejectNote = signal('');

  /**
   * Full (unpaginated, up to `STATS_FETCH_LIMIT`) dataset for the current
   * section's scope, used for the summary band and the status tab counts —
   * kept separate from `deaths()`, which holds just the table's current page.
   */
  private readonly statsDeaths = signal<RegearDeathView[]>([]);

  /** Free-text search, owned by the page and sent to the server. */
  protected readonly search = signal('');
  protected readonly statusFilter = signal<StatusFilter>('all');
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly initialQuery = parseDataTableQuery(this.route.snapshot.queryParamMap, {
    defaultPageSize: PAGE_SIZE,
  });
  private readonly tablePage = signal(this.initialQuery.page);
  private readonly tablePageSize = signal(this.initialQuery.pageSize);
  private readonly tableSort = signal<DataTablePageChange['sort']>(this.initialQuery.sort);

  protected readonly canAdjudicate = computed(() => this.auth.hasPermission('regear.adjudicate'));
  protected readonly canOpenNewRequest = computed(() => this.auth.hasPermission('regear.request'));
  protected readonly canManageSettings = computed(() =>
    this.auth.hasPermission('regear.settings.manage'),
  );
  protected readonly currentUserId = computed(() => this.auth.profile()?.user_id ?? null);

  protected readonly activeFilterCount = computed(() => (this.statusFilter() === 'all' ? 0 : 1));

  protected readonly tabOptions = computed<TabOption[]>(() => {
    if (!this.canAdjudicate()) {
      return [{ id: 'mine', label: this.t('regears.tab.mine') }];
    }
    return [
      { id: 'queue', label: this.t('regears.tab.queue') },
      { id: 'history', label: this.t('regears.tab.history') },
      { id: 'mine', label: this.t('regears.tab.mine') },
    ];
  });

  /**
   * Status switch shown next to the search. The queue has none. Counts come from the
   * unpaginated stats fetch.
   */
  protected readonly statusOptions = computed<TabOption[]>(() => {
    const tab = this.tab();
    if (tab === 'queue') {
      return [];
    }
    const all = this.statsDeaths();
    const count = (status: RegearStatus) => all.filter((d) => d.status === status).length;
    if (tab === 'history') {
      return [
        { id: 'all', label: this.t('regears.status.all'), count: count('approved') + count('rejected') },
        { id: 'approved', label: this.t('regears.status.approved'), count: count('approved') },
        { id: 'rejected', label: this.t('regears.status.rejected'), count: count('rejected') },
      ];
    }
    return [
      { id: 'all', label: this.t('regears.status.all'), count: all.length },
      { id: 'available', label: this.t('regears.status.available'), count: count('available') },
      { id: 'pending', label: this.t('regears.status.pending'), count: count('pending') },
      { id: 'approved', label: this.t('regears.status.approved'), count: count('approved') },
      { id: 'rejected', label: this.t('regears.status.rejected'), count: count('rejected') },
    ];
  });

  /** Totals for the summary band of the Mine and History sections. */
  protected readonly summaryItems = computed<SummaryItem[]>(() => {
    const all = this.statsDeaths();
    const pending = all.filter((d) => d.status === 'pending');
    const credited: SummaryItem = {
      label: this.t('regears.stat.totalReimbursed'),
      value: this.formatSilverLabel(this.approvedTotal()),
      hint: this.t('regears.stat.approvedAmount'),
    };

    if (this.tab() === 'mine') {
      const summary = this.summary();
      return [
        {
          label: this.t('regears.budget.weekly'),
          value: `${summary?.weekly_balance ?? 0} / ${summary?.weekly_cap ?? 0}`,
          hint: this.t('regears.budget.weeklyHint'),
        },
        {
          label: this.t('regears.budget.bonus'),
          value: `${summary?.bonus_balance ?? 0} / ${summary?.bonus_cap ?? 0}`,
          hint: this.t('regears.budget.bonusHint'),
        },
        {
          label: this.t('regears.status.pending'),
          value: pending.length,
          hint: this.t('regears.summary.awaiting'),
          tone: pending.length > 0 ? 'warning' : 'default',
        },
        credited,
      ];
    }

    return [
      {
        label: this.t('regears.status.approved'),
        value: all.filter((d) => d.status === 'approved').length,
        hint: this.t('regears.summary.approvedHint'),
      },
      {
        label: this.t('regears.status.rejected'),
        value: all.filter((d) => d.status === 'rejected').length,
        hint: this.t('regears.summary.rejectedHint'),
      },
      credited,
    ];
  });

  /** Sums `final_amount` (the officer-approved payout), not the pre-adjudication estimate. */
  private readonly approvedTotal = computed(() =>
    this.statsDeaths().reduce((sum, d) => sum + (Number(d.final_amount) || 0), 0),
  );

  protected readonly headerMenu = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [
      { id: 'refresh', label: this.t('common.refreshNow'), icon: 'refresh', disabled: this.loading() },
    ];
    if (this.canManageSettings()) {
      items.push({ id: 'settings', label: this.t('regears.settingsLink'), icon: 'settings' });
    }
    return items;
  });

  protected readonly trackById = (death: RegearDeathView): unknown => death.id;

  protected readonly canAdjudicateRow = (death: RegearDeathView): boolean =>
    this.canAdjudicate() && death.status === 'pending';

  protected readonly columns = computed<readonly DataTableColumn<RegearDeathView>[]>(() => [
    {
      key: 'player_name',
      label: 'common.player',
      sortable: true,
      searchable: true,
      accessor: (death) => death.player_name,
    },
    {
      key: 'event',
      label: 'regears.event',
      accessor: (death) => death.event_title,
    },
    {
      key: 'status',
      label: 'common.status',
      sortable: true,
      accessor: (death) => death.status,
    },
    {
      key: 'estimate',
      label: 'regears.itemsValue',
      align: 'right',
      accessor: (death) => death.auto_estimate_total,
    },
    {
      key: 'killed',
      label: 'regears.killedAt',
      accessor: (death) => death.killed_at,
    },
    {
      key: 'actions',
      label: 'common.actions',
      align: 'right',
    },
  ]);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.searchTimer));
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const fallback: RegearTab = this.canAdjudicate() ? 'queue' : 'mine';
      const requested = params.get('tab') ?? fallback;
      const tab = isRegearTab(requested) && (requested === 'mine' || this.canAdjudicate())
        ? requested
        : 'mine';
      if (tab !== this.tab()) {
        this.switchTab(tab);
      } else {
        void this.load();
      }
    });
  }

  protected switchTab(next: string): void {
    if (!isRegearTab(next)) {
      return;
    }
    if ((next === 'queue' || next === 'history') && !this.canAdjudicate()) {
      return;
    }
    this.tab.set(next);
    this.tablePage.set(1);
    this.search.set('');
    this.statusFilter.set('all');
    this.tableSort.set(null);
    this.queueLimit.set(QUEUE_PAGE);
    this.deaths.set([]);
    void this.load();
  }

  protected setStatus(next: string): void {
    if (!this.statusOptions().some((option) => option.id === next)) {
      return;
    }
    this.statusFilter.set(next as StatusFilter);
    this.tablePage.set(1);
    void this.load();
  }

  protected onSearch(query: string): void {
    this.search.set(query);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.tablePage.set(1);
      void this.load();
    }, SEARCH_DEBOUNCE_MS);
  }

  protected clearFilters(): void {
    clearTimeout(this.searchTimer);
    this.search.set('');
    this.statusFilter.set('all');
    this.tablePage.set(1);
    void this.load();
  }

  protected onTableChange(event: DataTablePageChange): void {
    // Search lives in the filter bar and status in the tab switch; the table's own
    // search box is hidden, so its echoed search and column filters are ignored.
    this.tablePage.set(event.page);
    this.tablePageSize.set(event.pageSize);
    this.tableSort.set(event.sort);
    void this.load();
  }

  protected showMoreQueue(): void {
    this.queueLimit.update((limit) => limit + QUEUE_PAGE);
    void this.load();
  }

  protected onHeaderMenu(id: string): void {
    if (id === 'refresh') {
      void this.refreshNow();
    } else if (id === 'settings') {
      void this.router.navigate(['/admin/regears']);
    }
  }

  protected async refreshNow(): Promise<void> {
    await this.load();
  }

  protected openDeath(death: RegearDeathView): void {
    void this.router.navigate(['/regears', death.id]);
  }

  protected rowMenu(death: RegearDeathView): MenuItem[] {
    const items: MenuItem[] = [{ id: 'open', label: this.t('regears.viewDetails') }];
    if (this.canAdjudicateRow(death)) {
      items.push({ id: 'reject', label: this.t('regears.reject'), danger: true, separatorBefore: true });
    }
    return items;
  }

  protected onRowMenu(id: string, death: RegearDeathView): void {
    if (id === 'open') {
      this.openDeath(death);
    } else if (id === 'reject') {
      this.openReject(death);
    }
  }

  protected canRequest(death: RegearDeathView): boolean {
    return (
      this.tab() === 'mine' &&
      death.status === 'available' &&
      death.user_id === this.currentUserId() &&
      this.auth.hasPermission('regear.request')
    );
  }

  protected async requestRegear(deathId: number, event: Event): Promise<void> {
    event.stopPropagation();
    event.preventDefault();
    if (this.acting()) {
      return;
    }
    this.acting.set(true);
    try {
      await firstValueFrom(this.api.post<RegearDeathView>(`api/regear/deaths/${deathId}/request`));
      this.toasts.success(this.t('regears.requested'));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.acting.set(false);
    }
  }

  /** The approved amount is the sum of included slots at their estimated prices. */
  protected approveTotal(death: RegearDeathView): number {
    return death.auto_estimate_breakdown
      .filter((row) => row.included)
      .reduce((sum, row) => sum + (Number(row.unit_price) || 0) * row.quantity, 0);
  }

  protected askApprove(death: RegearDeathView): void {
    this.approveTarget.set(death);
  }

  protected closeApprove(): void {
    this.approveTarget.set(null);
  }

  protected async confirmApprove(): Promise<void> {
    const death = this.approveTarget();
    if (!death || this.acting()) {
      return;
    }
    this.acting.set(true);
    try {
      const payload: AcceptRegearRequest = {
        final_amount: this.approveTotal(death),
        breakdown: death.auto_estimate_breakdown,
      };
      await firstValueFrom(
        this.api.post<RegearDeathView>(`api/regear/requests/${death.id}/accept`, payload),
      );
      this.approveTarget.set(null);
      this.toasts.success(this.t('regears.accepted'));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.acting.set(false);
    }
  }

  protected openReject(death: RegearDeathView): void {
    this.rejectNote.set('');
    this.rejectTarget.set(death);
  }

  protected closeReject(): void {
    this.rejectTarget.set(null);
  }

  protected onRejectNote(event: Event): void {
    this.rejectNote.set((event.target as HTMLTextAreaElement).value);
  }

  protected async confirmReject(event: Event): Promise<void> {
    event.preventDefault();
    const death = this.rejectTarget();
    const note = this.rejectNote().trim();
    if (!death || !note || this.acting()) {
      return;
    }
    this.acting.set(true);
    try {
      const payload: RejectRegearRequest = { note };
      await firstValueFrom(
        this.api.post<RegearDeathView>(`api/regear/requests/${death.id}/reject`, payload),
      );
      this.rejectTarget.set(null);
      this.toasts.success(this.t('regears.rejected'));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.acting.set(false);
    }
  }

  protected gearItems(death: RegearDeathView): RegearBreakdownRow[] {
    return regearGearItems(death);
  }

  protected itemIcon(item: RegearBreakdownRow): string {
    return regearItemIconUrl(item.item_id, item.quality || 1);
  }

  protected slotLabel(item: RegearBreakdownRow): string {
    return this.t(REGEAR_SLOT_LABEL_KEYS[item.slot]);
  }

  protected isVerified(death: RegearDeathView): boolean {
    return regearIsVerified(death);
  }

  protected initial(name: string): string {
    return name.trim().charAt(0) || '?';
  }

  /** "Event · build · day" under the member's name on a queue card. */
  protected cardMeta(death: RegearDeathView): string {
    return [death.event_title, death.primary_build_name, relativeDay(death.killed_at, this.translate.locale())]
      .filter((part): part is string => !!part)
      .join(' · ');
  }

  /** Number only, for the queue cards (the unit sits under it). */
  protected formatAmount(value: number | string | null): string {
    if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) {
      return '—';
    }
    return formatSilver(value, this.translate.locale());
  }

  /** Number with the unit, for the table and the dialogs. */
  protected formatSilverLabel(value: number | string | null): string {
    const amount = this.formatAmount(value);
    return amount === '—' ? amount : `${amount} ${this.t('regears.silver')}`;
  }

  protected formatDate(value: string | null): string {
    if (!value) {
      return '—';
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString(this.translate.locale());
  }

  protected statusLabel(status: RegearStatus): string {
    switch (status) {
      case 'approved':
        return this.t('regears.status.approved');
      case 'rejected':
        return this.t('regears.status.rejected');
      case 'pending':
        return this.t('regears.status.pending');
      default:
        return this.t('regears.status.available');
    }
  }

  /** Every death matching the current tab, status, search and sort, for the CSV export. */
  protected readonly exportAll = (): Promise<readonly RegearDeathView[]> =>
    fetchAllPages((page, limit) =>
      firstValueFrom(
        this.api.get<PaginatedData<RegearDeathView>>(
          'api/regear/deaths',
          this.deathParams(page, limit),
        ),
      ),
    );

  private deathParams(
    page: number,
    limit: number,
  ): Record<string, string | number | boolean | undefined> {
    const tab = this.tab();
    const status = this.statusFilter();
    const sort = this.tableSort();
    const params: Record<string, string | number | boolean | undefined> = {
      page,
      limit,
      global: tab !== 'mine',
      search: this.search().trim() || undefined,
      sort: sort?.columnKey,
      order: sort?.direction,
    };
    if (tab === 'queue') {
      params['status'] = 'pending';
    } else if (tab === 'history') {
      params['history'] = true;
      if (status === 'approved' || status === 'rejected') {
        params['status'] = status;
      }
    } else if (status !== 'all') {
      params['status'] = status;
    }
    return params;
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const tab = this.tab();
      const page = await firstValueFrom(
        this.api.get<PaginatedData<RegearDeathView>>(
          'api/regear/deaths',
          tab === 'queue'
            ? this.deathParams(1, this.queueLimit())
            : this.deathParams(this.tablePage(), this.tablePageSize()),
        ),
      );
      this.deaths.set(page.items);
      this.totalItems.set(page.total_items);

      if (tab === 'queue') {
        await this.loadRecentPaid();
        return;
      }

      if (tab === 'mine') {
        const summary = await firstValueFrom(
          this.api.get<RegearBudgetSummary>('api/regear/me/summary'),
        );
        this.summary.set(summary);
      }

      await this.loadStats(this.deathParams(1, STATS_FETCH_LIMIT));
    } catch {
      this.loadFailed.set(true);
      this.toasts.error(this.t('common.error'));
      this.deaths.set([]);
      this.totalItems.set(0);
    } finally {
      this.loading.set(false);
    }
  }

  /**
   * Newest approved regears. The list API sorts by kill time only, so a page of approved deaths is
   * re-sorted by decision time here.
   */
  private async loadRecentPaid(): Promise<void> {
    try {
      const page = await firstValueFrom(
        this.api.get<PaginatedData<RegearDeathView>>('api/regear/deaths', {
          page: 1,
          limit: 50,
          global: true,
          history: true,
          status: 'approved',
        }),
      );
      const items = [...(page.items ?? [])].sort((a, b) =>
        (b.decided_at ?? b.killed_at).localeCompare(a.decided_at ?? a.killed_at),
      );
      this.recentPaid.set(items.slice(0, RECENT_PAID));
    } catch {
      // Supplementary list; the queue above already surfaced any outage.
      this.recentPaid.set([]);
    }
  }

  /**
   * Fetches the full (well beyond one table page) dataset for the current
   * section's scope so the summary band and tab counts aggregate across every
   * matching death, not just the page shown in the table. Reuses the same
   * `global` scope as the table fetch but drops the status/search/sort
   * narrowing so every status is counted.
   */
  private async loadStats(
    tableParams: Record<string, string | number | boolean | undefined>,
  ): Promise<void> {
    try {
      const page = await firstValueFrom(
        this.api.get<PaginatedData<RegearDeathView>>('api/regear/deaths', {
          page: 1,
          limit: STATS_FETCH_LIMIT,
          global: tableParams['global'],
        }),
      );
      this.statsDeaths.set(page.items);
    } catch {
      // Summary and counts are supplementary; the table fetch above already surfaced any error.
    }
  }
}
