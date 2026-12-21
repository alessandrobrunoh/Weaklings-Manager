import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  PLATFORM_ID,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { isPlatformBrowser } from '@angular/common';
import { ActivatedRoute, Router, RouterLink, type Params } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  BattleRefreshMode,
  BattleRefreshRun,
  BattleRefreshStatus,
  BattleSummary,
  FightListItem,
  PaginatedData,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import {
  DataTable,
  type DataTableColumn,
  parseDataTableQuery,
} from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { DateInput } from '../../shared/components/date-input/date-input';
import { Dialog } from '../../shared/components/dialog/dialog';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import { battleOutcomeLabel, type BattleOutcomeType } from './battle-outcome';
import { winRatePercent } from './battle-metrics';
import {
  buildGuildScopeStats,
  buildPersonalScopeStats,
  emptyScopeStats,
  type BattleScopeStats,
} from './battle-scope-stats';

/** How often a running battle sync is polled. */
const SYNC_POLL_MS = 3000;
/** How long the page follows a sync before it stops polling and says it is still running. */
const SYNC_FOLLOW_LIMIT_MS: Record<BattleRefreshMode, number> = {
  normal: 10 * 60_000,
  force: 30 * 60_000,
};
/** Phases the battle-sync worker reports (`backend/src/battle_sync.rs`). */
const SYNC_PHASES = [
  'starting',
  'recent',
  'settle',
  'backfill',
  'segments',
  'fights',
  'repair',
  'intel',
  'done',
] as const;
const PAGE_SIZE = 10;
const BATTLE_REFRESH_INTERVAL_SECONDS = 5 * 60;
const SEARCH_DEBOUNCE_MS = 300;
const OUTCOME_PARAM = 'outcome';
const TAB_PARAM = 'tab';
const OUTCOMES: readonly BattleOutcomeType[] = ['victory', 'defeat', 'draw', 'unknown'];
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** Numeric bounds both tabs send as-is; the URL keys are the API's. */
const RANGE_PARAMS = [
  'min_players',
  'max_players',
  'min_kills',
  'max_kills',
  'min_fame',
  'max_fame',
] as const;
type RangeParam = (typeof RANGE_PARAMS)[number];
/** Text facets of the guild tab, debounced like the search. */
type TextParam = 'participant' | 'guild';
/** URL keys of the facets only the guild tab's fights endpoint understands. */
const GUILD_ONLY_PARAMS = ['participant', 'mine', 'guild', 'event', 'review'] as const;

type BattleTab = 'guild' | 'me';
type BattleListRow = BattleSummary | FightListItem;

function isBattleTab(value: string): value is BattleTab {
  return value === 'guild' || value === 'me';
}

function isOutcome(value: string): value is BattleOutcomeType {
  return (OUTCOMES as readonly string[]).includes(value);
}

/** A non-negative whole number as typed, or `''` for anything else. */
function cleanCount(value: string | null | undefined): string {
  const text = (value ?? '').trim();
  return /^\d+$/.test(text) ? String(Number(text)) : '';
}

/**
 * Battle list for recent guild and personal fights.
 *
 * The page reads its state from the URL: the tab (`tab`), the search (`search`), the outcome
 * (`outcome`), the date range (`from`/`to`, `yyyy-mm-dd`, whole UTC days), the size bounds
 * (`min_players` … `max_fame`), and on the guild tab the participant name (`participant`), "only
 * fights I fought in" (`mine`), a guild or alliance (`guild`), the event link (`event=yes|no`) and
 * the review queue (`review`), plus the table's page, size and sort. The data table writes the
 * last three, the filter bar and tabs write the rest, and every change reloads the list. The date
 * range sits next to the search; the bounds and guild facets wait behind "More filters".
 *
 * The guild tab reads canonical Fight aggregates; the personal tab retains
 * the raw AlbionBB battle view for per-battle detail and grouping workflows.
 *
 * Users with `fights.edit` get a sync button that asks the battle-sync worker for a run
 * (`POST /api/battles/refresh`); admins (`admin.settings.manage`) also get a forced run behind a
 * confirmation. The page polls the run's status, then reloads the list.
 */
