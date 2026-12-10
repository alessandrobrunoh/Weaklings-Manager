import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  SetTabOccupancyRequest,
  SplitIsland,
  SplitIslandTab,
  SplitTabOpenSplit,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { SplitGlyph } from './split-glyph';
import { locationKind } from './split-location';
import { formatShortAge } from './split-steps';

type OccupancyFilter = 'all' | 'free' | 'occupied';

/** How a tab reads on its card. */
export type TabState = 'free' | 'busy' | 'stale';

/**
 * `free`: nothing stored. `busy`: an open split sits in it. `stale`: marked occupied with no open
 * split (the loot was sold or paid out by hand), so it can probably be freed. An API that does
 * not list the open splits never makes a tab stale.
 */
export function tabState(tab: Pick<SplitIslandTab, 'occupied' | 'open_splits'>): TabState {
  if (!tab.occupied) return 'free';
  return tab.open_splits !== undefined && tab.open_splits.length === 0 ? 'stale' : 'busy';
}

/**
 * Tabs page (`/tabs`): every loot tab of the guild, grouped by location (city islands first,
 * then hideouts), each card saying whether the tab is free, which open split sits in it, or that
 * it looks busy with no open split.
 *
 * A tab is occupied when a split is stored in it and freed when its last open split closes;
 * holders of `splits.tabs.manage` (or `splits.islands.manage`) flip it by hand, e.g. when the loot
 * was sold before the payout, and can free every stale tab at once. The catalog itself is edited
 * in Admin → Islands.
 */
