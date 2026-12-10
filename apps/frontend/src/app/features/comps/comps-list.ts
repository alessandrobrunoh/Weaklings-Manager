import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  CompDetail,
  CompPerformanceView,
  CompSummary,
  CreateCompRequest,
  PaginatedData,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { ownershipListParams, type OwnershipScope } from '../../shared/data/ownership-scope';
import { canChangeAuthored } from './comp-access';
import { categoryTone, relativeAge, weaponPreview, type WeaponPreview } from './comp-card-model';
import { COMP_PILL_STYLES, roleColorVar, roleIcon } from './comp-styles';
import {
  activeFilterCount,
  compareGroups,
  compMatches,
  groupVersions,
  LIST_FETCH_LIMIT,
  NO_FILTERS,
  roleMixOf,
  winRateOf,
  type CompTypeFilter,
  type ListFilters,
  type ListSort,
  type RoleCount,
  type VersionGroup,
} from './comps-list-model';
import { ListArchiveDialog } from './list-archive-dialog';
import { ListFilterBar, type FilterCategory } from './list-filter-bar';

/** Simultaneous per-card requests (detail and performance); keeps a long list from flooding the API. */
const ENRICH_CONCURRENCY = 6;
const SKELETON_CARDS = [0, 1, 2, 3];

/** What a card shows beyond the list payload, from the composition's detail. */
interface CardDetail {
  readonly mix: readonly RoleCount[];
  readonly preview: WeaponPreview;
}

/** Sort choices of the card grid, as `key-direction`. */
const SORT_OPTIONS = ['name-asc', 'updated-desc', 'size-desc', 'size-asc', 'author-asc'] as const;
type SortOption = (typeof SORT_OPTIONS)[number];

const SORT_LABEL_KEYS: Readonly<Record<SortOption, TranslationKey>> = {
  'name-asc': 'compCards.sort.name',
  'updated-desc': 'compCards.sort.newest',
  'size-desc': 'compCards.sort.largest',
  'size-asc': 'compCards.sort.smallest',
  'author-asc': 'compCards.sort.author',
};

/**
 * The compositions grid (`/comps`).
 *
 * Style (category) pills with counts over a grid of cards, one per composition (its newest
 * version): name, style and player pills, a role mix bar with its legend, the builds as weapon
 * icons, and a footer with how often it was used, when it was created and an Edit link. The whole
 * card links to the composition; Clone, New variant and Archive live in the card menu. Search,
 * Mine / Everyone, type, sort and the archive sit in the filter bar under the pills.
 *
 * Role mix, weapons and usage are not in the list payload, so they are fetched per visible card
 * (two requests each, six at a time) and fill in as they arrive.
 */
