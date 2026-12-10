import { DatePipe, JsonPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { PaginatedData, UserProfile } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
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
import { Dialog } from '../../shared/components/dialog/dialog';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { DateInput } from '../../shared/components/date-input/date-input';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';

export interface AuditLog {
  id: number;
  action: string;
  entity_type?: string;
  entity_id?: number;
  split_id?: number;
  user_id?: number;
  details?: unknown;
  created_at: string;
}

/** Plain-language sentence of each known action code; unknown codes show the raw code. */
const ACTION_LABELS = {
  WITHDRAW_REQUESTED: 'audit.act.WITHDRAW_REQUESTED',
  WITHDRAW_ACCEPTED: 'audit.act.WITHDRAW_ACCEPTED',
  WITHDRAW_REJECTED: 'audit.act.WITHDRAW_REJECTED',
  TRANSACTION_CREATED: 'audit.act.TRANSACTION_CREATED',
  EVENT_CREATED: 'audit.act.EVENT_CREATED',
  REGEAR_REQUESTED: 'audit.act.REGEAR_REQUESTED',
  REGEAR_ACCEPTED: 'audit.act.REGEAR_ACCEPTED',
  REGEAR_REJECTED: 'audit.act.REGEAR_REJECTED',
  REGEAR_EXTRACTED: 'audit.act.REGEAR_EXTRACTED',
  REGEAR_SETTINGS_SET: 'audit.act.REGEAR_SETTINGS_SET',
  WARN_ISSUE: 'audit.act.WARN_ISSUE',
  WARN_REVOKE: 'audit.act.WARN_REVOKE',
  WARN_ESCALATION_ACK: 'audit.act.WARN_ESCALATION_ACK',
  WARN_ESCALATION_OPEN: 'audit.act.WARN_ESCALATION_OPEN',
  PROGRESSION_SETTINGS_SET: 'audit.act.PROGRESSION_SETTINGS_SET',
  PROGRESSION_SEASON_CREATE: 'audit.act.PROGRESSION_SEASON_CREATE',
  PROGRESSION_SEASON_UPDATE: 'audit.act.PROGRESSION_SEASON_UPDATE',
  PROGRESSION_SEASON_ACTIVATE: 'audit.act.PROGRESSION_SEASON_ACTIVATE',
  PROGRESSION_ADJUST: 'audit.act.PROGRESSION_ADJUST',
  GUILD_SETTINGS_SET: 'audit.act.GUILD_SETTINGS_SET',
  AUTOROLE_SET: 'audit.act.AUTOROLE_SET',
  ROLE_CREATE: 'audit.act.ROLE_CREATE',
  ROLE_UPDATE: 'audit.act.ROLE_UPDATE',
  ROLE_DELETE: 'audit.act.ROLE_DELETE',
} as const satisfies Record<string, TranslationKey>;

type ChipTone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

/** The design's "Area" chip: label and tone of each target type the API filters on. */
const ENTITY_AREAS = {
  TRANSACTION: { label: 'audit.entity.TRANSACTION', tone: 'success' },
  EVENT: { label: 'audit.entity.EVENT', tone: 'error' },
  REGEAR_DEATH: { label: 'audit.entity.REGEAR_DEATH', tone: 'warning' },
  REGEAR_SETTINGS: { label: 'audit.entity.REGEAR_SETTINGS', tone: 'warning' },
  PROGRESSION_SETTINGS: { label: 'audit.entity.PROGRESSION_SETTINGS', tone: 'info' },
  PROGRESSION_SEASON: { label: 'audit.entity.PROGRESSION_SEASON', tone: 'info' },
  PROGRESSION_ACCOUNT: { label: 'audit.entity.PROGRESSION_ACCOUNT', tone: 'info' },
  USER_WARN: { label: 'audit.entity.USER_WARN', tone: 'warning' },
  WARN_ESCALATION: { label: 'audit.entity.WARN_ESCALATION', tone: 'warning' },
  GUILD_SETTINGS: { label: 'audit.entity.GUILD_SETTINGS', tone: 'neutral' },
  ROLE: { label: 'audit.entity.ROLE', tone: 'info' },
} as const satisfies Record<string, { label: TranslationKey; tone: ChipTone }>;

const ACTION_FILTERS = Object.keys(ACTION_LABELS) as (keyof typeof ACTION_LABELS)[];
const ENTITY_FILTERS = Object.keys(ENTITY_AREAS) as (keyof typeof ENTITY_AREAS)[];

/** Period presets; `custom` shows the from/to date inputs. */
type Period = 'any' | 'today' | '7d' | '30d' | 'custom';

const PERIODS: readonly { value: Period; label: TranslationKey }[] = [
  { value: 'any', label: 'audit.period.any' },
  { value: 'today', label: 'audit.period.today' },
  { value: '7d', label: 'audit.period.7d' },
  { value: '30d', label: 'audit.period.30d' },
  { value: 'custom', label: 'audit.period.custom' },
];

const PERIOD_DAYS: Record<'today' | '7d' | '30d', number> = { today: 1, '7d': 7, '30d': 30 };

/** Debounce for the search box, so typing does not fire one request per key. */
const SEARCH_DEBOUNCE_MS = 300;

function isPeriod(value: string | null): value is Period {
  return PERIODS.some((period) => period.value === value);
}

/** `YYYY-MM-DD` of the local day `daysBack` days before today. */
function localDay(daysBack: number): string {
  const day = new Date();
  day.setDate(day.getDate() - daysBack);
  const month = String(day.getMonth() + 1).padStart(2, '0');
  const date = String(day.getDate()).padStart(2, '0');
  return `${day.getFullYear()}-${month}-${date}`;
}

/**
 * Audit log: every change made by people or the bot.
 *
 * Filters (actor, area, action, period, plus a search) above one server-paged table of
 * when, who, what and area. "What" is the action in plain words with its target; each row's
 * recorded details open in a dialog.
 */
@Component({
  selector: 'app-audit',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .audit-link {
      color: var(--color-text-secondary);
      font-weight: 500;
      text-decoration: none;
    }
    .audit-link:hover {
      color: var(--color-text);
      text-decoration: underline;
    }
    .audit-who {
      color: var(--color-text-secondary);
      font-weight: 500;
    }
    .audit-what {
      display: grid;
      gap: 0.125rem;
      min-width: 0;
    }
    .audit-what__text {
      color: var(--color-text);
      font-weight: 500;
      overflow-wrap: anywhere;
    }
    .audit-what__target {
      color: var(--color-text-muted);
      font-size: var(--ui-text-sm);
    }
    .audit-code {
      font-family: var(--font-mono);
      font-size: var(--ui-text-sm);
      overflow-wrap: anywhere;
    }
    .audit-time {
      color: var(--color-text);
      font-weight: 600;
      white-space: nowrap;
    }
    .audit-facts {
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: 0.5rem 1rem;
      margin: 0 0 1rem;
      font-size: var(--ui-text-md);
    }
    .audit-facts dt {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
      font-weight: 600;
    }
    .audit-facts dd {
      min-width: 0;
      margin: 0;
      overflow-wrap: anywhere;
    }
    .audit-json {
      margin: 0;
      max-height: 18rem;
      overflow: auto;
      padding: 0.75rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-inputs);
      background: var(--color-surface-2);
      font-family: var(--font-mono);
      font-size: var(--ui-text-sm);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `,
  imports: [
    PageHeader,
    PageStack,
    DataTable,
    DataTableCell,
    DatePipe,
    JsonPipe,
    Icon,
    RouterLink,
    FilterBar,
    SearchableSelect,
    Select,
    DateInput,
    Dialog,
  ],
  template: `
    <app-page-header [title]="t('audit.title')" [subtitle]="t('audit.subtitle')">
      <button type="button" class="btn btn--soft" [disabled]="loading()" (click)="refreshNow()">
        <app-icon name="refresh" size="1rem" />
        {{ t('common.refreshNow') }}
      </button>
    </app-page-header>

    <app-page-stack>
      <app-filter-bar
        [searchLabel]="t('audit.filter.search')"
        [searchPlaceholder]="t('audit.filter.searchPlaceholder')"
        [query]="search()"
        [activeCount]="activeFacetCount()"
        (queryChange)="onSearch($event)"
        (clear)="clearFilters()"
      >
        <div class="filter-field">
          <span class="filter-field__label">{{ t('audit.who') }}</span>
          <app-searchable-select
            [options]="actorOptions()"
            [value]="actorFilter()"
            [emptyLabel]="t('audit.filter.anyActor')"
            [searchPlaceholder]="t('common.search')"
            [noMatchesLabel]="t('picker.noMatches')"
            [emptyOptionsLabel]="t('picker.empty')"
            [ariaLabel]="t('audit.filter.actor')"
            (valueChange)="onActorChange($event)"
          />
        </div>

        <div class="filter-field">
          <label class="filter-field__label" for="audit-filter-entity">{{ t('audit.area') }}</label>
          <app-select
            inputId="audit-filter-entity"
            size="sm"
            [options]="entityOptions()"
            [value]="entityFilter()"
            (valueChange)="onEntityChange($event)"
          />
        </div>

        <div class="filter-field">
          <label class="filter-field__label" for="audit-filter-action">{{ t('audit.filter.action') }}</label>
          <app-select
            inputId="audit-filter-action"
            size="sm"
            [options]="actionOptions()"
            [value]="actionFilter()"
            (valueChange)="onActionChange($event)"
          />
        </div>

        <div class="filter-field">
          <label class="filter-field__label" for="audit-filter-period">{{ t('audit.filter.period') }}</label>
          <app-select
            inputId="audit-filter-period"
            size="sm"
            [options]="periodOptions()"
            [value]="period()"
            (valueChange)="onPeriodChange($event)"
          />
        </div>

        @if (period() === 'custom') {
          <div class="filter-field">
            <label class="filter-field__label" for="audit-filter-from">{{ t('audit.filter.from') }}</label>
            <app-date-input
              inputId="audit-filter-from"
              size="sm"
              [value]="dateFrom()"
              [max]="dateTo()"
              (valueChange)="onDateChange('from', $event)"
            />
          </div>

          <div class="filter-field">
            <label class="filter-field__label" for="audit-filter-to">{{ t('audit.filter.to') }}</label>
            <app-date-input
              inputId="audit-filter-to"
              size="sm"
              [value]="dateTo()"
              [min]="dateFrom()"
              (valueChange)="onDateChange('to', $event)"
            />
          </div>
        }

        @if (period() !== 'any') {
          <p class="hint">{{ t('audit.filter.dateHint') }}</p>
        }
      </app-filter-bar>

      <app-data-table
        [columns]="columns"
        [rows]="visibleLogs()"
        [loading]="loading()"
        [error]="loadFailed()"
        (retry)="load()"
        [trackBy]="trackById"
        [serverMode]="true"
        [hideSearch]="true"
        [totalItems]="totalItems()"
        [pageSize]="20"
        [ariaLabel]="t('audit.title')"
        mobileLayout="stack"
        emptyIcon="activity"
        exportFileName="audit-log"
        [exportRows]="exportAll"
        (pageChange)="onTableChange($event)"
      >
        <ng-template dataTableCell="created_at" let-row>
          <time class="audit-time" [attr.datetime]="row.created_at" [attr.title]="row.created_at | date: 'medium'">
            {{ relativeTime(row.created_at) }}
          </time>
        </ng-template>
        <ng-template dataTableCell="user" let-row>
          @if (row.user_id) {
            <a class="audit-link" [routerLink]="['/users', row.user_id]">{{ actorName(row) }}</a>
          } @else {
            <span class="audit-who">{{ t('audit.system') }}</span>
          }
        </ng-template>
        <ng-template dataTableCell="action" let-row>
          <span class="audit-what">
            @if (actionLabel(row.action); as label) {
              <span class="audit-what__text">{{ label }}</span>
            } @else {
              <code class="audit-code">{{ row.action }}</code>
            }
            @if (targetLabel(row) !== '-') {
              <span class="audit-what__target">{{ targetLabel(row) }}</span>
            }
          </span>
        </ng-template>
        <ng-template dataTableCell="entity" let-row>
          @if (areaOf(row); as area) {
            <span class="chip" [class]="'chip--' + area.tone">{{ t(area.label) }}</span>
          } @else if (row.entity_type) {
            <span class="chip chip--neutral">{{ row.entity_type }}</span>
          }
        </ng-template>
        <ng-template dataTableCell="details" let-row>
          @if (row.details) {
            <button type="button" class="btn btn--ghost btn--sm" (click)="selected.set(row)">
              {{ t('audit.details') }}
            </button>
          }
        </ng-template>
      </app-data-table>
    </app-page-stack>

    @if (selected(); as row) {
      <app-dialog [title]="t('audit.detailsTitle')" size="lg" (closed)="selected.set(null)">
        <dl class="audit-facts">
          <dt>{{ t('audit.when') }}</dt>
          <dd>{{ row.created_at | date: 'medium' }}</dd>
          <dt>{{ t('audit.who') }}</dt>
          <dd>{{ row.user_id ? actorName(row) : t('audit.system') }}</dd>
          <dt>{{ t('audit.what') }}</dt>
          <dd>
            {{ actionLabel(row.action) }}
            <code class="audit-code">{{ row.action }}</code>
          </dd>
          <dt>{{ t('audit.target') }}</dt>
          <dd>{{ targetLabel(row) }}</dd>
        </dl>
        @if (row.details) {
          <pre class="audit-json">{{ row.details | json }}</pre>
        } @else {
          <p class="hint">{{ t('audit.noDetails') }}</p>
        }
      </app-dialog>
    }
  `,
})
export class Audit {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly actionLabels = ACTION_LABELS;
  protected readonly entityAreas = ENTITY_AREAS;

  protected readonly entityOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('audit.filter.allAreas') },
    ...ENTITY_FILTERS.map((value) => ({ value, label: this.t(ENTITY_AREAS[value].label) })),
  ]);
  protected readonly actionOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('audit.filter.allActions') },
    ...ACTION_FILTERS.map((value) => ({ value, label: this.t(ACTION_LABELS[value]) })),
  ]);
  protected readonly periodOptions = computed<SelectOption[]>(() =>
    PERIODS.map((option) => ({ value: option.value, label: this.t(option.label) })),
  );

  protected readonly logs = signal<AuditLog[]>([]);
  protected readonly totalItems = signal(0);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly members = signal<UserProfile[]>([]);
  protected readonly selected = signal<AuditLog | null>(null);

  // Filter state lives on the page and mirrors the URL, so a filtered view can be shared.
  private readonly initialParams = this.route.snapshot.queryParamMap;
  protected readonly search = signal(this.initialParams.get('q') ?? '');
  protected readonly actionFilter = signal(this.initialParams.get('action') ?? '');
  protected readonly entityFilter = signal(this.initialParams.get('entity') ?? '');
  protected readonly actorFilter = signal(this.initialParams.get('actor') ?? '');
  protected readonly dateFrom = signal(this.initialParams.get('from') ?? '');
  protected readonly dateTo = signal(this.initialParams.get('to') ?? '');
  /** A shared link with only `from`/`to` opens on the custom range. */
  protected readonly period = signal<Period>(this.initialPeriod());

  protected readonly activeFacetCount = computed(
    () =>
      [this.search(), this.actionFilter(), this.entityFilter(), this.actorFilter()].filter(
        (value) => value.trim() !== '',
      ).length + (this.period() === 'any' ? 0 : 1),
  );

  protected readonly actorOptions = computed<SearchableSelectOption[]>(() =>
    this.members().map((member) => ({ id: String(member.id), label: member.username })),
  );

  private readonly memberNames = computed(
    () => new Map(this.members().map((member) => [member.id, member.username])),
  );

  /** Inclusive local-day range of the chosen period; empty strings mean open-ended. */
  private readonly range = computed(() => {
    const period = this.period();
    if (period === 'any') {
      return { from: '', to: '' };
    }
    if (period === 'custom') {
      return { from: this.dateFrom(), to: this.dateTo() };
    }
    return { from: localDay(PERIOD_DAYS[period] - 1), to: '' };
  });

  /**
   * The API has no date-range parameter, so the period narrows the rows already loaded for the
   * current page. The filter bar says so.
   */
  protected readonly visibleLogs = computed(() => {
    const { from: fromDay, to: toDay } = this.range();
    const from = fromDay ? Date.parse(`${fromDay}T00:00:00`) : null;
    const to = toDay ? Date.parse(`${toDay}T23:59:59.999`) : null;
    if (from === null && to === null) {
      return this.logs();
    }
    return this.logs().filter((log) => {
      const time = Date.parse(log.created_at);
      if (Number.isNaN(time)) {
        return true;
      }
      return (from === null || time >= from) && (to === null || time <= to);
    });
  });

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private requestSeq = 0;

  private readonly tableQuery = signal<DataTablePageChange>(
    parseDataTableQuery(this.initialParams, {
      defaultPageSize: 20,
    }),
  );

  protected readonly columns: readonly DataTableColumn<AuditLog>[] = [
    {
      key: 'created_at',
      label: 'audit.when',
      sortable: true,
      accessor: (log) => log.created_at,
    },
    {
      key: 'user',
      label: 'audit.who',
      sortable: true,
      accessor: (log) => String(log.user_id || ''),
      exportValue: (log) => this.actorName(log),
    },
    {
      key: 'action',
      label: 'audit.what',
      sortable: true,
      accessor: (log) => log.action,
      exportValue: (log) => log.action,
    },
    {
      key: 'entity',
      label: 'audit.area',
      sortable: true,
      accessor: (log) => log.entity_type || '',
      exportValue: (log) => this.targetLabel(log),
    },
    {
      key: 'details',
      label: 'audit.details',
      sortable: false,
      exportValue: (log) => (log.details ? JSON.stringify(log.details) : ''),
    },
  ];

  protected readonly trackById = (log: AuditLog): unknown => log.id;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.searchTimer) {
        clearTimeout(this.searchTimer);
      }
    });
    void this.loadMembers();
    void this.load();
  }

  protected async refreshNow(): Promise<void> {
    await this.load();
  }

  protected actorName(log: AuditLog): string {
    if (!log.user_id) {
      return this.t('audit.system');
    }
    return this.memberNames().get(log.user_id) ?? this.t('audit.userId', { id: log.user_id });
  }

  /** The action in plain words, or `null` for a code this page does not know yet. */
  protected actionLabel(action: string): string | null {
    const key = (ACTION_LABELS as Record<string, TranslationKey>)[action];
    return key ? this.t(key) : null;
  }

  protected areaOf(log: AuditLog): { label: TranslationKey; tone: ChipTone } | null {
    if (!log.entity_type) {
      return null;
    }
    return (ENTITY_AREAS as Record<string, { label: TranslationKey; tone: ChipTone }>)[log.entity_type] ?? null;
  }

  protected targetLabel(log: AuditLog): string {
    const parts: string[] = [];
    if (log.entity_type) {
      const area = this.areaOf(log);
      const name = area ? this.t(area.label) : log.entity_type;
      parts.push(`${name}${log.entity_id != null ? ` #${log.entity_id}` : ''}`);
    }
    if (log.split_id != null) {
      parts.push(this.t('audit.splitId', { id: log.split_id }));
    }
    return parts.length ? parts.join(' · ') : '-';
  }

  /** "3 min ago", "yesterday", then a short date once the entry is a week old. */
  protected relativeTime(value: string): string {
    const time = Date.parse(value);
    if (Number.isNaN(time)) {
      return value;
    }
    const locale = this.translate.locale();
    const seconds = Math.round((time - Date.now()) / 1000);
    const abs = Math.abs(seconds);
    const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
    if (abs < 60) {
      return format.format(seconds, 'second');
    }
    if (abs < 3600) {
      return format.format(Math.round(seconds / 60), 'minute');
    }
    if (abs < 86_400) {
      return format.format(Math.round(seconds / 3600), 'hour');
    }
    if (abs < 7 * 86_400) {
      return format.format(Math.round(seconds / 86_400), 'day');
    }
    return new Date(time).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  }

  protected onSearch(value: string): void {
    this.search.set(value);
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.applyServerFilters();
    }, SEARCH_DEBOUNCE_MS);
  }

  protected onActionChange(value: string): void {
    this.actionFilter.set(value);
    this.applyServerFilters();
  }

  protected onEntityChange(value: string): void {
    this.entityFilter.set(value);
    this.applyServerFilters();
  }

  protected onActorChange(value: string): void {
    this.actorFilter.set(value);
    this.applyServerFilters();
  }

  protected onPeriodChange(value: string): void {
    this.period.set(isPeriod(value) ? value : 'any');
    if (this.period() !== 'custom') {
      this.dateFrom.set('');
      this.dateTo.set('');
    }
    this.syncUrl();
  }

  protected onDateChange(which: 'from' | 'to', value: string): void {
    if (which === 'from') {
      this.dateFrom.set(value);
    } else {
      this.dateTo.set(value);
    }
    this.syncUrl();
  }

  protected clearFilters(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.search.set('');
    this.actionFilter.set('');
    this.entityFilter.set('');
    this.actorFilter.set('');
    this.period.set('any');
    this.dateFrom.set('');
    this.dateTo.set('');
    this.applyServerFilters();
  }

  protected onTableChange(event: DataTablePageChange): void {
    this.tableQuery.set(event);
    void this.load();
  }

  private initialPeriod(): Period {
    const value = this.initialParams.get('period');
    if (isPeriod(value)) {
      return value;
    }
    return this.initialParams.get('from') || this.initialParams.get('to') ? 'custom' : 'any';
  }

  /** Filters that the server understands restart at page 1 and reload. */
  private applyServerFilters(): void {
    this.tableQuery.update((query) => ({ ...query, page: 1 }));
    this.syncUrl();
    void this.load();
  }

  private syncUrl(): void {
    const custom = this.period() === 'custom';
    void this.router.navigate([], {
      relativeTo: this.route,
      replaceUrl: true,
      queryParamsHandling: 'merge',
      queryParams: {
        q: this.search().trim() || null,
        action: this.actionFilter() || null,
        entity: this.entityFilter() || null,
        actor: this.actorFilter() || null,
        period: this.period() === 'any' ? null : this.period(),
        from: (custom && this.dateFrom()) || null,
        to: (custom && this.dateTo()) || null,
        page: null,
      },
    });
  }

  private async loadMembers(): Promise<void> {
    try {
      const data = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', { page: 1, limit: 100 }),
      );
      this.members.set(data.items ?? []);
    } catch {
      // The actor picker degrades to "Anyone" and the rows fall back to user ids.
      this.members.set([]);
    }
  }

  /** Every audit entry matching the current filters and sort, for the CSV export. */
  protected readonly exportAll = (): Promise<readonly AuditLog[]> => {
    const query = this.tableQuery();
    return fetchAllPages((page, limit) =>
      firstValueFrom(
        this.api.get<PaginatedData<AuditLog>>('api/audit', this.logParams(query, page, limit)),
      ),
    );
  };

  private logParams(
    query: DataTablePageChange,
    page: number,
    limit: number,
  ): Record<string, string | number | boolean> {
    const params: Record<string, string | number | boolean> = { page, limit };
    const search = this.search().trim();
    if (search) {
      params['search'] = search;
    }
    if (query.sort) {
      const sortKey =
        query.sort.columnKey === 'entity'
          ? 'entity_type'
          : query.sort.columnKey === 'user'
            ? 'user_id'
            : query.sort.columnKey;
      params['sort'] = sortKey;
      params['order'] = query.sort.direction;
    }
    if (this.actionFilter()) {
      params['action'] = this.actionFilter();
    }
    if (this.entityFilter()) {
      params['entity_type'] = this.entityFilter();
    }
    if (this.actorFilter()) {
      params['user_id'] = Number(this.actorFilter());
    }
    return params;
  }

  protected async load(): Promise<void> {
    const seq = ++this.requestSeq;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const query = this.tableQuery();
      const data = await firstValueFrom(
        this.api.get<PaginatedData<AuditLog>>(
          'api/audit',
          this.logParams(query, query.page, query.pageSize),
        ),
      );
      if (seq !== this.requestSeq) {
        return;
      }
      this.logs.set(data.items);
      this.totalItems.set(data.total_items);
    } catch {
      if (seq !== this.requestSeq) {
        return;
      }
      this.loadFailed.set(true);
      this.toasts.error(this.t('common.error'));
    } finally {
      if (seq === this.requestSeq) {
        this.loading.set(false);
      }
    }
  }
}
