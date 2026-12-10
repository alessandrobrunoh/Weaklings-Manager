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
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { locationKind, locationPlace } from './split-location';

type OccupancyFilter = 'all' | 'free' | 'occupied';

/**
 * Tabs page (`/tabs`): every loot tab of the guild, grouped by location (city islands first,
 * then hideouts), with whether it is free and which open splits sit in it.
 *
 * A tab is occupied when a split is stored in it and freed when its last open split closes;
 * holders of `splits.tabs.manage` (or `splits.islands.manage`) flip it by hand, e.g. when the loot
 * was sold before the payout. The catalog itself is edited in Admin → Islands.
 */
@Component({
  selector: 'app-split-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, PageHeader, PageStack, RouterLink, SummaryBand, Tabs],
  styles: `
    .tabs-location {
      display: grid;
      gap: 0.75rem;
    }
    .tabs-location__head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.5rem;
    }
    .tabs-location__place {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs);
    }
    .tabs-grid {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
    }
    .tab-card {
      display: grid;
      gap: 0.625rem;
      align-content: start;
      padding: 0.875rem;
      border-left: 3px solid var(--color-success);
    }
    .tab-card--occupied {
      border-left-color: var(--color-warning);
    }
    .tab-card__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .tab-card__name {
      margin: 0;
      font-weight: 600;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .tab-card__splits {
      display: grid;
      gap: 0.25rem;
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: var(--ui-text-sm);
    }
    .tab-card__split {
      display: flex;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .tab-card__split a {
      color: var(--color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tab-card__meta {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs);
    }
  `,
  template: `
    <app-page-header [title]="t('tabs.title')" [subtitle]="t('tabs.subtitle')">
      @if (canManageCatalog()) {
        <a class="btn btn--outline btn--sm" routerLink="/admin/islands">
          {{ t('tabs.manageCatalog') }}
        </a>
      }
    </app-page-header>

    <app-page-stack>
      <app-summary-band [ariaLabel]="t('tabs.title')" [items]="summaryItems()" />

      <app-tabs
        [options]="filterOptions()"
        [active]="filter()"
        [ariaLabel]="t('tabs.filter.label')"
        (activeChange)="onFilter($event)"
      />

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
              <h2 class="section-title section-title--sm" [id]="'tabs-location-' + island.id">
                {{ island.name }}
              </h2>
              <span class="tabs-location__place">{{ placeLabel(island) }}</span>
              <span class="chip chip--neutral">{{ feeLabel(island) }}</span>
            </div>
            <div class="tabs-grid">
              @for (tab of island.tabs; track tab.id) {
                <article class="card tab-card" [class.tab-card--occupied]="tab.occupied">
                  <div class="tab-card__head">
                    <h3 class="tab-card__name">{{ tab.name }}</h3>
                    <span class="chip" [class.chip--warning]="tab.occupied" [class.chip--success]="!tab.occupied">
                      {{ tab.occupied ? t('tabs.occupied') : t('tabs.free') }}
                    </span>
                  </div>

                  @if (openSplits(tab).length > 0) {
                    <ul class="tab-card__splits" [attr.aria-label]="t('tabs.openSplits')">
                      @for (split of openSplits(tab); track split.id) {
                        <li class="tab-card__split">
                          <a [routerLink]="['/splits', split.id]">{{ splitLabel(split) }}</a>
                          <span class="num">{{ formatAmount(split.estimated_market_value) }}</span>
                        </li>
                      }
                    </ul>
                  } @else {
                    <p class="tab-card__meta">{{ t('tabs.noOpenSplits') }}</p>
                  }

                  @if (changedLabel(tab); as changed) {
                    <p class="tab-card__meta">{{ changed }}</p>
                  }

                  @if (canManage()) {
                    <button
                      type="button"
                      class="btn btn--sm"
                      [class.btn--tonal]="tab.occupied"
                      [class.btn--outline]="!tab.occupied"
                      [disabled]="savingTabId() === tab.id"
                      (click)="toggle(island, tab)"
                    >
                      <app-icon [name]="tab.occupied ? 'check' : 'package'" size="0.875rem" />
                      {{ tab.occupied ? t('tabs.markFree') : t('tabs.markOccupied') }}
                    </button>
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

  private readonly allTabs = computed(() => this.islands().flatMap((island) => island.tabs));
  private readonly occupiedCount = computed(
    () => this.allTabs().filter((tab) => tab.occupied).length,
  );

  protected readonly summaryItems = computed<readonly SummaryItem[]>(() => [
    { label: this.t('tabs.summary.total'), value: this.allTabs().length },
    {
      label: this.t('tabs.free'),
      value: this.allTabs().length - this.occupiedCount(),
      tone: 'success',
    },
    { label: this.t('tabs.occupied'), value: this.occupiedCount(), tone: 'warning' },
    { label: this.t('tabs.summary.locations'), value: this.islands().length },
  ]);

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
          Number(locationKind(a) === 'hideout') - Number(locationKind(b) === 'hideout') ||
          this.placeLabel(a).localeCompare(this.placeLabel(b)) ||
          a.name.localeCompare(b.name),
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

  protected placeLabel(island: SplitIsland): string {
    return locationPlace(this.t, island);
  }

  protected feeLabel(island: SplitIsland): string {
    const fees = this.fees();
    const fee = locationKind(island) === 'hideout' ? fees.hideout : fees.city;
    return fee === null
      ? this.t(locationKind(island) === 'hideout' ? 'splits.kind.hideout' : 'splits.kind.city')
      : this.t('tabs.fee', { fee: Number(fee).toLocaleString() });
  }

  protected openSplits(tab: SplitIslandTab): readonly SplitTabOpenSplit[] {
    return tab.open_splits ?? [];
  }

  protected splitLabel(split: SplitTabOpenSplit): string {
    return split.note?.trim() || split.event_title?.trim() || this.t('splits.untitled', { id: split.id });
  }

  protected changedLabel(tab: SplitIslandTab): string | null {
    if (!tab.status_changed_at) {
      return null;
    }
    const when = new Date(tab.status_changed_at).toLocaleString(undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
    });
    return tab.status_changed_by_username
      ? this.t('tabs.changedBy', { name: tab.status_changed_by_username, date: when })
      : this.t('tabs.changedAuto', { date: when });
  }

  protected formatAmount(value: number | string): string {
    return Number(value).toLocaleString();
  }

  protected async toggle(island: SplitIsland, tab: SplitIslandTab): Promise<void> {
    if (!this.canManage()) {
      return;
    }
    this.savingTabId.set(tab.id);
    try {
      const body: SetTabOccupancyRequest = { occupied: !tab.occupied };
      const updated = await firstValueFrom(
        this.api.put<SplitIsland>(
          `api/splits/islands/${island.id}/tabs/${tab.id}/occupancy`,
          body,
        ),
      );
      this.islands.update((islands) =>
        islands.map((item) => (item.id === updated.id ? updated : item)),
      );
      this.toasts.success(this.t('tabs.updated'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.savingTabId.set(null);
    }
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
      // The fee chips fall back to the location kind.
    }
  }
}
