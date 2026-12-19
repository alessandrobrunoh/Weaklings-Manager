import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  DestroyRef,
  effect,
  inject,
  input,
  isDevMode,
  output,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, convertToParamMap, Router, type ParamMap } from '@angular/router';
import type { Observable } from 'rxjs';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { downloadCsv, toCsv } from '../../utils/csv';
import { EmptyState } from '../empty-state/empty-state';
import { ErrorState } from '../error-state/error-state';
import { Icon, type IconName } from '../icon/icon';
import { Select, type SelectOption } from '../select/select';
import { Loading } from '../loading/loading';
import { DataTableCell } from './data-table-cell';
import { DataTableFooterCell } from './data-table-footer-cell';
export type {
  DataTableColumn,
  DataTableFilterOption,
  DataTablePageChange,
  SortDirection,
  SortState,
} from './data-table-column';
import type {
  DataTableColumn,
  DataTablePageChange,
  SortDirection,
  SortState,
} from './data-table-column';
import {
  dataTableFilterQueryKey,
  dataTableQueriesEqual,
  dataTableQueryKey,
  dataTableQueryMatchesParams,
  DATA_TABLE_PAGE_PARAM,
  DATA_TABLE_SEARCH_PARAM,
  DATA_TABLE_SIZE_PARAM,
  DATA_TABLE_SORT_PARAM,
  parseDataTableQuery,
  serializeDataTableQuery,
} from './data-table-query';
export {
  emptyDataTableQuery,
  parseDataTableQuery,
  serializeDataTableQuery,
} from './data-table-query';

const ROW_CLICK_IGNORE =
  'a, button, input, select, textarea, label, option, form, [role="button"], [role="link"], [data-stop-row-click]';

function queryParamMapSignal(route: ActivatedRoute | null): Signal<ParamMap> {
  const params$ = route?.queryParamMap as Observable<ParamMap> | undefined;
  if (params$ && typeof params$.subscribe === 'function') {
    return toSignal(params$, {
      initialValue: route?.snapshot.queryParamMap ?? convertToParamMap({}),
    });
  }
  return signal(route?.snapshot.queryParamMap ?? convertToParamMap({}));
}

const DEFAULT_PAGE_SIZE = 10;
const DEFAULT_PAGE_SIZES: readonly number[] = [10, 25, 50, 100];
const SEARCH_DEBOUNCE_MS = 300;

/** URL prefixes of the URL-synced tables currently on screen, to catch two tables sharing params. */
const liveUrlKeys = new Map<string, number>();

const ISO_DATE =/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const SORT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function isEmptySortValue(value: string | number | null | undefined): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'number' && Number.isNaN(value)) ||
    (typeof value === 'string' && value.trim() === '')
  );
}

/**
 * Default ordering for a sortable column without a comparator: numbers numerically,
 * ISO dates chronologically, everything else with a numeric-aware, case-insensitive collator.
 */
export function compareSortValues(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  if (typeof a === 'string' && typeof b === 'string' && ISO_DATE.test(a) && ISO_DATE.test(b)) {
    const aTime = Date.parse(a);
    const bTime = Date.parse(b);
    if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) {
      return aTime - bTime;
    }
  }
  return SORT_COLLATOR.compare(String(a), String(b));
}

