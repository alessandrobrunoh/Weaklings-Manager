import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, type Params } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  PaginatedData,
  SiphonedBatchSummary,
  SiphonedEntryMutationRequest,
  SiphonedEntryView,
  SiphonedIngestRequest,
  SiphonedIngestResponse,
  SiphonedPlayerBalance,
  SiphonedSettlementQuote,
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
  parseDataTableQuery,
} from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { AlbionLogPreview } from '../../shared/components/albion-log-preview/albion-log-preview';
import { DataTableFooterCell } from '../../shared/components/data-table/data-table-footer-cell';
import { DateTimeInput } from '../../shared/components/datetime-input/datetime-input';
import { Dialog } from '../../shared/components/dialog/dialog';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { albionDateToIso, isAlbionLogReady, parseAlbionLog } from '../../shared/utils/albion-log-import';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';

type SiphonedTab = 'balances' | 'entries' | 'batches';
type BalanceStatus = 'all' | 'debt' | 'credit';
type EntryDraft = Record<'occurred_at' | 'player_name' | 'reason' | 'amount', string>;
type ConfirmTarget = { kind: 'entry'; id: number } | { kind: 'batch'; id: string };

function isSiphonedTab(value: string): value is SiphonedTab {
  return value === 'balances' || value === 'entries' || value === 'batches';
}

function isBalanceStatus(value: string): value is BalanceStatus {
  return value === 'all' || value === 'debt' || value === 'credit';
}

type EntryReason = '' | 'Deposit' | 'Withdrawal';

function toEntryReason(value: string | null | undefined): EntryReason {
  return value === 'Deposit' || value === 'Withdrawal' ? value : '';
}

/**
 * Each tab's table and filter bar keep their state in the URL under the tab's prefix
 * (`balances.*`, `entries.*`, `batches.*`), so the tables never read each other's params.
 * The entries reason is a filter-bar facet the table reads as `entries.reason`.
 */
const ENTRY_FILTER_KEYS: readonly string[] = ['reason'];
const ENTRY_PAGE_SIZE = 10;
const URL_SEARCH_DEBOUNCE_MS = 300;

function emptyEntryDraft(): EntryDraft {
  return {
    occurred_at: '',
    player_name: '',
    reason: '',
    amount: '',
  };
}

/**
 * The backend exposes no single guild-wide balance/aggregate endpoint for
 * siphoned energy (only per-player balances via `GET /balances`, paginated).
 * The summary band and the per-member table need every player, so one fetch
 * pulls a large enough page of balances to sum and sort from.
 */
const STATS_FETCH_LIMIT = 1000;

/** Server limits of `POST /api/siphoned/ingest` (`MAX_ROWS_PER_INGEST`, reason length). */
const INGEST_MAX_ROWS = 1000;
const INGEST_MAX_REASON = 64;

/**
 * Siphoned Energy operations page.
 *
 * Officers can paste an Albion export and import it as an immutable batch;
 * every authenticated member with view permission can inspect debts and the
 * raw ledger. The shared Albion log parser accepts a JSON array or rows
 * separated by tabs, semicolons or commas, so copied game or spreadsheet data
 * works without a separate preprocessing step.
 */
