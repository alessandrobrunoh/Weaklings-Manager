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

import type {
  EventRosterView,
  EventStatus,
  EventView,
  PaginatedData,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { roleLabelKey, type ObservedRole } from '../../shared/components/role-tag/role-tag';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { downloadCsv, toCsv } from '../../shared/utils/csv';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import {
  dayOffset,
  digestRoster,
  eventInstant,
  forEachLimited,
  groupByDay,
  mergeByInstant,
  type RoleNeed,
  type RosterDigest,
} from './events-agenda';

/** The list's views: the three segments, plus the archive reached from the header menu. */
export type EventsView = 'upcoming' | 'mine' | 'past' | 'archived';

const SEGMENTS: readonly Exclude<EventsView, 'archived'>[] = ['upcoming', 'mine', 'past'];
const HISTORY_PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 300;
/** Roster snapshots fetched at once for the fill and "you're in" lines. */
const ROSTER_CONCURRENCY = 4;
const OPEN_STATUSES: readonly EventStatus[] = ['scheduled', 'live'];

type RowTone = 'cta' | 'live' | 'flash' | 'cancelled' | 'muted' | 'default';
type TagTone = 'primary' | 'success' | 'info' | 'special' | 'muted';

interface RowTag {
  readonly label: string;
  readonly tone: TagTone;
}

type RowStatus =
  | { readonly kind: 'seated'; readonly detail: string }
  | { readonly kind: 'waiting'; readonly detail: string }
  | { readonly kind: 'needs'; readonly needs: readonly RoleNeed[]; readonly going: string }
  | { readonly kind: 'full'; readonly going: string }
  | { readonly kind: 'text'; readonly label: string }
  | { readonly kind: 'none' };

type RowAction = 'signup' | 'bring' | 'waitlist' | 'view' | 'reopen' | 'open';

interface AgendaRow {
  readonly event: EventView;
  readonly time: string;
  readonly tone: RowTone;
  readonly tags: readonly RowTag[];
  readonly byline: string;
  readonly status: RowStatus;
  readonly action: RowAction;
  readonly actionLabel: string;
  readonly mine: boolean;
  readonly dim: boolean;
  readonly menu: readonly MenuItem[];
}

interface AgendaGroup {
  readonly key: string;
  readonly label: string;
  readonly today: boolean;
  readonly rows: readonly AgendaRow[];
}

/**
 * Events list: an agenda of rows grouped by day, with Upcoming / My events / Past segments.
 *
 * Each upcoming row reads its event's roster snapshot to show the member's own spot, the open
 * seats per role and the fill; posting an event lives on its own page (`/events/new`).
 */
@Component({
  selector: 'app-events',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Dialog,
    EmptyState,
    ErrorState,
    Icon,
    Loading,
    Menu,
    PageHeader,
    RouterLink,
    Tabs,
  ],
  host: { class: 'events-page' },
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .ev-head-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem 1.25rem;
    }
    .ev-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-block-end: 1.5rem;
    }
    .ev-toolbar__title {
      margin: 0;
      font-size: var(--ui-text-lg, 1.125rem);
      font-weight: 700;
      color: var(--color-text-heading, var(--color-text));
    }
    .ev-search {
      inline-size: min(100%, 22rem);
    }
    .ev-agenda {
      display: grid;
      gap: 2.5rem;
    }
    .ev-day {
      display: grid;
      gap: 0.75rem;
      margin: 0;
    }
    .ev-day__label {
      margin: 0;
      font-size: 0.9375rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      color: var(--color-text-tertiary);
    }
    .ev-day__label--today {
      color: var(--color-primary);
    }
    .ev-day__list {
      display: grid;
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    /* One event row: time, type stripe, title, status, action. */
    .ev-row {
      display: grid;
      grid-template-columns: auto 4px minmax(0, 1fr);
      align-items: center;
      gap: 0.75rem 1rem;
      padding: 1rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
      box-shadow: inset 0 0 0 1px transparent;
    }
    .ev-row--mine {
      box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-success) 35%, transparent);
    }
    .ev-row__time {
      min-inline-size: 3.5rem;
      font-size: 1.25rem;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      color: var(--color-text);
    }
    .ev-row__stripe {
      align-self: stretch;
      min-block-size: 2.75rem;
      border-radius: var(--radius-xs);
      background: var(--color-special);
    }
    .ev-row--cta .ev-row__stripe { background: var(--color-primary); }
    .ev-row--live .ev-row__stripe { background: var(--color-success); }
    .ev-row--flash .ev-row__stripe { background: var(--color-info); }
    .ev-row--cancelled .ev-row__stripe,
    .ev-row--muted .ev-row__stripe { background: var(--color-border); }
    .ev-row__main {
      display: grid;
      gap: 0.375rem;
      min-inline-size: 0;
    }
    .ev-row__title-line {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.25rem 0.625rem;
      min-inline-size: 0;
    }
    .ev-row__title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }
    .ev-row__title a {
      color: var(--color-text);
      text-decoration: none;
    }
    .ev-row__title a:hover {
      text-decoration: underline;
    }
    .ev-row__title a:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .ev-tag {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      font-size: 0.8125rem;
      font-weight: 600;
      white-space: nowrap;
    }
    .ev-tag--primary { color: var(--color-primary); }
    .ev-tag--success { color: var(--color-success); }
    .ev-tag--info { color: var(--color-info); }
    .ev-tag--special { color: var(--color-special); }
    .ev-tag--muted { color: var(--color-text-tertiary); }
    .ev-tag__dot {
      inline-size: 0.4375rem;
      block-size: 0.4375rem;
      border-radius: 50%;
      background: currentColor;
    }
    .ev-row__byline {
      margin: 0;
      font-size: 0.875rem;
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .ev-row__status,
    .ev-row__actions {
      grid-column: 3;
    }
    .ev-row__status {
      display: grid;
      gap: 0.375rem;
      min-inline-size: 0;
      font-size: 0.875rem;
      font-weight: 500;
      color: var(--color-text-secondary);
    }
    .ev-row__status:empty {
      display: none;
    }
    .ev-status-line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.75rem;
      margin: 0;
    }
    .ev-status-strong {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      font-weight: 700;
    }
    .ev-status-strong--success { color: var(--color-success); }
    .ev-status-strong--warning { color: var(--color-warning); }
    .ev-status-strong--muted { color: var(--color-text-secondary); }
    .ev-needs {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .ev-need {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      font-weight: 600;
      color: var(--ev-role, var(--color-text-secondary));
    }
    .ev-need__dot {
      inline-size: 0.5rem;
      block-size: 0.5rem;
      border-radius: 50%;
      background: currentColor;
    }
    .ev-need--tank { --ev-role: var(--role-tank); }
    .ev-need--healer { --ev-role: var(--role-healer); }
    .ev-need--support { --ev-role: var(--role-support); }
    .ev-need--dps { --ev-role: var(--role-dps); }
    .ev-need--brawler { --ev-role: var(--role-brawler); }
    .ev-need--battle_mount { --ev-role: var(--role-bm); }
    .ev-row__actions {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .ev-row--dim .ev-row__time,
    .ev-row--dim .ev-row__title a {
      color: var(--color-text-secondary);
    }
    @media (min-width: 56rem) {
      .ev-row {
        grid-template-columns: 4.5rem 4px minmax(0, 1fr) minmax(0, 18.75rem) minmax(9.5rem, auto);
        gap: 1.5rem;
        padding: 1.25rem 1.5rem;
      }
      .ev-row__time {
        font-size: 1.375rem;
      }
      .ev-row__status {
        grid-column: 4;
      }
      .ev-row__status:empty {
        display: grid;
      }
      .ev-row__actions {
        grid-column: 5;
        justify-content: flex-end;
      }
    }

    .ev-archive-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 1rem;
    }
    .ev-more {
      display: flex;
      justify-content: center;
      margin-block-start: 1.5rem;
    }
  `,
  template: `
    <app-page-header
      [title]="t('events.title')"
      [subtitle]="t('events.subtitle')"
      [menuItems]="headerMenu()"
      (menuSelect)="onHeaderMenu($event)"
    >
      <div pageActions class="ev-head-actions">
        @if (canCreate()) {
          <a class="btn btn--primary" routerLink="/events/new">
            <app-icon name="plus" size="1.125rem" />
            {{ t('events.new') }}
          </a>
        }
        <app-tabs
          variant="segmented"
          [ariaLabel]="t('events.list.viewLabel')"
          [options]="segments()"
          [active]="view()"
          (activeChange)="setView($event)"
        />
      </div>
    </app-page-header>

    @if (view() === 'past' || view() === 'archived') {
      <div class="ev-toolbar">
        @if (view() === 'archived') {
          <div class="ev-archive-bar">
            <h2 class="ev-toolbar__title">{{ t('events.archived') }}</h2>
            <button type="button" class="btn btn--ghost btn--sm" (click)="setView('upcoming')">
              <app-icon name="chevron-left" size="0.875rem" />
              {{ t('events.list.backToUpcoming') }}
            </button>
          </div>
        }
        <div class="ev-search">
          <label class="sr-only" for="events-search">{{ t('events.searchLabel') }}</label>
          <input
            id="events-search"
            class="input"
            type="search"
            autocomplete="off"
            [placeholder]="t('events.searchPlaceholder')"
            [value]="search()"
            (input)="onSearchInput($event)"
          />
        </div>
      </div>
    }

    @if (loading()) {
      <app-loading variant="lines" [rows]="4" [label]="t('common.loading')" />
    } @else if (loadFailed()) {
      <app-error-state
        [message]="t('common.error')"
        [retryLabel]="t('common.retry')"
        (retry)="load()"
      />
    } @else if (groups().length === 0) {
      @if (view() === 'mine' && rostersLoading()) {
        <app-loading variant="lines" [rows]="2" [label]="t('common.loading')" />
      } @else {
        <app-empty-state icon="calendar" [message]="emptyCopy().message" [hint]="emptyCopy().hint" />
      }
    } @else {
      <div class="ev-agenda">
        @for (group of groups(); track group.key) {
          <section class="ev-day" [attr.aria-labelledby]="'ev-day-' + group.key">
            <h2
              class="ev-day__label"
              [class.ev-day__label--today]="group.today"
              [id]="'ev-day-' + group.key"
            >
              {{ group.label }}
            </h2>
            <ul class="ev-day__list">
              @for (row of group.rows; track row.event.id) {
                <li
                  class="ev-row"
                  [class]="'ev-row--' + row.tone"
                  [class.ev-row--mine]="row.mine"
                  [class.ev-row--dim]="row.dim"
                  [attr.data-event-id]="row.event.id"
                >
                  <time class="ev-row__time" [attr.datetime]="instant(row.event)">{{ row.time }}</time>
                  <span class="ev-row__stripe" aria-hidden="true"></span>
                  <div class="ev-row__main">
                    <div class="ev-row__title-line">
                      <h3 class="ev-row__title">
                        <a [routerLink]="['/events', row.event.id]">{{ row.event.title }}</a>
                      </h3>
                      @for (tag of row.tags; track tag.label) {
                        <span class="ev-tag" [class]="'ev-tag--' + tag.tone">
                          @if (tag.tone === 'success') {
                            <span class="ev-tag__dot" aria-hidden="true"></span>
                          }
                          {{ tag.label }}
                        </span>
                      }
                    </div>
                    @if (row.byline) {
                      <p class="ev-row__byline">{{ row.byline }}</p>
                    }
                  </div>
                  <div class="ev-row__status">
                    @switch (row.status.kind) {
                      @case ('seated') {
                        <p class="ev-status-line">
                          <span class="ev-status-strong ev-status-strong--success">
                            <app-icon name="check" size="1rem" />
                            {{ t('events.list.youreIn') }}
                          </span>
                        </p>
                        <p class="ev-status-line">{{ statusDetail(row.status) }}</p>
                      }
                      @case ('waiting') {
                        <p class="ev-status-line">
                          <span class="ev-status-strong ev-status-strong--warning">
                            <app-icon name="check" size="1rem" />
                            {{ t('events.list.waiting') }}
                          </span>
                        </p>
                        <p class="ev-status-line">{{ statusDetail(row.status) }}</p>
                      }
                      @case ('needs') {
                        <ul class="ev-needs" [attr.aria-label]="t('events.list.needsLabel')">
                          @for (need of needsOf(row.status); track need.role) {
                            <li class="ev-need" [class]="'ev-need--' + need.role">
                              <span class="ev-need__dot" aria-hidden="true"></span>
                              {{ needLabel(need) }}
                            </li>
                          }
                        </ul>
                        <p class="ev-status-line">{{ goingOf(row.status) }}</p>
                      }
                      @case ('full') {
                        <p class="ev-status-line">
                          <span class="ev-status-strong ev-status-strong--muted">{{ t('events.list.full') }}</span>
                        </p>
                        <p class="ev-status-line">{{ goingOf(row.status) }}</p>
                      }
                      @case ('text') {
                        <p class="ev-status-line">{{ textOf(row.status) }}</p>
                      }
                    }
                  </div>
                  <div class="ev-row__actions">
                    @switch (row.action) {
                      @case ('signup') {
                        <a class="btn btn--primary" [routerLink]="['/events', row.event.id]">
                          {{ row.actionLabel }}
                        </a>
                      }
                      @case ('reopen') {
                        <button
                          type="button"
                          class="btn btn--soft"
                          [disabled]="reopening()"
                          (click)="requestUncancel(row.event)"
                        >
                          {{ row.actionLabel }}
                        </button>
                      }
                      @case ('waitlist') {
                        <a class="btn btn--ghost" [routerLink]="['/events', row.event.id]">
                          {{ row.actionLabel }}
                        </a>
                      }
                      @case ('view') {
                        <a class="btn btn--ghost" [routerLink]="['/events', row.event.id]">
                          {{ row.actionLabel }}
                        </a>
                      }
                      @default {
                        <a class="btn btn--soft" [routerLink]="['/events', row.event.id]">
                          {{ row.actionLabel }}
                        </a>
                      }
                    }
                    @if (row.menu.length > 0) {
                      <app-menu
                        [items]="row.menu"
                        [label]="t('events.list.rowMenu', { title: row.event.title })"
                        (itemSelect)="onRowMenu(row.event, $event)"
                      />
                    }
                  </div>
                </li>
              }
            </ul>
          </section>
        }
      </div>

      @if (hasMoreHistory()) {
        <div class="ev-more">
          <button
            type="button"
            class="btn btn--soft"
            [disabled]="loadingMore()"
            [attr.aria-busy]="loadingMore() ? 'true' : null"
            (click)="loadMore()"
          >
            {{ loadingMore() ? t('common.loading') : t('events.list.loadMore') }}
          </button>
        </div>
      }
    }

    @if (pendingArchive()) {
      <app-dialog [title]="t('events.archive')" size="sm" (closed)="cancelArchive()">
        <p>{{ t('events.detail.confirm_delete') }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="cancelArchive()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--danger"
            [disabled]="archiving()"
            (click)="confirmArchive()"
          >
            {{ t('events.archive') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (pendingUncancel()) {
      <app-dialog [title]="t('events.uncancel')" size="sm" (closed)="cancelUncancel()">
        <p>{{ t('events.detail.confirm_uncancel') }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="cancelUncancel()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--primary"
            [disabled]="reopening()"
            (click)="confirmUncancel()"
          >
            {{ t('events.uncancel') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Events {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly view = signal<EventsView>(
    parseView(this.route.snapshot.queryParamMap.get('view')),
  );
  protected readonly search = signal(this.route.snapshot.queryParamMap.get('search') ?? '');

  /** Live, scheduled and future cancelled events, soonest first (Upcoming and My events). */
  protected readonly upcoming = signal<EventView[]>([]);
  /** Past or archived events, newest first, one page at a time. */
  protected readonly history = signal<EventView[]>([]);
  private readonly historyPage = signal(1);
  private readonly historyPages = signal(0);
  protected readonly loading = signal(false);
  protected readonly loadingMore = signal(false);
  protected readonly loadFailed = signal(false);
  /** Roster digest per event id; a row without one simply shows no fill line. */
  protected readonly digests = signal<ReadonlyMap<number, RosterDigest>>(new Map());
  protected readonly rostersLoading = signal(false);

  protected readonly pendingArchive = signal<EventView | null>(null);
  protected readonly pendingUncancel = signal<EventView | null>(null);
  protected readonly archiving = signal(false);
  protected readonly reopening = signal(false);

  /** Bumped on every load so late responses of an earlier view are dropped. */
  private generation = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly segments = computed<readonly TabOption[]>(() => {
    this.translate.dict();
    return SEGMENTS.map((id) => ({ id, label: this.t(`events.list.view.${id}`) }));
  });

  protected readonly headerMenu = computed<readonly MenuItem[]>(() => {
    this.translate.dict();
    return [
      { id: 'refresh', label: this.t('common.refreshNow'), icon: 'refresh', disabled: this.loading() },
      {
        id: 'archived',
        label: this.view() === 'archived' ? this.t('events.list.backToUpcoming') : this.t('events.showArchived'),
        icon: 'package',
      },
      { id: 'export', label: this.t('dataTable.exportCsv'), icon: 'list', separatorBefore: true },
    ];
  });

  /** Events of the current view, in display order. */
  protected readonly visibleEvents = computed<readonly EventView[]>(() => {
    switch (this.view()) {
      case 'upcoming':
        return this.upcoming();
      case 'mine': {
        const userId = this.auth.profile()?.user_id;
        const digests = this.digests();
        return this.upcoming().filter(
          (event) =>
            Boolean(digests.get(event.id)?.mine) ||
            (userId !== undefined && !event.is_link && event.created_by === userId),
        );
      }
      default:
        return this.history();
    }
  });

  protected readonly groups = computed<readonly AgendaGroup[]>(() => {
    this.translate.dict();
    const today = new Date();
    const digests = this.digests();
    return groupByDay(this.visibleEvents()).map((day) => {
      const offset = dayOffset(day.date, today);
      return {
        key: day.key,
        label: this.dayLabel(day.date, offset, today),
        today: offset === 0,
        rows: day.events.map((event) => this.toRow(event, digests.get(event.id))),
      };
    });
  });

  protected readonly hasMoreHistory = computed(
    () =>
      (this.view() === 'past' || this.view() === 'archived') &&
      this.historyPage() < this.historyPages(),
  );

  protected readonly emptyCopy = computed<{ message: string; hint: string }>(() => {
    this.translate.dict();
    if (this.search().trim() && (this.view() === 'past' || this.view() === 'archived')) {
      return { message: this.t('events.emptyTitle'), hint: this.t('events.emptyHint') };
    }
    switch (this.view()) {
      case 'mine':
        return { message: this.t('events.list.empty.mine'), hint: this.t('events.list.empty.mineHint') };
      case 'past':
        return { message: this.t('events.list.empty.past'), hint: this.t('events.list.empty.pastHint') };
      case 'archived':
        return { message: this.t('events.list.empty.archived'), hint: this.t('events.list.empty.archivedHint') };
      default:
        return {
          message: this.t('events.list.empty.upcoming'),
          hint: this.t(this.canCreate() ? 'events.list.empty.upcomingHintCreate' : 'events.list.empty.upcomingHint'),
        };
    }
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.cancelSearchTimer());
    void this.load();
  }

  /** True when the current user can post a new event. */
  protected canCreate(): boolean {
    return this.auth.hasPermission('events.create');
  }

  /** True when the current user can archive, restore or reopen the given event. */
  protected canManage(event: EventView): boolean {
    // A link's creator id belongs to the owning tenant; the owner checks authority on the request.
    if (event.is_link) return this.auth.hasPermission('events.manage');
    return (
      this.auth.hasPermission('events.manage') ||
      event.created_by === this.auth.profile()?.user_id
    );
  }

  protected instant(event: EventView): string {
    return eventInstant(event);
  }

  protected setView(id: string): void {
    const next = parseView(id);
    if (next === this.view()) {
      return;
    }
    const needsReload = isHistoryView(next) || isHistoryView(this.view()) || this.upcoming().length === 0;
    this.view.set(next);
    if (!isHistoryView(next)) {
      this.cancelSearchTimer();
      this.search.set('');
    }
    this.syncUrl();
    if (needsReload) {
      void this.load();
    }
  }

  protected onSearchInput(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
    this.cancelSearchTimer();
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.syncUrl();
      void this.load();
    }, SEARCH_DEBOUNCE_MS);
  }

  protected onHeaderMenu(id: string): void {
    if (id === 'refresh') {
      void this.load();
    } else if (id === 'archived') {
      this.setView(this.view() === 'archived' ? 'upcoming' : 'archived');
    } else if (id === 'export') {
      void this.exportCsv();
    }
  }

  protected onRowMenu(event: EventView, id: string): void {
    if (id === 'archive') {
      this.pendingArchive.set(event);
    } else if (id === 'unarchive') {
      void this.unarchiveEvent(event);
    }
  }

  /** Loads the current view from scratch. */
  async load(): Promise<void> {
    const generation = ++this.generation;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      if (isHistoryView(this.view())) {
        const page = await this.fetchHistoryPage(1);
        if (generation !== this.generation) return;
        this.history.set(page.items);
        this.historyPage.set(1);
        this.historyPages.set(page.totalPages);
      } else {
        const events = await this.fetchUpcoming();
        if (generation !== this.generation) return;
        this.upcoming.set(events);
        void this.loadDigests(events, generation);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.loadFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      if (generation === this.generation) {
        this.loading.set(false);
      }
    }
  }

  protected async loadMore(): Promise<void> {
    const generation = this.generation;
    const next = this.historyPage() + 1;
    this.loadingMore.set(true);
    try {
      const page = await this.fetchHistoryPage(next);
      if (generation !== this.generation) return;
      this.history.update((events) => mergeByInstant([events, page.items], 'desc'));
      this.historyPage.set(next);
      this.historyPages.set(page.totalPages);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.loadingMore.set(false);
    }
  }

  protected cancelArchive(): void {
    this.pendingArchive.set(null);
  }

  protected async confirmArchive(): Promise<void> {
    const target = this.pendingArchive();
    if (!target) return;
    this.archiving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/events/${target.id}/archive`, {}));
      this.pendingArchive.set(null);
      this.toasts.success(this.t('events.archiveSuccess'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.archiving.set(false);
    }
  }

  protected requestUncancel(event: EventView): void {
    this.pendingUncancel.set(event);
  }

  protected cancelUncancel(): void {
    this.pendingUncancel.set(null);
  }

  protected async confirmUncancel(): Promise<void> {
    const target = this.pendingUncancel();
    if (!target) return;
    this.reopening.set(true);
    try {
      await firstValueFrom(this.api.post(`api/events/${target.id}/uncancel`, {}));
      this.pendingUncancel.set(null);
      this.toasts.success(this.t('events.uncancelSuccess'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.reopening.set(false);
    }
  }

  protected async unarchiveEvent(event: EventView): Promise<void> {
    this.archiving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/events/${event.id}/unarchive`, {}));
      this.toasts.success(this.t('events.unarchiveSuccess'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.archiving.set(false);
    }
  }

  // Template narrowing helpers: `@switch` does not narrow a union inside the cases.
  protected statusDetail(status: RowStatus): string {
    return status.kind === 'seated' || status.kind === 'waiting' ? status.detail : '';
  }

  protected needsOf(status: RowStatus): readonly RoleNeed[] {
    return status.kind === 'needs' ? status.needs : [];
  }

  protected goingOf(status: RowStatus): string {
    return status.kind === 'needs' || status.kind === 'full' ? status.going : '';
  }

  protected textOf(status: RowStatus): string {
    return status.kind === 'text' ? status.label : '';
  }

  protected needLabel(need: RoleNeed): string {
    return this.t('events.list.need', { count: need.count, role: this.roleLabel(need.role) });
  }

  private roleLabel(role: ObservedRole): string {
    return this.t(roleLabelKey(role));
  }

  private toRow(event: EventView, digest: RosterDigest | undefined): AgendaRow {
    const open = OPEN_STATUSES.includes(event.status) && !event.archived_at;
    const flash = event.event_kind === 'flash';
    const cancelled = event.status === 'cancelled';
    const manage = this.canManage(event);

    const tags: RowTag[] = [];
    if (event.status === 'live') tags.push({ label: this.t('events.status.live'), tone: 'success' });
    if (event.call_to_arms) tags.push({ label: this.t('events.call_to_arms'), tone: 'primary' });
    if (flash) tags.push({ label: this.t('events.flashMass'), tone: 'info' });
    if (event.is_link) {
      tags.push({
        label: event.source_tenant_name
          ? this.t('events.linkFrom', { name: event.source_tenant_name })
          : this.t('events.linkShared'),
        tone: 'special',
      });
    }
    if (event.archived_at) tags.push({ label: this.t('events.archived'), tone: 'muted' });

    let status: RowStatus = { kind: 'none' };
    let action: RowAction = 'view';
    if (!open) {
      status = { kind: 'text', label: this.t(statusLabelKey(event.status)) };
      action = cancelled && manage && !event.archived_at ? 'reopen' : 'view';
    } else if (flash) {
      status = { kind: 'text', label: this.t('events.list.flashSignup') };
      action = 'open';
    } else if (digest?.mine) {
      const mine = digest.mine;
      status =
        mine.state === 'seated'
          ? { kind: 'seated', detail: `${this.roleLabel(mine.role)} · ${mine.build}` }
          : { kind: 'waiting', detail: mine.build };
      action = 'bring';
    } else if (digest) {
      const going = this.goingLabel(digest);
      status = digest.full ? { kind: 'full', going } : { kind: 'needs', needs: digest.needs, going };
      action = digest.full ? 'waitlist' : 'signup';
    } else {
      action = 'signup';
    }

    const menu: MenuItem[] = [];
    if (manage) {
      menu.push(
        event.archived_at
          ? { id: 'unarchive', label: this.t('events.unarchive'), icon: 'refresh' }
          : { id: 'archive', label: this.t('events.archive'), icon: 'package', danger: true },
      );
    }

    return {
      event,
      time: this.formatTime(eventInstant(event)),
      tone: cancelled ? 'cancelled' : !open ? 'muted' : event.status === 'live' ? 'live' : event.call_to_arms ? 'cta' : flash ? 'flash' : 'default',
      tags,
      byline: this.byline(event),
      status,
      action,
      actionLabel: this.t(ACTION_LABELS[action]),
      mine: Boolean(open && digest?.mine),
      dim: cancelled || (open && Boolean(digest?.full) && !digest?.mine),
      menu,
    };
  }

  private goingLabel(digest: RosterDigest): string {
    return digest.seats > 0
      ? this.t('events.list.going', { going: digest.going, seats: digest.seats })
      : this.t('events.list.goingCount', { going: digest.going });
  }

  private byline(event: EventView): string {
    const name = event.created_by_username;
    if (event.comp_name && name) {
      return this.t('events.list.byline', { comp: event.comp_name, name });
    }
    if (name) {
      return this.t('events.list.bylineCreator', { name });
    }
    return event.comp_name ?? '';
  }

  private formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString(this.translate.locale(), {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  }

  private dayLabel(date: Date, offset: number, today: Date): string {
    if (offset === 0) return this.t('events.list.today');
    if (offset === 1) return this.t('events.list.tomorrow');
    if (offset === -1) return this.t('events.list.yesterday');
    const options: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric' };
    if (Math.abs(offset) > 6) options.month = 'long';
    if (date.getFullYear() !== today.getFullYear()) options.year = 'numeric';
    const label = date.toLocaleDateString(this.translate.locale(), options);
    return label.charAt(0).toLocaleUpperCase(this.translate.locale()) + label.slice(1);
  }

  /** Live and scheduled events plus cancelled ones still ahead, soonest first. */
  private async fetchUpcoming(): Promise<EventView[]> {
    const now = new Date().toISOString();
    const all = (params: Record<string, string>) =>
      fetchAllPages((page, limit) =>
        firstValueFrom(
          this.api.get<PaginatedData<EventView>>('api/events', {
            page,
            limit,
            sort: 'start_time_utc',
            order: 'asc',
            ...params,
          }),
        ),
      );
    const [live, scheduled, cancelled] = await Promise.all([
      all({ status: 'live' }),
      all({ status: 'scheduled' }),
      all({ status: 'cancelled', date_from: now }),
    ]);
    return mergeByInstant([live, scheduled, cancelled], 'asc');
  }

  private historyParams(page: number, limit: number) {
    const archived = this.view() === 'archived';
    return {
      page,
      limit,
      sort: 'start_time_utc',
      order: 'desc',
      search: this.search().trim() || undefined,
      archived: archived ? 'true' : undefined,
      // Past: everything that already started; the still-open ones are Upcoming's.
      date_to: archived ? undefined : new Date().toISOString(),
    };
  }

  private async fetchHistoryPage(page: number): Promise<{ items: EventView[]; totalPages: number }> {
    const data = await firstValueFrom(
      this.api.get<PaginatedData<EventView>>('api/events', this.historyParams(page, HISTORY_PAGE_SIZE)),
    );
    return { items: this.dropOpenFromPast(data.items), totalPages: data.total_pages };
  }

  private dropOpenFromPast(events: readonly EventView[]): EventView[] {
    return this.view() === 'archived'
      ? [...events]
      : events.filter((event) => !OPEN_STATUSES.includes(event.status));
  }

  /** Fetches the roster of every open, comp-based event for its fill and "you're in" lines. */
  private async loadDigests(events: readonly EventView[], generation: number): Promise<void> {
    const targets = events.filter(
      (event) => OPEN_STATUSES.includes(event.status) && event.event_kind !== 'flash' && event.comp_id !== null,
    );
    const userId = this.auth.profile()?.user_id;
    const digests = new Map<number, RosterDigest>();
    this.rostersLoading.set(true);
    await forEachLimited(targets, ROSTER_CONCURRENCY, async (event) => {
      try {
        const roster = await firstValueFrom(
          this.api.get<EventRosterView>(`api/events/${event.id}/roster`),
        );
        digests.set(event.id, digestRoster(roster, userId));
      } catch {
        // The row stays usable without its fill line.
      }
    });
    if (generation === this.generation) {
      this.digests.set(digests);
      this.rostersLoading.set(false);
    }
  }

  private async exportCsv(): Promise<void> {
    try {
      const events = isHistoryView(this.view())
        ? this.dropOpenFromPast(
            await fetchAllPages((page, limit) =>
              firstValueFrom(
                this.api.get<PaginatedData<EventView>>('api/events', this.historyParams(page, limit)),
              ),
            ),
          )
        : this.visibleEvents();
      const headers = [
        this.t('events.table.event'),
        this.t('events.table.date'),
        this.t('events.create.mass'),
        this.t('events.table.composition'),
        this.t('events.table.status'),
        this.t('events.call_to_arms'),
      ];
      const rows = events.map((event) => [
        event.title,
        eventInstant(event),
        event.mass_time_utc ?? '',
        event.comp_name ?? '',
        this.t(statusLabelKey(event.status)),
        event.call_to_arms ? this.t('common.yes') : this.t('common.no'),
      ]);
      downloadCsv(`events-${this.view()}.csv`, toCsv(headers, rows));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  private syncUrl(): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        view: this.view() === 'upcoming' ? null : this.view(),
        search: this.search().trim() || null,
      },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private cancelSearchTimer(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
  }
}

const ACTION_LABELS: Readonly<Record<RowAction, TranslationKey>> = {
  signup: 'events.list.signUp',
  bring: 'events.list.whatToBring',
  waitlist: 'events.list.waitlist',
  view: 'common.view',
  reopen: 'events.uncancel',
  open: 'common.open',
};

function parseView(value: string | null): EventsView {
  return value === 'mine' || value === 'past' || value === 'archived' ? value : 'upcoming';
}

function isHistoryView(view: EventsView): boolean {
  return view === 'past' || view === 'archived';
}

function statusLabelKey(status: EventStatus): TranslationKey {
  switch (status) {
    case 'scheduled':
      return 'events.status.scheduled';
    case 'live':
      return 'events.status.live';
    case 'stopped':
      return 'events.status.stopped';
    case 'auto_stopped':
      return 'events.status.auto_stopped';
    case 'cancelled':
      return 'events.status.cancelled';
  }
}
