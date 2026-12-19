import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  LeaderboardEntry as BoardEntry,
  PaginatedData,
  ProgressionLeaderboardEntry,
  ProgressionPassView,
  ProgressionSeasonView,
  ReportLeaderboards,
  ReportOperations,
  ReportOverview,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Select, type SelectOption } from '../../shared/components/select/select';
import type { TranslationKey } from '../../i18n/en';
import { SETTINGS_URL } from '../settings/profile-routes';
import { SeasonBoard } from './season-board';
import { SeasonEarnCard } from './season-earn-card';
import { SeasonHero } from './season-hero';
import { type BoardRow, rivalFor } from './season-pass';

/** Identifier matching every supported Intel leaderboard. */
type IntelLeaderboardKey =
  | 'payout'
  | 'deaths'
  | 'kills'
  | 'attendance'
  | 'killfame'
  | 'deathfame'
  | 'siphoned';

type LeaderboardKey = IntelLeaderboardKey | 'season';

const INTEL_KEYS: readonly IntelLeaderboardKey[] = [
  'kills',
  'killfame',
  'attendance',
  'payout',
  'deaths',
  'siphoned',
  'deathfame',
];

/** Single row in any leaderboard: a labelled performer and their metric. */
interface LeaderboardEntry {
  readonly userId: number | null;
  readonly name: string;
  readonly value: number;
  /** Season level, on the Season XP board only. */
  readonly level?: number | null;
}

/** Static descriptor of a board: its label, hint and unit. */
interface LeaderboardTab {
  readonly key: LeaderboardKey;
  readonly labelKey: TranslationKey;
  readonly hintKey: TranslationKey;
  /** Translation key for the value's unit label shown next to each figure. */
  readonly unitKey: TranslationKey;
}

/** Which board backs each category. */
const BOARD_FOR_TAB: Record<IntelLeaderboardKey, (b: ReportLeaderboards) => BoardEntry[]> = {
  payout: (b) => b.split_earnings,
  deaths: (b) => b.silver_lost,
  kills: (b) => b.kills,
  attendance: (b) => b.attendance,
  killfame: (b) => b.kill_fame,
  deathfame: (b) => b.death_fame,
  siphoned: (b) => b.siphoned,
};

/** Loading state held per leaderboard so switching category feels instant after first load. */
interface TabState {
  readonly entries: ReadonlyArray<LeaderboardEntry>;
  readonly isLoading: boolean;
  readonly hasError: boolean;
}

const LOADING_STATE: TabState = { entries: [], isLoading: true, hasError: false };
const ERROR_STATE: TabState = { entries: [], isLoading: false, hasError: true };

/**
 * Season (`/season`): the season name with the time left, the caller's hero (level ring, season
 * XP, pace, guild position and rank), the leaderboard as a podium plus list with a category
 * picker, how XP is earned, the season totals, and a link to the Guild Pass (`/pass`).
 *
 * Intel boards and the report are scoped to the active season's window. When no season is known
 * the backend default (the last 30 days) applies, and the page says so.
 */