@Component({
  selector: 'app-battles',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Checkbox,
    DataTable,
    DataTableCell,
    DateInput,
    Dialog,
    FilterBar,
    Icon,
    PageHeader,
    PageStack,
    RouterLink,
    Select,
    StatusChip,
    SummaryBand,
    Tabs,
  ],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .battles-scope {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    .battles-scope__text {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 0;
    }
    .battles-scope__meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.75rem;
    }
    .battles-countdown {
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
    .battles-dates,
    .battles-more {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.625rem 1rem;
    }
    .battles-more {
      flex-basis: 100%;
    }
    .battles-range__inputs {
      display: flex;
      align-items: center;
      gap: 0.375rem;
      color: var(--color-text-secondary);
    }
    .battles-range__inputs .input {
      width: 6.5rem;
    }
    .battle-date {
      display: block;
      font-weight: 600;
      white-space: nowrap;
    }
    .battle-duration {
      display: block;
      font-size: var(--ui-text-xs);
      color: var(--color-text-tertiary);
    }
    .battles-selection {
      position: fixed;
      inset-inline: 1rem;
      bottom: max(1rem, env(safe-area-inset-bottom));
      z-index: 50;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem 1rem;
      padding: 0.75rem 0.75rem 0.75rem 1.25rem;
      border: 1px solid var(--color-border-popover, var(--color-border));
      border-radius: var(--radius-pills);
      background: var(--color-popover, var(--color-surface-2));
      box-shadow: var(--shadow-menu, var(--shadow-2));
    }
    .battles-selection__count {
      font-size: var(--ui-text-sm);
      font-weight: 700;
    }
    .battles-selection__actions {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    @media (min-width: 40rem) {
      .battles-scope {
        flex-direction: row;
        align-items: flex-end;
        justify-content: space-between;
      }
      .battles-selection {
        inset-inline: auto;
        left: 50%;
        transform: translateX(-50%);
        justify-content: center;
      }
    }
  `,
  template: `
    <app-page-header [title]="t('battles.title')" [subtitle]="t('battles.subtitle')">
      @if (canRefresh()) {
        <!-- One projected root: the header only picks up a control-flow block with a single node. -->
        <ng-container ngProjectAs="[pageActions]">
        <button
          type="button"
          class="btn btn--soft btn--sm"
          data-testid="battles-sync"
          [disabled]="syncBusy()"
          [attr.aria-busy]="syncBusy() ? 'true' : null"
          (click)="requestSync('normal')"
        >
          @if (!syncBusy()) {
            <app-icon name="refresh" size="0.875rem" />
          }
          <span aria-live="polite">{{ syncBusy() ? syncLabel() : t('battles.sync.refresh') }}</span>
        </button>
        @if (canForce()) {
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-testid="battles-force-sync"
            [disabled]="syncBusy()"
            (click)="forceDialogOpen.set(true)"
          >
            <app-icon name="zap" size="0.875rem" />
            {{ t('battles.sync.force') }}
          </button>
        }
        </ng-container>
      } @else {
        <button type="button" class="btn btn--soft btn--sm" [disabled]="loading()" (click)="refreshNow()">
          <app-icon name="refresh" size="0.875rem" />
          {{ t('battles.refresh_now') }}
        </button>
      }
      <app-tabs
        pageTabs
        variant="segmented"
        [ariaLabel]="t('battles.title')"
        [options]="tabOptions()"
        [active]="tab()"
        (activeChange)="switchTab($event)"
      />
    </app-page-header>

    <app-page-stack>
      @if (!loading() || battles().length > 0) {
        <app-summary-band [ariaLabel]="t('battles.summaryLabel')" [items]="summaryItems()" />
      }

      <div class="battles-scope">
        <div class="battles-scope__text">
          <h2 class="section-title">
            {{ t(tab() === 'guild' ? 'battles.scope.guildTitle' : 'battles.scope.personalTitle') }}
          </h2>
          <p class="hint" aria-live="polite">
            {{ t(tab() === 'guild' ? 'battles.scope.guildDescription' : 'battles.scope.personalDescription') }}
          </p>
          @if (tab() === 'me') {
            <p class="hint">{{ t('battles.scope.selectHint') }}</p>
          }
        </div>
        <div class="battles-scope__meta">
          @if (tab() === 'guild') {
            <a routerLink="/intel" class="btn btn--ghost btn--sm">
              <app-icon name="chart" size="0.875rem" />
              {{ t('battles.scope.reviewTrends') }}
            </a>
          }
          <span class="battles-countdown">
            <app-icon name="refresh" size="0.875rem" />
            {{ t('battles.next_refresh') }} <span class="num">{{ refreshCountdown() }}</span>
          </span>
        </div>
      </div>

      <app-filter-bar
        [searchLabel]="t('battles.search')"
        [searchPlaceholder]="t('battles.search')"
        [query]="search()"
        [activeCount]="activeFilterCount()"
        [hasMore]="true"
        [moreCount]="moreFilterCount()"
        (queryChange)="onSearch($event)"
        (clear)="clearFilters()"
      >
        <div filterPrimary class="battles-dates">
          <div class="filter-field">
            <label class="filter-field__label" for="battles-filter-from">{{ t('battles.filter.from') }}</label>
            <app-date-input
              inputId="battles-filter-from"
              size="sm"
              [value]="fromDate()"
              [max]="toDate()"
              (valueChange)="onDate('from', $event)"
            />
          </div>
          <div class="filter-field">
            <label class="filter-field__label" for="battles-filter-to">{{ t('battles.filter.to') }}</label>
            <app-date-input
              inputId="battles-filter-to"
              size="sm"
              [value]="toDate()"
              [min]="fromDate()"
              (valueChange)="onDate('to', $event)"
            />
          </div>
        </div>

        <app-tabs
          variant="segmented"
          [ariaLabel]="t('battles.outcome')"
          [options]="outcomeTabs()"
          [active]="outcome() || 'all'"
          (activeChange)="onOutcome($event)"
        />

        <div filterMore class="battles-more">
          @for (range of rangeFields; track range.key) {
            <div class="filter-field battles-range">
              <span class="filter-field__label" [id]="'battles-range-' + range.key">{{ t(range.label) }}</span>
              <div class="battles-range__inputs">
                <input
                  type="number"
                  class="input input--sm"
                  min="0"
                  step="1"
                  inputmode="numeric"
                  [attr.aria-label]="t(range.label) + ' ' + t('battles.filter.min')"
                  [placeholder]="t('battles.filter.min')"
                  [value]="ranges()[range.min]"
                  (change)="onRange(range.min, $any($event.target).value)"
                />
                <span aria-hidden="true">–</span>
                <input
                  type="number"
                  class="input input--sm"
                  min="0"
                  step="1"
                  inputmode="numeric"
                  [attr.aria-label]="t(range.label) + ' ' + t('battles.filter.max')"
                  [placeholder]="t('battles.filter.max')"
                  [value]="ranges()[range.max]"
                  (change)="onRange(range.max, $any($event.target).value)"
                />
              </div>
            </div>
          }

          @if (tab() === 'guild') {
            <div class="filter-field">
              <label class="filter-field__label" for="battles-filter-participant">{{ t('battles.filter.participant') }}</label>
              <input
                id="battles-filter-participant"
                type="text"
                class="input input--sm"
                autocomplete="off"
                [placeholder]="t('battles.filter.participantPlaceholder')"
                [value]="participant()"
                (input)="onText('participant', $any($event.target).value)"
              />
            </div>
            <div class="filter-field">
              <label class="filter-field__label" for="battles-filter-guild">{{ t('battles.filter.guild') }}</label>
              <input
                id="battles-filter-guild"
                type="text"
                class="input input--sm"
                autocomplete="off"
                [placeholder]="t('battles.filter.guildPlaceholder')"
                [value]="guild()"
                (input)="onText('guild', $any($event.target).value)"
              />
            </div>
            <div class="filter-field">
              <span class="filter-field__label" id="battles-filter-event-label">{{ t('battles.filter.event') }}</span>
              <app-select
                size="sm"
                ariaLabelledBy="battles-filter-event-label"
                [options]="eventOptions()"
                [value]="eventLink()"
                (valueChange)="onEventLink($event)"
              />
            </div>
            <app-checkbox
              inputId="battles-filter-mine"
              [label]="t('battles.filter.mine')"
              [checked]="mine()"
              (checkedChange)="onFlag('mine', $event)"
            />
            <app-checkbox
              inputId="battles-filter-review"
              [label]="t('battles.filter.review')"
              [checked]="review()"
              (checkedChange)="onFlag('review', $event)"
            />
          }
        </div>
      </app-filter-bar>

      @for (_ of [tab()]; track _) {
        <app-data-table
          [columns]="columns()"
          [rows]="tableRows()"
          [loading]="loading()"
          [error]="loadFailed()"
          [trackBy]="trackBattle"
          [pageSize]="PAGE_SIZE"
          [serverMode]="true"
          [totalItems]="totalItems()"
          [hideSearch]="true"
          [ariaLabel]="t('battles.title')"
          emptyIcon="shield"
          exportFileName="battles"
          [exportRows]="exportAll"
          [rowClickable]="true"
          (rowClick)="openRow($event)"
          (retry)="refreshNow()"
        >
          <ng-template dataTableCell="select" let-row>
            @if (isBattle(row)) {
              <!-- The row opens the battle on click; the checkbox only selects it. -->
              <span (click)="$event.stopPropagation()" (keydown)="$event.stopPropagation()">
                <app-checkbox
                  [inputId]="'battle-select-' + row.battle_id"
                  [label]="'#' + row.battle_id"
                  [checked]="isSelected(row.battle_id)"
                  (checkedChange)="toggleSelection(row.battle_id)"
                />
              </span>
            }
          </ng-template>

          <ng-template dataTableCell="time" let-row>
            <span class="battle-date">{{ formatDate(rowStartTime(row)) }}</span>
            <span class="battle-duration">{{ formatDuration(row) }}</span>
          </ng-template>

          <ng-template dataTableCell="outcome" let-row>
            @if (rowOutcome(row); as outcome) {
              <app-status-chip
                [value]="outcome.type"
                [label]="outcome.label"
                [toneOverride]="outcomeTone(outcome.type)"
              />
            }
          </ng-template>

          <ng-template dataTableCell="kills" let-row>
            <span class="num">{{ formatAmount(row.total_kills) }}</span>
          </ng-template>

          <ng-template dataTableCell="deaths" let-row>
            @if (isBattle(row)) {
              <span class="num">{{ formatAmount(battleDeaths(row)) }}</span>
            }
          </ng-template>

          <ng-template dataTableCell="fame" let-row>
            <span class="num">{{ formatCompact(row.total_fame) }}</span>
          </ng-template>

          <ng-template dataTableCell="players" let-row>
            <span class="num">{{ formatAmount(row.total_players) }}</span>
          </ng-template>

          <ng-template dataTableCell="segments" let-row>
            @if (isFight(row)) {
              <span class="num">{{ formatAmount(row.segment_count) }}</span>
            }
          </ng-template>
        </app-data-table>
      }

      @if (tab() === 'me' && selectedBattleIds().length > 0) {
        <div class="battles-selection" role="region" [attr.aria-label]="t('battles.group_selected')">
          <span class="battles-selection__count" aria-live="polite">
            <span class="num">{{ selectedBattleIds().length }}</span> {{ t('battles.selected') }}
          </span>
          <div class="battles-selection__actions">
            <button type="button" class="btn btn--primary btn--sm" (click)="openSelectedGroup()">
              <app-icon name="swords" size="0.75rem" />
              {{ t('battles.group_selected') }}
            </button>
            <button type="button" class="btn btn--ghost btn--sm" (click)="clearSelection()">
              {{ t('common.cancel') }}
            </button>
          </div>
        </div>
      }

      @if (forceDialogOpen()) {
        <app-dialog
          size="sm"
          icon="zap"
          [title]="t('battles.sync.forceTitle')"
          [subtitle]="t('battles.sync.forceSubtitle')"
          (closed)="forceDialogOpen.set(false)"
        >
          <p>{{ t('battles.sync.forceBody') }}</p>
          <div dialogFooter>
            <button type="button" class="btn btn--ghost btn--sm" (click)="forceDialogOpen.set(false)">
              {{ t('common.cancel') }}
            </button>
            <button
              type="button"
              class="btn btn--primary btn--sm"
              data-testid="battles-force-confirm"
              (click)="requestSync('force')"
            >
              <app-icon name="zap" size="0.75rem" />
              {{ t('battles.sync.forceConfirm') }}
            </button>
          </div>
        </app-dialog>
      }
    </app-page-stack>
  `,
})
export class Battles {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  /**
   * Bumped on every `load()` call so a stale response — from a tab switch,
   * sort/page change, or the auto-refresh timer racing a manual refresh —
   * can detect it's superseded and discard itself instead of overwriting the
   * table with a different tab's mismatched row shape.
   */
  private loadGeneration = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly textTimers = new Map<TextParam, ReturnType<typeof setTimeout>>();
  private syncPollTimer: ReturnType<typeof setTimeout> | null = null;
  /** Wall-clock time after which the page stops following the current sync. */
  private syncFollowUntil = 0;
  private destroyed = false;

  /** Asking the worker for a sync; the server enforces the same permissions. */
  protected readonly canRefresh = computed(() => this.auth.hasPermission('fights.edit'));
  protected readonly canForce = computed(() => this.auth.hasPermission('admin.settings.manage'));
  protected readonly forceDialogOpen = signal(false);
  /** A sync request is in flight. */
  private readonly syncRequesting = signal(false);
  /** The page is polling a sync it asked for (or found running). */
  private readonly syncFollowing = signal(false);
  /** Progress of the followed sync, once the worker has started it. */
  private readonly syncRun = signal<BattleRefreshRun | null>(null);
  protected readonly syncBusy = computed(() => this.syncRequesting() || this.syncFollowing());
  protected readonly syncLabel = computed(() => {
    const run = this.syncRun();
    if (!run) return this.t('battles.sync.running');
    return this.t('battles.sync.progress', {
      phase: this.syncPhaseLabel(run.phase),
      stored: run.stored,
    });
  });

  protected readonly PAGE_SIZE = PAGE_SIZE;
  protected readonly battles = signal<BattleListRow[]>([]);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly totalItems = signal(0);
  protected readonly selectedBattleIds = signal<number[]>([]);
  protected readonly scopeStats = signal<BattleScopeStats>(this.emptyScopeStats());
  protected readonly secondsUntilRefresh = signal(BATTLE_REFRESH_INTERVAL_SECONDS);
  protected readonly refreshCountdown = computed(() =>
    this.formatCountdown(this.secondsUntilRefresh()),
  );

  /** Query params, the single source of the list state. */
  private readonly params = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  /** Page, size, search and sort. The data table writes these keys to the URL. */
  protected readonly query = computed(() =>
    parseDataTableQuery(this.params(), { defaultPageSize: PAGE_SIZE }),
  );
  protected readonly tab = computed<BattleTab>(() => {
    const raw = this.params().get(TAB_PARAM) ?? 'guild';
    return isBattleTab(raw) ? raw : 'guild';
  });
  protected readonly search = computed(() => this.query().search);
  protected readonly outcome = computed<BattleOutcomeType | ''>(() => {
    const raw = this.params().get(OUTCOME_PARAM) ?? '';
    return isOutcome(raw) ? raw : '';
  });
  protected readonly fromDate = computed(() => this.dateParam('from'));
  protected readonly toDate = computed(() => this.dateParam('to'));
  protected readonly ranges = computed<Record<RangeParam, string>>(() => {
    const params = this.params();
    const ranges = {} as Record<RangeParam, string>;
    for (const key of RANGE_PARAMS) {
      ranges[key] = cleanCount(params.get(key));
    }
    return ranges;
  });
  protected readonly participant = computed(() => (this.params().get('participant') ?? '').trim());
  protected readonly guild = computed(() => (this.params().get('guild') ?? '').trim());
  protected readonly mine = computed(() => this.params().get('mine') === 'true');
  protected readonly review = computed(() => this.params().get('review') === 'true');
  protected readonly eventLink = computed<'' | 'yes' | 'no'>(() => {
    const raw = this.params().get('event');
    return raw === 'yes' || raw === 'no' ? raw : '';
  });

  /** The bound pairs, in the order they render. */
  protected readonly rangeFields: readonly {
    key: string;
    label: TranslationKey;
    min: RangeParam;
    max: RangeParam;
  }[] = [
    { key: 'players', label: 'battles.participants', min: 'min_players', max: 'max_players' },
    { key: 'kills', label: 'battles.kills', min: 'min_kills', max: 'max_kills' },
    { key: 'fame', label: 'battles.fame', min: 'min_fame', max: 'max_fame' },
  ];

  protected readonly eventOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('battles.filter.eventAny') },
    { value: 'yes', label: this.t('battles.filter.eventLinked') },
    { value: 'no', label: this.t('battles.filter.eventUnlinked') },
  ]);

  /** Facets in force behind "More filters"; the guild-only ones count on the guild tab only. */
  protected readonly moreFilterCount = computed(() => {
    const ranges = this.ranges();
    let count = RANGE_PARAMS.filter((key) => ranges[key] !== '').length;
    if (this.tab() === 'guild') {
      count +=
        (this.participant() ? 1 : 0) +
        (this.guild() ? 1 : 0) +
        (this.eventLink() ? 1 : 0) +
        (this.mine() ? 1 : 0) +
        (this.review() ? 1 : 0);
    }
    return count;
  });
  protected readonly activeFilterCount = computed(
    () =>
      (this.search().trim() ? 1 : 0) +
      (this.outcome() ? 1 : 0) +
      (this.fromDate() || this.toDate() ? 1 : 0) +
      this.moreFilterCount(),
  );

  protected readonly tabOptions = computed<TabOption[]>(() => [
    { id: 'guild', label: this.t('battles.guild') },
    { id: 'me', label: this.t('battles.my') },
  ]);
  /** Outcome filter as a segmented switch: "All" plus every displayed outcome. */
  protected readonly outcomeTabs = computed<TabOption[]>(() => [
    { id: 'all', label: this.t('common.all') },
    ...OUTCOMES.map((value) => ({ id: value, label: this.t(battleOutcomeLabel(value)) })),
  ]);

  /** Any change to what the server is asked for reloads the list. */
  private readonly requestKey = computed(() => {
    const query = this.query();
    return JSON.stringify([
      this.tab(),
      query.page,
      query.pageSize,
      query.search,
      query.sort,
      this.outcome(),
      this.fromDate(),
      this.toDate(),
      this.ranges(),
      this.participant(),
      this.guild(),
      this.eventLink(),
      this.mine(),
      this.review(),
    ]);
  });

  protected readonly summaryItems = computed<readonly SummaryItem[]>(() => {
    const stats = this.scopeStats();
    const onPage = this.t('battles.scope.onPage');
    const items: SummaryItem[] = [
      { label: this.t('battles.visible_battles'), value: stats.battles, hint: onPage },
      { label: this.t('battles.total_fame'), value: this.formatCompact(stats.fame), hint: onPage },
      { label: this.t('battles.kills'), value: this.formatAmount(stats.kills), hint: onPage },
    ];
    if (this.tab() === 'me') {
      items.push(
        { label: this.t('battles.deaths'), value: this.formatAmount(stats.deaths), hint: onPage },
        { label: this.t('battles.players'), value: this.formatAmount(stats.players), hint: onPage },
      );
      return items;
    }
    if (stats.deaths > 0) {
      items.push({
        label: this.t('battles.kill_death'),
        value: (stats.kills / stats.deaths).toFixed(2),
        hint: onPage,
      });
    } else {
      items.push({
        label: this.t('events.detail.win_rate'),
        value: this.winRateLabel(),
        hint: this.t('battles.scope.winRateSub', { wins: stats.victories, losses: stats.defeats }),
      });
    }
    items.push({
      label: this.t('battles.scope.largestFight'),
      value: this.formatAmount(stats.peakPlayers),
      hint: this.t('battles.participants'),
    });
    return items;
  });

  /**
   * Server mode: the API sorts and searches, so the columns carry no accessor or comparator. An
   * accessor would make the table filter the server's page again on the client, which hides
   * matches the server found on a field the table does not show (a player name, for one).
   */
  protected readonly columns = computed<readonly DataTableColumn<BattleListRow>[]>(() => {
    const isPersonal = this.tab() === 'me';
    const columns: DataTableColumn<BattleListRow>[] = [];
    if (isPersonal) {
      columns.push({ key: 'select', label: '' });
    }
    columns.push(
      {
        key: 'time',
        label: 'common.date',
        sortable: true,
        exportValue: (row) => this.rowStartTime(row),
      },
      {
        key: 'outcome',
        label: 'battles.outcome',
        sortable: true,
        exportValue: (row) => this.rowOutcome(row).label,
      },
      {
        key: 'kills',
        label: 'battles.kills',
        sortable: true,
        align: 'right',
        exportValue: (row) => row.total_kills,
      },
    );
    if (isPersonal) {
      columns.push({
        key: 'deaths',
        label: 'battles.deaths',
        sortable: true,
        align: 'right',
        exportValue: (row) => (this.isBattle(row) ? this.battleDeaths(row) : null),
      });
    }
    columns.push(
      {
        key: 'fame',
        label: 'battles.fame',
        sortable: true,
        align: 'right',
        exportValue: (row) => row.total_fame,
      },
      {
        key: 'players',
        label: 'battles.participants',
        sortable: true,
        align: 'right',
        exportValue: (row) => row.total_players,
      },
    );
    if (!isPersonal) {
      columns.push({
        key: 'segments',
        label: 'battles.segments',
        sortable: true,
        align: 'right',
        exportValue: (row) => (this.isFight(row) ? row.segment_count : null),
      });
    }
    return columns;
  });

  protected readonly tableRows = computed(() => this.battles());

  protected readonly trackBattle = (battle: BattleListRow): unknown => this.rowId(battle);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    effect(() => {
      this.requestKey();
      untracked(() => void this.load());
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      if (this.searchTimer) clearTimeout(this.searchTimer);
      this.clearTextTimers();
      this.clearSyncPoll();
    });
    this.startRefreshTimer();
    void this.resumeSync();
  }

  /**
   * Asks the battle-sync worker for a run. The server answers at once: started, already running
   * (another request or the scheduled cycle), in cooldown, or no worker for this guild. A started
   * or running sync is polled until it ends, then the list reloads.
   */
  protected async requestSync(mode: BattleRefreshMode): Promise<void> {
    if (this.syncBusy()) return;
    this.forceDialogOpen.set(false);
    this.syncRequesting.set(true);
    try {
      const status = await firstValueFrom(
        mode === 'force'
          ? this.api.post<BattleRefreshStatus>('api/battles/refresh?force=true')
          : this.api.post<BattleRefreshStatus>('api/battles/refresh'),
      );
      if (this.destroyed) return;
      this.handleSyncAnswer(status, mode);
    } catch (error) {
      if (this.destroyed) return;
      this.toasts.error(error instanceof Error ? error.message : this.t('battles.sync.failed'));
    } finally {
      this.syncRequesting.set(false);
    }
  }

  private handleSyncAnswer(status: BattleRefreshStatus, mode: BattleRefreshMode): void {
    switch (status.outcome) {
      case 'started':
        this.toasts.info(this.t('battles.sync.started'));
        this.followSync(status, mode);
        return;
      case 'already_running':
        this.toasts.info(this.t('battles.sync.alreadyRunning'));
        this.followSync(status, status.current?.mode ?? mode);
        return;
      case 'cooldown': {
        const seconds =
          (mode === 'force' ? status.force_retry_after_seconds : status.retry_after_seconds) ?? 0;
        this.toasts.info(this.t('battles.sync.cooldown', { seconds: Math.max(1, Math.ceil(seconds)) }));
        // The stored list may still have changed since the last load: reading it is cheap.
        this.refreshNow();
        return;
      }
      default:
        this.toasts.error(this.t('battles.sync.unavailable'));
        this.refreshNow();
    }
  }

  /** Picks up a sync someone asked for before this page opened, so its progress shows. */
  private async resumeSync(): Promise<void> {
    if (!isPlatformBrowser(this.platformId) || !this.canRefresh()) return;
    try {
      const status = await firstValueFrom(this.api.get<BattleRefreshStatus>('api/battles/refresh'));
      if (this.destroyed || this.syncBusy()) return;
      // Scheduled cycles run every few minutes; following them would keep the button busy.
      if (status.running && status.current?.trigger === 'manual') {
        this.followSync(status, status.current.mode);
      }
    } catch {
      // The status is a convenience; the page works without it.
    }
  }

  private followSync(status: BattleRefreshStatus, mode: BattleRefreshMode): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (!status.running) {
      this.finishSync(status.last ?? null);
      return;
    }
    this.syncFollowing.set(true);
    this.syncRun.set(status.current ?? null);
    this.syncFollowUntil = Date.now() + SYNC_FOLLOW_LIMIT_MS[mode];
    this.scheduleSyncPoll();
  }

  private scheduleSyncPoll(): void {
    this.clearSyncPoll();
    this.syncPollTimer = setTimeout(() => void this.pollSync(), SYNC_POLL_MS);
  }

  private clearSyncPoll(): void {
    if (this.syncPollTimer) clearTimeout(this.syncPollTimer);
    this.syncPollTimer = null;
  }

  private async pollSync(): Promise<void> {
    this.syncPollTimer = null;
    let status: BattleRefreshStatus;
    try {
      status = await firstValueFrom(this.api.get<BattleRefreshStatus>('api/battles/refresh'));
    } catch {
      if (this.destroyed) return;
      // A dropped poll is not a failed sync: keep trying until the follow limit.
      if (Date.now() < this.syncFollowUntil) {
        this.scheduleSyncPoll();
      } else {
        this.stopFollowingSync();
        this.toasts.error(this.t('battles.sync.failed'));
      }
      return;
    }
    if (this.destroyed) return;
    if (!status.running) {
      this.finishSync(status.last ?? null);
      return;
    }
    this.syncRun.set(status.current ?? null);
    if (Date.now() >= this.syncFollowUntil) {
      this.stopFollowingSync();
      this.toasts.info(this.t('battles.sync.stillRunning'));
      return;
    }
    this.scheduleSyncPoll();
  }

  private finishSync(run: BattleRefreshRun | null): void {
    this.stopFollowingSync();
    this.refreshNow();
    if (run?.error) {
      this.toasts.error(this.t('battles.sync.finishedWithIssues', { error: run.error }));
      return;
    }
    this.toasts.success(
      this.t('battles.sync.finished', {
        stored: run?.stored ?? 0,
        refreshed: run?.refreshed ?? 0,
        fights: run?.fights_seeded ?? 0,
      }),
    );
  }

  private stopFollowingSync(): void {
    this.clearSyncPoll();
    this.syncFollowing.set(false);
    this.syncRun.set(null);
  }

  private syncPhaseLabel(phase: string): string {
    return (SYNC_PHASES as readonly string[]).includes(phase)
      ? this.t(`battles.sync.phase.${phase}` as TranslationKey)
      : phase;
  }

  protected openRow(row: BattleListRow): void {
    void this.router.navigate(
      this.isFight(row) ? ['/fights', row.id] : ['/battles', row.battle_id],
    );
  }

  protected refreshNow(): void {
    this.resetRefreshTimer();
    void this.load();
  }

  protected openSelectedGroup(): void {
    const ids = this.selectedBattleIds();
    if (ids.length === 0) return;
    void this.router.navigate(['/battles/group'], { queryParams: { ids: ids.join(',') } });
  }

  protected toggleSelection(battleId: number): void {
    this.selectedBattleIds.update((ids) =>
      ids.includes(battleId) ? ids.filter((id) => id !== battleId) : [...ids, battleId],
    );
  }

  protected isSelected(battleId: number): boolean {
    return this.selectedBattleIds().includes(battleId);
  }

  protected clearSelection(): void {
    this.selectedBattleIds.set([]);
  }

  protected switchTab(tab: string): void {
    if (!isBattleTab(tab) || this.tab() === tab) return;
    // Clearing sort and every filter with the tab keeps the new scope's list at its first page.
    this.clearTextTimers();
    this.updateQuery({ ...this.clearedFilters(), [TAB_PARAM]: tab, sort: '' });
  }

  protected onSearch(value: string): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      // An empty string, not null: the data table keeps its last search when the key is absent.
      this.updateQuery({ search: value.trim(), page: '1' });
    }, SEARCH_DEBOUNCE_MS);
  }

  protected onOutcome(value: string): void {
    this.updateQuery({ [OUTCOME_PARAM]: isOutcome(value) ? value : null, page: '1' });
  }

  protected clearFilters(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.clearTextTimers();
    this.updateQuery(this.clearedFilters());
  }

  /** A picked day, or `''` from the picker's clear; a broken value drops the bound. */
  protected onDate(key: 'from' | 'to', value: string): void {
    this.updateQuery({ [key]: DATE_ONLY.test(value) ? value : null, page: '1' });
  }

  /** Bounds apply when the field is committed (blur or Enter), not on every keystroke. */
  protected onRange(key: RangeParam, value: string): void {
    this.updateQuery({ [key]: cleanCount(value) || null, page: '1' });
  }

  protected onText(key: TextParam, value: string): void {
    clearTimeout(this.textTimers.get(key));
    this.textTimers.set(
      key,
      setTimeout(() => {
        this.textTimers.delete(key);
        this.updateQuery({ [key]: value.trim() || null, page: '1' });
      }, SEARCH_DEBOUNCE_MS),
    );
  }

  protected onEventLink(value: string): void {
    this.updateQuery({ event: value === 'yes' || value === 'no' ? value : null, page: '1' });
  }

  protected onFlag(key: 'mine' | 'review', checked: boolean): void {
    this.updateQuery({ [key]: checked ? 'true' : null, page: '1' });
  }

  private clearTextTimers(): void {
    for (const timer of this.textTimers.values()) clearTimeout(timer);
    this.textTimers.clear();
  }

  /** Every filter param removed and the list back on its first page. */
  private clearedFilters(): Params {
    const cleared: Params = { search: '', [OUTCOME_PARAM]: null, from: null, to: null, page: '1' };
    for (const key of [...RANGE_PARAMS, ...GUILD_ONLY_PARAMS]) {
      cleared[key] = null;
    }
    return cleared;
  }

  private dateParam(key: 'from' | 'to'): string {
    const raw = this.params().get(key) ?? '';
    return DATE_ONLY.test(raw) ? raw : '';
  }

  protected formatDate(isoDate: string): string {
    return new Date(isoDate).toLocaleString(this.translate.locale());
  }

  protected formatAmount(value: number): string {
    return value.toLocaleString(this.translate.locale());
  }

  protected formatCompact(value: number): string {
    return Intl.NumberFormat(this.translate.locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(
      value,
    );
  }

  protected formatDuration(row: BattleListRow): string {
    const endedAt = this.isFight(row) ? row.ended_at : row.end_time;
    if (!endedAt) return this.t('battles.duration_unknown');
    const ms = new Date(endedAt).getTime() - new Date(this.rowStartTime(row)).getTime();
    if (!Number.isFinite(ms) || ms <= 0) return this.t('battles.duration_unknown');
    return `${Math.max(1, Math.round(ms / 60000))}m`;
  }

  protected isBattle(row: BattleListRow): row is BattleSummary {
    return 'battle_id' in row;
  }

  protected isFight(row: BattleListRow): row is FightListItem {
    return !this.isBattle(row);
  }

  protected rowId(row: BattleListRow): number {
    return this.isFight(row) ? row.id : row.battle_id;
  }

  protected rowStartTime(row: BattleListRow): string {
    return this.isFight(row) ? row.started_at : row.start_time;
  }

  protected rowOutcome(row: BattleListRow): { label: string; type: BattleOutcomeType } {
    const type = this.isBattle(row) ? (row.outcome ?? 'unknown') : row.outcome.outcome;
    return { label: this.t(battleOutcomeLabel(type)), type };
  }

  /** Victory and defeat carry colour; a draw or an unknown result is neutral, never a loss. */
  protected outcomeTone(outcome: BattleOutcomeType): 'success' | 'error' | 'neutral' {
    switch (outcome) {
      case 'victory':
        return 'success';
      case 'defeat':
        return 'error';
      default:
        return 'neutral';
    }
  }

  protected battleDeaths(battle: BattleSummary): number {
    return battle.guilds.reduce((sum, guild) => sum + guild.deaths, 0);
  }

  /** wins / (wins + losses) of the loaded fights; "—" when none was decided. */
  protected winRateLabel(): string {
    const stats = this.scopeStats();
    const rate = winRatePercent(stats.victories, stats.defeats);
    return rate === null ? '—' : `${Math.round(rate)}%`;
  }

  private updateQuery(changes: Params): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: changes,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private startRefreshTimer(): void {
    if (!isPlatformBrowser(this.platformId)) return;

    const timerId = window.setInterval(() => {
      const nextSeconds = this.secondsUntilRefresh() - 1;
      if (nextSeconds > 0) {
        this.secondsUntilRefresh.set(nextSeconds);
        return;
      }
      this.resetRefreshTimer();
      void this.load();
    }, 1000);

    this.destroyRef.onDestroy(() => window.clearInterval(timerId));
  }

  private resetRefreshTimer(): void {
    this.secondsUntilRefresh.set(BATTLE_REFRESH_INTERVAL_SECONDS);
  }

  private formatCountdown(totalSeconds: number): string {
    const safeSeconds = Math.max(0, totalSeconds);
    const minutes = Math.floor(safeSeconds / 60);
    const seconds = safeSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }

  /** Every battle or fight matching the current tab, search, outcome and sort, for the CSV export. */
  protected readonly exportAll = (): Promise<readonly BattleListRow[]> =>
    fetchAllPages((page, limit) => {
      const { path, params } = this.listRequest(page, limit);
      return firstValueFrom(this.api.get<PaginatedData<BattleListRow>>(path, params));
    });

  /** Endpoint and query params for the current tab; `page` and `limit` vary per call. */
  private listRequest(
    page: number,
    limit: number,
  ): { path: string; params: Record<string, string | number | boolean> } {
    const isGuildTab = this.tab() === 'guild';
    const path = isGuildTab ? 'api/fights' : 'api/battles/me';
    const query = this.query();
    // No `min_players` on the guild tab: a fight whose battles have no stored snapshot yet
    // reports 0 players, and the filter used to hide those fights entirely.
    const params: Record<string, string | number | boolean> = { page, limit };
    if (query.search.trim()) {
      params['search'] = query.search.trim();
    }
    if (query.sort) {
      params['sort'] = query.sort.columnKey === 'time' ? 'start_time' : query.sort.columnKey;
      params['order'] = query.sort.direction;
    }
    const outcome = this.outcome();
    if (outcome) {
      params['outcome'] = outcome;
    }
    // Whole UTC days, inclusive on both ends.
    if (this.fromDate()) {
      params['from'] = `${this.fromDate()}T00:00:00Z`;
    }
    if (this.toDate()) {
      params['to'] = `${this.toDate()}T23:59:59Z`;
    }
    const ranges = this.ranges();
    for (const key of RANGE_PARAMS) {
      if (ranges[key] !== '') {
        params[key] = Number(ranges[key]);
      }
    }
    if (isGuildTab) {
      if (this.participant()) {
        params['participant'] = this.participant();
      }
      const ownId = this.mine() ? this.auth.profile()?.user_id : undefined;
      if (ownId !== undefined) {
        params['participant_user_id'] = ownId;
      }
      if (this.guild()) {
        params['guild'] = this.guild();
      }
      if (this.eventLink()) {
        params['has_event'] = this.eventLink() === 'yes';
      }
      if (this.review()) {
        params['needs_review'] = true;
      }
    }
    return { path, params };
  }

  private async load(): Promise<void> {
    const generation = ++this.loadGeneration;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const isGuildTab = this.tab() === 'guild';
      const query = this.query();
      const { path, params } = this.listRequest(query.page, query.pageSize);
      if (isGuildTab) {
        const response = await firstValueFrom(
          this.api.get<PaginatedData<FightListItem>>(path, params),
        );
        if (generation !== this.loadGeneration) return;
        this.battles.set(response.items);
        this.totalItems.set(response.total_items);
        this.scopeStats.set(buildGuildScopeStats(response.items));
      } else {
        const response = await firstValueFrom(
          this.api.get<PaginatedData<BattleSummary>>(path, params),
        );
        if (generation !== this.loadGeneration) return;
        this.battles.set(response.items);
        this.totalItems.set(response.total_items);
        // The server sends the caller's own line with each battle: no request per battle.
        this.scopeStats.set(buildPersonalScopeStats(response.items));
      }
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      this.loadFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      if (generation === this.loadGeneration) {
        this.loading.set(false);
      }
    }
  }

  private emptyScopeStats(): BattleScopeStats {
    return emptyScopeStats();
  }
}