@Component({
  selector: 'app-data-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, NgTemplateOutlet, Select],
  templateUrl: './data-table.html',
  styleUrl: './data-table.css',
})
export class DataTable<T> {
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router, { optional: true });
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly queryParamMap = queryParamMapSignal(this.route);

  /** Column descriptors that drive rendering, sorting and filtering. */
  readonly columns = input.required<readonly DataTableColumn<T>[]>();

  /** Source rows. In `serverMode` only the current page should be passed. */
  readonly rows = input.required<readonly T[]>();

  /** Optional loading flag rendered instead of the table body. */
  readonly loading = input(false);

  /**
   * Set when the load that would have populated `rows` failed. Takes
   * precedence over the empty state so a failed fetch never reads as "there
   * is nothing here" — see `ErrorState`. Clear it before retrying so the
   * table falls back to its normal loading/empty/data states.
   */
  readonly error = input(false);

  /** Emitted when the user presses retry on the error state. */
  readonly retry = output<void>();

  /** Draw a frame around the table. Leave off inside a `.card`, which already has one. */
  readonly bordered = input(false);

  /** Pin the first column while the table scrolls sideways (phones, wide tables). */
  readonly stickyFirstColumn = input(false);

  /**
   * Phone behaviour: `scroll` (default) scrolls the table sideways inside its own region;
   * `stack` turns each row into a labelled block below 40rem (use for tables of 4-6 short columns).
   */
  readonly mobileLayout = input<'scroll' | 'stack'>('scroll');

  /** CSS max-height of the scroll region (e.g. `'32rem'`); makes the header stick while rows scroll. */
  readonly maxHeight = input('');

  /** Accessible name of the scroll region; defaults to the generic "Table" name. */
  readonly ariaLabel = input('');

  /** Label of the first cell of the totals row. Defaults to "Total". */
  readonly footerLabel = input('');

  /** Optional empty state message. */
  readonly emptyLabel = input<TranslationKey>('common.empty');

  /** Optional empty state icon. */
  readonly emptyIcon = input<IconName>('sparkles');

  /** Total number of items in the dataset. Ignored in client mode. */
  readonly totalItems = input<number>(0);

  /** Optional custom noun for results (e.g. 'events', 'members'). Falls back to totalResults. */
  readonly itemLabel = input<string>('');

  /**
   * When true (default), search, sort, page, page size and column filters are
   * mirrored to the page URL so a shared link restores the same table state.
   */
  readonly syncUrl = input(true);

  /**
   * Optional prefix for query params when several tables share a page.
   * `urlKey="builds"` stores `builds.search`, `builds.role`, etc.
   */
  readonly urlKey = input('');

  /** Optional custom search placeholder. */
  readonly searchPlaceholder = input<string>('');

  /** Optional title for empty state. */
  readonly emptyTitle = input<string>('');

  /** Optional subtitle for empty state. */
  readonly emptySubtitle = input<string>('');

  /** Page size. Defaults to 10. */
  readonly pageSize = input<number>(DEFAULT_PAGE_SIZE);

  /** Available page size options shown in the size selector. */
  readonly pageSizeOptions = input<readonly number[]>(DEFAULT_PAGE_SIZES);

  /**
   * When `true`, the table becomes stateless and emits `pageChange` for every
   * interaction. The host is responsible for re-supplying `rows`.
   */
  readonly serverMode = input(false);

  /** When `true`, hides the search box. */
  readonly hideSearch = input(false);

  /** When `true`, hides the page size selector. */
  readonly hidePageSize = input(false);

  /**
   * Search term the table starts with when the URL has no `search` param.
   * Hosts can pass a deep-link fallback; URL state always wins when present.
   */
  readonly initialSearch = input('');

  /** Column filters the table starts with, keyed by column key. */
  readonly initialColumnFilters = input<Readonly<Record<string, string>>>({});

  /**
   * Filter keys owned by the page's `app-filter-bar` rather than a column dropdown. The table
   * reads them from the URL like column filters (resetting to page 1 when they change) and
   * reports them in `pageChange.columnFilters`, but renders no control and no "clear" count
   * for them. The page writes them to the URL (with this table's `urlKey` prefix).
   */
  readonly urlFilterKeys = input<readonly string[]>([]);

  /** Stable identity function used by `@for` track. Required for change detection. */
  readonly trackBy = input.required<(row: T) => unknown>();

  /** Emitted whenever any state relevant to data fetching changes. */
  readonly pageChange = output<DataTablePageChange>();

  /**
   * When true, body rows are clickable and emit `rowClick`. Officers use this
   * on the members table to open the XP adjust drawer; members never see it.
   */
  readonly rowClickable = input(false);

  /** Emitted when a clickable row is activated (click or Enter/Space). */
  readonly rowClick = output<T>();

  /** Shows the "Export CSV" button. Set `false` to hide it. */
  readonly exportable = input(true);

  /** File name prefix for the CSV export; the file is named `<exportFileName>-YYYY-MM-DD.csv`. */
  readonly exportFileName = input<string>('export');

  /**
   * Returns every row matching the current filters, sorted, across all pages. When set it is
   * used instead of the table's own rows. Server-mode tables must provide it, because they hold
   * only one page; without it, client-mode tables export their own filtered rows.
   */
  readonly exportRows = input<(() => Promise<readonly T[]>) | null>(null);

  /** Per-column projected cell templates (`*dataTableCell="'key'"`). */
  readonly cellDirectives = contentChildren(DataTableCell);

  /** Per-column projected totals-row cell templates (`*dataTableFooterCell="'key'"`). */
  readonly footerDirectives = contentChildren(DataTableFooterCell);

  protected readonly footerTemplates = computed(() => {
    const map = new Map<string, DataTableFooterCell>();
    for (const directive of this.footerDirectives()) {
      map.set(directive.columnKey(), directive);
    }
    return map;
  });

  protected readonly hasFooter = computed(() => this.footerDirectives().length > 0);

  /** Map of column key -> projected cell template for O(1) lookup in the view. */
  protected readonly cellTemplates = computed(() => {
    const map = new Map<string, DataTableCell>();
    for (const directive of this.cellDirectives()) {
      map.set(directive.columnKey(), directive);
    }
    return map;
  });

  /** Internal state signals. */
  protected readonly page = signal(1);
  protected readonly currentPageSize = signal(DEFAULT_PAGE_SIZE);
  protected readonly search = signal('');
  protected readonly sort = signal<SortState | null>(null);
  protected readonly columnFilters = signal<Readonly<Record<string, string>>>({});
  protected readonly exporting = signal(false);

  protected readonly t = (key: TranslationKey | '', params?: Record<string, string | number>) =>
    key === '' ? '' : this.translate.t(key, params);

  /** Debounce timer for search input; see `onSearchInput`. */
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    let registeredUrlKey: string | null = null;
    const releaseUrlKey = () => {
      if (registeredUrlKey === null) {
        return;
      }
      const count = (liveUrlKeys.get(registeredUrlKey) ?? 1) - 1;
      if (count > 0) {
        liveUrlKeys.set(registeredUrlKey, count);
      } else {
        liveUrlKeys.delete(registeredUrlKey);
      }
      registeredUrlKey = null;
    };
    if (isDevMode()) {
      effect(() => {
        const key = this.syncUrl() ? this.urlKey() : null;
        untracked(() => {
          releaseUrlKey();
          if (key === null) {
            return;
          }
          const count = (liveUrlKeys.get(key) ?? 0) + 1;
          liveUrlKeys.set(key, count);
          registeredUrlKey = key;
          if (count > 1) {
            console.warn(
              `[app-data-table] ${count} URL-synced tables share urlKey "${key}"; give each table on a page its own urlKey (or set [syncUrl]="false").`,
            );
          }
        });
      });
    }

    this.destroyRef.onDestroy(() => {
      releaseUrlKey();
      if (this.searchTimer) {
        clearTimeout(this.searchTimer);
        this.searchTimer = null;
      }
    });

    const snapshot = parseDataTableQuery(
      this.route?.snapshot.queryParamMap ?? convertToParamMap({}),
      { defaultPageSize: DEFAULT_PAGE_SIZE },
    );
    this.page.set(snapshot.page);
    this.currentPageSize.set(snapshot.pageSize);
    this.search.set(snapshot.search);
    this.sort.set(snapshot.sort);

    let initialized = false;
    effect(() => {
      const params = this.syncUrl() ? this.queryParamMap() : null;
      const prefix = this.urlKey();
      const pageSize = this.pageSize();
      const initialSearch = this.initialSearch();
      const initialColumnFilters = this.initialColumnFilters();
      const filterKeys = this.filterKeys();
      untracked(() => {
        const next = this.resolveQuery({
          params,
          prefix,
          pageSize,
          initialSearch,
          initialColumnFilters,
          filterKeys,
          initialized,
        });
        if (dataTableQueriesEqual(next, this.currentQuery())) {
          initialized = true;
          return;
        }
        if (this.searchTimer) {
          clearTimeout(this.searchTimer);
          this.searchTimer = null;
        }
        this.applyQuery(next);
        if (initialized) {
          this.emitChange({ syncUrl: false });
        }
        initialized = true;
      });
    });
  }

  /** Keys of the column filters rendered as dropdowns in the toolbar. */
  private readonly dropdownFilterKeys = computed(() =>
    this.columns()
      .filter((column) => column.filterOptions && column.filterOptions.length > 0)
      .map((column) => column.key),
  );

  private readonly filterKeys = computed(
    () => [...new Set([...this.dropdownFilterKeys(), ...this.urlFilterKeys()])],
    { equal: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]) },
  );

  /** Every client-mode row that matches the search and column filters, sorted, before pagination. */
  private readonly filteredSortedRows = computed<readonly T[]>(() =>
    this.applySort(this.applyFilters(this.rows())),
  );

  /** Filtered, sorted and sliced rows shown in the current page (client mode). */
  protected readonly processedRows = computed<readonly T[]>(() => {
    if (this.serverMode()) {
      // Keep the current page responsive while the server-side query is in flight. The host still
      // receives the debounced `pageChange` below and replaces the rows with the authoritative
      // filtered page; this optimistic pass prevents a search box from appearing inert when a
      // request is slow (or when an older response is still being replaced).
      return this.search().trim() ? this.applySearch(this.rows()) : this.rows();
    }
    return this.applyPagination(this.filteredSortedRows());
  });

  /** Export button is shown when allowed, and a server-mode table also needs `exportRows`. */
  protected readonly canExport = computed(
    () => this.exportable() && (!this.serverMode() || this.exportRows() !== null),
  );

  /** Total items after client-side filtering, used to compute page count. */
  protected readonly visibleTotal = computed<number>(() => {
    if (this.serverMode()) {
      return Math.max(0, this.totalItems());
    }
    return this.applyFilters(this.rows()).length;
  });

  protected readonly totalPages = computed<number>(() => {
    const total = this.visibleTotal();
    if (total === 0) {
      return 1;
    }
    return Math.max(1, Math.ceil(total / this.currentPageSize()));
  });

  protected readonly paginationFrom = computed<number>(() =>
    this.visibleTotal() === 0 ? 0 : (this.page() - 1) * this.currentPageSize() + 1,
  );

  protected readonly paginationTo = computed<number>(() =>
    Math.min(this.visibleTotal(), this.page() * this.currentPageSize()),
  );

  protected readonly displayedPages = computed<number[]>(() => {
    const total = this.totalPages();
    const current = this.page();
    const pages: number[] = [];
    for (let i = 1; i <= total; i++) {
      if (i === 1 || i === total || (i >= current - 1 && i <= current + 1)) {
        pages.push(i);
      }
    }
    return pages;
  });

  /**
   * Active filter count of the controls this table renders (its search box and column
   * dropdowns). A search or facet owned by the page's filter bar is cleared there instead.
   */
  protected readonly activeFilterCount = computed<number>(() => {
    let count = 0;
    if (!this.hideSearch() && this.search().trim().length > 0) {
      count++;
    }
    const filters = this.columnFilters();
    for (const key of this.dropdownFilterKeys()) {
      if (filters[key]) {
        count++;
      }
    }
    return count;
  });

  protected readonly hasActiveFilters = computed<boolean>(() => this.activeFilterCount() > 0);

  /** True when at least one column exposes filter options. */
  protected readonly hasColumnFilters = computed(() =>
    this.columns().some((column) => column.filterOptions && column.filterOptions.length > 0),
  );

  protected readonly showToolbar = computed(
    () => !this.hideSearch() || this.hasColumnFilters() || this.canExport(),
  );

  /**
   * Returns the next direction when toggling the same column.
   * Order is asc -> desc -> none.
   */
  protected nextDirection(columnKey: string, current: SortState | null): SortState | null {
    if (!current || current.columnKey !== columnKey) {
      return { columnKey, direction: 'asc' };
    }
    if (current.direction === 'asc') {
      return { columnKey, direction: 'desc' };
    }
    return null;
  }

  protected toggleSort(column: DataTableColumn<T>): void {
    if (!column.sortable) {
      return;
    }
    this.sort.set(this.nextDirection(column.key, this.sort()));
    this.page.set(1);
    this.emitChange();
  }

  protected onSearchInput(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    this.searchTimer = setTimeout(() => {
      this.page.set(1);
      this.emitChange();
    }, SEARCH_DEBOUNCE_MS);
  }

  protected clearSearch(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (!this.search()) {
      return;
    }
    this.search.set('');
    this.page.set(1);
    this.emitChange();
  }

  protected clearAllFilters(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (!this.hideSearch()) {
      this.search.set('');
    }
    const dropdownKeys = new Set(this.dropdownFilterKeys());
    this.columnFilters.update((filters) =>
      Object.fromEntries(Object.entries(filters).filter(([key]) => !dropdownKeys.has(key))),
    );
    this.page.set(1);
    this.emitChange();
  }

  protected columnFilterOptions(column: DataTableColumn<T>): SelectOption[] {
    return [
      { value: '', label: `${this.t(column.label)}: ${this.t('common.all')}` },
      ...(column.filterOptions ?? []).map((option) => ({
        value: option.value,
        label: option.label,
      })),
    ];
  }

  protected pageSizeSelectOptions(): SelectOption[] {
    return this.pageSizeOptions().map((size) => ({
      value: String(size),
      label: this.t('ui.table.perPage', { count: size }),
    }));
  }

  protected onColumnFilter(columnKey: string, value: string): void {
    this.columnFilters.update((filters) => {
      if (!value) {
        const next = { ...filters };
        delete next[columnKey];
        return next;
      }
      return { ...filters, [columnKey]: value };
    });
    this.page.set(1);
    this.emitChange();
  }

  protected onPageSize(value: string): void {
    const size = Number(value);
    this.currentPageSize.set(size);
    this.page.set(1);
    this.emitChange();
  }

  protected nextPage(): void {
    if (this.page() >= this.totalPages()) {
      return;
    }
    this.page.update((p) => Math.min(this.totalPages(), p + 1));
    this.emitChange();
  }

  protected prevPage(): void {
    if (this.page() <= 1) {
      return;
    }
    this.page.update((p) => Math.max(1, p - 1));
    this.emitChange();
  }

  protected goToPage(targetPage: number): void {
    if (targetPage < 1 || targetPage > this.totalPages() || targetPage === this.page()) {
      return;
    }
    this.page.set(targetPage);
    this.emitChange();
  }

  protected columnFilterValue(columnKey: string): string {
    return this.columnFilters()[columnKey] ?? '';
  }

  protected sortIndicator(columnKey: string): string {
    const current = this.sort();
    if (!current || current.columnKey !== columnKey) {
      return '';
    }
    return current.direction === 'asc' ? '▲' : '▼';
  }

  protected sortAria(columnKey: string): 'none' | 'ascending' | 'descending' {
    const current = this.sort();
    if (!current || current.columnKey !== columnKey) {
      return 'none';
    }
    return current.direction === 'asc' ? 'ascending' : 'descending';
  }

  protected onRowClick(event: MouseEvent, row: T): void {
    if (!this.rowClickable() || event.defaultPrevented || event.button !== 0) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element) || target.closest(ROW_CLICK_IGNORE)) {
      return;
    }
    this.rowClick.emit(row);
  }

  protected onRowKeydown(event: KeyboardEvent, row: T): void {
    if (!this.rowClickable()) {
      return;
    }
    const target = event.target;
    if (target instanceof Element && target.closest(ROW_CLICK_IGNORE)) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.rowClick.emit(row);
    }
  }

  protected columnAlign(column: DataTableColumn<T>): string {
    const align = column.align ?? 'left';
    return `data-table__cell--${align}`;
  }

  /** Fallback textual rendering used when no per-column template is provided. */
  protected renderCell(row: T, column: DataTableColumn<T>): string {
    const value = column.accessor
      ? column.accessor(row)
      : (row as Record<string, unknown>)[column.key];
    if (value === null || value === undefined) {
      return '';
    }
    return String(value);
  }

  /**
   * Downloads every row matching the current filters as CSV. Uses `exportRows` when the host
   * provides it, otherwise the table's own filtered and sorted rows (not just the visible page).
   * Columns without an `exportValue` or `accessor` (action and checkbox columns) are skipped.
   */
  protected async exportCsv(): Promise<void> {
    if (this.exporting()) {
      return;
    }
    this.exporting.set(true);
    try {
      const fetchAll = this.exportRows();
      const rows = fetchAll ? await fetchAll() : this.filteredSortedRows();
      const reads = this.columns().flatMap((column) => {
        const read = column.exportValue ?? column.accessor;
        return read ? [{ header: this.t(column.label), read }] : [];
      });
      const now = new Date();
      const stamp = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
      ].join('-');
      const csv = toCsv(
        reads.map((entry) => entry.header),
        rows.map((row) => reads.map((entry) => entry.read(row))),
      );
      downloadCsv(`${this.exportFileName()}-${stamp}.csv`, csv);
    } catch (error) {
      console.error(error);
    } finally {
      this.exporting.set(false);
    }
  }

  private applyFilters(rows: readonly T[]): T[] {
    const columnFilters = this.columnFilters();
    return this.applySearch(rows).filter((row) => {
      for (const [key, value] of Object.entries(columnFilters)) {
        if (!value) {
          continue;
        }
        const column = this.columns().find((current) => current.key === key);
        const read = column?.filterValue ?? column?.accessor;
        if (!read) {
          continue;
        }
        const cell = String(read(row) ?? '');
        if (cell !== value) {
          return false;
        }
      }
      return true;
    });
  }

  private applySearch(rows: readonly T[]): T[] {
    const search = this.search().trim().toLowerCase();
    if (!search) {
      return [...rows];
    }

    const columns = this.columns();
    const explicitlySearchable = columns.filter((column) => column.searchable && column.accessor);
    // A visible search box must always have a useful scope. Older table
    // descriptors did not mark every text column with `searchable`, so fall
    // back to all accessor-backed columns when none was explicitly opted in.
    const searchableColumns =
      explicitlySearchable.length > 0
        ? explicitlySearchable
        : columns.filter((column) => column.accessor);

    if (searchableColumns.length === 0) {
      return [...rows];
    }

    return rows.filter((row) =>
      searchableColumns.some((column) => {
        const value = column.accessor!(row);
        return (
          value !== null && value !== undefined && String(value).toLowerCase().includes(search)
        );
      }),
    );
  }

  private applySort(rows: readonly T[]): T[] {
    const state = this.sort();
    if (!state) {
      return [...rows];
    }
    const column = this.columns().find((current) => current.key === state.columnKey);
    if (!column) {
      return [...rows];
    }
    const direction: SortDirection = state.direction;
    const copy: T[] = [...rows];
    if (column.comparator) {
      copy.sort(column.comparator);
      if (direction === 'desc') {
        copy.reverse();
      }
      return copy;
    }
    const read = column.sortable ? (column.accessor ?? column.filterValue) : undefined;
    if (!read) {
      return copy;
    }
    // No comparator: sort by the accessor value. Empty values stay last in both directions.
    const sign = direction === 'desc' ? -1 : 1;
    const keyed = copy.map((row) => ({ row, value: read(row) }));
    keyed.sort((a, b) => {
      const aEmpty = isEmptySortValue(a.value);
      const bEmpty = isEmptySortValue(b.value);
      if (aEmpty || bEmpty) {
        return aEmpty === bEmpty ? 0 : aEmpty ? 1 : -1;
      }
      return sign * compareSortValues(a.value!, b.value!);
    });
    return keyed.map((entry) => entry.row);
  }

  private applyPagination(rows: readonly T[]): T[] {
    if (this.serverMode()) {
      return [...rows];
    }
    const start = (this.page() - 1) * this.currentPageSize();
    return [...rows].slice(start, start + this.currentPageSize());
  }

  private emitChange(options?: { syncUrl?: boolean }): void {
    const payload = this.currentQuery();
    if (this.syncUrl() && options?.syncUrl !== false) {
      this.writeUrl(payload);
    }
    this.pageChange.emit(payload);
  }

  private currentQuery(): DataTablePageChange {
    return {
      page: this.page(),
      pageSize: this.currentPageSize(),
      search: this.search(),
      sort: this.sort(),
      columnFilters: this.columnFilters(),
    };
  }

  private applyQuery(query: DataTablePageChange): void {
    this.page.set(query.page);
    this.currentPageSize.set(query.pageSize);
    this.search.set(query.search);
    this.sort.set(query.sort);
    this.columnFilters.set({ ...query.columnFilters });
  }

  private resolveQuery(input: {
    params: ParamMap | null;
    prefix: string;
    pageSize: number;
    initialSearch: string;
    initialColumnFilters: Readonly<Record<string, string>>;
    filterKeys: readonly string[];
    initialized: boolean;
  }): DataTablePageChange {
    const fromUrl = input.params
      ? parseDataTableQuery(input.params, {
          prefix: input.prefix,
          defaultPageSize: input.pageSize,
          filterKeys: input.filterKeys,
        })
      : {
          page: 1,
          pageSize: input.pageSize,
          search: '',
          sort: null,
          columnFilters: {} as Record<string, string>,
        };
    const current = this.currentQuery();
    const searchKey = dataTableQueryKey(DATA_TABLE_SEARCH_PARAM, input.prefix);
    const pageKey = dataTableQueryKey(DATA_TABLE_PAGE_PARAM, input.prefix);
    const sizeKey = dataTableQueryKey(DATA_TABLE_SIZE_PARAM, input.prefix);
    const sortKey = dataTableQueryKey(DATA_TABLE_SORT_PARAM, input.prefix);

    const search = input.params?.has(searchKey)
      ? fromUrl.search
      : input.initialized
        ? current.search
        : input.initialSearch;
    const pageSize = input.params?.has(sizeKey)
      ? fromUrl.pageSize
      : input.initialized
        ? current.pageSize
        : input.pageSize;
    const sort = input.params?.has(sortKey)
      ? fromUrl.sort
      : input.initialized
        ? current.sort
        : null;

    const columnFilters: Record<string, string> = input.initialized
      ? { ...current.columnFilters }
      : { ...input.initialColumnFilters };
    if (input.params) {
      for (const key of input.filterKeys) {
        const queryKey = dataTableFilterQueryKey(key, input.prefix);
        if (!input.params.has(queryKey)) {
          continue;
        }
        const value = input.params.get(queryKey) ?? '';
        if (value) {
          columnFilters[key] = value;
        } else {
          delete columnFilters[key];
        }
      }
    }

    // A filter bar that changes the search or a facet in the URL without naming a page
    // restarts paging, so the table never stays on a page past the end of the new results.
    const filtersChanged =
      search !== current.search ||
      !dataTableQueriesEqual(
        { ...current, columnFilters },
        { ...current, columnFilters: current.columnFilters },
      );
    const page = input.params?.has(pageKey)
      ? fromUrl.page
      : !input.initialized
        ? 1
        : filtersChanged
          ? 1
          : current.page;

    return { page, pageSize, search, sort, columnFilters };
  }

  private writeUrl(state: DataTablePageChange): void {
    if (!this.router || !this.route) {
      return;
    }
    const serialized = serializeDataTableQuery(state, {
      prefix: this.urlKey(),
      defaultPageSize: this.pageSize(),
      filterKeys: this.filterKeys(),
    });
    const current = this.route.snapshot.queryParamMap ?? convertToParamMap({});
    if (dataTableQueryMatchesParams(current, serialized)) {
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serialized,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }
}