@Component({
  selector: 'app-season-overview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EmptyState,
    ErrorState,
    Icon,
    Loading,
    RouterLink,
    SeasonBoard,
    SeasonEarnCard,
    SeasonHero,
    Select,
  ],
  template: `
    <header class="season-head">
      <div class="season-head__text">
        @if (timeline(); as tl) {
          <p class="ends" [class.ends--live]="tl.isLive">
            <app-icon name="calendar" size="0.875rem" />
            @if (tl.isLive) {
              @if (tl.daysRemaining > 1) {
                {{ t('season.hero.endsIn', { days: tl.daysRemaining }) }}
              } @else {
                {{ t('season.hero.endsInHours', { hours: tl.hoursRemaining }) }}
              }
            } @else if (tl.isUpcoming) {
              {{ t('season.hero.startsIn', { days: tl.daysRemaining }) }}
            } @else {
              {{ t('season.hero.endedAgo', { date: tl.endFormatted }) }}
            }
          </p>
        }
        <h1 class="season-title">{{ activeSeason()?.name || t('season.hero.noActive') }}</h1>
        @if (timeline(); as tl) {
          <p class="season-dates">{{ tl.startFormatted }} – {{ tl.endFormatted }}</p>
        } @else {
          <p class="season-dates">{{ t('season.hero.noActiveDesc') }}</p>
        }
      </div>
      <button
        type="button"
        class="btn btn--ghost btn--sm"
        [disabled]="refreshing()"
        (click)="reloadAll()"
      >
        <app-icon name="refresh" size="0.875rem" />
        {{ t('common.refreshNow') }}
      </button>
    </header>

    @if (showAlbionNotice()) {
      <div class="notice" role="note">
        <app-icon name="link" size="1rem" class="notice__icon" />
        <div class="notice__body">
          <p class="notice__title">{{ t('season.albion.title') }}</p>
          <p class="hint">{{ t('season.albion.body') }}</p>
        </div>
        <a class="btn btn--tonal btn--sm" [routerLink]="settingsUrl">{{ t('season.albion.action') }}</a>
      </div>
    }

    @if (passState() === 'loading') {
      <app-loading variant="detail" [label]="t('common.loading')" />
    } @else if (passState() === 'error') {
      <app-error-state
        [message]="t('season.pass.loadError')"
        [retryLabel]="t('common.retry')"
        (retry)="reloadPass()"
      />
    } @else if (pass(); as p) {
      @if (p.season) {
        <app-season-hero [pass]="p" [rival]="rival()" />
      }
    }

    <div class="season-grid">
      <section class="board" aria-labelledby="rankings-heading">
        <div class="board__head">
          <h2 id="rankings-heading" class="board__title">{{ t('season.board.title') }}</h2>
          <div class="board__picker">
            <app-select
              size="sm"
              [options]="categoryOptions()"
              [value]="activeTab()"
              [ariaLabel]="t('season.board.category')"
              (valueChange)="selectTab($event)"
            />
          </div>
        </div>
        <p class="hint">
          {{ t(activeTabDef().hintKey) }}
          @if (activeTab() !== 'season') {
            {{ t('season.period.showing', { period: periodText() }) }}
          }
        </p>

        @if (activeState().isLoading) {
          <app-loading variant="table" [label]="t('common.loading')" />
        } @else if (activeState().hasError) {
          <app-error-state
            [message]="t('common.error')"
            [retryLabel]="t('common.retry')"
            (retry)="reloadActive()"
          />
        } @else if (activeEntries().length === 0) {
          <app-empty-state icon="chart" [message]="emptyMessage()" [hint]="emptyHint()" />
        } @else {
          <app-season-board
            [rows]="rankedRows()"
            [meId]="meId()"
            [unit]="unitLabel()"
            [label]="t(activeTabDef().labelKey)"
          />
        }
      </section>

      <aside class="season-side" [attr.aria-label]="t('season.side.label')">
        @if (pass(); as p) {
          <app-season-earn-card [rates]="p.rates" [multiplier]="p.me.multiplier" />
        }

        <section class="totals" aria-labelledby="season-totals-heading">
          <h2 id="season-totals-heading" class="totals__title">{{ t('season.totals.title') }}</h2>
          @if (summaryLoading()) {
            <app-loading variant="summary" [label]="t('common.loading')" />
          } @else {
            <dl class="totals__grid">
              <div class="total">
                <dt>{{ t('season.totals.members') }}</dt>
                <dd class="num">{{ activeParticipantsCount() }}</dd>
              </div>
              <div class="total">
                <dt>{{ t('season.totals.xp') }}</dt>
                <dd class="num">{{ formatCompact(totalSeasonXp()) }}</dd>
              </div>
              <div class="total">
                <dt>{{ t('season.totals.battles') }}</dt>
                <dd class="num">{{ totalBattlesCount() }}</dd>
              </div>
              <div class="total">
                <dt>{{ t('season.totals.fame') }}</dt>
                <dd class="num">{{ formatCompact(totalFameGained()) }}</dd>
              </div>
            </dl>
            <p class="hint">{{ t('season.period.showing', { period: periodText() }) }}</p>
          }
        </section>
      </aside>
    </div>

    @if (passState() === 'ready' && pass()?.season) {
      <div class="pass-link">
        <app-icon name="trophy" size="1.125rem" class="pass-link__icon" />
        <div class="notice__body">
          <p class="notice__title">{{ t('season.passLink.title') }}</p>
          <p class="hint">{{ t('season.passLink.body') }}</p>
        </div>
        <a class="btn btn--soft btn--sm" routerLink="/pass">{{ t('season.passLink.action') }}</a>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 2.5rem;
        min-width: 0;
        color: var(--color-text);
      }

      p,
      h1,
      h2,
      dl,
      dd {
        margin: 0;
      }

      .season-head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: 1rem;
      }

      .season-head__text {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 0.75rem;
        min-width: 0;
      }

      .ends {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.375rem 0.75rem;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
        font-weight: 700;
      }

      .ends--live {
        background: var(--color-warning-container);
        color: var(--color-warning);
      }

      .season-title {
        font-size: var(--ui-text-2xl);
        font-weight: 800;
        line-height: 1.1;
        letter-spacing: -0.01em;
        overflow-wrap: anywhere;
      }

      .season-dates {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
      }

      .notice {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
        padding: 1rem 1.25rem;
        border-radius: var(--radius-lg);
        background: var(--color-info-container);
      }

      .notice__icon {
        flex-shrink: 0;
        color: var(--color-info);
      }

      .notice__body {
        flex: 1 1 12rem;
        min-width: 0;
      }

      .pass-link {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem 1rem;
        padding: 1.25rem 1.5rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }

      .pass-link__icon {
        flex-shrink: 0;
        color: var(--color-warning);
      }

      .notice__title {
        font-size: var(--ui-text-md);
        font-weight: 700;
      }

      .season-grid {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 2.5rem;
      }

      @media (min-width: 64rem) {
        .season-grid {
          grid-template-columns: minmax(0, 1fr) 22.5rem;
          align-items: start;
        }
      }

      .board {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        min-width: 0;
      }

      .board__head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }

      .board__title {
        font-size: var(--ui-text-xl);
        font-weight: 700;
      }

      .board__picker {
        width: 13rem;
        max-width: 100%;
      }

      .season-side {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        min-width: 0;
      }

      .totals {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding: 1.75rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }

      .totals__title {
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
      }

      .totals__grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 1rem;
      }

      .total {
        display: flex;
        flex-direction: column-reverse;
        gap: 0.125rem;
      }

      .total dt {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .total dd {
        font-size: var(--ui-text-stat, 1.75rem);
        font-weight: 800;
        line-height: 1.2;
      }

      @media (max-width: 40rem) {
        .season-title {
          font-size: var(--ui-text-xl);
        }
      }
    `,
  ],
})
export class SeasonOverview {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly intel = inject(IntelService);
  private readonly translate = inject(TranslateService);

