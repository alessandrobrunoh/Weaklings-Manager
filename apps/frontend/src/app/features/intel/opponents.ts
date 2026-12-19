import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { EnemyGuildSummary, EnemyPlayerSummary } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { EnemiesService } from '../../core/services/enemies.service';
import type {
  ListEnemyGuildsParams,
  ListEnemyPlayersParams,
} from '../../core/services/enemies.service';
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
import { Icon } from '../../shared/components/icon/icon';
import { RoleTag, toObservedRole } from '../../shared/components/role-tag/role-tag';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import {
  Tabs,
  type TabOption,
} from '../../shared/components/tabs/tabs';
import { IntelRivalsPanel } from './intel-rivals';
import { MatchupMatrix } from './matchup-matrix';
import { ScoutLibrary } from './scout-library';

/** Default page size for both the enemy guild and enemy player tables. */
const PAGE_LIMIT = 25;
/** Typing pause before the guild filter searches the server. */
const GUILD_SEARCH_DEBOUNCE_MS = 250;

type OpponentsTab = 'rivals' | 'guilds' | 'players' | 'scouts' | 'matchups';

/**
 * Intel opponents: who we face and what they field.
 *
 * Five views. Rivals is our record against every enemy guild and alliance met over the period
 * (`intel.view`, the default). Guilds and Players are the enemy identities pulled from battle
 * evidence (`intel.opponents.view`, officers). Scouted comps and Matchups are the scout library
 * and our record against it (`intel.view`). Who kills us and whom we kill lives on the Kills &
 * deaths tab.
 *
 * Guild and player tables load lazily, the first time their view is opened.
 */
