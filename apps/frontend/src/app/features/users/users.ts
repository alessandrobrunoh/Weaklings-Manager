import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AlbionGuildMember,
  DiscordMemberView,
  MemberActivity,
  PaginatedData,
  PermissionMatrix,
  Role,
  UserProfile,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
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
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { searchAlbionPlayers } from '../../shared/albion/albion-player-search';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import { IntelPeriod, IntelPeriodState } from '../intel/intel-period';

import { BlockUserDialog } from './block-user-dialog';

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 300;

/** Roles every guild has; the role managers' list adds the custom ones. */
const BASE_ROLES: readonly Role[] = ['SuperAdmin', 'Admin', 'Officer', 'Member'];

/** Membership filter values the API takes as `status`; absent lists everyone. */
type MembershipFilter = '' | 'in_guild' | 'left';

/** Sort keys `GET /api/users` accepts only together with `stats=true`. */
const STAT_SORTS: ReadonlySet<string> = new Set([
  'fights',
  'fight_attendance',
  'event_attendance',
  'kills',
  'deaths',
  'kd',
  'kill_fame',
  'avg_ip',
  'last_fight',
]);

function splitList(value: string | null | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * Which design the directory renders.
 *
 * - `officer`: the Guild menu's "Members" page: avatar, name and rank in plain rows.
 * - `admin`: the Admin area's "Members & users" page: the same rows inside a table card with
 *   tinted role chips, for the people who manage roles and access.
 */
export type UsersVariant = 'officer' | 'admin';

/**
 * Guild member directory, in two designs from one component.
 *
 * Server-paged against `GET /api/users`. The table owns page, page size and sort, mirrored to the
 * URL. The filter bar owns the search (`search`), membership (`status=in_guild|left`), roles
 * (`roles`, comma-separated), trial (`trial=true`) and blocked (`blocked=true`) filters, also in
 * the URL, so a shared link restores the same list. Holders of `intel.report.view` also get each
 * member's attendance and fight stats over the shared Intel period (`period` or `from`/`to`),
 * sortable on the server. Row click and the name link open the view-first member page at
 * `/users/:userId`; blocking is in the row's "more actions" menu.
 *
 * The `variant` input (bindable from route data) picks the design. Without it, holders of the
 * admin gate for this page (`roles.manage` or `admin.settings.manage`) get the admin design and
 * everyone else the officer one. Data and actions are the same in both; they stay gated by
 * permission, not by variant.
 */
@Component({
  selector: 'app-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [IntelPeriodState],
  imports: [
    Avatar,
    BlockUserDialog,
    Checkbox,
    Dialog,
    FilterBar,
    Icon,
    IntelPeriod,
    Menu,
    PageHeader,
    PageStack,
    DataTable,
    DataTableCell,
    RouterLink,
    SearchableSelect,
    StatusChip,
    Tabs,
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

    .members-roles {
      min-width: 12rem;
    }
    .members-stats {
      display: grid;
      gap: 0.375rem;
    }
    .members-stats__label {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
      font-weight: 600;
    }
    .member-status {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 0.375rem;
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
      border-radius: var(--radius-badges);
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
      --chip-tone: var(--color-special);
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
      <app-filter-bar
        [searchLabel]="t('users.searchLabel')"
        [searchPlaceholder]="t('users.searchPlaceholder')"
        [query]="searchText()"
        [activeCount]="activeFilterCount()"
        (queryChange)="onSearchText($event)"
        (clear)="clearFilters()"
      >
        <app-tabs
          filterPrimary
          variant="segmented"
          [ariaLabel]="t('users.filter.membership')"
          [options]="membershipTabs()"
          [active]="membershipFilter() || 'all'"
          (activeChange)="onMembership($event)"
        />
        <div class="filter-field members-roles">
          <span class="filter-field__label" id="users-roles-label">{{ t('users.filter.roles') }}</span>
          <app-searchable-select
            [multiple]="true"
            [options]="roleOptions()"
            [values]="roleFilter()"
            [emptyLabel]="t('users.filter.anyRole')"
            [searchPlaceholder]="t('common.search')"
            [noMatchesLabel]="t('picker.noMatches')"
            [emptyOptionsLabel]="t('picker.empty')"
            [clearLabel]="t('picker.clear')"
            [ariaLabel]="t('users.filter.roles')"
            (valuesChange)="onRoles($event)"
          />
        </div>
        @if (canSeeTrials()) {
          <app-checkbox
            inputId="users-filter-trial"
            [label]="t('users.filter.trial')"
            [checked]="trialFilter()"
            (checkedChange)="onTrial($event)"
          />
        }
        @if (canBlock()) {
          <app-checkbox
            inputId="users-filter-blocked"
            [label]="t('users.filter.blocked')"
            [checked]="blockedFilter()"
            (checkedChange)="onBlocked($event)"
          />
        }
      </app-filter-bar>

      @if (canSeeStats()) {
        <div class="members-stats">
          <span class="members-stats__label">{{ t('users.stats.period') }}</span>
          <app-intel-period />
        </div>
      }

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
          <span class="member-status">
            @if (row.active === false) {
              <span [attr.title]="row.left_at ? t('users.status.leftOn', { date: formatDate(row.left_at) }) : null">
                <app-status-chip value="left" toneOverride="neutral" [label]="t('users.status.left')" />
              </span>
            } @else if (!row.blocked) {
              <app-status-chip value="active" toneOverride="success" [label]="t('users.status.active')" />
            }
            @if (row.blocked) {
              <app-status-chip value="blocked" toneOverride="error" icon="user-x" [label]="t('users.status.blocked')" />
            }
            @if (row.trial_ends_at) {
              <app-status-chip
                value="trial"
                toneOverride="info"
                [label]="t('users.status.trial', { date: formatDate(row.trial_ends_at) })"
              />
            }
          </span>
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
  /** The API reports trials to the people who run applications or manage roles. */
  protected readonly canSeeTrials = computed(
    () => this.auth.hasPermission('applications.manage') || this.auth.hasPermission('roles.manage'),
  );
  /** Attendance and fight stats ride on the Intel report permission, like the Intel roster. */
  protected readonly canSeeStats = computed(() => this.auth.hasPermission('intel.report.view'));
  private readonly period = inject(IntelPeriodState);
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
  /** Everyone in the directory, for the officer subtitle; `null` until it arrives. */
  private readonly memberTotal = signal<number | null>(null);
  /** Role names from the role managers' matrix, added to the base roles. */
  private readonly extraRoles = signal<readonly string[]>([]);

  protected readonly trackById = (user: UserProfile): unknown => user.id;

  private readonly initialParams = this.route.snapshot.queryParamMap;
  private readonly initialQuery = parseDataTableQuery(this.initialParams, {
    defaultPageSize: PAGE_SIZE,
  });
  private readonly tablePage = signal(this.initialQuery.page);
  private readonly tablePageSize = signal(this.initialQuery.pageSize);
  private readonly tableSearch = signal(this.initialQuery.search);
  private readonly tableSort = signal<DataTablePageChange['sort']>(this.initialQuery.sort);
  private loadRequest = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Search and facet state the filters show; mirrored to the URL. Older links used `role` for one
   * role and `status=blocked` for the blocked list; both still open the same list.
   */
  protected readonly searchText = signal(this.initialQuery.search);
  protected readonly membershipFilter = signal<MembershipFilter>(
    ((): MembershipFilter => {
      const status = this.initialParams.get('status');
      return status === 'in_guild' || status === 'left' ? status : '';
    })(),
  );
  protected readonly roleFilter = signal<string[]>([
    ...new Set([
      ...splitList(this.initialParams.get('roles')),
      ...splitList(this.initialParams.get('role')),
    ]),
  ]);
  protected readonly trialFilter = signal(this.initialParams.get('trial') === 'true');
  protected readonly blockedFilter = signal(
    this.initialParams.get('blocked') === 'true' || this.initialParams.get('status') === 'blocked',
  );

  protected readonly membershipTabs = computed<TabOption[]>(() => [
    { id: 'all', label: this.t('users.filter.all') },
    { id: 'in_guild', label: this.t('users.filter.inGuild') },
    { id: 'left', label: this.t('users.filter.left') },
  ]);

  /** Base roles, the custom ones role managers can read, and any role a shared link asked for. */
  protected readonly roleOptions = computed<SearchableSelectOption[]>(() =>
    [...new Set([...BASE_ROLES, ...this.extraRoles(), ...this.roleFilter()])].map((role) => ({
      id: role,
      label: role,
    })),
  );

  /** Facets in force inside the panel (the membership switch is always visible). */
  protected readonly activeFilterCount = computed(
    () =>
      (this.roleFilter().length > 0 ? 1 : 0) +
      (this.canSeeTrials() && this.trialFilter() ? 1 : 0) +
      (this.canBlock() && this.blockedFilter() ? 1 : 0),
  );

  protected readonly subtitle = computed(() => {
    if (this.isAdmin()) {
      return this.t('users.admin.subtitle');
    }
    const total = this.memberTotal();
    return total === null ? this.t('users.subtitle') : this.t('users.officer.subtitle', { count: total });
  });

  private readonly memberColumn: DataTableColumn<UserProfile> = {
    key: 'username',
    label: 'users.col.member',
    sortable: true,
    searchable: true,
    accessor: (user) => user.username,
  };

  /**
   * Membership for everyone; blocks only reach `roles.manage` holders and trials only reach
   * `applications.manage`/`roles.manage` holders, so those chips appear only for them.
   */
  private readonly statusColumn: DataTableColumn<UserProfile> = {
    key: 'status',
    label: 'users.status',
    accessor: (user) =>
      [
        user.active === false ? 'left' : 'in_guild',
        user.blocked ? 'blocked' : null,
        user.trial_ends_at ? 'trial' : null,
      ]
        .filter(Boolean)
        .join(' '),
  };

  private readonly actionsColumn: DataTableColumn<UserProfile> = {
    key: 'actions',
    label: 'common.actions',
  };

  /** One stats column: server-sorted on `key`, shown as text, exported as the raw figure. */
  private statColumn(
    key: string,
    label: TranslationKey,
    display: (activity: MemberActivity) => string,
    raw: (activity: MemberActivity) => string | number | null | undefined,
  ): DataTableColumn<UserProfile> {
    return {
      key,
      label,
      sortable: true,
      align: 'right',
      accessor: (user) => (user.activity ? display(user.activity) : ''),
      exportValue: (user) => (user.activity ? (raw(user.activity) ?? null) : null),
    };
  }

  /** Attendance and fight columns over the chosen period, for `intel.report.view` holders. */
  private readonly statColumns = computed<readonly DataTableColumn<UserProfile>[]>(() => [
    this.statColumn(
      'fights',
      'users.col.fights',
      (a) => `${this.formatNumber(a.fights)} / ${this.formatNumber(a.fights_total)}`,
      (a) => a.fights,
    ),
    this.statColumn(
      'fight_attendance',
      'users.col.fightAttendance',
      (a) => this.formatPercent(a.fight_attendance_rate),
      (a) => a.fight_attendance_rate,
    ),
    this.statColumn(
      'event_attendance',
      'users.col.eventAttendance',
      (a) =>
        a.events_total > 0
          ? `${this.formatPercent(a.event_attendance_rate)} (${a.events_attended}/${a.events_total})`
          : '—',
      (a) => a.event_attendance_rate,
    ),
    this.statColumn('kills', 'users.col.kills', (a) => this.formatNumber(a.kills), (a) => a.kills),
    this.statColumn('deaths', 'users.col.deaths', (a) => this.formatNumber(a.deaths), (a) => a.deaths),
    this.statColumn(
      'kd',
      'users.col.kd',
      (a) => (a.kd_ratio === null || a.kd_ratio === undefined ? '—' : a.kd_ratio.toFixed(2)),
      (a) => a.kd_ratio,
    ),
    this.statColumn(
      'kill_fame',
      'users.col.killFame',
      (a) => this.formatCompact(a.kill_fame),
      (a) => a.kill_fame,
    ),
    this.statColumn(
      'avg_ip',
      'users.col.avgIp',
      (a) => (a.avg_item_power === null || a.avg_item_power === undefined ? '—' : this.formatNumber(Math.round(a.avg_item_power))),
      (a) => (a.avg_item_power === null || a.avg_item_power === undefined ? null : Math.round(a.avg_item_power)),
    ),
    this.statColumn(
      'last_fight',
      'users.col.lastFight',
      (a) => (a.last_fight_at ? this.formatDate(a.last_fight_at) : '—'),
      (a) => a.last_fight_at,
    ),
  ]);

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
    this.statusColumn,
    ...(this.canSeeStats() ? this.statColumns() : []),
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
    // The first run loads the list; later runs follow a change of the stats period.
    let lastPeriod: string | null = null;
    effect(() => {
      const period = this.canSeeStats() ? JSON.stringify(this.period.query()) : '';
      untracked(() => {
        if (lastPeriod === null || lastPeriod !== period) {
          void this.load();
        }
        lastPeriod = period;
      });
    });
    void this.loadTotal();
    void this.loadRoleNames();
  }

  protected formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(this.translate.locale());
  }

  private formatNumber(value: number): string {
    return value.toLocaleString(this.translate.locale());
  }

  private formatCompact(value: number): string {
    return Intl.NumberFormat(this.translate.locale(), {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value);
  }

  private formatPercent(value: number | null | undefined): string {
    return value === null || value === undefined ? '—' : `${Math.round(value)}%`;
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
      void this.loadTotal();
    }
  }

  protected onBlockUpdated(): void {
    void this.load();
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

  protected onMembership(id: string): void {
    this.membershipFilter.set(id === 'in_guild' || id === 'left' ? id : '');
    this.applyFacets();
  }

  protected onRoles(roles: string[]): void {
    this.roleFilter.set(roles);
    this.applyFacets();
  }

  protected onTrial(checked: boolean): void {
    this.trialFilter.set(checked);
    this.applyFacets();
  }

  protected onBlocked(checked: boolean): void {
    this.blockedFilter.set(checked);
    this.applyFacets();
  }

  /** Drops the facets and the search; the membership switch goes back to everyone. */
  protected clearFilters(): void {
    clearTimeout(this.searchTimer);
    this.searchText.set('');
    this.membershipFilter.set('');
    this.roleFilter.set([]);
    this.trialFilter.set(false);
    this.blockedFilter.set(false);
    this.tablePage.set(1);
    this.writeFilterQuery({ ...this.facetQuery(), search: null });
    void this.load();
  }

  private applyFacets(): void {
    this.tablePage.set(1);
    this.writeFilterQuery(this.facetQuery());
    void this.load();
  }

  /** The facet params for the URL; the legacy `role` key is always dropped. */
  private facetQuery(): Record<string, string | null> {
    return {
      status: this.membershipFilter() || null,
      roles: this.roleFilter().join(',') || null,
      role: null,
      trial: this.canSeeTrials() && this.trialFilter() ? 'true' : null,
      blocked: this.canBlock() && this.blockedFilter() ? 'true' : null,
    };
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
      await Promise.all([this.load(), this.loadTotal()]);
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

  /** Every user matching the current filters and sort, with their stats, for the CSV export. */
  protected readonly exportAll = (): Promise<readonly UserProfile[]> =>
    fetchAllPages((page, limit) =>
      firstValueFrom(this.api.get<PaginatedData<UserProfile>>('api/users', this.userParams(page, limit))),
    );

  private userParams(page: number, limit: number): Record<string, string | number | boolean | undefined> {
    const stats = this.canSeeStats();
    const sort = this.tableSort();
    // A stats sort from a shared link would be refused without the permission: drop it.
    const usableSort = sort && (stats || !STAT_SORTS.has(sort.columnKey)) ? sort : null;
    const params: Record<string, string | number | boolean | undefined> = {
      page,
      limit,
      username: this.tableSearch().trim() || undefined,
      roles: this.roleFilter().join(',') || undefined,
      status: this.membershipFilter() || undefined,
      blocked: this.canBlock() && this.blockedFilter() ? true : undefined,
      trial: this.canSeeTrials() && this.trialFilter() ? true : undefined,
      sort: usableSort?.columnKey,
      order: usableSort?.direction,
    };
    if (stats) {
      params['stats'] = true;
      Object.assign(params, this.period.query());
    }
    return params;
  }

  /** Everyone in the directory, read as a `limit=1` page, for the officer subtitle. */
  private async loadTotal(): Promise<void> {
    try {
      const data = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', { page: 1, limit: 1 }),
      );
      this.memberTotal.set(data?.total_items ?? null);
    } catch {
      this.memberTotal.set(null);
    }
  }

  /**
   * Custom role names for the role filter. Only role managers can read the matrix; everyone else
   * filters on the base roles, which a failed read also falls back to.
   */
  private async loadRoleNames(): Promise<void> {
    if (!this.auth.hasPermission('permissions.reload')) {
      return;
    }
    try {
      const matrix = await firstValueFrom(this.api.get<PermissionMatrix>('api/admin/permissions'));
      this.extraRoles.set((matrix?.roles ?? []).map((role) => role.role_name).filter(Boolean));
    } catch {
      this.extraRoles.set([]);
    }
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