  protected readonly settingsUrl = SETTINGS_URL;

  /** Active season retrieved from backend. */
  protected readonly activeSeason = signal<ProgressionSeasonView | null>(null);

  /** The caller's Guild Pass: season, track, rates and their place on it. */
  protected readonly pass = signal<ProgressionPassView | null>(null);

  /** Load state of the pass, independent of the boards. */
  protected readonly passState = signal<'loading' | 'error' | 'ready'>('loading');

  /** Overview combat data from guild report if accessible. */
  protected readonly reportOverview = signal<ReportOverview | null>(null);

  /** Roster/attendance/event-count data from the same guild report, used as a fallback source. */
  protected readonly reportOperations = signal<ReportOperations | null>(null);

  /** Total participant count recorded for season XP. */
  protected readonly seasonTotalCount = signal<number>(0);

  protected readonly tabs: ReadonlyArray<LeaderboardTab> = [
    {
      key: 'season',
      labelKey: 'season.tabs.season',
      hintKey: 'leaderboards.hint.season',
      unitKey: 'leaderboards.unit.xp',
    },
    {
      key: 'kills',
      labelKey: 'season.tabs.kills',
      hintKey: 'leaderboards.hint.kills',
      unitKey: 'leaderboards.unit.kills',
    },
    {
      key: 'killfame',
      labelKey: 'season.tabs.killfame',
      hintKey: 'leaderboards.hint.killfame',
      unitKey: 'leaderboards.unit.fame',
    },
    {
      key: 'attendance',
      labelKey: 'season.tabs.attendance',
      hintKey: 'leaderboards.hint.attendance',
      unitKey: 'leaderboards.unit.events',
    },
    {
      key: 'payout',
      labelKey: 'season.tabs.payout',
      hintKey: 'leaderboards.hint.payout',
      unitKey: 'leaderboards.unit.silver',
    },
    {
      key: 'deaths',
      labelKey: 'season.tabs.deaths',
      hintKey: 'leaderboards.hint.deaths',
      unitKey: 'leaderboards.unit.silver',
    },
    {
      key: 'siphoned',
      labelKey: 'season.tabs.siphoned',
      hintKey: 'leaderboards.hint.siphoned',
      unitKey: 'leaderboards.unit.silver',
    },
    {
      key: 'deathfame',
      labelKey: 'season.tabs.deathfame',
      hintKey: 'leaderboards.hint.deathfame',
      unitKey: 'leaderboards.unit.fame',
    },
  ];