@Component({
  selector: 'app-comps-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, EmptyState, ErrorState, Icon, ListArchiveDialog, ListFilterBar, Menu, Select, WeaponIcon],
  styles: [
    COMP_PILL_STYLES,
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
      }
      .cl-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 0.625rem;
      }
      .cl-pill {
        min-height: 2.375rem;
        padding: 0.5rem 1rem;
        border: 0;
        border-radius: var(--radius-pills);
        background: var(--color-surface);
        color: var(--color-text-secondary);
        font: inherit;
        font-size: 0.875rem;
        font-weight: 600;
        cursor: pointer;
      }
      .cl-pill:hover {
        color: var(--color-text);
      }
      .cl-pill[aria-pressed='true'] {
        background: var(--color-text);
        color: var(--color-bg);
      }
      .cl-pill:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .cl-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 30rem), 1fr));
        gap: 1.25rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .cl-card {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 1.125rem;
        min-width: 0;
        padding: 1.75rem;
        border-radius: var(--radius-2xl);
        background: var(--color-surface);
        transition: background-color 120ms ease;
      }
      .cl-card:hover {
        background: var(--color-surface-hover, var(--color-surface-2));
      }
      .cl-card:focus-within {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      @media (max-width: 40rem) {
        .cl-card {
          padding: 1.25rem;
        }
      }
      .cl-card--archived {
        opacity: 0.75;
      }
      .cl-top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 0.75rem;
      }
      .cl-name {
        flex: 1 1 12rem;
        min-width: 0;
        margin: 0;
        font-size: 1.375rem;
        font-weight: 800;
        line-height: 1.2;
        color: var(--color-text-heading, var(--color-text));
        overflow-wrap: anywhere;
      }
      .cl-link {
        color: inherit;
        text-decoration: none;
      }
      .cl-link:focus-visible {
        outline: none;
      }
      .cl-link::after {
        content: '';
        position: absolute;
        inset: 0;
        border-radius: inherit;
      }
      .cl-sub {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem 0.75rem;
        margin: -0.625rem 0 0;
        font-size: 0.8125rem;
        font-weight: 500;
        color: var(--color-text-muted);
      }
      .cl-sub a {
        position: relative;
        z-index: 1;
        color: var(--color-text-secondary);
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .cl-mix {
        display: flex;
        gap: 2px;
        height: 0.375rem;
      }
      .cl-mix > span {
        min-width: 0.25rem;
        border-radius: var(--radius-xs);
        background: var(--cl-role);
      }
      .cl-mix--empty {
        border-radius: var(--radius-xs);
        background: var(--color-surface-2);
      }
      .cl-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 0.375rem 1rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .cl-legend li {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        font-size: 0.875rem;
        font-weight: 500;
        color: var(--color-text-secondary);
      }
      .cl-legend app-icon {
        color: var(--cl-role);
      }
      .cl-icons {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
        min-height: 2.25rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .cl-icons app-weapon-icon {
        width: 2.25rem;
        height: 2.25rem;
        border-radius: var(--radius-sm);
      }
      .cl-more {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--color-text-muted);
      }
      .cl-foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem 1rem;
        margin-top: auto;
        padding-top: 1.125rem;
        border-top: 1px solid var(--color-border);
      }
      .cl-usage {
        font-size: 0.8125rem;
        font-weight: 500;
        color: var(--color-text-muted);
      }
      .cl-actions {
        position: relative;
        z-index: 1;
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
      }
      .cl-edit {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        min-height: 2.25rem;
        padding: 0 0.5rem;
        border-radius: var(--radius-sm);
        color: var(--color-text);
        font-size: 0.875rem;
        font-weight: 600;
        text-decoration: none;
      }
      .cl-edit:hover {
        background: var(--color-surface-2);
      }
      .cl-edit:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .cl-skel {
        display: block;
        border-radius: var(--radius-sm);
        background: var(--color-surface-2);
      }
      @media (prefers-reduced-motion: no-preference) {
        .cl-skel {
          animation: cl-pulse 1.4s ease-in-out infinite;
        }
      }
      @keyframes cl-pulse {
        50% {
          opacity: 0.5;
        }
      }
      .cl-footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        font-size: 0.875rem;
        color: var(--color-text-secondary);
      }
    `,
  ],
  template: `
    @if (pillCategories().length > 0) {
      <div class="cl-pills" role="group" [attr.aria-label]="t('compCards.stylesLabel')">
        <button
          type="button"
          class="cl-pill"
          [attr.aria-pressed]="filters().categoryId === null"
          (click)="patchFilters({ categoryId: null })"
        >
          {{ t('compCards.all', { count: categoryCounts().total }) }}
        </button>
        @for (category of pillCategories(); track category.id) {
          <button
            type="button"
            class="cl-pill"
            [attr.aria-pressed]="filters().categoryId === category.id"
            (click)="patchFilters({ categoryId: category.id })"
          >
            {{ category.name }} {{ categoryCounts().byId.get(category.id) ?? 0 }}
          </button>
        }
      </div>
    }

    <app-list-filter-bar
      [searchLabel]="t('compsList.searchLabel')"
      [searchPlaceholder]="t('compsList.searchPlaceholder')"
      [query]="filters().query"
      [scope]="scope()"
      [showCategory]="false"
      [canShowArchived]="canArchiveAny()"
      [showArchived]="showArchived()"
      [activeCount]="panelFilterCount()"
      (queryChange)="patchFilters({ query: $event })"
      (scopeChange)="setScope($event)"
      (showArchivedChange)="setShowArchived($event)"
      (clear)="clearFilters()"
    >
      <div class="filter-field">
        <span class="filter-field__label" id="cl-type-label">{{ t('compsList.type.label') }}</span>
        <app-select
          size="sm"
          ariaLabelledBy="cl-type-label"
          [options]="typeOptions()"
          [value]="filters().type"
          (valueChange)="onType($event)"
        />
      </div>
      <div class="filter-field">
        <span class="filter-field__label" id="cl-sort-label">{{ t('compCards.sort.label') }}</span>
        <app-select
          size="sm"
          ariaLabelledBy="cl-sort-label"
          [options]="sortSelectOptions()"
          [value]="sortOption()"
          (valueChange)="onSort($event)"
        />
      </div>
    </app-list-filter-bar>

    <p class="sr-only" role="status" aria-live="polite">{{ resultSummary() }}</p>

    @if (failed()) {
      <app-error-state
        [message]="t('compsList.error.load')"
        [retryLabel]="t('common.retry')"
        (retry)="reload()"
      />
    } @else if (loading()) {
      <ul class="cl-grid" aria-hidden="true">
        @for (n of skeleton; track n) {
          <li class="cl-card">
            <span class="cl-skel" style="width: 55%; height: 1.75rem"></span>
            <span class="cl-skel" style="height: 0.375rem"></span>
            <span class="cl-skel" style="width: 70%; height: 1rem"></span>
            <span class="cl-skel" style="width: 60%; height: 2.25rem"></span>
          </li>
        }
      </ul>
    } @else if (groups().length === 0) {
      @if (comps().length === 0) {
        <app-empty-state
          icon="package"
          [message]="showArchived() ? t('compsList.empty.noArchived') : t('compsList.empty.none')"
          [hint]="
            showArchived()
              ? undefined
              : scope() === 'mine'
                ? t('comps.scope.emptyMine')
                : t('compsList.empty.noneHint')
          "
        >
          @if (canCreate() && !showArchived()) {
            <button type="button" class="btn btn--primary btn--sm" (click)="createRequested.emit()">
              <app-icon name="plus" size="0.875rem" />
              {{ t('compCards.new') }}
            </button>
          }
        </app-empty-state>
      } @else {
        <app-empty-state
          icon="search"
          [message]="t('compsList.empty.noMatch')"
          [hint]="t('compsList.empty.noMatchHint')"
        >
          <button type="button" class="btn btn--soft btn--sm" (click)="clearFilters()">
            {{ t('ui.filters.clear') }}
          </button>
        </app-empty-state>
      }
    } @else {
      <ul class="cl-grid" [attr.aria-label]="t('comps.title')">
        @for (group of groups(); track group.key) {
          @let c = group.latest;
          @let detail = detailFor(c.id);
          <li class="cl-card" [class.cl-card--archived]="!!c.archived_at">
            <div class="cl-top">
              <h2 class="cl-name">
                <a class="cl-link" [routerLink]="['/comps', c.id]">{{ c.name }}</a>
              </h2>
              <span class="cp-pill" [attr.data-tone]="tone(c)">{{ c.category_name || t('comps.noCategory') }}</span>
              <span class="cp-pill">
                <app-icon name="users" size="0.875rem" />
                {{ t('compsList.playersCount', { count: c.total_quantity }) }}
              </span>
            </div>

            @if (group.older.length > 0 || c.parent_id !== null || c.archived_at) {
              <p class="cl-sub">
                @if (group.older.length > 0) {
                  <span>v{{ c.version }} · {{ olderLabel(group.older.length) }}</span>
                }
                @if (c.parent_id !== null) {
                  <span>
                    @if (parentOf(c); as parent) {
                      {{ t('compsList.variantOfPrefix') }}
                      <a [routerLink]="['/comps', parent.id]">{{ parent.name }}</a>
                    } @else {
                      {{ t('compsList.variant') }}
                    }
                  </span>
                }
                @if (c.archived_at) {
                  <span>{{ t('comps.archived') }}</span>
                }
              </p>
            }

            @if (detail === 'pending') {
              <span class="cl-skel" style="height: 0.375rem" aria-hidden="true"></span>
              <span class="cl-skel" style="width: 65%; height: 1rem" aria-hidden="true"></span>
              <span class="cl-skel" style="width: 55%; height: 2.25rem" aria-hidden="true"></span>
              <span class="sr-only">{{ t('common.loading') }}</span>
            } @else if (detail === 'error') {
              <div class="cl-mix cl-mix--empty" aria-hidden="true"></div>
              <p class="cl-usage">{{ t('compsList.roles.unavailable') }}</p>
            } @else if (detail.mix.length === 0) {
              <div class="cl-mix cl-mix--empty" aria-hidden="true"></div>
              <p class="cl-usage">{{ t('comps.noBuilds') }}</p>
            } @else {
              <div class="cl-mix" aria-hidden="true">
                @for (entry of detail.mix; track entry.role) {
                  <span [style.flex-grow]="entry.count" [style.--cl-role]="roleColor(entry.role)"></span>
                }
              </div>
              <ul class="cl-legend" [attr.aria-label]="t('compDetail.roleBreakdown')">
                @for (entry of detail.mix; track entry.role) {
                  <li [style.--cl-role]="roleColor(entry.role)">
                    <app-icon [name]="icon(entry.role)" size="0.875rem" />
                    {{ entry.count }} {{ t(roleKey(entry.role)) }}
                  </li>
                }
              </ul>
              <ul class="cl-icons" [attr.aria-label]="t('compCards.buildsLabel', { name: c.name })">
                @for (item of detail.preview.shown; track item.buildId) {
                  <li>
                    <app-weapon-icon [weaponKey]="item.weaponKey" [fallback]="glyph(item.role)" [alt]="item.name" />
                  </li>
                }
                @if (detail.preview.more > 0) {
                  <li class="cl-more">
                    <span aria-hidden="true">+{{ detail.preview.more }}</span>
                    <span class="sr-only">{{ t('compCards.moreBuilds', { count: detail.preview.more }) }}</span>
                  </li>
                }
              </ul>
            }

            <div class="cl-foot">
              <span class="cl-usage">{{ footerText(c) }}</span>
              <span class="cl-actions">
                @if (canEdit(c)) {
                  <a
                    class="cl-edit"
                    [routerLink]="['/comps', c.id]"
                    [queryParams]="{ edit: 1 }"
                    [attr.aria-label]="t('compCards.editNamed', { name: c.name })"
                  >
                    <app-icon name="edit" size="0.875rem" />
                    {{ t('compDetail.action.edit') }}
                  </a>
                }
                @if (menuItems(c).length > 0) {
                  <app-menu
                    [items]="menuItems(c)"
                    [label]="t('compsList.menu.label', { name: c.name })"
                    (itemSelect)="onMenu($event, c)"
                  />
                }
              </span>
            </div>
          </li>
        }
      </ul>

      <div class="cl-footer">
        <span>{{ t('comps.showingCount', { shown: comps().length, total: total() }) }}</span>
        @if (comps().length < total()) {
          <button type="button" class="btn btn--soft btn--sm" [disabled]="loadingMore()" (click)="loadMore()">
            {{ t('comps.loadMore') }}
          </button>
        }
      </div>
    }

    @if (pendingArchive(); as pending) {
      <app-list-archive-dialog
        [name]="pending.name"
        [saving]="saving()"
        (confirm)="confirmArchive()"
        (closed)="pendingArchive.set(null)"
      />
    }
  `,
})
export class CompsList {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Composition categories, for the style pills. */
  readonly categories = input<readonly FilterCategory[]>([]);
  /** The empty state's action: the officer wants to create a composition. */
  readonly createRequested = output<void>();
  /** A card's "New variant": the officer wants to create a variant of this composition. */
  readonly variantRequested = output<CompSummary>();

  protected readonly skeleton = SKELETON_CARDS;
  protected readonly roleKey = roleLabelKey;
  protected readonly roleColor = roleColorVar;
  protected readonly icon = roleIcon;
  protected readonly glyph = roleGlyph;

  protected readonly comps = signal<readonly CompSummary[]>([]);
  protected readonly total = signal(0);
  protected readonly loading = signal(true);
  protected readonly loadingMore = signal(false);
  protected readonly failed = signal(false);
  protected readonly saving = signal(false);
  /** Mine is the default; Everyone is an explicit second section. */
  protected readonly scope = signal<OwnershipScope>('mine');
  protected readonly showArchived = signal(false);
  protected readonly filters = signal<ListFilters>(NO_FILTERS);
  protected readonly sort = signal<ListSort>({ key: 'name', direction: 'asc' });
  protected readonly pendingArchive = signal<{ id: number; name: string } | null>(null);

  private readonly perf = signal<Readonly<Record<number, CompPerformanceView | 'error'>>>({});
  private readonly details = signal<Readonly<Record<number, CardDetail | 'error'>>>({});
  private readonly requested = new Set<number>();
  /** When the list was loaded; "created 2 days ago" is measured from here. */
  private loadedAt = Date.now();
  private loadedPage = 1;
  /** Bumped on every reload so answers to superseded requests are dropped. */
  private generation = 0;

  protected readonly canCreate = computed(() => this.auth.hasPermission('comps.comps.create'));
  protected readonly canArchiveAny = computed(
    () =>
      this.auth.hasPermission('comps.comps.delete') ||
      this.auth.hasPermission('comps.comps.manage'),
  );

  private readonly byId = computed(() => new Map(this.comps().map((comp) => [comp.id, comp])));

  protected readonly typeOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return [
      { value: 'all', label: this.t('compsList.type.all') },
      { value: 'base', label: this.t('compsList.type.base') },
      { value: 'variants', label: this.t('compsList.type.variants') },
    ];
  });

  protected readonly sortSelectOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return SORT_OPTIONS.map((option) => ({ value: option, label: this.t(this.sortLabel(option)) }));
  });

  protected readonly sortOption = computed<SortOption>(() => {
    const sort = this.sort();
    const option = `${sort.key}-${sort.direction}`;
    return (SORT_OPTIONS as readonly string[]).includes(option) ? (option as SortOption) : 'name-asc';
  });

  /** Groups matching every filter but the category: what the pills count. */
  private readonly groupsAnyCategory = computed(() => {
    const filters = { ...this.filters(), categoryId: null };
    return groupVersions(this.comps().filter((comp) => compMatches(comp, filters)));
  });

  protected readonly categoryCounts = computed(() => {
    const byId = new Map<number, number>();
    for (const group of this.groupsAnyCategory()) {
      byId.set(group.latest.category_id, (byId.get(group.latest.category_id) ?? 0) + 1);
    }
    return { total: this.groupsAnyCategory().length, byId };
  });

  /** Categories with at least one composition, plus the selected one so it can be cleared. */
  protected readonly pillCategories = computed(() => {
    const counts = this.categoryCounts().byId;
    const selected = this.filters().categoryId;
    return this.categories().filter((category) => counts.has(category.id) || category.id === selected);
  });

  protected readonly groups = computed<VersionGroup<CompSummary>[]>(() => {
    const filters = this.filters();
    const matching = this.comps().filter((comp) => compMatches(comp, filters));
    return groupVersions(matching).sort(
      compareGroups(
        this.sort(),
        (comp: CompSummary) => comp.total_quantity,
        (comp: CompSummary) => comp.created_at,
        this.translate.locale(),
      ),
    );
  });

  /** Filters inside the collapsible panel (everything but the search and the pills). */
  protected readonly panelFilterCount = computed(
    () =>
      activeFilterCount({ ...this.filters(), categoryId: null }) +
      (this.sortOption() !== 'name-asc' ? 1 : 0) +
      (this.showArchived() ? 1 : 0),
  );

  protected readonly resultSummary = computed(() =>
    this.loading() ? '' : this.t('compsList.resultCount', { count: this.groups().length }),
  );

  constructor() {
    void this.load();
    // Fill in role mix, weapons and usage for the cards on screen, top first.
    effect(() => {
      const ids = this.groups().map((group) => group.latest.id);
      untracked(() => void this.enrich(ids));
    });
  }

  /** Reloads the first page; keeps the filters and the scope. */
  async reload(): Promise<void> {
    await this.load();
  }

  protected patchFilters(patch: Partial<ListFilters>): void {
    this.filters.update((current) => ({ ...current, ...patch }));
  }

  protected clearFilters(): void {
    this.filters.set(NO_FILTERS);
    this.sort.set({ key: 'name', direction: 'asc' });
    if (this.showArchived()) {
      this.setShowArchived(false);
    }
  }

  protected onType(value: string): void {
    this.patchFilters({ type: value as CompTypeFilter });
  }

  protected onSort(value: string): void {
    const [key, direction] = (value as SortOption).split('-') as [ListSort['key'], ListSort['direction']];
    this.sort.set({ key, direction });
  }

  protected sortLabel(option: SortOption): TranslationKey {
    return SORT_LABEL_KEYS[option];
  }

  protected setScope(scope: OwnershipScope): void {
    if (scope === this.scope()) {
      return;
    }
    this.scope.set(scope);
    void this.load();
  }

  protected setShowArchived(value: boolean): void {
    this.showArchived.set(value);
    void this.load();
  }

  protected tone(comp: CompSummary): string {
    return categoryTone({ id: comp.category_id, name: comp.category_name });
  }

  protected olderLabel(count: number): string {
    return this.t(count === 1 ? 'compsList.versions.olderOne' : 'compsList.versions.olderMany', { count });
  }

  protected parentOf(comp: CompSummary): CompSummary | null {
    return comp.parent_id === null ? null : (this.byId().get(comp.parent_id) ?? null);
  }

  protected detailFor(id: number): CardDetail | 'pending' | 'error' {
    return this.details()[id] ?? 'pending';
  }

  /** "Used in 12 events · 58% win rate · created 2 days ago"; parts without data are left out. */
  protected footerText(comp: CompSummary): string {
    const parts: string[] = [];
    const perf = this.perf()[comp.id];
    if (perf && perf !== 'error') {
      const events = perf.events_with_battles;
      parts.push(
        events === 0
          ? this.t('compCards.unused')
          : this.t(events === 1 ? 'compCards.usedOne' : 'compCards.usedEvents', { count: events }),
      );
      const win = winRateOf(perf);
      if (win) {
        parts.push(this.t('compCards.winRate', { rate: `${Math.round(win.rate)}%` }));
      }
    }
    parts.push(
      this.t('compCards.created', {
        age: relativeAge(comp.created_at, this.loadedAt, this.translate.locale()),
      }),
    );
    return parts.join(' · ');
  }

  protected canEdit(comp: CompSummary): boolean {
    return canChangeAuthored(
      comp,
      this.auth.profile()?.user_id,
      this.auth.hasPermission('comps.comps.edit'),
      this.auth.hasPermission('comps.comps.manage'),
    );
  }

  protected menuItems(comp: CompSummary): MenuItem[] {
    const busy = this.saving();
    const items: MenuItem[] = [];
    if (this.canCreate()) {
      items.push({ id: 'clone', label: this.t('common.clone'), disabled: busy });
      items.push({ id: 'variant', label: this.t('compsList.menu.newVariant'), disabled: busy });
    }
    if (this.canArchive(comp)) {
      items.push(
        comp.archived_at
          ? { id: 'unarchive', label: this.t('comps.unarchive'), disabled: busy, separatorBefore: items.length > 0 }
          : {
              id: 'archive',
              label: this.t('comps.archive'),
              disabled: busy,
              danger: true,
              separatorBefore: items.length > 0,
            },
      );
    }
    return items;
  }

  protected onMenu(id: string, comp: CompSummary): void {
    switch (id) {
      case 'clone':
        void this.clone(comp);
        break;
      case 'variant':
        this.variantRequested.emit(comp);
        break;
      case 'archive':
        this.pendingArchive.set({ id: comp.id, name: comp.name });
        break;
      case 'unarchive':
        void this.post(comp.id, 'unarchive', this.t('comps.unarchiveSuccess'));
        break;
    }
  }

  protected async confirmArchive(): Promise<void> {
    const pending = this.pendingArchive();
    if (!pending) {
      return;
    }
    if (await this.post(pending.id, 'archive', this.t('comps.archiveSuccess'))) {
      this.pendingArchive.set(null);
    }
  }

  protected async loadMore(): Promise<void> {
    if (this.loadingMore() || this.comps().length >= this.total()) {
      return;
    }
    this.loadingMore.set(true);
    const generation = this.generation;
    const page = this.loadedPage + 1;
    try {
      const data = await this.fetch(page);
      if (generation !== this.generation) {
        return;
      }
      this.loadedPage = page;
      this.comps.update((current) => [...current, ...data.items]);
      this.total.set(data.total_items);
    } catch {
      this.toasts.error(this.t('compsList.error.load'));
    } finally {
      this.loadingMore.set(false);
    }
  }

  private canArchive(comp: CompSummary): boolean {
    return canChangeAuthored(
      comp,
      this.auth.profile()?.user_id,
      this.auth.hasPermission('comps.comps.delete'),
      this.auth.hasPermission('comps.comps.manage'),
    );
  }

  private fetch(page: number): Promise<PaginatedData<CompSummary>> {
    return firstValueFrom(
      this.api.get<PaginatedData<CompSummary>>('api/comps', {
        page,
        limit: LIST_FETCH_LIMIT,
        sort: 'name',
        order: 'asc',
        ...ownershipListParams(this.scope()),
        ...(this.showArchived() ? { archived: 'true' } : {}),
      }),
    );
  }

  private async load(): Promise<void> {
    const generation = ++this.generation;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const data = await this.fetch(1);
      if (generation !== this.generation) {
        return;
      }
      this.loadedPage = 1;
      this.loadedAt = Date.now();
      this.comps.set(data.items);
      this.total.set(data.total_items);
      this.perf.set({});
      this.details.set({});
      this.requested.clear();
    } catch {
      if (generation === this.generation) {
        this.failed.set(true);
      }
    } finally {
      if (generation === this.generation) {
        this.loading.set(false);
      }
    }
  }

  /** Posts an archive/unarchive and reloads; returns whether it worked. */
  private async post(id: number, action: 'archive' | 'unarchive', success: string): Promise<boolean> {
    this.saving.set(true);
    try {
      const path = action === 'archive' ? `api/comps/${id}/archive` : `api/comps/${id}/unarchive`;
      await firstValueFrom(this.api.post(path, {}));
      await this.load();
      this.toasts.success(success);
      return true;
    } catch {
      this.toasts.error(this.t('compDetail.error.action'));
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  private async clone(comp: CompSummary): Promise<void> {
    this.saving.set(true);
    try {
      const detail = await firstValueFrom(this.api.get<CompDetail>(`api/comps/${comp.id}`));
      const request: CreateCompRequest = {
        name: this.t('compDetail.cloneName', { name: comp.name }),
        category_id: comp.category_id,
        builds: detail.builds.map((entry) => ({ build_id: entry.build_id, quantity: entry.quantity })),
      };
      if (comp.description) {
        request.description = comp.description;
      }
      await firstValueFrom(this.api.post<CompDetail>('api/comps', request));
      await this.load();
      this.toasts.success(this.t('comps.cloneSuccess'));
    } catch {
      this.toasts.error(this.t('compDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  /** Fetches detail and performance for compositions not asked about yet, a few at a time. */
  private async enrich(ids: readonly number[]): Promise<void> {
    const generation = this.generation;
    const queue = ids.filter((id) => !this.requested.has(id));
    for (const id of queue) {
      this.requested.add(id);
    }
    const worker = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        if (generation !== this.generation) {
          return;
        }
        await this.enrichOne(id, generation);
      }
    };
    await Promise.all(Array.from({ length: Math.min(ENRICH_CONCURRENCY, queue.length) }, worker));
  }

  private async enrichOne(id: number, generation: number): Promise<void> {
    const [performance, detail] = await Promise.all([
      firstValueFrom(this.api.get<CompPerformanceView>(`api/comps/${id}/performance`)).catch(
        () => 'error' as const,
      ),
      firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`)).catch(() => null),
    ]);
    if (generation !== this.generation) {
      return;
    }
    this.perf.update((current) => ({ ...current, [id]: performance }));
    this.details.update((current) => ({
      ...current,
      [id]: detail ? { mix: roleMixOf(detail.builds), preview: weaponPreview(detail.builds) } : 'error',
    }));
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
