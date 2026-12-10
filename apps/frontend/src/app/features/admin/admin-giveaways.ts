import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  CreateGiveawayPrizeRequest,
  DiscordChannelView,
  DiscordRoleView,
  GiveawayStatus,
  GiveawayView,
  GuildSettingsView,
  OpenAlbionItem,
  PaginatedData,
  UpdateGuildSettingsRequest,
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
import { DateTimeInput } from '../../shared/components/datetime-input/datetime-input';
import { SearchableSelect } from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { channelSelectOptions, roleSelectOptions } from '../../shared/discord/discord-options';
import {
  ALBION_ITEM_QUALITIES,
  DEFAULT_ALBION_ITEM_QUALITY,
  normalizeAlbionItemQuality,
} from '../../shared/data/albion-item-quality';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { AdminActivityIcon } from './admin-activity-icon';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';

interface PrizeDraft extends CreateGiveawayPrizeRequest {
  key: string;
}

/** A state change that waits for the officer's confirmation. */
interface PendingAction {
  kind: 'draw' | 'cancel';
  giveaway: GiveawayView;
}

/** Quiet period after the last keystroke before the search hits the server. */
const SEARCH_DEBOUNCE_MS = 250;
/** Open giveaways shown as live cards; more than this is not a realistic guild workload. */
const LIVE_LIMIT = 50;

/**
 * Admin giveaways: one live card per open draw (prize, channel, end, entrants and "Draw now"),
 * then the server-paged history of every giveaway. "New giveaway" is the one primary action;
 * the Discord channel and role settings sit behind the page menu.
 */