  /**
   * Categories the caller is allowed to see. Siphoned balances are guild financial data, so that
   * board only appears for members holding `siphoned.view`.
   */
  protected readonly visibleTabs = computed<ReadonlyArray<LeaderboardTab>>(() =>
    this.tabs.filter((tab) => tab.key !== 'siphoned' || this.auth.hasPermission('siphoned.view')),
  );

  protected readonly categoryOptions = computed<SelectOption[]>(() =>
    this.visibleTabs().map((tab) => ({ value: tab.key, label: this.t(tab.labelKey) })),
  );

  /** Every board starts loading so a category picked early shows a skeleton, not "no activity". */
  private readonly stateByTab = signal<Record<LeaderboardKey, TabState>>({
    season: LOADING_STATE,
    kills: LOADING_STATE,
    killfame: LOADING_STATE,
    attendance: LOADING_STATE,
    payout: LOADING_STATE,
    deaths: LOADING_STATE,
    siphoned: LOADING_STATE,
    deathfame: LOADING_STATE,
  });

  private readonly loadedIntel = signal(false);
  private readonly loadedSeason = signal(false);

  /** In-flight guard for the header refresh button; also blocks a double-click race. */
  protected readonly refreshing = signal(false);
  /** Bumped on every `loadSeason`/`loadIntel` call so a superseded batch's results are discarded. */
  private seasonGeneration = 0;
  private intelGeneration = 0;

  /** Active category, defaults to Season XP. */
  protected readonly activeTab = signal<LeaderboardKey>('season');

  protected readonly activeTabDef = computed<LeaderboardTab>(
    () => this.tabs.find((tab) => tab.key === this.activeTab()) ?? this.tabs[0],
  );

  protected readonly activeState = computed<TabState>(() => this.stateByTab()[this.activeTab()]);

  protected readonly activeEntries = computed<ReadonlyArray<LeaderboardEntry>>(
    () => this.activeState().entries,
  );

  protected readonly unitLabel = computed<string>(() => this.t(this.activeTabDef().unitKey));