@Component({
  selector: 'app-opponents',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, DataTable, DataTableCell, Icon, IntelRivalsPanel, MatchupMatrix, RoleTag, RouterLink, ScoutLibrary, SearchableSelect, Tabs, WeaponIcon],
  styleUrls: ['./intel-ui.css'],
  styles: `
    .guild-filter {
      width: min(100%, 18rem);
    }
  `,
  template: `
    <div class="i-page">
      <app-tabs
        variant="segmented"
        [options]="tabs()"
        [active]="tab()"
        [ariaLabel]="t('intel.hub.tab.opponents')"
        (activeChange)="onTabChange($event)"
      />
      @switch (tab()) {
        @case ('scouts') {
          <app-scout-library />
        }
        @case ('matchups') {
          <app-matchup-matrix />
        }
        @case ('rivals') {
          <app-intel-rivals />
        }
        @case ('guilds') {
          <app-data-table
            [columns]="guildColumns()"
            [rows]="guilds()"
            [loading]="guildsLoading()"
            [error]="guildsFailed()"
            (retry)="reloadGuilds()"
            [trackBy]="trackGuild"
            [pageSize]="PAGE_LIMIT"
            [serverMode]="true"
            [totalItems]="guildsTotal()"
            urlKey="guilds"
            emptyIcon="shield"
            [emptyLabel]="'intel.opponents.empty.guilds'"
            [rowClickable]="true"
            (rowClick)="openGuild($event)"
            exportFileName="enemy-guilds"
            [exportRows]="exportGuilds"
            (pageChange)="onGuildsPageChange($event)"
          >
            <ng-template dataTableCell="name" let-row>
              <a class="i-link" [routerLink]="['/intel/opponents/guilds', row.id]" (click)="$event.stopPropagation()">
                {{ row.name }}
              </a>
            </ng-template>
            <ng-template dataTableCell="alliance" let-row>
              <span class="i-muted">{{ row.current_alliance_name ?? '—' }}</span>
            </ng-template>
            <ng-template dataTableCell="battles" let-row>
              <span class="tabular-nums font-semibold">{{ row.battles_fought }}</span>
            </ng-template>
            <ng-template dataTableCell="our_kills" let-row>
              <span class="tabular-nums i-good">{{ row.our_kills }}</span>
            </ng-template>
            <ng-template dataTableCell="their_kills" let-row>
              <span class="tabular-nums i-bad">{{ row.their_kills }}</span>
            </ng-template>
            <ng-template dataTableCell="last_seen_at" let-row>
              <span class="i-muted whitespace-nowrap">{{ row.last_seen_at | date: 'short' }}</span>
            </ng-template>
            <ng-template dataTableCell="watchlist" let-row>
              @if (row.is_watchlisted) {
                <span class="chip chip--sm chip--warning">
                  <app-icon name="alert" size="0.75rem" />
                  {{ t('intel.opponents.watchlisted') }}
                </span>
              }
            </ng-template>
          </app-data-table>
        }
        @case ('players') {
          <div class="i-filters">
            <div class="i-field guild-filter">
              <span class="i-field__label" id="intel-opp-guild-filter">{{ t('intel.opponents.guildFilter.label') }}</span>
              <app-searchable-select
                [options]="guildFilterChoices()"
                [value]="guildIdFilter()"
                [remote]="true"
                [loading]="guildFilterLoading()"
                [emptyLabel]="t('common.all')"
                [searchPlaceholder]="t('intel.opponents.guildFilter.placeholder')"
                [noMatchesLabel]="t('picker.noMatches')"
                [emptyOptionsLabel]="t('picker.noMatches')"
                [clearLabel]="t('common.all')"
                [ariaLabel]="t('intel.opponents.guildFilter.label')"
                (searchChange)="onGuildFilterSearch($event)"
                (valueChange)="onGuildFilterChange($event)"
              />
            </div>
            @if (guildFilterFailed()) {
              <span role="alert" class="i-note i-bad pb-2">{{ t('common.error') }}</span>
              <button type="button" class="btn btn--soft btn--sm" (click)="retryGuildFilterOptions()">
                {{ t('common.retry') }}
              </button>
            }
          </div>

          <app-data-table
            [columns]="playerColumns()"
            [rows]="players()"
            [loading]="playersLoading()"
            [error]="playersFailed()"
            (retry)="reloadPlayers()"
            [trackBy]="trackPlayer"
            [pageSize]="PAGE_LIMIT"
            [serverMode]="true"
            [totalItems]="playersTotal()"
            urlKey="players"
            emptyIcon="users"
            [emptyLabel]="'intel.opponents.empty.players'"
            [rowClickable]="true"
            (rowClick)="openPlayer($event)"
            exportFileName="enemy-players"
            [exportRows]="exportPlayers"
            (pageChange)="onPlayersPageChange($event)"
          >
            <ng-template dataTableCell="name" let-row>
              <a class="i-link" [routerLink]="['/intel/opponents/players', row.id]" (click)="$event.stopPropagation()">
                {{ row.name }}
              </a>
            </ng-template>
            <ng-template dataTableCell="guild" let-row>
              @if (row.current_enemy_guild_id) {
                <a
                  class="i-link i-link--muted"
                  [routerLink]="['/intel/opponents/guilds', row.current_enemy_guild_id]"
                  (click)="$event.stopPropagation()"
                >
                  {{ row.current_enemy_guild_name }}
                </a>
              } @else {
                <span class="i-faint">—</span>
              }
            </ng-template>
            <ng-template dataTableCell="role" let-row>
              @if (row.role && knownRole(row.role)) {
                <app-role-tag [role]="observed(row.role)" />
              } @else if (row.role) {
                <span class="chip chip--sm">{{ roleLabel(row.role) }}</span>
              } @else {
                <span class="i-faint text-xs italic">{{ t('intel.opponents.role.unobserved') }}</span>
              }
            </ng-template>
            <ng-template dataTableCell="weapon" let-row>
              @if (row.main_hand_item_id) {
                <span class="i-weapon i-muted">
                  <app-weapon-icon size="sm" [weaponKey]="row.main_hand_item_id" [fallback]="prettyWeapon(row.main_hand_item_id).charAt(0)" />
                  {{ prettyWeapon(row.main_hand_item_id) }}
                </span>
              } @else {
                <span class="i-faint">—</span>
              }
            </ng-template>
            <ng-template dataTableCell="battles" let-row>
              <span class="tabular-nums font-semibold">{{ row.battles_fought }}</span>
            </ng-template>
            <ng-template dataTableCell="our_kills" let-row>
              <span class="tabular-nums i-good">{{ row.our_kills }}</span>
            </ng-template>
            <ng-template dataTableCell="their_kills" let-row>
              <span class="tabular-nums i-bad">{{ row.their_kills }}</span>
            </ng-template>
            <ng-template dataTableCell="last_seen_at" let-row>
              <span class="i-muted whitespace-nowrap">{{ row.last_seen_at | date: 'short' }}</span>
            </ng-template>
          </app-data-table>
        }
      }
    </div>
  `,
})
export class Opponents {
  private readonly enemies = inject(EnemiesService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly PAGE_LIMIT = PAGE_LIMIT;
  /** Guild and player dossiers are officer-only; the scout views are open to every member. */
  protected readonly canViewDossiers = computed(() => this.auth.hasPermission('intel.opponents.view'));
  protected readonly tab = signal<OpponentsTab>('rivals');

  protected readonly guilds = signal<EnemyGuildSummary[]>([]);
  protected readonly guildsTotal = signal(0);
  protected readonly guildsLoading = signal(false);
  protected readonly guildsFailed = signal(false);
  private guildsLoaded = false;

  protected readonly players = signal<EnemyPlayerSummary[]>([]);
  protected readonly playersTotal = signal(0);
  protected readonly playersLoading = signal(false);
  protected readonly playersFailed = signal(false);
  private playersLoaded = false;

  protected readonly guildFilterOptions = signal<EnemyGuildSummary[]>([]);
  protected readonly guildFilterLoading = signal(false);
  protected readonly guildFilterFailed = signal(false);
  protected readonly guildIdFilter = signal('');
  protected readonly selectedGuild = signal<EnemyGuildSummary | null>(null);
  /** The matches of the last search, with the chosen guild kept even when it is not among them. */
  protected readonly guildFilterChoices = computed<SearchableSelectOption[]>(() => {
    const options = this.guildFilterOptions();
    const selected = this.selectedGuild();
    const list = selected && !options.some((guild) => guild.id === selected.id) ? [selected, ...options] : options;
    return list.map((guild) => ({
      id: String(guild.id),
      label: guild.name,
      hint: guild.current_alliance_name ?? undefined,
    }));
  });
  private guildFilterAppliedSearch = '';
  private guildSearchTimer: ReturnType<typeof setTimeout> | null = null;

  private guildsParams: DataTablePageChange = parseDataTableQuery(this.route.snapshot.queryParamMap, {
    prefix: 'guilds',
    defaultPageSize: PAGE_LIMIT,
  });

  private playersParams: DataTablePageChange = parseDataTableQuery(this.route.snapshot.queryParamMap, {
    prefix: 'players',
    defaultPageSize: PAGE_LIMIT,
  });

  protected readonly tabs = computed<TabOption[]>(() => [
    { id: 'rivals', label: this.t('intel.opponents.tab.rivals') },
    ...(this.canViewDossiers()
      ? [
          { id: 'guilds', label: this.t('intel.opponents.tab.guilds') },
          { id: 'players', label: this.t('intel.opponents.tab.players') },
        ]
      : []),
    { id: 'scouts', label: this.t('intel.opponents.tab.scouts') },
    { id: 'matchups', label: this.t('intel.opponents.tab.matchups') },
  ]);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly guildColumns = computed<readonly DataTableColumn<EnemyGuildSummary>[]>(() => [
    {
      key: 'name',
      label: 'common.name',
      sortable: true,
      searchable: true,
      accessor: (row) => row.name,
    },
    {
      key: 'alliance',
      label: 'intel.opponents.alliance',
      accessor: (row) => row.current_alliance_name,
    },
    {
      key: 'battles',
      label: 'intel.opponents.battlesFought',
      accessor: (row) => row.battles_fought,
      align: 'right',
    },
    {
      key: 'our_kills',
      label: 'intel.opponents.ourKills',
      accessor: (row) => row.our_kills,
      align: 'right',
    },
    {
      key: 'their_kills',
      label: 'intel.opponents.theirKills',
      accessor: (row) => row.their_kills,
      align: 'right',
    },
    {
      key: 'last_seen_at',
      label: 'intel.detail.lastSeen',
      sortable: true,
      accessor: (row) => row.last_seen_at,
    },
    {
      key: 'watchlist',
      label: '',
    },
  ]);

  protected readonly playerColumns = computed<readonly DataTableColumn<EnemyPlayerSummary>[]>(() => [
    {
      key: 'name',
      label: 'common.name',
      sortable: true,
      searchable: true,
      accessor: (row) => row.name,
    },
    {
      key: 'guild',
      label: 'intel.opponents.currentGuild',
      accessor: (row) => row.current_enemy_guild_name,
    },
    {
      key: 'role',
      label: 'common.role',
      accessor: (row) => row.role,
    },
    {
      key: 'weapon',
      label: 'intel.opponents.weapon',
      accessor: (row) => row.main_hand_item_id,
    },
    {
      key: 'battles',
      label: 'intel.opponents.battlesFought',
      accessor: (row) => row.battles_fought,
      align: 'right',
    },
    {
      key: 'our_kills',
      label: 'intel.opponents.ourKills',
      accessor: (row) => row.our_kills,
      align: 'right',
    },
    {
      key: 'their_kills',
      label: 'intel.opponents.theirKills',
      accessor: (row) => row.their_kills,
      align: 'right',
    },
    {
      key: 'last_seen_at',
      label: 'intel.detail.lastSeen',
      sortable: true,
      accessor: (row) => row.last_seen_at,
    },
  ]);

  protected readonly trackGuild = (row: EnemyGuildSummary): unknown => row.id;
  protected readonly trackPlayer = (row: EnemyPlayerSummary): unknown => row.id;

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.guildSearchTimer) clearTimeout(this.guildSearchTimer);
    });
  }

  protected onTabChange(tab: string): void {
    if ((tab === 'guilds' || tab === 'players') && !this.canViewDossiers()) {
      return;
    }
    const next: OpponentsTab =
      tab === 'guilds' || tab === 'players' || tab === 'scouts' || tab === 'matchups' ? tab : 'rivals';
    this.tab.set(next);
    if (next === 'guilds' && !this.guildsLoaded) {
      void this.loadGuilds();
    }
    if (next === 'players' && !this.playersLoaded) {
      void this.loadGuildFilterOptions();
      void this.loadPlayers();
    }
  }

  protected openGuild(row: EnemyGuildSummary): void {
    void this.router.navigate(['/intel/opponents/guilds', row.id]);
  }

  protected openPlayer(row: EnemyPlayerSummary): void {
    void this.router.navigate(['/intel/opponents/players', row.id]);
  }

  protected reloadGuilds(): void {
    void this.loadGuilds();
  }

  protected reloadPlayers(): void {
    void this.loadPlayers();
  }

  protected onGuildsPageChange(event: DataTablePageChange): void {
    this.guildsParams = event;
    void this.loadGuilds();
  }

  protected onPlayersPageChange(event: DataTablePageChange): void {
    this.playersParams = event;
    void this.loadPlayers();
  }

  /** Searches enemy guilds on the server after a short typing pause. */
  protected onGuildFilterSearch(text: string): void {
    const search = text.trim();
    if (search === this.guildFilterAppliedSearch) {
      return;
    }
    if (this.guildSearchTimer) clearTimeout(this.guildSearchTimer);
    this.guildSearchTimer = setTimeout(() => {
      this.guildSearchTimer = null;
      this.guildFilterAppliedSearch = search;
      void this.loadGuildFilterOptions();
    }, GUILD_SEARCH_DEBOUNCE_MS);
  }

  protected retryGuildFilterOptions(): void {
    void this.loadGuildFilterOptions();
  }

  protected onGuildFilterChange(value: string): void {
    const id = Number(value);
    const guild = this.guildFilterOptions().find((option) => option.id === id);
    const isRetainedGuild = this.selectedGuild()?.id === id;
    const filter =
      value !== '' && Number.isSafeInteger(id) && id > 0 && (guild || isRetainedGuild) ? value : '';
    if (filter === this.guildIdFilter()) {
      return;
    }
    this.guildIdFilter.set(filter);
    this.selectedGuild.set(filter ? (guild ?? this.selectedGuild()) : null);
    this.playersParams = { ...this.playersParams, page: 1 };
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { 'players.page': 1 },
      queryParamsHandling: 'merge',
    });
    void this.loadPlayers();
  }

  protected prettyWeapon(id: string | null): string {
    if (!id) {
      return '—';
    }
    return id
      .replace(/^(MAIN|2H|OFF)_/, '')
      .split('_')
      .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
      .join(' ');
  }

  protected readonly observed = toObservedRole;

  /** Whether an observed enemy role is one of the build roles, shown as a role tag. */
  protected knownRole(role: string): boolean {
    return toObservedRole(role) !== 'unknown';
  }

  protected roleLabel(role: string): string {
    return role.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
  }

  /** Every enemy guild matching the current search and sort, for the CSV export. */
  protected readonly exportGuilds = (): Promise<readonly EnemyGuildSummary[]> => {
    const event = this.guildsParams;
    return fetchAllPages((page, limit) =>
      firstValueFrom(this.enemies.listGuilds(this.guildListParams(event, page, limit))),
    );
  };

  /** Every enemy player matching the current search, guild and sort, for the CSV export. */
  protected readonly exportPlayers = (): Promise<readonly EnemyPlayerSummary[]> => {
    const event = this.playersParams;
    return fetchAllPages((page, limit) =>
      firstValueFrom(this.enemies.listPlayers(this.playerListParams(event, page, limit))),
    );
  };

  private guildListParams(
    event: DataTablePageChange,
    page: number,
    limit: number,
  ): ListEnemyGuildsParams {
    const sort: ListEnemyGuildsParams['sort'] =
      event.sort?.columnKey === 'name' ? 'name' : 'last_seen_at';
    return {
      page,
      limit,
      search: event.search.trim() || undefined,
      sort,
      order: event.sort?.direction,
    };
  }

  private playerListParams(
    event: DataTablePageChange,
    page: number,
    limit: number,
  ): ListEnemyPlayersParams {
    const sort: ListEnemyPlayersParams['sort'] =
      event.sort?.columnKey === 'name' ? 'name' : 'last_seen_at';
    const rawGuildId = this.guildIdFilter();
    const guildId = rawGuildId === '' ? undefined : Number(rawGuildId);
    return {
      page,
      limit,
      search: event.search.trim() || undefined,
      guild_id:
        guildId !== undefined && Number.isSafeInteger(guildId) && guildId > 0 ? guildId : undefined,
      sort,
      order: event.sort?.direction,
    };
  }

  private async loadGuilds(): Promise<void> {
    this.guildsLoading.set(true);
    this.guildsFailed.set(false);
    try {
      const event = this.guildsParams;
      const data = await firstValueFrom(
        this.enemies.listGuilds(this.guildListParams(event, event.page, event.pageSize)),
      );
      this.guilds.set(data.items);
      this.guildsTotal.set(data.total_items);
      this.guildsLoaded = true;
    } catch (error) {
      this.guildsFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.guildsLoading.set(false);
    }
  }

  private async loadGuildFilterOptions(): Promise<void> {
    this.guildFilterLoading.set(true);
    this.guildFilterFailed.set(false);
    try {
      const data = await firstValueFrom(
        this.enemies.listGuilds({
          page: 1,
          limit: PAGE_LIMIT,
          search: this.guildFilterAppliedSearch || undefined,
          sort: 'name',
          order: 'asc',
        }),
      );
      this.guildFilterOptions.set(data.items);
    } catch (error) {
      this.guildFilterFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.guildFilterLoading.set(false);
    }
  }

  private async loadPlayers(): Promise<void> {
    this.playersLoading.set(true);
    this.playersFailed.set(false);
    try {
      const event = this.playersParams;
      const data = await firstValueFrom(
        this.enemies.listPlayers(this.playerListParams(event, event.page, event.pageSize)),
      );
      this.players.set(data.items);
      this.playersTotal.set(data.total_items);
      this.playersLoaded = true;
    } catch (error) {
      this.playersFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.playersLoading.set(false);
    }
  }
}