@Component({
  selector: 'app-admin-giveaways',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    COMPACT_FEATURE_STYLES,
    ADMIN_ACTIVITY_STYLES,
    `
      .live-card {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 1.5rem;
        padding: 1.75rem;
        border: 1px solid var(--color-border-strong, var(--color-border));
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }
      .live-card__art {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 5.5rem;
        height: 5.5rem;
        overflow: hidden;
        border-radius: var(--radius-menu);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
      }
      .live-card__art img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }
      .live-card__body {
        display: grid;
        gap: 0.375rem;
        min-width: 0;
        flex: 1 1 16rem;
      }
      .live-card__tags {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .live-card__title {
        margin: 0;
        color: var(--color-text-heading);
        font-size: 1.375rem;
        font-weight: 800;
        line-height: 1.75rem;
        overflow-wrap: anywhere;
      }
      .live-card__title a {
        color: inherit;
        text-decoration: none;
      }
      .live-card__title a:hover {
        text-decoration: underline;
      }
      .live-card__meta {
        margin: 0;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
        font-weight: 500;
      }
      .live-card__side {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 1.5rem;
        margin-inline-start: auto;
      }
      .live-card__count {
        display: grid;
        gap: 0.125rem;
        text-align: end;
      }
      .live-card__count strong {
        color: var(--color-text-heading);
        font-size: 1.875rem;
        font-weight: 800;
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
      }
      .live-card__count span {
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .act-tone-discord {
        --act-tone: var(--color-discord, var(--color-info));
      }
      .history-prize {
        display: grid;
        gap: 0.125rem;
        min-width: 0;
      }
      .history-prize a {
        color: var(--color-text);
        font-weight: 600;
        text-decoration: none;
      }
      .history-prize a:hover {
        text-decoration: underline;
      }
      @media (max-width: 640px) {
        .live-card {
          gap: 1rem;
          padding: 1.25rem 1rem;
        }
        .live-card__art {
          width: 4rem;
          height: 4rem;
        }
        .live-card__side {
          width: 100%;
          justify-content: space-between;
          margin-inline-start: 0;
        }
        .live-card__count {
          text-align: start;
        }
      }
    `,
  ],
  imports: [
    AdminActivityIcon,
    DataTable,
    DataTableCell,
    DateTimeInput,
    Dialog,
    EmptyState,
    ErrorState,
    FilterBar,
    Icon,
    Loading,
    Menu,
    PageHeader,
    RouterLink,
    SearchableSelect,
    Select,
    StatusChip,
  ],
  template: `
    <app-page-header
      [title]="t('giveaways.title')"
      [subtitle]="t('giveaways.subtitle')"
      [menuItems]="pageMenu()"
      [menuLabel]="t('giveaways.pageMenu')"
      (menuSelect)="onPageMenu($event)"
    >
      @if (canCreate()) {
        <button type="button" class="btn btn--primary" (click)="createOpen.set(true)">
          <app-icon name="plus" size="1.125rem" />
          {{ t('giveaways.create') }}
        </button>
      }
    </app-page-header>

    <div class="act-stack">
      <section class="act-section" aria-labelledby="giveaways-live-title">
        <h2 id="giveaways-live-title" class="sr-only">{{ t('giveaways.liveTitle') }}</h2>
        @if (liveLoading()) {
          <app-loading variant="summary" />
        } @else if (liveFailed()) {
          <app-error-state
            [message]="t('common.error')"
            [retryLabel]="t('common.retry')"
            (retry)="loadLive()"
          />
        } @else if (live().length === 0) {
          <div class="act-panel">
            <app-empty-state compact icon="sparkles" [message]="t('giveaways.liveEmpty')" />
          </div>
        } @else {
          @for (giveaway of live(); track giveaway.id) {
            <article class="live-card" [attr.aria-labelledby]="'giveaway-live-' + giveaway.id">
              <div class="live-card__art">
                @if (prizeIcon(giveaway); as icon) {
                  <img [src]="icon" alt="" loading="lazy" (error)="markIconFailed(icon)" />
                } @else {
                  <app-admin-activity-icon name="gift" size="2rem" />
                }
              </div>
              <div class="live-card__body">
                <div class="live-card__tags">
                  <span class="act-tag act-tone-success">{{ t('giveaways.live') }}</span>
                  @if (channelName(giveaway.discord_channel_id); as channel) {
                    <span class="act-tag act-tone-discord">#{{ channel }}</span>
                  }
                </div>
                <h3 class="live-card__title" [id]="'giveaway-live-' + giveaway.id">
                  <a [routerLink]="['/admin/giveaways', giveaway.id]">{{ giveaway.title }}</a>
                </h3>
                <p class="live-card__meta">{{ liveMeta(giveaway) }}</p>
              </div>
              <div class="live-card__side">
                <p class="live-card__count m-0">
                  <strong>{{ giveaway.entry_count }}</strong>
                  <span>{{ t('giveaways.peopleJoined') }}</span>
                </p>
                @if (canManage()) {
                  <button type="button" class="btn btn--soft" [disabled]="acting()"
                    [attr.aria-label]="t('giveaways.drawNamed', { title: giveaway.title })"
                    (click)="pending.set({ kind: 'draw', giveaway })">
                    <app-icon name="sparkles" size="1.125rem" />
                    {{ t('giveaways.drawNow') }}
                  </button>
                  <app-menu
                    [items]="liveMenu()"
                    [label]="t('giveaways.rowMenu', { title: giveaway.title })"
                    (itemSelect)="onRowMenu(giveaway, $event)"
                  />
                }
              </div>
            </article>
          }
        }
      </section>

      <section class="act-section" aria-labelledby="giveaways-history-title">
        <div class="act-section__head">
          <h2 id="giveaways-history-title" class="section-title">{{ t('giveaways.historyTitle') }}</h2>
        </div>
        <app-filter-bar
          [searchLabel]="t('giveaways.searchLabel')"
          [searchPlaceholder]="t('giveaways.searchPlaceholder')"
          [query]="search()"
          [activeCount]="search().trim() ? 1 : 0"
          (queryChange)="onSearch($event)"
          (clear)="onSearch('')"
        />

        <app-data-table
          [columns]="columns"
          [rows]="rows()"
          [loading]="logsLoading()"
          [error]="logsFailed()"
          (retry)="loadLogs()"
          [trackBy]="trackById"
          [serverMode]="true"
          [hideSearch]="true"
          [totalItems]="totalItems()"
          [pageSize]="tableQuery().pageSize"
          [mobileLayout]="'stack'"
          [ariaLabel]="t('giveaways.historyTitle')"
          emptyLabel="giveaways.empty"
          emptyIcon="sparkles"
          exportFileName="giveaways"
          [exportRows]="exportAll"
          (pageChange)="onTableChange($event)"
        >
          <ng-template dataTableCell="title" let-row>
            <div class="history-prize">
              <a [routerLink]="['/admin/giveaways', row.id]">{{ row.title }}</a>
              @if (prizeSummary(row); as summary) {
                <span class="hint">{{ summary }}</span>
              }
            </div>
          </ng-template>
          <ng-template dataTableCell="status" let-row>
            <app-status-chip [value]="row.status" [label]="statusLabel(row.status)" />
          </ng-template>
          <ng-template dataTableCell="ends_at" let-row>
            {{ formatDay(row.drawn_at ?? row.ends_at) }}
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            <div class="flex justify-end">
              <app-menu
                [items]="rowMenu(row)"
                [label]="t('giveaways.rowMenu', { title: row.title })"
                (itemSelect)="onRowMenu(row, $event)"
              />
            </div>
          </ng-template>
        </app-data-table>
      </section>
    </div>

    @if (pending(); as action) {
      <app-dialog
        [title]="t(action.kind === 'draw' ? 'giveaways.drawConfirm.title' : 'giveaways.cancelConfirm.title')"
        size="sm"
        (closed)="pending.set(null)"
      >
        <p class="text-sm">
          <strong>{{ action.giveaway.title }}</strong> ·
          {{ t(action.kind === 'draw' ? 'giveaways.drawConfirm.body' : 'giveaways.cancelConfirm.body') }}
        </p>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="pending.set(null)">
            {{ t(action.kind === 'draw' ? 'common.cancel' : 'giveaways.cancelConfirm.keep') }}
          </button>
          @if (action.kind === 'draw') {
            <button type="button" class="btn btn--primary" [disabled]="acting()" (click)="confirmPending(action)">
              {{ t('giveaways.drawNow') }}
            </button>
          } @else {
            <button type="button" class="btn btn--danger" [disabled]="acting()" (click)="confirmPending(action)">
              {{ t('giveaways.cancelConfirm.confirm') }}
            </button>
          }
        </div>
      </app-dialog>
    }

    @if (canManageSettings()) {
      <app-dialog
        [open]="settingsOpen()"
        [title]="t('giveaways.settings')"
        size="md"
        (closed)="settingsOpen.set(false)"
      >
        <form id="giveaway-settings-form" class="grid gap-4" (submit)="saveSettings($event)">
          <label class="grid gap-1">
            <span class="label">{{ t('giveaways.channel') }}</span>
            <app-searchable-select
              [options]="channelOptions()"
              [value]="channelId()"
              [emptyLabel]="t('admin.discord.placeholder')"
              [searchPlaceholder]="t('common.search')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('picker.empty')"
              [loading]="catalogLoading()"
              [ariaLabel]="t('giveaways.channel')"
              (valueChange)="channelId.set($event)"
            />
            <span class="hint">{{ t('giveaways.channelHint') }}</span>
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('giveaways.role') }}</span>
            <app-searchable-select
              [options]="roleOptions()"
              [value]="roleId()"
              [emptyLabel]="t('admin.discord.placeholder')"
              [searchPlaceholder]="t('common.search')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('picker.empty')"
              [loading]="catalogLoading()"
              [ariaLabel]="t('giveaways.role')"
              (valueChange)="roleId.set($event)"
            />
            <span class="hint">{{ t('giveaways.roleHint') }}</span>
          </label>
        </form>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="settingsOpen.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button type="submit" form="giveaway-settings-form" class="btn btn--primary" [disabled]="savingSettings()">
            {{ t('common.save') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (canCreate()) {
      <app-dialog
        [open]="createOpen()"
        [title]="t('giveaways.create')"
        size="lg"
        (closed)="createOpen.set(false)"
      >
        <form id="giveaway-create-form" class="grid gap-4" (submit)="createGiveaway($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <label class="grid gap-1">
            <span class="label">
              {{ t('giveaways.field.title') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input class="input" required [value]="title()" (input)="title.set(inputValue($event))" />
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('giveaways.field.description') }}</span>
            <textarea class="input min-h-24" [value]="description()" (input)="description.set(inputValue($event))"></textarea>
          </label>
          <div class="grid gap-1">
            <label class="label" for="giveaway-ends-at">
              {{ t('giveaways.field.endsAt') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </label>
            <app-datetime-input
              inputId="giveaway-ends-at"
              [required]="true"
              [value]="endsAt()"
              (valueChange)="endsAt.set($event)"
            />
          </div>

          <fieldset class="grid gap-4 sm:grid-cols-2" aria-describedby="giveaway-prize-requirement">
            <legend class="label sm:col-span-2">
              {{ t('giveaways.prizes') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </legend>
            <p id="giveaway-prize-requirement" class="hint sm:col-span-2">
              {{ t('giveaways.needPrize') }}
            </p>
            <label class="grid gap-1">
              <span class="label">{{ t('giveaways.field.silver') }}</span>
              <input class="input" inputmode="numeric" [value]="silver()" (input)="silver.set(inputValue($event))" />
              <span class="hint">{{ t('giveaways.field.silverHint') }}</span>
            </label>
            <label class="grid gap-1">
              <span class="label">{{ t('giveaways.field.regearBonus') }}</span>
              <input
                class="input"
                type="number"
                min="0"
                inputmode="numeric"
                [value]="regearRequestBonus()"
                (input)="regearRequestBonus.set(inputValue($event))"
              />
              <span class="hint">{{ t('giveaways.field.regearBonusHint') }}</span>
            </label>

            <div class="grid gap-3 sm:col-span-2">
              <div class="grid gap-2 sm:grid-cols-4">
                <label class="grid gap-1 sm:col-span-2">
                  <span class="label">{{ t('giveaways.searchItem') }}</span>
                  <input
                    class="input"
                    type="search"
                    [value]="itemQuery()"
                    (input)="onItemQuery($event)"
                    (keydown.enter)="$event.preventDefault()"
                  />
                </label>
                <div class="grid gap-1">
                  <label class="label" for="giveaway-item-quality">{{ t('giveaways.quality') }}</label>
                  <app-select
                    inputId="giveaway-item-quality"
                    [options]="qualityOptions"
                    [value]="'' + itemQuality()"
                    (valueChange)="onItemQuality($event)"
                  />
                </div>
                <label class="grid gap-1">
                  <span class="label">{{ t('giveaways.quantity') }}</span>
                  <input
                    class="input"
                    type="number"
                    min="1"
                    [value]="itemQty()"
                    (input)="itemQty.set(Math.max(1, numberValue($event)))"
                  />
                </label>
              </div>
              @if (itemResults().length > 0) {
                <div class="grid max-h-48 gap-1 overflow-auto rounded border border-[var(--color-border)] p-1">
                  @for (item of itemResults(); track item.id) {
                    <button type="button" class="btn btn--ghost btn--sm justify-start" (click)="addPrize(item)">
                      {{ item.name }} · {{ item.tier }}
                    </button>
                  }
                </div>
              }
              @if (prizes().length === 0) {
                <p class="hint">{{ t('giveaways.noPrizes') }}</p>
              } @else {
                <ul class="grid gap-2">
                  @for (prize of prizes(); track prize.key) {
                    <li class="flex items-center justify-between gap-3 rounded border border-[var(--color-border)] px-3 py-2">
                      <span class="text-sm">
                        {{ prize.openalbion_item_name }}
                        · {{ prize.openalbion_item_tier }}
                        · {{ qualityName(prize.openalbion_item_quality) }}
                        · ×{{ prize.quantity }}
                      </span>
                      <button
                        type="button"
                        class="btn btn--ghost btn--sm"
                        [attr.aria-label]="t('giveaways.removePrize')"
                        (click)="removePrize(prize.key)"
                      >
                        <app-icon name="close" size="1rem" />
                      </button>
                    </li>
                  }
                </ul>
              }
            </div>
          </fieldset>
        </form>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="createOpen.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button type="submit" form="giveaway-create-form" class="btn btn--primary" [disabled]="creating()">
            {{ t('giveaways.create') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminGiveaways {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(TranslateService);
  private readonly catalog = inject(AlbionCatalogService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Math = Math;
  protected readonly qualityOptions: readonly SelectOption[] = ALBION_ITEM_QUALITIES.map((grade) => ({
    value: String(grade.id),
    label: grade.label,
  }));
  protected readonly liveLoading = signal(true);
  protected readonly liveFailed = signal(false);
  protected readonly live = signal<GiveawayView[]>([]);
  protected readonly logsLoading = signal(true);
  protected readonly logsFailed = signal(false);
  protected readonly catalogLoading = signal(false);
  protected readonly settingsOpen = signal(false);
  protected readonly createOpen = signal(false);
  protected readonly savingSettings = signal(false);
  protected readonly creating = signal(false);
  protected readonly acting = signal(false);
  protected readonly pending = signal<PendingAction | null>(null);
  protected readonly channelId = signal('');
  protected readonly roleId = signal('');
  protected readonly channels = signal<DiscordChannelView[]>([]);
  protected readonly roles = signal<DiscordRoleView[]>([]);
  protected readonly rows = signal<GiveawayView[]>([]);
  protected readonly totalItems = signal(0);
  protected readonly tableQuery = signal<DataTablePageChange>(
    parseDataTableQuery(this.route.snapshot.queryParamMap, { defaultPageSize: 25 }),
  );
  /** Page-owned search text; the table's own search box is hidden in favour of the filter bar. */
  protected readonly search = signal(this.tableQuery().search);
  protected readonly title = signal('');
  protected readonly description = signal('');
  protected readonly endsAt = signal(defaultEndsAtLocal());
  protected readonly silver = signal('');
  protected readonly regearRequestBonus = signal('');
  protected readonly prizes = signal<PrizeDraft[]>([]);
  protected readonly itemQuery = signal('');
  protected readonly itemQuality = signal(DEFAULT_ALBION_ITEM_QUALITY);
  protected readonly itemQty = signal(1);
  protected readonly itemResults = signal<OpenAlbionItem[]>([]);
  /** Prize image URLs that failed to load; they fall back to the gift glyph. */
  private readonly failedIcons = signal<ReadonlySet<string>>(new Set());
  private catalogItems: readonly OpenAlbionItem[] = [];
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private itemTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly canManageSettings = computed(() =>
    this.auth.hasPermission('admin.settings.manage'),
  );
  protected readonly canCreate = computed(() => this.auth.hasPermission('giveaways.create'));
  /** Draw and cancel; a frontend gate only, the backend authorizes again. */
  protected readonly canManage = computed(() => this.auth.hasPermission('giveaways.manage'));
  protected readonly pageMenu = computed<MenuItem[]>(() =>
    this.canManageSettings() ? [{ id: 'settings', label: this.t('giveaways.settings') }] : [],
  );
  protected readonly liveMenu = computed<MenuItem[]>(() => [
    { id: 'open', label: this.t('giveaways.openDetail') },
    { id: 'cancel', label: this.t('giveaways.cancelGiveaway'), danger: true, separatorBefore: true },
  ]);
  protected readonly channelOptions = computed(() =>
    channelSelectOptions(this.channels(), ['text'], this.channelId()),
  );
  protected readonly roleOptions = computed(() => roleSelectOptions(this.roles(), this.roleId()));

  protected readonly columns: DataTableColumn<GiveawayView>[] = [
    {
      key: 'title',
      label: 'giveaways.prize',
      sortable: true,
      searchable: true,
      accessor: (row) => row.title,
    },
    {
      key: 'status',
      label: 'common.status',
      sortable: true,
      accessor: (row) => row.status,
    },
    {
      key: 'winner_username',
      label: 'giveaways.winner',
      accessor: (row) => row.winner_username ?? this.t('giveaways.none'),
    },
    {
      key: 'entry_count',
      label: 'giveaways.entries',
      align: 'right',
      accessor: (row) => row.entry_count,
    },
    {
      key: 'ends_at',
      label: 'giveaways.ended',
      sortable: true,
      accessor: (row) => row.drawn_at ?? row.ends_at,
    },
    { key: 'actions', label: 'common.actions', align: 'right', exportValue: () => null },
  ];

  protected readonly trackById = (row: GiveawayView): number => row.id;

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.searchTimer) clearTimeout(this.searchTimer);
      if (this.itemTimer) clearTimeout(this.itemTimer);
    });
    void this.loadLive();
    void this.loadLogs();
    void this.loadCatalog();
    if (this.canManageSettings()) {
      void this.loadChannelNames();
    }
  }

  protected onTableChange(change: DataTablePageChange): void {
    this.tableQuery.set({ ...change, search: this.search().trim() });
    void this.loadLogs();
  }

  protected onSearch(value: string): void {
    this.search.set(value);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.tableQuery.update((query) => ({ ...query, page: 1, search: value.trim() }));
      void this.loadLogs();
    }, SEARCH_DEBOUNCE_MS);
  }

  protected onPageMenu(id: string): void {
    if (id === 'settings') {
      this.settingsOpen.set(true);
      void this.loadSettings();
    }
  }

  protected rowMenu(row: GiveawayView): MenuItem[] {
    const items: MenuItem[] = [{ id: 'open', label: this.t('giveaways.openDetail') }];
    if (row.status === 'open' && this.canManage()) {
      items.push(
        { id: 'draw', label: this.t('giveaways.drawNow') },
        { id: 'cancel', label: this.t('giveaways.cancelGiveaway'), danger: true, separatorBefore: true },
      );
    }
    return items;
  }

  protected onRowMenu(giveaway: GiveawayView, id: string): void {
    if (id === 'open') {
      void this.router.navigate(['/admin/giveaways', giveaway.id]);
    } else if (id === 'draw' || id === 'cancel') {
      this.pending.set({ kind: id, giveaway });
    }
  }

  protected async confirmPending(action: PendingAction): Promise<void> {
    this.acting.set(true);
    try {
      const id = action.giveaway.id;
      await firstValueFrom(
        action.kind === 'draw'
          ? this.api.post(`api/giveaways/${id}/draw`)
          : this.api.post(`api/giveaways/${id}/cancel`),
      );
      this.pending.set(null);
      this.toasts.success(this.t(action.kind === 'draw' ? 'giveaways.drawn' : 'giveaways.cancelled'));
      await Promise.all([this.loadLive(), this.loadLogs()]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.acting.set(false);
    }
  }

  protected t(key: TranslationKey, params?: Record<string, string | number>): string {
    return this.i18n.t(key, params);
  }

  protected inputValue(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  protected numberValue(event: Event): number {
    return Number((event.target as HTMLInputElement).value);
  }

  protected onItemQuality(value: string): void {
    this.itemQuality.set(normalizeAlbionItemQuality(Number(value)));
  }

  protected qualityName(quality: number | undefined): string {
    return ALBION_ITEM_QUALITIES.find((grade) => grade.id === quality)?.label ?? 'Excellent';
  }

  protected statusLabel(status: GiveawayStatus): string {
    return this.t(`giveaways.status.${status}` as TranslationKey);
  }

  /** Short date of the history table ("Nov 30"); the year shows only when it is not this year. */
  protected formatDay(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return value;
    }
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat(this.i18n.locale(), {
      month: 'short',
      day: 'numeric',
      year: sameYear ? undefined : 'numeric',
    }).format(date);
  }

  /** "Ends in 2 days · 1 winner · 3 prizes" from the giveaway's real fields. */
  protected liveMeta(giveaway: GiveawayView): string {
    const parts = [
      this.t('giveaways.endsIn', { when: this.relativeEnd(giveaway.ends_at) }),
      this.t('giveaways.oneWinner'),
    ];
    const summary = this.prizeSummary(giveaway);
    if (summary) {
      parts.push(summary);
    }
    return parts.join(' · ');
  }

  /** Item prizes, silver and regear bonus in one line, or an empty string when there are none. */
  protected prizeSummary(giveaway: GiveawayView): string {
    const parts: string[] = [];
    const prizes = giveaway.prizes ?? [];
    if (prizes.length > 0) {
      const first = prizes[0];
      parts.push(first.quantity > 1 ? `${first.openalbion_item_name} ×${first.quantity}` : first.openalbion_item_name);
      if (prizes.length > 1) {
        parts.push(this.t('giveaways.morePrizes', { count: prizes.length - 1 }));
      }
    }
    if (Number(giveaway.silver_amount ?? 0) > 0) {
      parts.push(this.t('giveaways.silverPrize', { amount: String(giveaway.silver_amount) }));
    }
    if ((giveaway.regear_request_bonus ?? 0) > 0) {
      parts.push(this.t('giveaways.regearPrize', { count: giveaway.regear_request_bonus ?? 0 }));
    }
    return parts.join(' · ');
  }

  protected prizeIcon(giveaway: GiveawayView): string | null {
    const icon = (giveaway.prizes ?? []).find((prize) => prize.openalbion_item_icon)?.openalbion_item_icon;
    return icon && !this.failedIcons().has(icon) ? icon : null;
  }

  protected markIconFailed(icon: string): void {
    this.failedIcons.update((set) => new Set(set).add(icon));
  }

  protected channelName(channelId: string | null | undefined): string | null {
    if (!channelId) {
      return null;
    }
    return this.channels().find((channel) => channel.id === channelId)?.name ?? null;
  }

  protected onItemQuery(event: Event): void {
    const query = this.inputValue(event);
    this.itemQuery.set(query);
    if (this.itemTimer) clearTimeout(this.itemTimer);
    this.itemTimer = setTimeout(() => this.filterItems(query), SEARCH_DEBOUNCE_MS);
  }

  protected addPrize(item: OpenAlbionItem): void {
    this.prizes.update((prizes) => [
      ...prizes,
      {
        key: `${item.id}-${this.itemQuality()}-${Date.now()}`,
        openalbion_item_id: item.id,
        openalbion_item_name: item.name,
        openalbion_item_icon: item.icon,
        openalbion_item_identifier: item.identifier,
        openalbion_item_tier: item.tier,
        openalbion_item_quality: this.itemQuality(),
        quantity: this.itemQty(),
      },
    ]);
    this.itemQuery.set('');
    this.itemResults.set([]);
  }

  protected removePrize(key: string): void {
    this.prizes.update((prizes) => prizes.filter((prize) => prize.key !== key));
  }

  protected async saveSettings(event: Event): Promise<void> {
    event.preventDefault();
    this.savingSettings.set(true);
    try {
      const body: UpdateGuildSettingsRequest = {
        discord_giveaways_channel_id: this.channelId(),
        discord_giveaways_role_id: this.roleId(),
      };
      await firstValueFrom(this.api.put<GuildSettingsView>('api/admin/settings', body));
      this.toasts.success(this.t('giveaways.settingsSaved'));
      this.settingsOpen.set(false);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.savingSettings.set(false);
    }
  }

  protected async createGiveaway(event: Event): Promise<void> {
    event.preventDefault();
    const prizes = this.prizes().map(({ key: _key, ...prize }) => prize);
    const silver = this.silver().trim();
    const regearBonus = Number(this.regearRequestBonus().trim() || 0);
    if (prizes.length === 0 && !silver && regearBonus <= 0) {
      this.toasts.error(this.t('giveaways.needPrize'));
      return;
    }
    this.creating.set(true);
    try {
      await firstValueFrom(
        this.api.post('api/giveaways', {
          title: this.title().trim(),
          description: this.description().trim() || null,
          ends_at: new Date(this.endsAt()).toISOString(),
          silver_amount: silver || null,
          regear_request_bonus: regearBonus > 0 ? regearBonus : null,
          prizes,
        }),
      );
      this.title.set('');
      this.description.set('');
      this.silver.set('');
      this.regearRequestBonus.set('');
      this.prizes.set([]);
      this.endsAt.set(defaultEndsAtLocal());
      this.createOpen.set(false);
      this.toasts.success(this.t('giveaways.created'));
      await Promise.all([this.loadLive(), this.loadLogs()]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.creating.set(false);
    }
  }

  /** Every giveaway matching the current search and sort, for the CSV export. */
  protected readonly exportAll = (): Promise<readonly GiveawayView[]> => {
    const query = this.tableQuery();
    return fetchAllPages((page, limit) =>
      firstValueFrom(
        this.api.get<PaginatedData<GiveawayView>>(
          'api/giveaways',
          this.listParams(query, page, limit),
        ),
      ),
    );
  };

  private listParams(query: DataTablePageChange, page: number, limit: number) {
    return {
      page,
      limit,
      search: query.search.trim() || undefined,
      sort: query.sort?.columnKey ?? 'created_at',
      order: query.sort?.direction ?? 'desc',
    };
  }

  /** Open giveaways for the live cards, soonest end first. */
  protected async loadLive(): Promise<void> {
    this.liveLoading.set(true);
    this.liveFailed.set(false);
    try {
      const page = await firstValueFrom(
        this.api.get<PaginatedData<GiveawayView>>('api/giveaways', {
          page: 1,
          limit: LIVE_LIMIT,
          status: 'open',
          sort: 'ends_at',
          order: 'asc',
        }),
      );
      this.live.set(Array.isArray(page?.items) ? page.items.filter((row) => row.status === 'open') : []);
    } catch {
      this.liveFailed.set(true);
    } finally {
      this.liveLoading.set(false);
    }
  }

  protected async loadLogs(): Promise<void> {
    this.logsLoading.set(true);
    this.logsFailed.set(false);
    try {
      const query = this.tableQuery();
      const page = await firstValueFrom(
        this.api.get<PaginatedData<GiveawayView>>(
          'api/giveaways',
          this.listParams(query, query.page, query.pageSize),
        ),
      );
      this.rows.set(page.items);
      this.totalItems.set(page.total_items);
    } catch {
      this.logsFailed.set(true);
    } finally {
      this.logsLoading.set(false);
    }
  }

  private relativeEnd(iso: string): string {
    const diff = new Date(iso).getTime() - Date.now();
    if (Number.isNaN(diff)) {
      return iso;
    }
    const format = new Intl.RelativeTimeFormat(this.i18n.locale(), { numeric: 'auto' });
    const minutes = Math.round(diff / 60_000);
    if (Math.abs(minutes) < 60) {
      return format.format(minutes, 'minute');
    }
    const hours = Math.round(minutes / 60);
    if (Math.abs(hours) < 48) {
      return format.format(hours, 'hour');
    }
    return format.format(Math.round(hours / 24), 'day');
  }

  /** Channel names for the live cards' channel tag; without them the tag is simply hidden. */
  private async loadChannelNames(): Promise<void> {
    try {
      const channels = await firstValueFrom(
        this.api.get<DiscordChannelView[]>('api/admin/discord/channels'),
      );
      if (Array.isArray(channels) && this.channels().length === 0) {
        this.channels.set(channels);
      }
    } catch {
      // The channel tag is optional.
    }
  }

  private async loadSettings(): Promise<void> {
    this.catalogLoading.set(true);
    try {
      const [settings, channels, roles] = await Promise.all([
        firstValueFrom(this.api.get<GuildSettingsView>('api/admin/settings')),
        firstValueFrom(this.api.get<DiscordChannelView[]>('api/admin/discord/channels')),
        firstValueFrom(this.api.get<DiscordRoleView[]>('api/admin/discord/roles')),
      ]);
      this.channelId.set(settings.discord_giveaways_channel_id ?? '');
      this.roleId.set(settings.discord_giveaways_role_id ?? '');
      this.channels.set(channels);
      this.roles.set(roles);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.catalogLoading.set(false);
    }
  }

  private async loadCatalog(): Promise<void> {
    try {
      this.catalogItems = await this.catalog.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  private filterItems(query: string): void {
    const needle = query.trim().toLowerCase();
    if (needle.length < 2) {
      this.itemResults.set([]);
      return;
    }
    this.itemResults.set(
      this.catalogItems
        .filter((item) => item.name.toLowerCase().includes(needle) || (item.identifier ?? '').toLowerCase().includes(needle))
        .slice(0, 12),
    );
  }
}

function defaultEndsAtLocal(): string {
  const date = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