  /** The viewer's local user id, to mark their place on the boards. */
  protected readonly meId = computed<number | null>(() => this.auth.profile?.()?.user_id ?? null);

  /** Battle XP needs a linked character; only worth saying while battles pay XP. */
  protected readonly showAlbionNotice = computed(() => {
    const pass = this.pass();
    return !!pass && !pass.me.albion_linked && pass.rates.fight_attendance > 0;
  });

  /**
   * Window the Intel boards and report cover: the active season, once it is
   * known. Null means the backend default (the last 30 days) applies.
   */
  protected readonly intelWindow = computed<{ from: string; to: string } | null>(() => {
    const season = this.activeSeason();
    return season?.starts_at && season.ends_at
      ? { from: season.starts_at, to: season.ends_at }
      : null;
  });

  /** Human-readable period the Intel figures cover, for hints and empty states. */
  protected readonly periodText = computed<string>(() => {
    const seasonWindow = this.intelWindow();
    const timeline = this.timeline();
    if (!seasonWindow || !timeline) {
      return this.t('season.period.recent');
    }
    return this.t('season.period.range', {
      from: timeline.startFormatted,
      to: timeline.endFormatted,
    });
  });

  /** Computed timeline dates, remaining time, and live status. */
  protected readonly timeline = computed(() => {
    const s = this.activeSeason();
    if (!s || !s.starts_at || !s.ends_at) {
      return null;
    }
    const start = new Date(s.starts_at).getTime();
    const end = new Date(s.ends_at).getTime();
    if (isNaN(start) || isNaN(end)) {
      return null;
    }
    const now = Date.now();
    const isLive = s.is_active && now >= start && now <= end;
    const isUpcoming = now < start;
    const msRemaining = Math.max(0, (isUpcoming ? start : end) - now);
    const daysRemaining = Math.ceil(msRemaining / (1000 * 60 * 60 * 24));
    const hoursRemaining = Math.ceil(msRemaining / (1000 * 60 * 60));
    const formatOptions: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };
    return {
      startFormatted: new Date(s.starts_at).toLocaleDateString(undefined, formatOptions),
      endFormatted: new Date(s.ends_at).toLocaleDateString(undefined, formatOptions),
      isLive,
      isUpcoming,
      daysRemaining,
      hoursRemaining,
    };
  });

  /** Total Season XP accumulated across all players. */
  protected readonly totalSeasonXp = computed<number>(() => {
    const seasonEntries = this.stateByTab().season.entries;
    return seasonEntries.reduce((acc, row) => acc + (row.value || 0), 0);
  });

  /** Count of active guild participants recorded across season & activity boards. */
  protected readonly activeParticipantsCount = computed<number>(() => {
    const seasonEntries = this.stateByTab().season.entries;
    const attendanceEntries = this.stateByTab().attendance.entries;
    const killsEntries = this.stateByTab().kills.entries;
    return Math.max(
      seasonEntries.length,
      attendanceEntries.length,
      killsEntries.length,
      this.seasonTotalCount(),
    );
  });

  /** Total battles fought over the Intel window. */
  protected readonly totalBattlesCount = computed<number>(() => {
    const rep = this.reportOverview();
    if (rep && rep.fights !== undefined && rep.fights > 0) {
      return rep.fights;
    }
    // Fallback: the attendance board is per-player attendance counts, so
    // summing it overcounts every event by however many members showed up.
    // `events_total` from the same guild report is the actual distinct count.
    const ops = this.reportOperations();
    if (ops && ops.events_total !== undefined) {
      return ops.events_total;
    }
    return 0;
  });

  /** Total fame gained by guild members over the Intel window. */
  protected readonly totalFameGained = computed<number>(() => {
    const rep = this.reportOverview();
    if (rep && rep.kill_fame !== undefined && rep.kill_fame > 0) {
      return rep.kill_fame;
    }
    const killFameEntries = this.stateByTab().killfame.entries;
    return killFameEntries.reduce((acc, row) => acc + (row.value || 0), 0);
  });

  /** The totals wait for the season and Intel boards together. */
  protected readonly summaryLoading = computed<boolean>(
    () => this.stateByTab().season.isLoading || this.stateByTab().kills.isLoading,
  );

  protected readonly rankedRows = computed<BoardRow[]>(() =>
    this.activeEntries().map((entry, index) => ({
      rank: index + 1,
      userId: entry.userId,
      name: entry.name,
      value: entry.value,
      level: entry.level ?? null,
    })),
  );

  /** The place above the viewer on the Season XP board, for the hero. */
  protected readonly rival = computed(() => {
    const rows: BoardRow[] = this.stateByTab().season.entries.map((entry, index) => ({
      rank: index + 1,
      userId: entry.userId,
      name: entry.name,
      value: entry.value,
    }));
    return rivalFor(rows, this.meId());
  });

  /** Empty copy says what is missing and why, with the period it was checked against. */
  protected readonly emptyMessage = computed<string>(() =>
    this.activeTab() === 'season'
      ? this.t('season.empty.season')
      : this.t('season.empty.intel', { period: this.periodText() }),
  );

  protected readonly emptyHint = computed<string>(() =>
    this.activeTab() === 'season'
      ? this.t('season.empty.seasonHint')
      : this.t('season.empty.intelHint'),
  );

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    // Intel boards are scoped to the season window, so they wait for the
    // season to resolve rather than racing it.
    void this.loadSeason().then(() => this.loadIntel());
  }

  protected selectTab(key: string): void {
    if (!this.tabs.some((tab) => tab.key === key)) {
      return;
    }
    if (this.activeTab() === key) {
      return;
    }
    this.activeTab.set(key as LeaderboardKey);
  }

  protected reloadAll(): void {
    // Guards the button and prevents a double-click from racing two batches.
    if (this.refreshing()) {
      return;
    }
    this.refreshing.set(true);
    void this.loadSeason({ force: true })
      .then(() => this.loadIntel({ force: true }))
      .finally(() => this.refreshing.set(false));
  }

  /** Retries a failed pass load; the season board shares the request batch. */
  protected reloadPass(): void {
    this.passState.set('loading');
    void this.loadSeason({ force: true });
  }

  protected reloadActive(): void {
    if (this.activeTab() === 'season') {
      void this.loadSeason({ force: true });
      return;
    }
    // Retry a single failed board without disturbing the other, already-loaded boards.
    void this.loadIntel({ force: true, only: this.activeTab() as IntelLeaderboardKey });
  }

  protected formatCompact(value: number): string {
    if (value >= 1_000_000_000) {
      return (value / 1_000_000_000).toFixed(1).replace(/\.0$/, '') + 'B';
    }
    if (value >= 1_000_000) {
      return (value / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
    }
    if (value >= 1_000) {
      return (value / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
    }
    return value.toLocaleString();
  }

  /** Loads the season XP board, season configuration, and member progression snapshot. */
  private async loadSeason(opts: { force?: boolean } = {}): Promise<void> {
    if (!opts.force && this.loadedSeason()) {
      return;
    }
    const generation = ++this.seasonGeneration;
    this.patchState('season', LOADING_STATE);
    // Keep the loaded pass on screen during a refresh; only a first load shows the skeleton.
    if (!this.pass()) {
      this.passState.set('loading');
    }
    try {
      const [seasonsRes, passRes, leaderboardRes] = await Promise.allSettled([
        firstValueFrom(this.api.get<ProgressionSeasonView[]>('api/progression/seasons')),
        firstValueFrom(this.api.get<ProgressionPassView>('api/progression/pass')),
        firstValueFrom(
          this.api.get<PaginatedData<ProgressionLeaderboardEntry>>('api/progression/leaderboard', {
            page: 1,
            limit: 100,
          }),
        ),
      ]);
      // A newer call to loadSeason() has since started; let its own batch win.
      if (generation !== this.seasonGeneration) {
        return;
      }

      if (seasonsRes.status === 'fulfilled') {
        const seasons = seasonsRes.value ?? [];
        const active = seasons.find((s) => s.is_active) ?? seasons[0] ?? null;
        this.activeSeason.set(active);
      }

      if (passRes.status === 'fulfilled' && passRes.value) {
        const pass = passRes.value;
        this.pass.set(pass);
        this.passState.set('ready');
        if (!this.activeSeason() && pass.season) {
          this.activeSeason.set(pass.season);
        }
      } else {
        this.passState.set('error');
      }

      if (leaderboardRes.status === 'fulfilled') {
        const data = leaderboardRes.value;
        this.seasonTotalCount.set(data?.total_items ?? (data?.items ?? []).length);
        this.patchState('season', {
          entries: (data?.items ?? []).map((row) => ({
            userId: row.user_id ?? null,
            name: row.username,
            value: row.xp,
            level: row.level ?? null,
          })),
          isLoading: false,
          hasError: false,
        });
        this.loadedSeason.set(true);
      } else {
        this.patchState('season', ERROR_STATE);
        this.loadedSeason.set(false);
      }
    } catch {
      if (generation !== this.seasonGeneration) {
        return;
      }
      this.patchState('season', ERROR_STATE);
      this.passState.set('error');
      this.loadedSeason.set(false);
    }
  }

  /**
   * Loads intel category boards and summary metrics for the season window.
   * Pass `only` to retry a single failed board without flipping the other,
   * already-loaded boards back to a loading/error state.
   */
  private async loadIntel(
    opts: { force?: boolean; only?: IntelLeaderboardKey } = {},
  ): Promise<void> {
    if (!opts.force && this.loadedIntel()) {
      return;
    }
    const generation = ++this.intelGeneration;
    const targetKeys: readonly IntelLeaderboardKey[] = opts.only ? [opts.only] : INTEL_KEYS;
    for (const key of targetKeys) {
      this.patchState(key, LOADING_STATE);
    }
    const seasonWindow = this.intelWindow();
    try {
      const [boardsRes, reportRes] = await Promise.allSettled([
        firstValueFrom(this.intel.leaderboards(seasonWindow?.from, seasonWindow?.to)),
        firstValueFrom(this.intel.report(seasonWindow?.from, seasonWindow?.to)),
      ]);
      // A newer call to loadIntel() has since started; let its own batch win.
      if (generation !== this.intelGeneration) {
        return;
      }

      if (boardsRes.status === 'fulfilled') {
        const boards = boardsRes.value;
        // The API returns every board in one payload: a scoped retry still
        // gets fresh data for all boards, it just doesn't reset the others'
        // state to loading/error around the request.
        for (const key of INTEL_KEYS) {
          this.patchState(key, {
            entries: (BOARD_FOR_TAB[key](boards) ?? []).map((row) => ({
              userId: row.user_id ?? null,
              name: row.username,
              value: row.value,
            })),
            isLoading: false,
            hasError: false,
          });
        }
        this.loadedIntel.set(true);
      } else {
        for (const key of targetKeys) {
          this.patchState(key, ERROR_STATE);
        }
        this.loadedIntel.set(false);
      }

      if (reportRes.status === 'fulfilled') {
        this.reportOverview.set(reportRes.value?.overview ?? null);
        this.reportOperations.set(reportRes.value?.operations ?? null);
      }
    } catch {
      if (generation !== this.intelGeneration) {
        return;
      }
      for (const key of targetKeys) {
        this.patchState(key, ERROR_STATE);
      }
      this.loadedIntel.set(false);
    }
  }

  private patchState(key: LeaderboardKey, next: TabState): void {
    this.stateByTab.update((map) => ({ ...map, [key]: next }));
  }
}

/** Backward compatibility alias. */
export { SeasonOverview as Leaderboards };