@Component({
  selector: 'app-siphoned',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AlbionLogPreview,
    DataTable,
    DataTableCell,
    DataTableFooterCell,
    DateTimeInput,
    Dialog,
    FilterBar,
    Icon,
    PageHeader,
    PageStack,
    StatusChip,
    SummaryBand,
    Tabs,
  ],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .sp-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 1rem;
    }
    .sp-meta .hint {
      flex: 1 1 18rem;
      min-width: 0;
    }
    .sp-updated {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      min-height: 1.75rem;
      padding: 0.25rem 0.75rem;
      border-radius: var(--radius-pills);
      background: var(--color-surface);
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
      font-weight: 600;
      white-space: nowrap;
    }
    /* Inline info banner (Kit · Feedback). */
    .sp-banner {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin: 0;
      padding: 0.875rem 1.25rem;
      border: 1px solid color-mix(in oklab, var(--color-info) 35%, transparent);
      border-radius: var(--radius-cards);
      background: color-mix(in oklab, var(--color-info) 10%, var(--color-surface));
      font-size: var(--ui-text-sm);
      font-weight: 600;
    }
    .sp-banner app-icon {
      flex: none;
      color: var(--color-info);
    }
    .sp-total {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      margin: 1rem 0;
      padding: 1.125rem 1.25rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface-2);
    }
    .sp-total__value {
      font-size: var(--ui-text-stat, 1.75rem);
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      line-height: 1.15;
    }
  `,
  template: `
    <app-page-header
      [title]="t('siphoned.title')"
      [subtitle]="t('siphoned.subtitle')"
      [menuItems]="headerMenu()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onHeaderMenu($event)"
    >
      @if (canIngest()) {
        <ng-container ngProjectAs="[pageActions]">
          <button type="button" class="btn btn--soft btn--sm" (click)="openEntryForm()">
            <app-icon name="plus" size="0.875rem" />
            {{ t('siphoned.addEntry') }}
          </button>
          <button type="button" class="btn btn--primary btn--sm" (click)="openIngestForm()">
            <app-icon name="sparkles" size="0.875rem" />
            {{ t('siphoned.ingest') }}
          </button>
        </ng-container>
      }
      <app-tabs
        pageTabs
        [options]="tabOptions()"
        [active]="tab()"
        (activeChange)="switchTab($event)"
      />
    </app-page-header>

    <app-page-stack>
      @if (!canIngest()) {
        <p class="sp-banner" role="status">
          <app-icon name="lock" size="1rem" />
          <span>{{ t('siphoned.missingManagePermission') }}</span>
        </p>
      }

      <app-summary-band [ariaLabel]="t('siphoned.summary')" [items]="summaryItems()" />

      <div class="sp-meta">
        <p class="hint">{{ t('siphoned.hint') }}</p>
        <span class="sp-updated">
          <app-icon name="refresh" size="0.75rem" />
          {{ t('siphoned.lastUpdated') }}: {{ lastUpdatedLabel() }}
        </span>
      </div>

      @if (tab() === 'balances') {
        <app-filter-bar
          [searchLabel]="t('common.search')"
          [query]="balanceSearch()"
          [activeCount]="balanceFilterCount()"
          (queryChange)="onBalanceSearch($event)"
          (clear)="clearBalanceFilters()"
        >
          <app-tabs
            filterPrimary
            variant="segmented"
            [ariaLabel]="t('siphoned.filter.status')"
            [options]="balanceStatusOptions()"
            [active]="balanceStatus()"
            (activeChange)="onBalanceStatus($event)"
          />
        </app-filter-bar>
        <p class="hint">{{ t('siphoned.balancesHint') }}</p>

        <app-data-table
          [columns]="balanceColumns"
          exportFileName="siphoned-balances"
          [rows]="visibleBalances()"
          [loading]="loading()"
          [error]="loadFailed()"
          (retry)="load()"
          [trackBy]="trackBalance"
          [hideSearch]="true"
          urlKey="balances"
          [pageSize]="10"
          [stickyFirstColumn]="true"
          [footerLabel]="t('common.total')"
          emptyIcon="activity"
          [ariaLabel]="t('siphoned.balances')"
        >
          <ng-template dataTableCell="net" let-row>
            <span class="flex items-center justify-end gap-2">
              <span class="num">{{ formatAmount(row.net) }}</span>
              <app-status-chip [value]="balanceStatusKey(row.net)" [label]="balanceStatusLabel(row.net)" [toneOverride]="balanceTone(row.net)" />
            </span>
          </ng-template>
          <ng-template dataTableCell="total_deposited" let-row>
            <span class="num">{{ formatAmount(row.total_deposited) }}</span>
          </ng-template>
          <ng-template dataTableCell="total_withdrawn" let-row>
            <span class="num">{{ formatAmount(row.total_withdrawn) }}</span>
          </ng-template>
          <ng-template dataTableCell="entry_count" let-row>
            <span class="num">{{ row.entry_count }}</span>
          </ng-template>
          <ng-template dataTableCell="last_seen" let-row>
            {{ formatDate(row.last_seen) }}
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            @if (toNumber(row.net) < 0 && canSettle()) {
              <button type="button" class="btn btn--soft btn--sm" (click)="openDebtSettlement(row)">
                <app-icon name="bank" size="0.75rem" />
                {{ t('siphoned.settle.button') }}
              </button>
            }
          </ng-template>
          <ng-template dataTableFooterCell="total_deposited">
            <span class="num">{{ formatAmount(visibleTotals().deposited) }}</span>
          </ng-template>
          <ng-template dataTableFooterCell="total_withdrawn">
            <span class="num">{{ formatAmount(visibleTotals().withdrawn) }}</span>
          </ng-template>
          <ng-template dataTableFooterCell="net">
            <span class="num">{{ formatAmount(visibleTotals().net) }}</span>
          </ng-template>
          <ng-template dataTableFooterCell="entry_count">
            <span class="num">{{ visibleTotals().entries }}</span>
          </ng-template>
        </app-data-table>
      } @else if (tab() === 'entries') {
        <app-filter-bar
          [searchLabel]="t('common.search')"
          [query]="entrySearch()"
          [activeCount]="entryFilterCount()"
          (queryChange)="onEntrySearch($event)"
          (clear)="clearEntryFilters()"
        >
          <app-tabs
            filterPrimary
            variant="segmented"
            [ariaLabel]="t('siphoned.reason')"
            [options]="entryReasonOptions()"
            [active]="entryReason() || 'all'"
            (activeChange)="onEntryReason($event)"
          />
        </app-filter-bar>
        <p class="hint">{{ t('siphoned.entriesHint') }}</p>
        <app-data-table
          [columns]="entryColumns()"
          [rows]="entries()"
          [loading]="loading()"
          [error]="loadFailed()"
          (retry)="load()"
          [trackBy]="trackEntry"
          [serverMode]="true"
          [hideSearch]="true"
          urlKey="entries"
          [urlFilterKeys]="ENTRY_FILTER_KEYS"
          [totalItems]="entryTotal()"
          [pageSize]="10"
          emptyIcon="activity"
          exportFileName="siphoned-entries"
          [exportRows]="exportEntries"
          (pageChange)="onEntriesChange($event)"
        >
          <ng-template dataTableCell="occurred_at" let-row>
            {{ formatDate(row.occurred_at) }}
          </ng-template>
          <ng-template dataTableCell="reason" let-row>
            <span class="chip chip--sm chip--neutral">{{ row.reason }}</span>
          </ng-template>
          <ng-template dataTableCell="amount" let-row>
            <span class="num font-semibold" [class.text-success]="toNumber(row.amount) > 0" [class.text-error]="toNumber(row.amount) < 0">
              {{ toNumber(row.amount) > 0 ? '+' : '' }}{{ formatAmount(row.amount) }}
            </span>
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            @if (canIngest()) {
              <div class="flex justify-end gap-2">
                <button type="button" class="btn btn--ghost btn--sm" (click)="editEntry(row)">
                  <app-icon name="edit" size="0.75rem" />
                  {{ t('common.edit') }}
                </button>
                <button type="button" class="btn btn--danger btn--sm" (click)="askDeleteEntry(row.id)">
                  {{ t('common.delete') }}
                </button>
              </div>
            }
          </ng-template>
        </app-data-table>
      } @else {
        <app-filter-bar
          [searchLabel]="t('common.search')"
          [query]="batchSearch()"
          [activeCount]="batchSearch().trim() ? 1 : 0"
          (queryChange)="onBatchSearch($event)"
          (clear)="onBatchSearch('', true)"
        />
        <p class="hint">{{ t('siphoned.batchesHint') }}</p>
        <app-data-table
          [columns]="batchColumns()"
          exportFileName="siphoned-batches"
          [rows]="batches()"
          [loading]="loading()"
          [error]="loadFailed()"
          (retry)="load()"
          [trackBy]="trackBatch"
          [hideSearch]="true"
          urlKey="batches"
          [pageSize]="10"
          emptyIcon="activity"
        >
          <ng-template dataTableCell="ingested_at" let-row>
            {{ formatDate(row.ingested_at) }}
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            @if (canIngest()) {
              <button type="button" class="btn btn--danger btn--sm" (click)="askDeleteBatch(row.batch_id)">
                {{ t('common.delete') }}
              </button>
            }
          </ng-template>
        </app-data-table>
      }
    </app-page-stack>

    @if (showIngestForm()) {
      <app-dialog [title]="t('siphoned.ingest')" size="lg" (closed)="showIngestForm.set(false)">
        <form id="siphoned-ingest-form" class="grid gap-3" (submit)="onIngestSubmit($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <label>
            <span class="label">{{ t('siphoned.exportRows') }} <span class="text-[var(--color-error)]" aria-hidden="true">*</span></span>
            <textarea
              class="textarea font-mono text-xs"
              name="export_rows"
              rows="8"
              required
              spellcheck="false"
              [value]="rawExport()"
              (input)="onRawExportChange($event)"
              [attr.aria-describedby]="ingestParse().format ? 'siphoned-ingest-hint siphoned-ingest-formats siphoned-ingest-status' : 'siphoned-ingest-hint siphoned-ingest-formats'"
              placeholder='"Date"&#9;"Player"&#9;"Reason"&#9;"Amount"&#10;"2026-08-10 20:37:41"&#9;"Galvdon"&#9;"Withdrawal"&#9;"-10"&#10;[{"Date":"2026-08-10 20:37:41","Player":"Galvdon","Reason":"Withdrawal","Amount":"-10"}]'
            ></textarea>
          </label>
          <p id="siphoned-ingest-hint" class="hint">{{ t('siphoned.ingestHint') }}</p>
          <p id="siphoned-ingest-formats" class="hint">{{ t('logImport.formatsHint') }}</p>
          <app-albion-log-preview [result]="ingestParse()" statusId="siphoned-ingest-status" />
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="showIngestForm.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="siphoned-ingest-form"
            [disabled]="saving() || !ingestReady()"
          >
            {{ t('siphoned.ingest') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (showEntryForm()) {
      <app-dialog [title]="entryDialogTitle()" (closed)="closeEntryForm()">
        <form id="siphoned-entry-form" class="grid gap-3" (submit)="onEntrySubmit($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <div>
            <span id="siphoned-entry-date-label" class="label">{{ t('common.date') }} <span class="text-[var(--color-error)]" aria-hidden="true">*</span></span>
            <app-datetime-input
              inputId="siphoned-entry-date"
              ariaLabelledBy="siphoned-entry-date-label"
              [required]="true"
              [value]="entryDraft().occurred_at.slice(0, 16)"
              (valueChange)="onEntryDateChange($event)"
            />
          </div>
          <label>
            <span class="label">{{ t('common.player') }} <span class="text-[var(--color-error)]" aria-hidden="true">*</span></span>
            <input
              class="input"
              name="player_name"
              type="text"
              required
              [value]="entryDraft().player_name"
              (input)="updateEntryDraft('player_name', $event)"
              placeholder="Galvdon"
            />
          </label>
          <label>
            <span class="label">{{ t('siphoned.reason') }} <span class="text-[var(--color-error)]" aria-hidden="true">*</span></span>
            <input
              class="input"
              name="reason"
              type="text"
              required
              [value]="entryDraft().reason"
              (input)="updateEntryDraft('reason', $event)"
              placeholder="Deposit or Withdrawal"
            />
          </label>
          <label>
            <span class="label">{{ t('common.amount') }} <span class="text-[var(--color-error)]" aria-hidden="true">*</span></span>
            <input
              class="input"
              name="amount"
              type="number"
              step="1"
              required
              [value]="entryDraft().amount"
              (input)="updateEntryDraft('amount', $event)"
              placeholder="-10"
            />
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeEntryForm()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="siphoned-entry-form"
            [disabled]="saving()"
          >
            {{ editingEntryId() === null ? t('siphoned.addEntry') : t('siphoned.saveEntry') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (confirm(); as target) {
      <app-dialog [title]="t('common.confirm')" (closed)="confirm.set(null)">
        <p>
          {{
            target.kind === 'batch'
              ? t('siphoned.confirmDeleteBatch')
              : t('siphoned.confirmDeleteEntry')
          }}
        </p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="confirm.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--danger" (click)="runConfirm()">
            {{ t('common.delete') }}
          </button>
        </div>
      </app-dialog>
    }
    @if (settlement(); as quote) {
      <app-dialog [title]="t('siphoned.settle.title')" (closed)="settlement.set(null)">
        <p>
          {{ t('siphoned.settle.debt', { player: quote.player_name, amount: formatAmount(quote.debt) }) }}
          {{ t('siphoned.settle.price', { price: formatAmount(quote.unit_price) }) }}
        </p>
        <p class="sp-total">
          <span class="sp-total__value">{{ t('siphoned.settle.total', { amount: formatAmount(quote.total) }) }}</span>
        </p>
        <p>{{ t('siphoned.settle.effect', { player: quote.player_name }) }}</p>
        <p class="hint">{{ t('siphoned.settle.expires', { time: quote.expiresAt }) }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="settlement.set(null)">{{ t('common.cancel') }}</button>
          <button type="button" class="btn btn--primary" [disabled]="saving()" (click)="confirmSettlement()">
            {{ t('siphoned.settle.confirm') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Siphoned {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly initialParams = this.route.snapshot.queryParamMap;
  protected readonly ENTRY_FILTER_KEYS = ENTRY_FILTER_KEYS;

  protected readonly tab = signal<SiphonedTab>('balances');
  protected readonly tabOptions = computed<TabOption[]>(() => [
    { id: 'balances', label: this.t('siphoned.balances') },
    { id: 'entries', label: this.t('siphoned.entries') },
    { id: 'batches', label: this.t('siphoned.batches') },
  ]);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly settlement = signal<(SiphonedSettlementQuote & { expiresAt: string }) | null>(null);
  protected readonly showIngestForm = signal(false);
  protected readonly showEntryForm = signal(false);
  protected readonly rawExport = signal('');
  /** The pasted export, JSON or rows, parsed on every keystroke for the preview. */
  protected readonly ingestParse = computed(() =>
    parseAlbionLog(this.rawExport(), { maxRows: INGEST_MAX_ROWS, maxReasonLength: INGEST_MAX_REASON }),
  );
  protected readonly ingestReady = computed(() => isAlbionLogReady(this.ingestParse()));
  /** Every member's balance (up to `STATS_FETCH_LIMIT`), loaded with every tab. */
  protected readonly balances = signal<SiphonedPlayerBalance[]>([]);
  protected readonly entries = signal<SiphonedEntryView[]>([]);
  protected readonly entryTotal = signal(0);
  protected readonly batches = signal<SiphonedBatchSummary[]>([]);
  protected readonly lastUpdatedAt = signal<string | null>(null);

  /**
   * Filtered here (the totals row needs the filtered rows). The balances table also reads
   * `balances.search`; its broader any-column match keeps every row this one keeps.
   */
  protected readonly balanceSearch = signal(this.initialParams.get('balances.search') ?? '');
  protected readonly balanceStatus = signal<BalanceStatus>(
    ((status) => (status && isBalanceStatus(status) ? status : 'all'))(this.initialParams.get('balances.status')),
  );
  /** Entries search box; the entries table reads the `entries.search` param it writes. */
  protected readonly entrySearch = signal(this.initialParams.get('entries.search') ?? '');
  protected readonly entryReason = signal<EntryReason>(toEntryReason(this.initialParams.get('entries.reason')));
  protected readonly entryFilterCount = computed(
    () => (this.entrySearch().trim() ? 1 : 0) + (this.entryReason() ? 1 : 0),
  );
  protected readonly entryReasonOptions = computed<TabOption[]>(() => [
    { id: 'all', label: this.t('common.all') },
    { id: 'Deposit', label: this.t('siphoned.deposited') },
    { id: 'Withdrawal', label: this.t('siphoned.withdrawn') },
  ]);
  /** Batches search box; the batches table filters by the `batches.search` param it writes. */
  protected readonly batchSearch = signal(this.initialParams.get('batches.search') ?? '');
  /** Pending debounced URL writes of the search boxes, by query param. */
  private readonly urlSearchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  protected readonly balanceStatusOptions = computed<TabOption[]>(() => [
    { id: 'all', label: this.t('common.all') },
    { id: 'debt', label: this.t('siphoned.filter.debt') },
    { id: 'credit', label: this.t('siphoned.filter.credit') },
  ]);
  protected readonly balanceFilterCount = computed(
    () => (this.balanceStatus() === 'all' ? 0 : 1) + (this.balanceSearch().trim() ? 1 : 0),
  );

  /** Balances after the filter bar's search and status filters; the table shows these. */
  protected readonly visibleBalances = computed(() => {
    const query = this.balanceSearch().trim().toLowerCase();
    const status = this.balanceStatus();
    return this.balances().filter((row) => {
      const net = this.toNumber(row.net);
      if (status === 'debt' && net >= 0) return false;
      if (status === 'credit' && net <= 0) return false;
      return !query || row.player_name.toLowerCase().includes(query);
    });
  });

  /** Totals of the members in the current view, shown in the table's totals row. */
  protected readonly visibleTotals = computed(() =>
    this.visibleBalances().reduce(
      (sum, row) => ({
        deposited: sum.deposited + this.toNumber(row.total_deposited || 0),
        withdrawn: sum.withdrawn + this.toNumber(row.total_withdrawn || 0),
        net: sum.net + this.toNumber(row.net || 0),
        entries: sum.entries + row.entry_count,
      }),
      { deposited: 0, withdrawn: 0, net: 0, entries: 0 },
    ),
  );

  /** Guild-wide figures for the summary band, always computed over every member. */
  protected readonly totalDeposited = computed(() =>
    this.balances().reduce((sum, b) => sum + this.toNumber(b.total_deposited || 0), 0),
  );
  protected readonly totalWithdrawn = computed(() =>
    this.balances().reduce((sum, b) => sum + this.toNumber(b.total_withdrawn || 0), 0),
  );
  protected readonly netTotal = computed(() =>
    this.balances().reduce((sum, b) => sum + this.toNumber(b.net || 0), 0),
  );
  protected readonly debtorCount = computed(
    () => this.balances().filter((b) => this.toNumber(b.net) < 0).length,
  );

  protected readonly summaryItems = computed<SummaryItem[]>(() => [
    {
      label: this.t('siphoned.stat.deposited'),
      value: this.formatAmount(this.totalDeposited()),
    },
    {
      label: this.t('siphoned.stat.withdrawn'),
      value: this.formatAmount(this.totalWithdrawn()),
    },
    {
      label: this.t('siphoned.stat.net'),
      value: this.formatAmount(this.netTotal()),
      hint: this.t('siphoned.stat.netHint'),
    },
    {
      label: this.t('siphoned.stat.membersInDebt'),
      value: this.debtorCount(),
      hint: this.t('siphoned.stat.membersInDebtHint'),
      tone: this.debtorCount() > 0 ? 'warning' : 'default',
    },
  ]);

  protected readonly headerMenu = computed<MenuItem[]>(() => [
    { id: 'refresh', label: this.t('common.refreshNow'), disabled: this.loading() },
  ]);

  protected onHeaderMenu(id: string): void {
    if (id === 'refresh') {
      void this.refreshNow();
    }
  }

  protected async refreshNow(): Promise<void> {
    await Promise.all([this.refreshLastUpdated(), this.load()]);
  }

  protected onBalanceSearch(text: string): void {
    this.balanceSearch.set(text);
    this.writeQueryLater('balances.search', text);
  }

  protected onBalanceStatus(id: string): void {
    if (isBalanceStatus(id)) {
      this.balanceStatus.set(id);
      // The status is filtered here, not by the table, so restart its paging explicitly.
      this.writeQuery({ 'balances.status': id === 'all' ? null : id, 'balances.page': 1 });
    }
  }

  protected clearBalanceFilters(): void {
    this.clearUrlSearchTimer('balances.search');
    this.balanceSearch.set('');
    this.balanceStatus.set('all');
    this.writeQuery({ 'balances.search': null, 'balances.status': null, 'balances.page': 1 });
  }

  protected onEntrySearch(text: string): void {
    this.entrySearch.set(text);
    this.writeQueryLater('entries.search', text);
  }

  protected onEntryReason(id: string): void {
    this.entryReason.set(toEntryReason(id));
    this.writeQuery({ 'entries.reason': this.entryReason() || null });
  }

  protected clearEntryFilters(): void {
    this.clearUrlSearchTimer('entries.search');
    this.entrySearch.set('');
    this.entryReason.set('');
    this.writeQuery({ 'entries.search': null, 'entries.reason': null });
  }

  protected onBatchSearch(text: string, now = false): void {
    this.batchSearch.set(text);
    if (now) {
      this.clearUrlSearchTimer('batches.search');
      this.writeQuery({ 'batches.search': text.trim() || null });
    } else {
      this.writeQueryLater('batches.search', text);
    }
  }

  /** Merges filter params into the URL, replacing the history entry. */
  private writeQuery(queryParams: Params): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private writeQueryLater(key: string, text: string): void {
    this.clearUrlSearchTimer(key);
    this.urlSearchTimers.set(
      key,
      setTimeout(() => {
        this.urlSearchTimers.delete(key);
        this.writeQuery({ [key]: text.trim() || null });
      }, URL_SEARCH_DEBOUNCE_MS),
    );
  }

  private clearUrlSearchTimer(key?: string): void {
    for (const [timerKey, timer] of this.urlSearchTimers) {
      if (key === undefined || key === timerKey) {
        clearTimeout(timer);
        this.urlSearchTimers.delete(timerKey);
      }
    }
  }

  private parseEntryQuery(): DataTablePageChange {
    return parseDataTableQuery(this.route.snapshot.queryParamMap, {
      prefix: 'entries',
      defaultPageSize: ENTRY_PAGE_SIZE,
      filterKeys: ENTRY_FILTER_KEYS,
    });
  }

  protected balanceStatusKey(value: number | string): 'debt' | 'credit' | 'even' {
    const amount = this.toNumber(value);
    if (amount > 0) return 'credit';
    if (amount < 0) return 'debt';
    return 'even';
  }

  protected balanceTone(value: number | string): 'error' | 'success' | 'neutral' {
    const amount = this.toNumber(value);
    if (amount > 0) return 'success';
    if (amount < 0) return 'error';
    return 'neutral';
  }

  protected readonly editingEntryId = signal<number | null>(null);
  protected readonly entryDraft = signal<EntryDraft>(emptyEntryDraft());
  protected readonly confirm = signal<ConfirmTarget | null>(null);
  protected readonly trackBalance = (row: SiphonedPlayerBalance): unknown => row.player_name;
  protected readonly trackEntry = (entry: SiphonedEntryView): unknown => entry.id;
  protected readonly trackBatch = (batch: SiphonedBatchSummary): unknown => batch.batch_id;

  private readonly entryQuery = signal<DataTablePageChange>(this.parseEntryQuery());

  protected readonly canIngest = computed(() => this.auth.hasPermission('siphoned.ingest'));
  protected readonly canSettle = computed(() =>
    this.auth.hasPermission('siphoned.ingest') && this.auth.hasPermission('bank.transactions.create'),
  );

  protected async openDebtSettlement(row: SiphonedPlayerBalance): Promise<void> {
    try {
      const quote = await firstValueFrom(this.api.post<SiphonedSettlementQuote>(
        'api/siphoned/settlement-quotes',
        { player_name: row.player_name },
      ));
      this.settlement.set({ ...quote, expiresAt: new Date(quote.expires_at).toLocaleTimeString() });
    } catch {
      this.toasts.error(this.t('siphoned.settle.loadFailed'));
    }
  }

  protected async confirmSettlement(): Promise<void> {
    const quote = this.settlement();
    if (!quote) return;
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(
        `api/siphoned/settlement-quotes/${encodeURIComponent(quote.quote_id)}/confirm`,
        {},
      ));
      this.settlement.set(null);
      this.toasts.success(this.t('siphoned.settle.success', { player: quote.player_name }));
      await this.load();
    } catch {
      this.toasts.error(this.t('siphoned.settle.createFailed'));
    } finally {
      this.saving.set(false);
    }
  }

  protected readonly balanceColumns: readonly DataTableColumn<SiphonedPlayerBalance>[] = [
    {
      key: 'player_name',
      label: 'common.player',
      sortable: true,
      accessor: (row) => row.player_name,
      comparator: (a, b) => a.player_name.localeCompare(b.player_name),
    },
    {
      key: 'net',
      label: 'siphoned.net',
      sortable: true,
      accessor: (row) => row.net,
      comparator: (a, b) => this.toNumber(a.net) - this.toNumber(b.net),
    },
    {
      key: 'total_deposited',
      label: 'siphoned.deposited',
      sortable: true,
      accessor: (row) => row.total_deposited,
      comparator: (a, b) => this.toNumber(a.total_deposited) - this.toNumber(b.total_deposited),
      align: 'right',
    },
    {
      key: 'total_withdrawn',
      label: 'siphoned.withdrawn',
      sortable: true,
      accessor: (row) => row.total_withdrawn,
      comparator: (a, b) => this.toNumber(a.total_withdrawn) - this.toNumber(b.total_withdrawn),
      align: 'right',
    },
    {
      key: 'entry_count',
      label: 'siphoned.entryCount',
      sortable: true,
      accessor: (row) => row.entry_count,
      comparator: (a, b) => a.entry_count - b.entry_count,
      align: 'right',
    },
    {
      key: 'last_seen',
      label: 'siphoned.lastSeen',
      sortable: true,
      accessor: (row) => row.last_seen,
      comparator: (a, b) => a.last_seen.localeCompare(b.last_seen),
    },
    { key: 'actions', label: 'common.actions' },
  ];

  protected readonly entryColumns = computed<DataTableColumn<SiphonedEntryView>[]>(() => {
    const columns: DataTableColumn<SiphonedEntryView>[] = [
      {
        key: 'occurred_at',
        label: 'common.date',
        sortable: true,
        accessor: (entry) => entry.occurred_at,
      },
      {
        key: 'player_name',
        label: 'common.player',
        sortable: true,
        searchable: true,
        accessor: (entry) => entry.player_name,
      },
      {
        key: 'reason',
        label: 'siphoned.reason',
        sortable: true,
        searchable: true,
        accessor: (entry) => entry.reason,
      },
      {
        key: 'amount',
        label: 'common.amount',
        sortable: true,
        accessor: (entry) => entry.amount,
        align: 'right',
      },
    ];
    if (this.canIngest()) {
      columns.push({
        key: 'actions',
        label: 'common.actions',
        sortable: false,
        align: 'right',
      });
    }
    return columns;
  });

  protected readonly batchColumns = computed<DataTableColumn<SiphonedBatchSummary>[]>(() => {
    const columns: DataTableColumn<SiphonedBatchSummary>[] = [
      {
        key: 'batch_id',
        label: 'siphoned.batchId',
        sortable: true,
        searchable: true,
        accessor: (batch) => batch.batch_id,
        comparator: (a, b) => a.batch_id.localeCompare(b.batch_id),
      },
      {
        key: 'ingested_at',
        label: 'common.date',
        sortable: true,
        accessor: (batch) => batch.ingested_at,
        comparator: (a, b) => a.ingested_at.localeCompare(b.ingested_at),
      },
      {
        key: 'row_count',
        label: 'siphoned.rowCount',
        sortable: true,
        accessor: (batch) => batch.row_count,
        comparator: (a, b) => a.row_count - b.row_count,
        align: 'right',
      },
    ];
    if (this.canIngest()) {
      columns.push({
        key: 'actions',
        label: 'common.actions',
        sortable: false,
      });
    }
    return columns;
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearUrlSearchTimer());
    void this.refreshLastUpdated();
    void this.load();
  }

  protected entryDialogTitle(): string {
    return this.editingEntryId() === null ? this.t('siphoned.addEntry') : this.t('siphoned.editEntry');
  }

  protected openIngestForm(): void {
    this.showIngestForm.set(true);
  }

  protected openEntryForm(): void {
    if (this.tab() !== 'entries') {
      this.tab.set('entries');
      this.entryQuery.set(this.parseEntryQuery());
      void this.load();
    }
    this.resetEntryDraft();
    this.showEntryForm.set(true);
  }

  protected closeEntryForm(): void {
    this.showEntryForm.set(false);
    this.resetEntryDraft();
  }

  protected onRawExportChange(event: Event): void {
    this.rawExport.set((event.target as HTMLTextAreaElement).value);
  }

  protected switchTab(tab: string): void {
    if (!isSiphonedTab(tab) || this.tab() === tab) {
      return;
    }
    this.tab.set(tab);
    // The entries table restores its `entries.*` params when it appears; load the same page.
    this.entryQuery.set(this.parseEntryQuery());
    void this.load();
  }

  protected onEntriesChange(event: DataTablePageChange): void {
    this.entryQuery.set(event);
    void this.load();
  }

  protected onIngestSubmit(event: SubmitEvent): void {
    event.preventDefault();
    void this.ingest();
  }

  protected onEntrySubmit(event: SubmitEvent): void {
    event.preventDefault();
    void this.saveEntry();
  }

  /**
   * The picker works in minutes; an edited entry keeps its imported seconds until the user
   * moves it to another minute.
   */
  protected onEntryDateChange(value: string): void {
    this.entryDraft.update((draft) =>
      value === draft.occurred_at.slice(0, 16) ? draft : { ...draft, occurred_at: value },
    );
  }

  protected updateEntryDraft(field: keyof EntryDraft, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.entryDraft.update((draft) => ({ ...draft, [field]: value }));
  }

  protected editEntry(entry: SiphonedEntryView): void {
    this.editingEntryId.set(entry.id);
    this.entryDraft.set({
      occurred_at: this.toDateTimeLocal(entry.occurred_at),
      player_name: entry.player_name,
      reason: entry.reason,
      amount: String(entry.amount),
    });
    this.showEntryForm.set(true);
  }

  protected resetEntryDraft(): void {
    this.editingEntryId.set(null);
    this.entryDraft.set(emptyEntryDraft());
  }

  protected askDeleteEntry(entryId: number): void {
    this.confirm.set({ kind: 'entry', id: entryId });
  }

  protected askDeleteBatch(batchId: string): void {
    this.confirm.set({ kind: 'batch', id: batchId });
  }

  protected async runConfirm(): Promise<void> {
    const target = this.confirm();
    this.confirm.set(null);
    if (!target) {
      return;
    }
    if (target.kind === 'entry') {
      await this.deleteEntry(target.id);
      return;
    }
    await this.deleteBatch(target.id);
  }

  private async ingest(): Promise<void> {
    const request = this.buildIngestRequest();
    if (!request) {
      return;
    }

    this.saving.set(true);
    try {
      const response = await firstValueFrom(
        this.api.post<SiphonedIngestResponse>('api/siphoned/ingest', request),
      );
      this.rawExport.set('');
      this.showIngestForm.set(false);
      this.toasts.success(
        this.translate.t('siphoned.ingestSuccess', { count: response.ingested_count }),
      );
      await this.refreshLastUpdated();
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  private async saveEntry(): Promise<void> {
    const request = this.buildEntryMutationRequest();
    if (!request) {
      return;
    }

    this.saving.set(true);
    try {
      const editingId = this.editingEntryId();
      if (editingId === null) {
        await firstValueFrom(this.api.post<SiphonedEntryView>('api/siphoned/entries', request));
        this.toasts.success(this.t('siphoned.entryAdded'));
      } else {
        await firstValueFrom(
          this.api.put<SiphonedEntryView>(`api/siphoned/entries/${editingId}`, request),
        );
        this.toasts.success(this.t('siphoned.entryUpdated'));
      }
      this.closeEntryForm();
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  private async deleteEntry(entryId: number): Promise<void> {
    try {
      await firstValueFrom(this.api.delete(`api/siphoned/entries/${entryId}`));
      this.toasts.success(this.t('common.delete'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  private async deleteBatch(batchId: string): Promise<void> {
    try {
      await firstValueFrom(this.api.delete(`api/siphoned/batches/${encodeURIComponent(batchId)}`));
      await this.refreshLastUpdated();
      await this.load();
      this.toasts.success(this.t('common.delete'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  protected formatAmount(value: number | string): string {
    return this.toNumber(value).toLocaleString();
  }

  protected formatDate(iso: string): string {
    return new Date(iso).toLocaleString();
  }

  protected lastUpdatedLabel(): string {
    const lastUpdatedAt = this.lastUpdatedAt();
    if (!lastUpdatedAt) {
      return this.t('siphoned.lastUpdatedNever');
    }
    return this.formatDate(lastUpdatedAt);
  }

  protected toNumber(value: number | string): number {
    return typeof value === 'number' ? value : Number(value);
  }

  protected balanceStatusLabel(value: number | string): string {
    const amount = this.toNumber(value);
    if (amount > 0) {
      return this.t('siphoned.credit');
    }
    if (amount < 0) {
      return this.t('siphoned.debt');
    }
    return this.t('siphoned.even');
  }

  private buildEntryMutationRequest(): SiphonedEntryMutationRequest | null {
    const draft = this.entryDraft();
    const amount = Number(draft.amount);
    if (!draft.occurred_at || !draft.player_name.trim() || !draft.reason.trim()) {
      this.toasts.error(this.t('validation.required'));
      return null;
    }
    if (!Number.isFinite(amount) || amount === 0) {
      this.toasts.error(this.t('siphoned.amountInvalid'));
      return null;
    }

    return {
      occurred_at: this.normalizeDate(draft.occurred_at, 1),
      player_name: draft.player_name.trim(),
      reason: draft.reason.trim(),
      amount,
    };
  }

  /** Keeps UTC fields in the editor so copied Albion timestamps are not shifted. */
  private toDateTimeLocal(iso: string): string {
    const date = new Date(iso);
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    const hour = String(date.getUTCHours()).padStart(2, '0');
    const minute = String(date.getUTCMinutes()).padStart(2, '0');
    const second = String(date.getUTCSeconds()).padStart(2, '0');
    return `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  }

  /** The ingest body from the preview; `null` (with the preview already explaining why) if not ready. */
  private buildIngestRequest(): SiphonedIngestRequest | null {
    const parsed = this.ingestParse();
    if (!isAlbionLogReady(parsed)) {
      return null;
    }
    return {
      rows: parsed.rows.map((row) => ({
        occurred_at: albionDateToIso(row.date),
        player_name: row.player,
        reason: row.reason,
        amount: Number(row.amount),
      })),
    };
  }

  /** Parses Albion's timezone-less timestamp as UTC so the browser locale cannot shift the hour. */
  private normalizeDate(value: string, lineNumber: number): string {
    const normalizedValue = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
    const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(normalizedValue);
    if (!match) {
      throw new Error(`Invalid date at line ${lineNumber}: ${value}`);
    }

    const [, year, month, day, hour, minute, second] = match;
    const yearNumber = Number(year);
    const monthNumber = Number(month);
    const dayNumber = Number(day);
    const hourNumber = Number(hour);
    const minuteNumber = Number(minute);
    const secondNumber = Number(second);
    const date = new Date(
      Date.UTC(yearNumber, monthNumber - 1, dayNumber, hourNumber, minuteNumber, secondNumber),
    );
    const isSameUtcTimestamp =
      date.getUTCFullYear() === yearNumber &&
      date.getUTCMonth() === monthNumber - 1 &&
      date.getUTCDate() === dayNumber &&
      date.getUTCHours() === hourNumber &&
      date.getUTCMinutes() === minuteNumber &&
      date.getUTCSeconds() === secondNumber;
    if (Number.isNaN(date.getTime()) || !isSameUtcTimestamp) {
      throw new Error(`Invalid date at line ${lineNumber}: ${value}`);
    }
    return date.toISOString();
  }

  private async refreshLastUpdated(): Promise<void> {
    try {
      const batches = await firstValueFrom(
        this.api.get<SiphonedBatchSummary[]>('api/siphoned/batches'),
      );
      this.lastUpdatedAt.set(batches[0]?.ingested_at ?? null);
      if (this.tab() === 'batches') {
        this.batches.set(batches);
      }
    } catch {
      this.lastUpdatedAt.set(null);
    }
  }

  /** Every ledger entry matching the current search, reason and sort, for the CSV export. */
  protected readonly exportEntries = (): Promise<readonly SiphonedEntryView[]> => {
    const query = this.entryQuery();
    return fetchAllPages((page, limit) =>
      firstValueFrom(
        this.api.get<PaginatedData<SiphonedEntryView>>(
          'api/siphoned/entries',
          this.entryParams(query, page, limit),
        ),
      ),
    );
  };

  private entryParams(
    query: DataTablePageChange,
    page: number,
    limit: number,
  ): Record<string, string | number | boolean> {
    const params: Record<string, string | number | boolean> = { page, limit };
    if (query.search.trim()) {
      params['search'] = query.search.trim();
    }
    if (query.sort) {
      params['sort'] = query.sort.columnKey;
      params['order'] = query.sort.direction;
    }
    const reason = query.columnFilters['reason'];
    if (reason) {
      params['reason'] = reason;
    }
    return params;
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      // Every member is fetched once: the summary band and the balances table both need the
      // whole guild, and the table sorts, filters and totals client-side.
      const balances = await firstValueFrom(
        this.api.get<PaginatedData<SiphonedPlayerBalance>>('api/siphoned/balances', {
          page: 1,
          limit: STATS_FETCH_LIMIT,
        }),
      );
      this.balances.set(balances.items);

      if (this.tab() === 'balances') {
        return;
      }

      if (this.tab() === 'entries') {
        const query = this.entryQuery();
        const page = await firstValueFrom(
          this.api.get<PaginatedData<SiphonedEntryView>>(
            'api/siphoned/entries',
            this.entryParams(query, query.page, query.pageSize),
          ),
        );
        this.entries.set(page.items);
        this.entryTotal.set(page.total_items);
        return;
      }

      const batches = await firstValueFrom(
        this.api.get<SiphonedBatchSummary[]>('api/siphoned/batches'),
      );
      this.batches.set(batches);
      this.lastUpdatedAt.set(batches[0]?.ingested_at ?? null);
    } catch (error) {
      this.loadFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.loading.set(false);
    }
  }
}
