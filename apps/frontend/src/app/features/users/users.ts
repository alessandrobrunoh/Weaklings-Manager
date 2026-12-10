import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AlbionGuildMember,
  DiscordMemberView,
  PaginatedData,
  Role,
  UserProfile,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import {
  DataTable,
  type DataTableColumn,
  type DataTablePageChange,
  parseDataTableQuery,
} from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { Dialog } from '../../shared/components/dialog/dialog';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { SearchableSelect } from '../../shared/components/searchable-select/searchable-select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { searchAlbionPlayers } from '../../shared/albion/albion-player-search';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';

import { BlockUserDialog } from './block-user-dialog';

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 300;

const ROLE_FILTERS: readonly Role[] = ['SuperAdmin', 'Admin', 'Officer', 'Member'];

/**
 * Which design the directory renders.
 *
 * - `officer`: the Guild menu's "Members" page: avatar, name and rank in plain rows.
 * - `admin`: the Admin area's "Members & users" page: the same rows inside a table card with
 *   tinted role chips, for the people who manage roles and access.
 */
export type UsersVariant = 'officer' | 'admin';

/** One filter pill above the table. `count` is `null` until its total arrives. */
interface FilterPill {
  readonly id: string;
  readonly label: string;
  readonly count: number | null;
}

/** Totals behind the pills, one cheap `limit=1` request each. */
interface PillCounts {
  readonly all: number | null;
  readonly roles: Readonly<Record<string, number>>;
  readonly blocked: number | null;
}

const EMPTY_COUNTS: PillCounts = { all: null, roles: {}, blocked: null };

/**
 * Guild member directory, in two designs from one component.
 *
 * Server-paged against `GET /api/users`. The table owns page, page size and sort, mirrored to the
 * URL. Search (`search`), the role pill (`role`) and the blocked pill (`status`) are also URL
 * params, so a shared link restores the same list. Row click and the name link open the
 * view-first member page at `/users/:userId`; blocking is in the row's "more actions" menu.
 *
 * The `variant` input (bindable from route data) picks the design. Without it, holders of the
 * admin gate for this page (`roles.manage` or `admin.settings.manage`) get the admin design and
 * everyone else the officer one. Data and actions are the same in both; they stay gated by
 * permission, not by variant.
 */