@Component({
  selector: 'app-split-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, PageHeader, PageStack, RouterLink, SplitGlyph, Tabs],
  styles: `
    :host {
      display: block;
    }
    .tabs-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.75rem;
      padding: 0.875rem 1.25rem;
      border: 1px solid color-mix(in srgb, var(--color-warning) 40%, transparent);
      border-radius: var(--radius-lg);
      background: color-mix(in srgb, var(--color-warning) 8%, var(--color-surface));
      color: var(--color-text);
      font-size: var(--ui-text-sm);
      font-weight: 600;
    }
    .tabs-banner__icon {
      color: var(--color-warning);
    }
    .tabs-banner__text {
      flex: 1 1 16rem;
      margin: 0;
    }
    .tabs-text-btn {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.25rem 0;
      border: 0;
      background: none;
      color: var(--color-text);
      font: inherit;
      font-size: var(--ui-text-sm);
      font-weight: 700;
      cursor: pointer;
    }
    .tabs-text-btn:hover:not(:disabled) {
      text-decoration: underline;
    }
    .tabs-text-btn:disabled {
      cursor: default;
      opacity: 0.6;
    }
    .tabs-text-btn:focus-visible {
      outline: var(--focus-ring, 2px solid var(--color-primary));
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .tabs-text-btn--warning {
      color: var(--color-warning);
    }
    .tabs-text-btn--muted {
      color: var(--color-text-secondary);
      font-weight: 600;
    }

    .tabs-location {
      display: grid;
      gap: 1rem;
    }
    .tabs-location__head {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }
    .tabs-location__tile {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      width: 2.5rem;
      height: 2.5rem;
      border-radius: var(--radius-md);
      background: color-mix(in srgb, var(--color-info) 14%, transparent);
      color: var(--color-info);
    }
    .tabs-location__tile--hideout {
      background: color-mix(in srgb, var(--color-special, var(--color-iris-violet)) 14%, transparent);
      color: var(--color-special, var(--color-iris-violet));
    }
    .tabs-location__text {
      flex: 1;
      min-width: 0;
    }
    .tabs-location__title {
      margin: 0;
      overflow-wrap: anywhere;
      color: var(--color-text);
      font-size: 1.125rem;
      font-weight: 700;
    }
    .tabs-location__sub {
      margin: 0.125rem 0 0;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs);
      font-weight: 500;
    }
    .tabs-location__free {
      color: var(--color-text-muted, var(--color-text-secondary));
      font-size: var(--ui-text-sm);
      font-weight: 700;
      white-space: nowrap;
    }
    .tabs-location__free--some {
      color: var(--color-success);
    }

    .tabs-grid {
      display: grid;
      gap: 1rem;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    }
    .tab-card {
      display: grid;
      gap: 0.375rem;
      align-content: start;
      min-width: 0;
      padding: 1.25rem 1.375rem;
      border: 1px solid transparent;
      border-radius: var(--radius-xl);
      background: var(--color-surface);
    }
    .tab-card--free {
      border-color: color-mix(in srgb, var(--color-success) 40%, transparent);
      background: color-mix(in srgb, var(--color-success) 6%, var(--color-surface));
    }
    .tab-card--stale {
      border: 1px dashed color-mix(in srgb, var(--color-warning) 50%, transparent);
    }
    .tab-card__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      margin-bottom: 0.25rem;
    }
    .tab-card__name {
      margin: 0;
      overflow-wrap: anywhere;
      color: var(--color-text);
      font-size: 1.25rem;
      font-weight: 700;
    }
    .tab-card__icon {
      color: var(--color-text-muted, var(--color-text-secondary));
    }
    .tab-card--free .tab-card__icon {
      color: var(--color-success);
    }
    .tab-card--stale .tab-card__icon {
      color: var(--color-warning);
    }
    .tab-card__state {
      margin: 0;
      font-size: var(--ui-text-sm);
      font-weight: 700;
    }
    .tab-card__state--free {
      color: var(--color-success);
    }
    .tab-card__state--stale {
      color: var(--color-warning);
    }
    .tab-card__splits {
      display: grid;
      gap: 0.125rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .tab-card__split {
      overflow: hidden;
      color: var(--color-text);
      font-size: var(--ui-text-sm);
      font-weight: 700;
      text-decoration: none;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tab-card__split:hover {
      text-decoration: underline;
    }
    .tab-card__split:focus-visible {
      outline: var(--focus-ring, 2px solid var(--color-primary));
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .tab-card__meta {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs);
      font-weight: 500;
    }
    .tab-card__actions {
      display: flex;
      gap: 1rem;
      margin-top: 0.5rem;
    }
  `,
  template: `
    <app-page-header [title]="t('tabs.title')" [subtitle]="subtitle()">
      @if (canManageCatalog()) {
        <a class="btn btn--soft" routerLink="/admin/islands">
          {{ t('tabs.manageCatalog') }}
        </a>
      }
    </app-page-header>

    <app-page-stack>
      @if (staleTabs().length > 0) {
        <div class="tabs-banner" role="status">
          <app-split-glyph class="tabs-banner__icon" name="lightbulb" />
          <p class="tabs-banner__text">{{ t('tabs.staleBanner', { count: staleTabs().length }) }}</p>
          @if (canManage()) {
            <button
              type="button"
              class="tabs-text-btn tabs-text-btn--warning"
              [disabled]="freeingAll() || savingTabId() !== null"
              (click)="freeAllStale()"
            >
              {{ t('tabs.freeAll', { count: staleTabs().length }) }}
            </button>
          }
        </div>
      }

      @if (allTabs().length > 0) {
        <app-tabs
          [options]="filterOptions()"
          [active]="filter()"
          [ariaLabel]="t('tabs.filter.label')"
          (activeChange)="onFilter($event)"
        />
      }

      @if (loading()) {
        <app-loading />
      } @else if (loadFailed()) {
        <app-error-state (retry)="load()" />
      } @else if (visibleLocations().length === 0) {
        <app-empty-state
          icon="package"
          [message]="islands().length === 0 ? t('tabs.empty') : t('tabs.emptyFiltered')"
        />
      } @else {
        @for (island of visibleLocations(); track island.id) {
          <section class="tabs-location" [attr.aria-labelledby]="'tabs-location-' + island.id">
            <div class="tabs-location__head">
              <span class="tabs-location__tile" [class.tabs-location__tile--hideout]="isHideout(island)">
                <app-split-glyph [name]="isHideout(island) ? 'warehouse' : 'building'" size="1.125rem" />
              </span>
              <div class="tabs-location__text">
                <h2 class="tabs-location__title" [id]="'tabs-location-' + island.id">{{ locationTitle(island) }}</h2>
                <p class="tabs-location__sub">{{ locationSub(island) }}</p>
              </div>
              <span class="tabs-location__free" [class.tabs-location__free--some]="freeIn(island) > 0">
                {{ t('tabs.freeInLocation', { count: freeIn(island) }) }}
              </span>
            </div>
            <div class="tabs-grid">
              @for (tab of island.tabs; track tab.id) {
                @let state = stateOf(tab);
                <article
                  class="tab-card"
                  [class.tab-card--free]="state === 'free'"
                  [class.tab-card--stale]="state === 'stale'"
                  [attr.aria-labelledby]="'tab-card-' + tab.id"
                >
                  <div class="tab-card__head">
                    <h3 class="tab-card__name" [id]="'tab-card-' + tab.id">{{ tab.name }}</h3>
                    @switch (state) {
                      @case ('free') {
                        <app-split-glyph class="tab-card__icon" name="circle-check" size="1.125rem" />
                      }
                      @case ('stale') {
                        <app-icon class="tab-card__icon" name="alert" size="1.125rem" />
                      }
                      @default {
                        <app-icon class="tab-card__icon" name="lock" size="1.125rem" />
                      }
                    }
                  </div>

                  @switch (state) {
                    @case ('free') {
                      <p class="tab-card__state tab-card__state--free">{{ t('tabs.free') }}</p>
                      <p class="tab-card__meta">{{ t('tabs.readyNext') }}</p>
                    }
                    @case ('stale') {
                      <p class="tab-card__state tab-card__state--stale">{{ t('tabs.noOpenSplits') }}</p>
                    }
                    @default {
                      <p class="sr-only">{{ t('tabs.occupied') }}</p>
                      @if (openSplits(tab).length > 0) {
                        <ul class="tab-card__splits" [attr.aria-label]="t('tabs.openSplits')">
                          @for (split of openSplits(tab); track split.id) {
                            <li>
                              <a class="tab-card__split" [routerLink]="['/splits', split.id]">{{ splitLabel(split) }}</a>
                            </li>
                          }
                        </ul>
                      } @else {
                        <p class="tab-card__state">{{ t('tabs.occupied') }}</p>
                      }
                    }
                  }

                  @if (state !== 'free' && takenLabel(tab); as taken) {
                    <p class="tab-card__meta">{{ taken }}</p>
                  }

                  @if (canManage()) {
                    <div class="tab-card__actions">
                      @switch (state) {
                        @case ('stale') {
                          <button
                            type="button"
                            class="tabs-text-btn"
                            [disabled]="savingTabId() === tab.id || freeingAll()"
                            (click)="toggle(island, tab)"
                          >
                            <app-split-glyph name="lock-open" size="0.875rem" />
                            {{ t('tabs.freeIt') }}
                          </button>
                        }
                        @case ('free') {
                          <button
                            type="button"
                            class="tabs-text-btn tabs-text-btn--muted"
                            [disabled]="savingTabId() === tab.id || freeingAll()"
                            (click)="toggle(island, tab)"
                          >
                            <app-icon name="lock" size="0.875rem" />
                            {{ t('tabs.markOccupied') }}
                          </button>
                        }
                        @default {
                          <button
                            type="button"
                            class="tabs-text-btn tabs-text-btn--muted"
                            [disabled]="savingTabId() === tab.id || freeingAll()"
                            (click)="toggle(island, tab)"
                          >
                            <app-split-glyph name="lock-open" size="0.875rem" />
                            {{ t('tabs.markFree') }}
                          </button>
                        }
                      }
                    </div>
                  }
                </article>
              }
            </div>
          </section>
        }
      }
    </app-page-stack>
  `,
})
export class SplitTabs {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly islands = signal<SplitIsland[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly filter = signal<OccupancyFilter>('all');
  protected readonly savingTabId = signal<number | null>(null);
  protected readonly freeingAll = signal(false);
  private readonly fees = signal<{ city: string | null; hideout: string | null }>({
    city: null,
    hideout: null,
  });

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  private readonly isAlliance = computed(() => this.auth.profile()?.tenant_kind === 'alliance');
  protected readonly canManageCatalog = computed(
    () => !this.isAlliance() && this.auth.hasPermission('splits.islands.manage'),
  );
  protected readonly canManage = computed(
    () =>
      !this.isAlliance() &&
      (this.auth.hasPermission('splits.tabs.manage') ||
        this.auth.hasPermission('splits.islands.manage')),
  );

  protected readonly allTabs = computed(() => this.islands().flatMap((island) => island.tabs));
  private readonly occupiedCount = computed(
    () => this.allTabs().filter((tab) => tab.occupied).length,
  );

  /** Tabs marked occupied with no open split, with their location (needed to free them). */
  protected readonly staleTabs = computed(() =>
    this.islands().flatMap((island) =>
      island.tabs.filter((tab) => tabState(tab) === 'stale').map((tab) => ({ island, tab })),
    ),
  );

  protected readonly subtitle = computed(() => {
    const total = this.allTabs().length;
    const base = this.t('tabs.subtitle');
    return total === 0
      ? base
      : `${base} ${this.t('tabs.freeCount', { free: total - this.occupiedCount(), total })}`;
  });

  protected readonly filterOptions = computed<readonly TabOption[]>(() => [
    { id: 'all', label: this.t('tabs.filter.all'), count: this.allTabs().length },
    {
      id: 'free',
      label: this.t('tabs.free'),
      count: this.allTabs().length - this.occupiedCount(),
    },
    { id: 'occupied', label: this.t('tabs.occupied'), count: this.occupiedCount() },
  ]);

  /** Locations in display order (city islands, then hideouts), keeping only matching tabs. */
  protected readonly visibleLocations = computed<SplitIsland[]>(() => {
    const filter = this.filter();
    const matches = (tab: SplitIslandTab) =>
      filter === 'all' || (filter === 'occupied') === !!tab.occupied;
    return [...this.islands()]
      .sort(
        (a, b) =>
          Number(this.isHideout(a)) - Number(this.isHideout(b)) ||
          this.locationTitle(a).localeCompare(this.locationTitle(b)),
      )
      .map((island) => ({ ...island, tabs: island.tabs.filter(matches) }))
      .filter((island) => island.tabs.length > 0);
  });

  constructor() {
    void this.load();
  }

  protected onFilter(id: string): void {
    this.filter.set(id === 'free' || id === 'occupied' ? id : 'all');
  }

  protected isHideout(island: SplitIsland): boolean {
    return locationKind(island) === 'hideout';
  }

  protected stateOf(tab: SplitIslandTab): TabState {
    return tabState(tab);
  }

  /** `Fort Sterling · Guild Island` for a city island, `Weaklings HO · Mists` for a hideout. */
  protected locationTitle(island: SplitIsland): string {
    if (this.isHideout(island)) {
      const zone = island.zone?.trim();
      return zone ? `${island.name} · ${zone}` : island.name;
    }
    return island.city
      ? `${this.t(`splits.city.${island.city}` as TranslationKey)} · ${island.name}`
      : island.name;
  }

  /** `City · No fee`, `Hideout · Fee 10%`: the kind and the guild fee its splits pay. */
  protected locationSub(island: SplitIsland): string {
    const hideout = this.isHideout(island);
    const kind = this.t(hideout ? 'splits.kind.hideout' : 'splits.kind.city');
    const fees = this.fees();
    const fee = hideout ? fees.hideout : fees.city;
    if (fee === null) {
      return kind;
    }
    const value = Number(fee);
    return `${kind} · ${
      value === 0 ? this.t('tabs.noFee') : this.t('tabs.fee', { fee: value.toLocaleString() })
    }`;
  }

  /** Free tabs of a location, counted on the full list (not the filtered one). */
  protected freeIn(island: SplitIsland): number {
    const full = this.islands().find((item) => item.id === island.id) ?? island;
    return full.tabs.filter((tab) => !tab.occupied).length;
  }

  protected openSplits(tab: SplitIslandTab): readonly SplitTabOpenSplit[] {
    return tab.open_splits ?? [];
  }

  protected splitLabel(split: SplitTabOpenSplit): string {
    return split.note?.trim() || split.event_title?.trim() || this.t('splits.untitled', { id: split.id });
  }

  /** `Taken by raikiry · 9d`, or `Taken · 3d` when a split (not a person) flipped it. */
  protected takenLabel(tab: SplitIslandTab): string | null {
    if (!tab.status_changed_at) {
      return null;
    }
    const age = formatShortAge(tab.status_changed_at, this.translate.locale());
    return tab.status_changed_by_username
      ? this.t('tabs.takenBy', { name: tab.status_changed_by_username, age })
      : this.t('tabs.takenSince', { age });
  }

  protected async toggle(island: SplitIsland, tab: SplitIslandTab): Promise<void> {
    if (!this.canManage()) {
      return;
    }
    this.savingTabId.set(tab.id);
    try {
      await this.setOccupied(island, tab, !tab.occupied);
      this.toasts.success(this.t('tabs.updated'));
    } catch {
      this.toasts.error(this.t('tabs.error.update'));
    } finally {
      this.savingTabId.set(null);
    }
  }

  /** Frees every tab that is marked occupied with no open split, one request each. */
  protected async freeAllStale(): Promise<void> {
    const targets = this.staleTabs();
    if (!this.canManage() || targets.length === 0) {
      return;
    }
    this.freeingAll.set(true);
    let freed = 0;
    try {
      for (const { island, tab } of targets) {
        try {
          await this.setOccupied(island, tab, false);
          freed += 1;
        } catch {
          // Keep going; the toast below says how many were freed.
        }
      }
    } finally {
      this.freeingAll.set(false);
    }
    if (freed === targets.length) {
      this.toasts.success(this.t('tabs.freedAll', { count: freed }));
    } else {
      this.toasts.error(this.t('tabs.error.freeSome', { freed, total: targets.length }));
    }
  }

  private async setOccupied(island: SplitIsland, tab: SplitIslandTab, occupied: boolean): Promise<void> {
    const body: SetTabOccupancyRequest = { occupied };
    const updated = await firstValueFrom(
      this.api.put<SplitIsland>(`api/splits/islands/${island.id}/tabs/${tab.id}/occupancy`, body),
    );
    this.islands.update((islands) => islands.map((item) => (item.id === updated.id ? updated : item)));
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      this.islands.set(await firstValueFrom(this.api.get<SplitIsland[]>('api/splits/islands')));
    } catch {
      this.loadFailed.set(true);
      this.islands.set([]);
    } finally {
      this.loading.set(false);
    }
    try {
      const summary = await firstValueFrom(
        this.api.get<{ city_split_fee?: number | string; hideout_split_fee?: number | string }>(
          'api/splits/summary',
        ),
      );
      this.fees.set({
        city: summary.city_split_fee == null ? null : String(summary.city_split_fee),
        hideout: summary.hideout_split_fee == null ? null : String(summary.hideout_split_fee),
      });
    } catch {
      // Without the fees the location line shows only its kind.
    }
  }
}
