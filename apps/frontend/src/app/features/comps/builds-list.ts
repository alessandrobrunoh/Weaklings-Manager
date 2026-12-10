import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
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
  BuildDetail,
  BuildItemSlot,
  BuildRole,
  BuildSummary,
  CreateBuildRequest,
  PaginatedData,
  UserWeapon,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { OwnershipScopeToggle } from '../../shared/components/ownership-scope-toggle/ownership-scope-toggle';
import { BUILD_ROLES, roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { ownershipListParams, type OwnershipScope } from '../../shared/data/ownership-scope';
import { BuildItemIcon } from './build-item-icon';
import { SLOT_LABEL_KEYS } from './build-loadouts';
import { BUILD_ROLE_STYLES } from './build-role-styles';
import {
  PREVIEW_SLOTS,
  ROLE_ICONS,
  itemIconUrl,
  mainItem,
  playStatus,
  weaponIconUrl,
  type PlayStatus,
} from './build-view-model';
import { canChangeAuthored } from './comp-access';
import { buildMatches, groupVersions, LIST_FETCH_LIMIT, NO_FILTERS } from './comps-list-model';
import { ListArchiveDialog } from './list-archive-dialog';
import type { FilterCategory } from './list-filter-bar';

/** Cards rendered at once; "Show more" adds another page. Item previews load only for shown cards. */
const PAGE_SIZE = 24;
/** Build details fetched in parallel for the armour previews. */
const DETAIL_CONCURRENCY = 6;
const SKELETON_CARDS = [0, 1, 2, 3, 4, 5];

/** A card's armour preview: the items, or still loading, or unavailable. */
type Preview = readonly BuildItemSlot[] | 'loading' | 'failed';

/**
 * The builds list (`/builds`): a grid of build cards.
 *
 * Each card shows the weapon, name and role, the four armour pieces (fetched per shown card, six at
 * a time, and cached), whether the member plays the weapon (from their own weapon list), and the
 * category and author. A build's older versions fold under its newest one; the build page switches
 * between them. Search, role chips and "Only weapons I play" sit on top; Mine/Everyone, category
 * and the archive are the secondary filters.
 */
@Component({
  selector: 'app-builds-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    BuildItemIcon,
    Checkbox,
    EmptyState,
    ErrorState,
    Icon,
    ListArchiveDialog,
    Menu,
    OwnershipScopeToggle,
    Select,
  ],
  styles: [
    BUILD_ROLE_STYLES,
    `
      :host {
        display: block;
      }
      .bl-filters {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
      }
      .bl-search {
        flex: 1 1 16rem;
        max-width: 20rem;
      }
      .bl-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .bl-chip {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        min-height: 2.5rem;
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
      .bl-chip:hover {
        color: var(--color-text);
      }
      .bl-chip app-icon {
        color: var(--br-role, currentColor);
      }
      .bl-chip[aria-pressed='true'] {
        background: var(--color-text);
        color: var(--color-bg);
      }
      .bl-chip[aria-pressed='true'] app-icon {
        color: inherit;
      }
      .bl-chip:focus-visible,
      .bl-switch:focus-within {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .bl-switch {
        display: inline-flex;
        align-items: center;
        gap: 0.625rem;
        margin-inline-start: auto;
        border-radius: var(--radius-sm);
        color: var(--color-text);
        font-size: 0.875rem;
        font-weight: 600;
        cursor: pointer;
      }
      .bl-refine {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem 1rem;
        margin-top: 0.875rem;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
      }
      .bl-category {
        width: 14rem;
        max-width: 100%;
      }
      .bl-check {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        cursor: pointer;
      }

      .bl-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
        gap: 1.25rem;
        margin: 2.5rem 0 0;
        padding: 0;
        list-style: none;
      }
      .bl-card {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 1.125rem;
        height: 100%;
        padding: 1.5rem;
        border-radius: var(--radius-2xl);
        background: var(--color-surface);
        transition: background-color 120ms ease;
      }
      .bl-card:hover {
        background: var(--color-surface-2);
      }
      .bl-card:focus-within {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .bl-card--archived {
        opacity: 0.75;
      }
      .bl-top {
        display: flex;
        align-items: center;
        gap: 1rem;
        min-width: 0;
      }
      .bl-text {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        min-width: 0;
      }
      .bl-name {
        margin: 0;
        font-size: 1.1875rem;
        font-weight: 700;
        line-height: 1.5rem;
        overflow-wrap: anywhere;
      }
      .bl-link {
        color: var(--color-text);
        text-decoration: none;
      }
      .bl-link:focus-visible {
        outline: none;
      }
      .bl-link::after {
        content: '';
        position: absolute;
        inset: 0;
        border-radius: inherit;
      }
      .bl-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }
      .bl-tag {
        display: inline-flex;
        align-items: center;
        padding: 0.0625rem 0.5rem;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font-size: 0.75rem;
        font-weight: 700;
      }
      .bl-items {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        min-height: 2.25rem;
      }
      .bl-empty-slot {
        width: 36px;
        height: 36px;
        border: 1px dashed var(--color-border);
        border-radius: var(--radius-sm);
      }
      .bl-skel {
        width: 36px;
        height: 36px;
        border-radius: var(--radius-sm);
        background: var(--color-surface-2);
        animation: bl-pulse 1.4s ease-in-out infinite;
      }
      @keyframes bl-pulse {
        50% {
          opacity: 0.5;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .bl-skel {
          animation: none;
        }
      }
      .bl-preview-note {
        color: var(--color-text-muted);
        font-size: 0.8125rem;
      }
      .bl-play {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        margin-inline-start: auto;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 600;
        white-space: nowrap;
      }
      .bl-play--main {
        color: var(--color-warning);
      }
      .bl-foot {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-top: auto;
        padding-top: 1rem;
        border-top: 1px solid var(--color-border);
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        min-width: 0;
      }
      .bl-foot__text {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bl-foot app-menu {
        position: relative;
        z-index: 1;
        margin-inline-start: auto;
        margin-block: -0.5rem;
      }
      .bl-card--skeleton {
        min-height: 14rem;
      }
      .bl-more {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 0.75rem 1rem;
        margin-top: 2rem;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
      }
      @media (max-width: 40rem) {
        .bl-search {
          max-width: none;
        }
        .bl-switch {
          margin-inline-start: 0;
        }
        .bl-grid {
          margin-top: 1.5rem;
        }
      }
    `,
  ],
  template: `
    <div class="bl-filters" role="search" [attr.aria-label]="t('buildsList.searchLabel')">
      <label class="input-icon bl-search">
        <app-icon name="search" size="1rem" />
        <span class="sr-only">{{ t('buildsList.searchLabel') }}</span>
        <input
          class="input"
          type="search"
          autocomplete="off"
          [placeholder]="t('buildsList.searchPlaceholder')"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
        />
      </label>

      <div class="bl-chips" role="group" [attr.aria-label]="t('common.role')">
        <button type="button" class="bl-chip" [attr.aria-pressed]="role() === null" (click)="role.set(null)">
          {{ t('buildsList.role.all') }}
        </button>
        @for (option of roleOptions(); track option) {
          <button
            type="button"
            class="bl-chip br-tone--{{ option }}"
            [attr.aria-pressed]="role() === option"
            (click)="role.set(option)"
          >
            <app-icon [name]="roleIcon(option)" size="0.9375rem" />
            {{ t(roleKey(option)) }}
          </button>
        }
      </div>

      <!-- The label names the switch and forwards clicks on its text to it. -->
      <label class="bl-switch">
        <button
          type="button"
          class="switch"
          role="switch"
          [attr.aria-checked]="onlyMine()"
          (click)="onlyMine.set(!onlyMine())"
        ></button>
        {{ t('buildsList.onlyMine') }}
      </label>
    </div>

    <div class="bl-refine">
      <app-ownership-scope-toggle [scope]="scope()" (scopeChange)="setScope($event)" />
      @if (categories().length > 0) {
        <app-select
          class="bl-category"
          size="sm"
          [ariaLabel]="t('common.category')"
          [options]="categoryOptions()"
          [value]="categoryId() === null ? '' : '' + categoryId()"
          (valueChange)="onCategory($event)"
        />
      }
      @if (canArchiveAny()) {
        <app-checkbox
          class="bl-check"
          inputId="bl-show-archived"
          [label]="t('comps.showArchived')"
          [checked]="showArchived()"
          (checkedChange)="setShowArchived($event)"
        />
      }
    </div>

    <p class="sr-only" role="status" aria-live="polite">{{ resultSummary() }}</p>

    @if (failed()) {
      <div class="mt-6">
        <app-error-state [message]="t('buildsList.error.load')" [retryLabel]="t('common.retry')" (retry)="reload()" />
      </div>
    } @else if (loading()) {
      <ul class="bl-grid" aria-hidden="true">
        @for (n of skeleton; track n) {
          <li class="bl-card bl-card--skeleton">
            <div class="bl-top">
              <span class="bl-skel" style="width: 80px; height: 80px; border-radius: var(--radius-menu)"></span>
              <span class="bl-skel" style="width: 9rem; height: 1.25rem"></span>
            </div>
            <div class="bl-items">
              <span class="bl-skel"></span><span class="bl-skel"></span><span class="bl-skel"></span><span class="bl-skel"></span>
            </div>
          </li>
        }
      </ul>
    } @else if (visible().length === 0) {
      <div class="mt-6">
        @if (builds().length === 0) {
          <app-empty-state
            icon="package"
            [message]="showArchived() ? t('buildsList.empty.noArchived') : t('buildsList.empty.none')"
            [hint]="
              showArchived() ? undefined : scope() === 'mine' ? t('comps.scope.emptyMine') : t('buildsList.empty.noneHint')
            "
          >
            @if (canCreate() && !showArchived()) {
              <button type="button" class="btn btn--primary btn--sm" (click)="createRequested.emit()">
                <app-icon name="plus" size="0.875rem" />
                {{ t('comps.createBuild') }}
              </button>
            }
          </app-empty-state>
        } @else if (onlyMine() && myWeapons().length === 0) {
          <app-empty-state icon="swords" [message]="t('buildsList.empty.noWeapons')" [hint]="t('buildsList.empty.noWeaponsHint')">
            <a class="btn btn--soft btn--sm" routerLink="/profile">{{ t('buildsList.empty.noWeaponsAction') }}</a>
          </app-empty-state>
        } @else {
          <app-empty-state icon="search" [message]="t('buildsList.empty.noMatch')" [hint]="t('compsList.empty.noMatchHint')">
            <button type="button" class="btn btn--soft btn--sm" (click)="clearFilters()">
              {{ t('ui.filters.clear') }}
            </button>
          </app-empty-state>
        }
      </div>
    } @else {
      <ul class="bl-grid" [attr.aria-label]="t('comps.builds')">
        @for (b of shown(); track b.id) {
          @let preview = previews().get(b.id) ?? 'loading';
          @let status = play(b);
          <li class="bl-card br-tone--{{ b.role }}" [class.bl-card--archived]="!!b.archived_at">
            <div class="bl-top">
              <app-build-item-icon [src]="weaponIcon(b)" [size]="80" radius="14px" [fallback]="glyph(b.role)" />
              <div class="bl-text">
                <h2 class="bl-name">
                  <a class="bl-link" [routerLink]="['/builds', b.id]">{{ b.name }}</a>
                </h2>
                <div class="bl-meta">
                  <span class="br-role-line">
                    <app-icon [name]="roleIcon(b.role)" size="0.9375rem" />
                    {{ t(roleKey(b.role)) }}
                  </span>
                  @if (b.version > 1) {
                    <span class="bl-tag">v{{ b.version }}</span>
                  }
                  @if (b.archived_at) {
                    <span class="bl-tag">{{ t('comps.archived') }}</span>
                  }
                </div>
              </div>
            </div>

            <div class="bl-items">
              @if (preview === 'loading') {
                @for (slot of previewSlots; track slot) {
                  <span class="bl-skel" aria-hidden="true"></span>
                }
                <span class="sr-only">{{ t('common.loading') }}</span>
              } @else if (preview === 'failed') {
                <span class="bl-preview-note">{{ t('buildsList.previewUnavailable') }}</span>
              } @else {
                @for (slot of previewSlots; track slot) {
                  @let piece = pieceOf(preview, slot);
                  @if (piece) {
                    <app-build-item-icon
                      [src]="pieceIcon(piece)"
                      [size]="36"
                      radius="8px"
                      [fallback]="piece.openalbion_item_name.charAt(0)"
                      [alt]="piece.openalbion_item_name"
                    />
                  } @else {
                    <span class="bl-empty-slot" [attr.aria-label]="t('buildsList.emptySlot', { slot: t(slotKey(slot)) })" role="img"></span>
                  }
                }
              }
              @if (status === 'main') {
                <span class="bl-play bl-play--main"><app-icon name="trophy" size="0.875rem" />{{ t('buildsList.play.main') }}</span>
              } @else if (status === 'plays') {
                <span class="bl-play"><app-icon name="check" size="0.875rem" />{{ t('buildsList.play.plays') }}</span>
              }
            </div>

            <div class="bl-foot">
              <app-icon name="package" size="0.875rem" />
              <span class="bl-foot__text">
                {{ b.category_name || t('comps.noCategory') }} · {{ t('buildDetail.byAuthor', { name: b.created_by_username }) }}
              </span>
              <app-menu
                [items]="menuItems(b)"
                [label]="t('compsList.menu.label', { name: b.name })"
                (itemSelect)="onMenu($event, b)"
              />
            </div>
          </li>
        }
      </ul>

      @if (visible().length > shown().length || builds().length < total()) {
        <div class="bl-more">
          <span>{{ t('comps.showingCount', { shown: shown().length, total: moreTotal() }) }}</span>
          <button type="button" class="btn btn--soft btn--sm" [disabled]="loadingMore()" (click)="showMore()">
            {{ t('comps.loadMore') }}
          </button>
        </div>
      }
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
export class BuildsList {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Build categories, for the category filter. */
  readonly categories = input<readonly FilterCategory[]>([]);
  /** The empty state's action: the officer wants to create a build. */
  readonly createRequested = output<void>();

  protected readonly skeleton = SKELETON_CARDS;
  protected readonly previewSlots = PREVIEW_SLOTS;
  protected readonly glyph = roleGlyph;
  protected readonly roleKey = roleLabelKey;
  protected readonly roleIcon = (role: BuildRole) => ROLE_ICONS[role];
  protected readonly slotKey = (slot: BuildItemSlot['slot']) => SLOT_LABEL_KEYS[slot];
  protected readonly pieceIcon = itemIconUrl;

  protected readonly builds = signal<readonly BuildSummary[]>([]);
  protected readonly total = signal(0);
  protected readonly loading = signal(true);
  protected readonly loadingMore = signal(false);
  protected readonly failed = signal(false);
  protected readonly saving = signal(false);
  protected readonly scope = signal<OwnershipScope>('all');
  protected readonly showArchived = signal(false);
  protected readonly query = signal('');
  protected readonly role = signal<BuildRole | null>(null);
  protected readonly categoryId = signal<number | null>(null);
  protected readonly onlyMine = signal(false);
  protected readonly limit = signal(PAGE_SIZE);
  protected readonly pendingArchive = signal<{ id: number; name: string } | null>(null);
  protected readonly myWeapons = signal<readonly UserWeapon[]>([]);
  protected readonly previews = signal<ReadonlyMap<number, Preview>>(new Map());

  private loadedPage = 1;
  private generation = 0;
  private readonly queue: number[] = [];
  private running = 0;
  private destroyed = false;

  protected readonly canCreate = computed(() => this.auth.hasPermission('comps.builds.create'));
  protected readonly canArchiveAny = computed(
    () => this.auth.hasPermission('comps.builds.delete') || this.auth.hasPermission('comps.builds.manage'),
  );

  protected readonly categoryOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return [
      { value: '', label: this.t('comps.allCategories') },
      ...this.categories().map((category) => ({ value: String(category.id), label: category.name })),
    ];
  });

  /** Role chips: the roles present in the loaded builds, front line first. */
  protected readonly roleOptions = computed<BuildRole[]>(() => {
    const present = new Set(this.builds().map((build) => build.role));
    return BUILD_ROLES.filter((role) => present.has(role));
  });

  /** Newest version of every build that passes the filters, front line first, then by name. */
  protected readonly visible = computed<BuildSummary[]>(() => {
    const filters = { ...NO_FILTERS, query: this.query(), role: this.role(), categoryId: this.categoryId() };
    const weapons = this.myWeapons();
    const onlyMine = this.onlyMine();
    const matching = this.builds().filter(
      (build) => buildMatches(build, filters) && (!onlyMine || playStatus(build.weapon_key, weapons) !== null),
    );
    const locale = this.translate.locale();
    return groupVersions(matching)
      .map((group) => group.latest)
      .sort(
        (left, right) =>
          BUILD_ROLES.indexOf(left.role) - BUILD_ROLES.indexOf(right.role) ||
          left.name.localeCompare(right.name, locale),
      );
  });

  protected readonly shown = computed(() => this.visible().slice(0, this.limit()));

  /** What "Showing x of y" counts against: everything matching, or the server total while unloaded. */
  protected readonly moreTotal = computed(() =>
    this.builds().length < this.total() ? Math.max(this.total(), this.visible().length) : this.visible().length,
  );

  protected readonly resultSummary = computed(() =>
    this.loading() ? '' : this.t('buildsList.resultCount', { count: this.visible().length }),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.queue.length = 0;
    });
    void this.load();
    void this.loadMyWeapons();
    // Fetch the armour preview of every card on screen that has none yet.
    effect(() => {
      const ids = this.shown().map((build) => build.id);
      untracked(() => this.requestPreviews(ids));
    });
  }

  /** Reloads the first page; keeps the filters and the scope. */
  async reload(): Promise<void> {
    await this.load();
  }

  protected clearFilters(): void {
    this.query.set('');
    this.role.set(null);
    this.categoryId.set(null);
    this.onlyMine.set(false);
    if (this.showArchived()) {
      this.setShowArchived(false);
    }
  }

  protected onCategory(value: string): void {
    this.categoryId.set(value ? Number(value) : null);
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

  protected showMore(): void {
    if (this.visible().length > this.limit()) {
      this.limit.update((value) => value + PAGE_SIZE);
      return;
    }
    void this.loadMore();
  }

  protected weaponIcon(build: BuildSummary): string | null {
    return weaponIconUrl(build.weapon_key);
  }

  protected play(build: BuildSummary): PlayStatus {
    return playStatus(build.weapon_key, this.myWeapons());
  }

  protected pieceOf(items: readonly BuildItemSlot[], slot: BuildItemSlot['slot']): BuildItemSlot | null {
    return mainItem(items, slot);
  }

  protected menuItems(build: BuildSummary): MenuItem[] {
    const busy = this.saving();
    const items: MenuItem[] = [];
    if (this.canCreate()) {
      items.push({ id: 'clone', label: this.t('buildDetail.action.duplicate'), disabled: busy });
    }
    if (this.canArchive(build)) {
      items.push(
        build.archived_at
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

  protected onMenu(id: string, build: BuildSummary): void {
    switch (id) {
      case 'clone':
        void this.clone(build);
        break;
      case 'archive':
        this.pendingArchive.set({ id: build.id, name: build.name });
        break;
      case 'unarchive':
        void this.post(build.id, 'unarchive', this.t('comps.unarchiveSuccess'));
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
    if (this.loadingMore() || this.builds().length >= this.total()) {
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
      this.builds.update((current) => [...current, ...data.items]);
      this.total.set(data.total_items);
      this.limit.update((value) => value + PAGE_SIZE);
    } catch {
      this.toasts.error(this.t('buildsList.error.load'));
    } finally {
      this.loadingMore.set(false);
    }
  }

  // ---- armour previews ------------------------------------------------------------------------

  private requestPreviews(ids: readonly number[]): void {
    const known = this.previews();
    const missing = ids.filter((id) => !known.has(id) && !this.queue.includes(id));
    if (missing.length === 0) {
      return;
    }
    this.queue.push(...missing);
    this.pump();
  }

  private pump(): void {
    while (!this.destroyed && this.running < DETAIL_CONCURRENCY && this.queue.length > 0) {
      const id = this.queue.shift() as number;
      this.running += 1;
      void this.fetchPreview(id).finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  private async fetchPreview(id: number): Promise<void> {
    this.setPreview(id, 'loading');
    try {
      const detail = await firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${id}`));
      this.setPreview(id, detail.items ?? []);
    } catch {
      this.setPreview(id, 'failed');
    }
  }

  private setPreview(id: number, preview: Preview): void {
    if (this.destroyed) {
      return;
    }
    this.previews.update((current) => new Map(current).set(id, preview));
  }

  // ---- loading --------------------------------------------------------------------------------

  private canArchive(build: BuildSummary): boolean {
    return canChangeAuthored(
      build,
      this.auth.profile()?.user_id,
      this.auth.hasPermission('comps.builds.delete'),
      this.auth.hasPermission('comps.builds.manage'),
    );
  }

  /** The member's own weapons, for "Your main" / "You play it"; an empty list when unavailable. */
  private async loadMyWeapons(): Promise<void> {
    try {
      const weapons = await firstValueFrom(this.api.get<UserWeapon[]>('api/users/me/weapons'));
      this.myWeapons.set(Array.isArray(weapons) ? weapons : []);
    } catch {
      this.myWeapons.set([]);
    }
  }

  private fetch(page: number): Promise<PaginatedData<BuildSummary>> {
    return firstValueFrom(
      this.api.get<PaginatedData<BuildSummary>>('api/comps/builds', {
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
      this.builds.set(data.items);
      this.total.set(data.total_items);
      this.limit.set(PAGE_SIZE);
      // Items may have changed (a clone, an edit elsewhere): previews are fetched again.
      this.queue.length = 0;
      this.previews.set(new Map());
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

  private async post(id: number, action: 'archive' | 'unarchive', success: string): Promise<boolean> {
    this.saving.set(true);
    try {
      await firstValueFrom(
        action === 'archive'
          ? this.api.post(`api/comps/builds/${id}/archive`, {})
          : this.api.post(`api/comps/builds/${id}/unarchive`, {}),
      );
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

  /** Duplicate copies the whole build, main and swap, under a "(copy)" name in the same category. */
  private async clone(build: BuildSummary): Promise<void> {
    this.saving.set(true);
    try {
      const detail = await firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${build.id}`));
      const request: CreateBuildRequest = {
        name: this.t('compDetail.cloneName', { name: build.name }),
        category_id: build.category_id,
        role: build.role,
        items: detail.items,
      };
      if (build.description) {
        request.description = build.description;
      }
      await firstValueFrom(this.api.post<BuildDetail>('api/comps/builds', request));
      await this.load();
      this.toasts.success(this.t('comps.cloneSuccess'));
    } catch {
      this.toasts.error(this.t('compDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