@Component({
  selector: 'app-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Avatar,
    BlockUserDialog,
    Dialog,
    Icon,
    Menu,
    PageHeader,
    PageStack,
    DataTable,
    DataTableCell,
    RouterLink,
    SearchableSelect,
    StatusChip,
  ],
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .members-page,
    .members-page > * {
      min-width: 0;
    }

    .members-filters {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.625rem;
    }
    .members-search {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      flex: 1 1 16rem;
      max-width: 20rem;
      min-height: 2.75rem;
      padding: 0 1rem;
      border-radius: var(--radius-inputs, 12px);
      background: var(--color-surface);
      color: var(--color-text-tertiary, var(--color-text-secondary));
    }
    .members-search:focus-within {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .members-search__input {
      flex: 1;
      min-width: 0;
      border: 0;
      background: transparent;
      color: var(--color-text);
      font: inherit;
      font-size: var(--ui-text-md, 15px);
      font-weight: 500;
    }
    .members-search__input:focus {
      outline: none;
    }
    .members-search__input::placeholder {
      color: var(--color-text-tertiary, var(--color-text-secondary));
    }

    .members-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 0.625rem;
    }
    .members-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      min-height: 2.25rem;
      padding: 0 1rem;
      border: 0;
      border-radius: var(--radius-pills, 999px);
      background: var(--color-surface);
      color: var(--color-text-secondary);
      font: inherit;
      font-size: var(--ui-text-sm, 14px);
      font-weight: 600;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }
    .members-pill:hover {
      color: var(--color-text);
    }
    .members-pill:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .members-pill--active,
    .members-pill--active:hover {
      background: var(--color-text);
      color: var(--color-bg);
    }

    .member-cell {
      display: flex;
      min-width: 0;
      align-items: center;
      gap: 0.75rem;
    }
    .member-cell__text {
      display: grid;
      min-width: 0;
    }
    .member-cell__name {
      overflow: hidden;
      color: var(--color-text);
      font-weight: 700;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-decoration: none;
      text-underline-offset: 2px;
    }
    .member-cell__name:hover {
      text-decoration: underline;
    }
    .member-cell--officer .member-cell__name {
      font-size: var(--ui-text-md, 16px);
    }
    .member-cell--admin .member-cell__name {
      font-size: var(--ui-text-sm, 14px);
      font-weight: 600;
    }
    .member-cell__email {
      overflow: hidden;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs, 12px);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .member-rank {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
      font-weight: 500;
    }

    .role-chip {
      display: inline-flex;
      align-items: center;
      padding: 0.3125rem 0.625rem;
      border-radius: var(--radius-badges, 8px);
      font-size: var(--ui-text-xs, 12px);
      font-weight: 700;
      line-height: 1.2;
      white-space: nowrap;
      --chip-tone: var(--color-text-secondary);
      background: color-mix(in srgb, var(--chip-tone) 14%, transparent);
      color: var(--chip-tone);
    }
    .role-chip--primary {
      --chip-tone: var(--color-primary);
    }
    .role-chip--special {
      --chip-tone: var(--color-special, var(--color-iris-violet, var(--color-info)));
    }
    .role-chip--info {
      --chip-tone: var(--color-info);
    }
  `,
  template: `
    <app-page-header
      [title]="isAdmin() ? t('users.admin.title') : t('users.title')"
      [subtitle]="subtitle()"
      [menuItems]="headerMenuItems()"
      (menuSelect)="onHeaderAction($event)"
    >
      @if (canCreate()) {
        <button type="button" class="btn btn--soft" (click)="openCreate()">
          <app-icon name="plus" size="1rem" />
          {{ t('users.create') }}
        </button>
      }
    </app-page-header>

    <app-page-stack class="members-page">
      <div class="members-filters">
        <label class="members-search">
          <app-icon name="search" size="1rem" />
          <span class="sr-only">{{ t('users.searchLabel') }}</span>
          <input
            type="search"
            class="members-search__input"
            inputmode="search"
            autocomplete="off"
            [placeholder]="t('users.searchPlaceholder')"
            [value]="searchText()"
            (input)="onSearchText($any($event.target).value)"
          />
        </label>

        <div class="members-pills" role="group" [attr.aria-label]="t('users.filter.label')">
          @for (pill of pills(); track pill.id) {
            <button
              type="button"
              class="members-pill"
              [class.members-pill--active]="pill.id === activePill()"
              [attr.aria-pressed]="pill.id === activePill()"
              (click)="selectPill(pill.id)"
            >
              {{ pill.label }}
              @if (pill.count !== null) {
                <span class="num">{{ pill.count }}</span>
              }
            </button>
          }
        </div>
      </div>

      <app-data-table
        [columns]="columns()"
        [rows]="users()"
        [loading]="loading()"
        [error]="loadFailed()"
        (retry)="load()"
        [trackBy]="trackById"
        [pageSize]="pageSize"
        [serverMode]="true"
        [totalItems]="totalItems()"
        [hideSearch]="true"
        mobileLayout="stack"
        [ariaLabel]="isAdmin() ? t('users.admin.title') : t('users.title')"
        emptyIcon="users"
        [rowClickable]="true"
        (rowClick)="openMember($event)"
        exportFileName="users"
        [exportRows]="exportAll"
        (pageChange)="onTableChange($event)"
      >
        <ng-template dataTableCell="username" let-row>
          <div class="member-cell" [class.member-cell--officer]="!isAdmin()" [class.member-cell--admin]="isAdmin()">
            @if (!isAdmin()) {
              <app-avatar [userId]="row.id" [username]="row.username" size="sm" />
            }
            <span class="member-cell__text">
              <a class="member-cell__name" [routerLink]="['/users', row.id]">{{ row.username }}</a>
              @if (row.email) {
                <span class="member-cell__email mono">{{ row.email }}</span>
              }
            </span>
          </div>
        </ng-template>

        <ng-template dataTableCell="role" let-row>
          @if (isAdmin()) {
            <span [class]="'role-chip ' + roleTone(row.role)">{{ row.role }}</span>
          } @else {
            <span class="member-rank">{{ row.role }}</span>
          }
        </ng-template>

        <ng-template dataTableCell="status" let-row>
          @if (row.blocked) {
            <app-status-chip value="blocked" toneOverride="error" icon="user-x" [label]="t('users.status.blocked')" />
          } @else {
            <app-status-chip value="active" toneOverride="success" [label]="t('users.status.active')" />
          }
        </ng-template>

        <ng-template dataTableCell="actions" let-row>
          <app-menu
            [items]="rowMenuItems(row)"
            [label]="t('users.rowActions', { name: row.username })"
            (itemSelect)="onRowAction(row, $event)"
          />
        </ng-template>
      </app-data-table>
    </app-page-stack>

    @if (blockTarget(); as target) {
      <app-block-user-dialog
        [member]="target.member"
        [mode]="target.mode"
        (updated)="onBlockUpdated()"
        (closed)="blockTarget.set(null)"
      />
    }

    @if (createOpen()) {
      <app-dialog
        [title]="t('users.create')"
        [subtitle]="t('users.create.hint')"
        icon="users"
        (closed)="closeCreate()"
      >
        <form id="create-member-form" class="grid gap-4" (submit)="createMember($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <label class="grid gap-1.5">
            <span class="label">{{ t('users.create.discord') }} <span class="text-[var(--color-error)]" aria-hidden="true">*</span></span>
            <app-searchable-select
              [options]="discordOptions()"
              [value]="selectedDiscordId()"
              [allowEmpty]="false"
              [loading]="discordLoading()"
              [searchPlaceholder]="t('users.create.discordPlaceholder')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('users.create.discordEmpty')"
              [ariaLabel]="t('users.create.discord')"
              [required]="true"
              (valueChange)="selectedDiscordId.set($event)"
            />
          </label>
          <label class="grid gap-1.5">
            <span class="label">{{ t('users.create.albion') }} <span class="text-[var(--color-error)]" aria-hidden="true">*</span></span>
            <app-searchable-select
              [options]="albionOptions()"
              [value]="selectedAlbionId()"
              [allowEmpty]="false"
              [loading]="albionLoading()"
              [searchPlaceholder]="t('users.create.albionPlaceholder')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('users.create.albionEmpty')"
              [ariaLabel]="t('users.create.albion')"
              [required]="true"
              [remote]="true"
              (searchChange)="onAlbionSearch($event)"
              (valueChange)="selectedAlbionId.set($event)"
            />
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeCreate()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="create-member-form"
            [disabled]="creating()"
          >
            {{ t('users.create.submit') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Users {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  /** Design to render; bound from route data. Empty picks by permission (see the class doc). */
  readonly variant = input<UsersVariant | ''>('');

  protected readonly isAdmin = computed(() => {
    const variant = this.variant();
    if (variant) {
      return variant === 'admin';
    }
    return this.auth.hasPermission('roles.manage') || this.auth.hasPermission('admin.settings.manage');
  });

  protected readonly canCreate = computed(() => this.auth.hasPermission('users.create'));
  /** Blocking is gated by `roles.manage`, the same permission as role assignment. */
  protected readonly canBlock = computed(() => this.auth.hasPermission('roles.manage'));
  protected readonly ownUserId = computed(() => this.auth.profile()?.user_id ?? null);
  /** The member the block/unblock dialog is open for. */
  protected readonly blockTarget = signal<{
    member: UserProfile;
    mode: 'block' | 'unblock';
  } | null>(null);

  protected readonly pageSize = PAGE_SIZE;
  protected readonly users = signal<UserProfile[]>([]);
  protected readonly totalItems = signal(0);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  private readonly counts = signal<PillCounts>(EMPTY_COUNTS);

  protected readonly trackById = (user: UserProfile): unknown => user.id;

  private readonly initialQuery = parseDataTableQuery(this.route.snapshot.queryParamMap, {
    defaultPageSize: PAGE_SIZE,
    filterKeys: ['role', 'status'],
  });
  private readonly tablePage = signal(this.initialQuery.page);
  private readonly tablePageSize = signal(this.initialQuery.pageSize);
  private readonly tableSearch = signal(this.initialQuery.search);
  private readonly tableSort = signal<DataTablePageChange['sort']>(this.initialQuery.sort);
  private loadRequest = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  /** Search and facet state the filters show; mirrored to the URL. */
  protected readonly searchText = signal(this.initialQuery.search);
  protected readonly roleFilter = signal(this.initialQuery.columnFilters['role'] ?? '');
  protected readonly statusFilter = signal(this.initialQuery.columnFilters['status'] ?? '');

  /** "All", one pill per role, and "Blocked" for `roles.manage` holders (who alone see blocks). */
  protected readonly pills = computed<readonly FilterPill[]>(() => {
    const counts = this.counts();
    const pills: FilterPill[] = [
      { id: 'all', label: this.t('users.filter.all'), count: counts.all },
      ...ROLE_FILTERS.map((role) => ({
        id: `role:${role}`,
        label: role,
        count: counts.roles[role] ?? null,
      })),
    ];
    if (this.canBlock()) {
      pills.push({ id: 'status:blocked', label: this.t('users.status.blocked'), count: counts.blocked });
    }
    return pills;
  });

  protected readonly activePill = computed(() => {
    if (this.canBlock() && this.statusFilter() === 'blocked') {
      return 'status:blocked';
    }
    return this.roleFilter() ? `role:${this.roleFilter()}` : 'all';
  });

  protected readonly subtitle = computed(() => {
    if (this.isAdmin()) {
      return this.t('users.admin.subtitle');
    }
    const total = this.counts().all;
    return total === null ? this.t('users.subtitle') : this.t('users.officer.subtitle', { count: total });
  });

  private readonly memberColumn: DataTableColumn<UserProfile> = {
    key: 'username',
    label: 'users.col.member',
    sortable: true,
    searchable: true,
    accessor: (user) => user.username,
  };

  /** Blocked state is only reported to `roles.manage` holders, so only they get the column. */
  private readonly statusColumn: DataTableColumn<UserProfile> = {
    key: 'status',
    label: 'users.status',
    accessor: (user) => (user.blocked ? 'blocked' : 'active'),
  };

  private readonly actionsColumn: DataTableColumn<UserProfile> = {
    key: 'actions',
    label: 'common.actions',
  };

  /**
   * Emails are only returned to `users.create`/`roles.manage` holders (plus a member's own row), so
   * they ride under the name when present instead of filling a column of blanks.
   */
  protected readonly columns = computed<readonly DataTableColumn<UserProfile>[]>(() => [
    this.isAdmin() ? { ...this.memberColumn, label: 'users.col.user' } : this.memberColumn,
    {
      key: 'role',
      label: this.isAdmin() ? 'common.role' : 'users.col.rank',
      sortable: true,
      accessor: (user) => user.role,
    },
    ...(this.canBlock() ? [this.statusColumn] : []),
    this.actionsColumn,
  ]);

  protected readonly headerMenuItems = computed<readonly MenuItem[]>(() => [
    { id: 'refresh', label: this.t('common.refreshNow'), icon: 'refresh', disabled: this.loading() },
  ]);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly createOpen = signal(false);
  protected readonly creating = signal(false);
  protected readonly discordLoading = signal(false);
  protected readonly albionLoading = signal(false);
  protected readonly discordMembers = signal<DiscordMemberView[]>([]);
  /** The guild roster, shown while the search box is empty. */
  protected readonly albionMembers = signal<AlbionGuildMember[]>([]);
  /** Matches from the all-players search; `null` while the box is empty. */
  private readonly albionMatches = signal<AlbionGuildMember[] | null>(null);
  /** Every character seen in this dialog, so the chosen one keeps its name when the list changes. */
  private readonly albionNames = new Map<string, string>();
  private albionSearchTimer: ReturnType<typeof setTimeout> | undefined;
  private albionSearchRequest = 0;
  protected readonly selectedDiscordId = signal('');
  protected readonly selectedAlbionId = signal('');

  protected readonly discordOptions = computed(() =>
    this.discordMembers().map((member) => ({
      id: member.id,
      label: member.display_name,
      hint: member.display_name === member.username ? undefined : member.username,
    })),
  );

  protected readonly albionOptions = computed(() => {
    const shown = this.albionMatches() ?? this.albionMembers();
    const selected = this.selectedAlbionId();
    const options = shown.map((member) => ({
      id: member.id,
      label: member.name,
      hint: member.guild_name ? member.guild_name : undefined,
    }));
    const name = selected ? this.albionNames.get(selected) : undefined;
    if (selected && name && !options.some((option) => option.id === selected)) {
      options.unshift({ id: selected, label: name, hint: undefined });
    }
    return options;
  });

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.searchTimer));
    void this.load();
    void this.loadCounts();
  }

  /** Tint class for a role chip in the admin design; unknown roles stay neutral. */
  protected roleTone(role: string): string {
    switch (role) {
      case 'SuperAdmin':
        return 'role-chip--primary';
      case 'Admin':
        return 'role-chip--special';
      case 'Officer':
        return 'role-chip--info';
      default:
        return '';
    }
  }

  protected openMember(row: UserProfile): void {
    void this.router.navigate(['/users', row.id]);
  }

  /** Row actions: block or unblock, never on the caller's own row. */
  protected rowMenuItems(row: UserProfile): readonly MenuItem[] {
    if (!this.canBlock() || row.id === this.ownUserId()) {
      return [];
    }
    return row.blocked
      ? [{ id: 'unblock', label: this.t('users.unblock.action'), icon: 'check' }]
      : [{ id: 'block', label: this.t('users.block.action'), icon: 'user-x', danger: true }];
  }

  protected onRowAction(row: UserProfile, id: string): void {
    if (id === 'block' || id === 'unblock') {
      this.blockTarget.set({ member: row, mode: id });
    }
  }

  protected onHeaderAction(id: string): void {
    if (id === 'refresh') {
      void this.load();
      void this.loadCounts();
    }
  }

  protected onBlockUpdated(): void {
    void this.load();
    void this.loadCounts();
  }

  protected onTableChange(event: DataTablePageChange): void {
    this.tablePage.set(event.page);
    this.tablePageSize.set(event.pageSize);
    this.tableSearch.set(event.search);
    this.tableSort.set(event.sort);
    void this.load();
  }

  /** Typing updates the box at once; the URL (and so the table) follows after a short pause. */
  protected onSearchText(text: string): void {
    this.searchText.set(text);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.writeFilterQuery({ search: text.trim() || null });
    }, SEARCH_DEBOUNCE_MS);
  }

  /** Pills are one exclusive choice: everyone, one role, or (for role managers) the blocked. */
  protected selectPill(id: string): void {
    if (id === 'status:blocked') {
      this.roleFilter.set('');
      this.statusFilter.set('blocked');
    } else if (id.startsWith('role:')) {
      this.roleFilter.set(id.slice('role:'.length));
      this.statusFilter.set('');
    } else {
      this.roleFilter.set('');
      this.statusFilter.set('');
    }
    this.applyFacets();
  }

  private applyFacets(): void {
    this.tablePage.set(1);
    this.writeFilterQuery({
      role: this.roleFilter() || null,
      status: this.canBlock() ? this.statusFilter() || null : null,
    });
    void this.load();
  }

  /** Writes the search and facet params and restarts paging, so a shared link restores the list. */
  private writeFilterQuery(params: Record<string, string | null>): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { ...params, page: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected openCreate(): void {
    this.createOpen.set(true);
    this.selectedDiscordId.set('');
    this.selectedAlbionId.set('');
    this.albionMatches.set(null);
    void this.loadCreateOptions();
  }

  protected closeCreate(): void {
    this.createOpen.set(false);
    this.creating.set(false);
    clearTimeout(this.albionSearchTimer);
  }

  /**
   * Searches every Albion player, not just the guild roster, so a recruit who has not joined the
   * guild yet can still be provisioned. The roster stays as the list for an empty box.
   */
  protected onAlbionSearch(text: string): void {
    clearTimeout(this.albionSearchTimer);
    const query = text.trim();
    const request = ++this.albionSearchRequest;
    if (!query) {
      this.albionMatches.set(null);
      this.albionLoading.set(false);
      return;
    }
    this.albionSearchTimer = setTimeout(() => {
      this.albionLoading.set(true);
      void searchAlbionPlayers(this.api, query)
        .then((players) => {
          if (request !== this.albionSearchRequest) {
            return;
          }
          for (const player of players) {
            this.albionNames.set(player.id, player.name);
          }
          this.albionMatches.set(
            players.map((player) => ({
              id: player.id,
              name: player.name,
              guild_name: player.guild_name,
            })),
          );
        })
        .catch((error: unknown) => {
          if (request === this.albionSearchRequest) {
            this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
          }
        })
        .finally(() => {
          if (request === this.albionSearchRequest) {
            this.albionLoading.set(false);
          }
        });
    }, 250);
  }

  protected async createMember(event: Event): Promise<void> {
    event.preventDefault();
    const discordId = this.selectedDiscordId();
    const albionId = this.selectedAlbionId();
    if (this.creating()) {
      return;
    }
    if (!discordId || !albionId) {
      this.toasts.error(this.t('validation.required'));
      return;
    }
    const albionName =
      this.albionNames.get(albionId) ??
      this.albionMembers().find((member) => member.id === albionId)?.name;
    this.creating.set(true);
    try {
      await firstValueFrom(
        this.api.post<UserProfile>('api/users', {
          discord_id: discordId,
          albion_player_id: albionId,
          albion_player_name: albionName,
        }),
      );
      this.toasts.success(this.t('users.create.success', { name: albionName ?? albionId }));
      this.closeCreate();
      await Promise.all([this.load(), this.loadCounts()]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.creating.set(false);
    }
  }

  private async loadCreateOptions(): Promise<void> {
    this.discordLoading.set(true);
    this.albionLoading.set(true);
    try {
      const [discord, roster] = await Promise.all([
        firstValueFrom(this.api.get<DiscordMemberView[]>('api/admin/discord/members')),
        firstValueFrom(
          this.api.get<PaginatedData<AlbionGuildMember> | AlbionGuildMember[]>('api/albion/guild/roster', {
            // The roster endpoint defaults to ten rows. Load the largest
            // supported page so this picker can search the complete tenant
            // roster locally.
            limit: 1000,
          }),
        ),
      ]);
      this.discordMembers.set(discord ?? []);
      const members = Array.isArray(roster) ? roster : (roster.items ?? []);
      for (const member of members) {
        this.albionNames.set(member.id, member.name);
      }
      this.albionMembers.set(members);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
      this.discordMembers.set([]);
      this.albionMembers.set([]);
    } finally {
      this.discordLoading.set(false);
      this.albionLoading.set(false);
    }
  }

  /** Every user matching the current search, role, status and sort, for the CSV export. */
  protected readonly exportAll = (): Promise<readonly UserProfile[]> =>
    fetchAllPages((page, limit) =>
      firstValueFrom(this.api.get<PaginatedData<UserProfile>>('api/users', this.userParams(page, limit))),
    );

  private userParams(page: number, limit: number) {
    const sort = this.tableSort();
    const role = this.roleFilter().trim();
    const status = this.canBlock() ? this.statusFilter().trim() : undefined;
    return {
      page,
      limit,
      username: this.tableSearch().trim() || undefined,
      role: role || undefined,
      blocked: status === 'blocked' ? true : status === 'active' ? false : undefined,
      sort: sort?.columnKey,
      order: sort?.direction,
    };
  }

  /**
   * Totals for the pills: everyone, each role and (for role managers) the blocked. Each is a
   * `limit=1` page read for its `total_items`; a failed count leaves that pill without a number.
   */
  private async loadCounts(): Promise<void> {
    const total = (params: Record<string, unknown>): Promise<number | null> =>
      firstValueFrom(this.api.get<PaginatedData<UserProfile>>('api/users', { page: 1, limit: 1, ...params }))
        .then((data) => data?.total_items ?? null)
        .catch(() => null);
    const [all, blocked, ...roleTotals] = await Promise.all([
      total({}),
      this.canBlock() ? total({ blocked: true }) : Promise.resolve(null),
      ...ROLE_FILTERS.map((role) => total({ role })),
    ]);
    const roles: Record<string, number> = {};
    ROLE_FILTERS.forEach((role, index) => {
      const value = roleTotals[index];
      if (value !== null) {
        roles[role] = value;
      }
    });
    this.counts.set({ all, roles, blocked });
  }

  protected async load(): Promise<void> {
    const request = ++this.loadRequest;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const data = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>(
          'api/users',
          this.userParams(this.tablePage(), this.tablePageSize()),
        ),
      );
      if (request !== this.loadRequest) {
        return;
      }
      this.users.set(data.items ?? []);
      this.totalItems.set(data.total_items ?? 0);
    } catch (error) {
      if (request !== this.loadRequest) {
        return;
      }
      this.loadFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
      this.users.set([]);
      this.totalItems.set(0);
    } finally {
      if (request === this.loadRequest) {
        this.loading.set(false);
      }
    }
  }
}
