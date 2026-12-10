import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { BuildRole, BuildSummary, PaginatedData } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { OwnershipScopeToggle } from '../../shared/components/ownership-scope-toggle/ownership-scope-toggle';
import { roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { ownershipListParams, type OwnershipScope } from '../../shared/data/ownership-scope';

/**
 * The "Add a DPS build" panel of the composition editor (and of the New variant dialog).
 *
 * A searchable list of build versions narrowed to one role (or every role), each with a single
 * add button. A build already in the composition stays in the list with its seat count, because
 * adding it again adds one more seat. The panel holds no composition state: it reports the build
 * and the parent decides what adding means.
 *
 * @example
 * ```html
 * <app-comp-build-picker
 *   [role]="pickerRole()"
 *   [seatCounts]="seatCounts()"
 *   [saving]="saving()"
 *   (pick)="addSeat($event)"
 *   (roleChange)="pickerRole.set($event)"
 * />
 * ```
 */
@Component({
  selector: 'app-comp-build-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, OwnershipScopeToggle, WeaponIcon],
  host: { class: 'cbp' },
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 0.875rem;
      min-width: 0;
    }
    .cbp__head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.25rem 0.75rem;
    }
    .cbp__title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
      line-height: 1.4;
      color: var(--color-text-heading, var(--color-text));
    }
    .cbp__all {
      padding: 0;
      border: 0;
      background: none;
      color: var(--color-text-secondary);
      font: inherit;
      font-size: 0.8125rem;
      font-weight: 600;
      text-decoration: underline;
      text-underline-offset: 2px;
      cursor: pointer;
    }
    .cbp__all:hover {
      color: var(--color-text);
    }
    .cbp__search {
      position: relative;
      display: block;
    }
    .cbp__search app-icon {
      position: absolute;
      inset-inline-start: 0.875rem;
      top: 50%;
      transform: translateY(-50%);
      color: var(--color-text-muted);
      pointer-events: none;
    }
    .cbp__search input {
      width: 100%;
      min-height: 2.75rem;
      padding: 0.625rem 0.875rem 0.625rem 2.375rem;
      border: 1px solid transparent;
      border-radius: var(--radius-inputs, 0.75rem);
      background: var(--color-surface-2);
      color: var(--color-text);
      font: inherit;
      font-size: 0.875rem;
    }
    .cbp__search input::placeholder {
      color: var(--color-text-muted);
    }
    .cbp__search input:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 1px;
    }
    .cbp__list {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      max-height: var(--cbp-list-height, min(60vh, 32rem));
      margin: 0;
      padding: 0;
      overflow-y: auto;
      list-style: none;
    }
    .cbp__option {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      width: 100%;
      min-height: 3.5rem;
      padding: 0.5rem;
      border: 0;
      border-radius: var(--radius-md, 0.75rem);
      background: transparent;
      color: var(--color-text);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .cbp__option:hover:not(:disabled) {
      background: var(--color-surface-2);
    }
    .cbp__option:hover:not(:disabled) .cbp__plus {
      color: var(--color-primary);
    }
    .cbp__option:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: -2px;
    }
    .cbp__option:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .cbp__option app-weapon-icon {
      width: 2.5rem;
      height: 2.5rem;
      border-radius: var(--radius-sm, 0.5rem);
    }
    .cbp__text {
      display: flex;
      flex: 1 1 auto;
      flex-direction: column;
      gap: 0.125rem;
      min-width: 0;
    }
    .cbp__name {
      font-size: 0.9375rem;
      font-weight: 600;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }
    .cbp__meta {
      font-size: 0.75rem;
      font-weight: 500;
      color: var(--color-text-muted);
    }
    .cbp__meta strong {
      color: var(--color-text-secondary);
      font-weight: 700;
    }
    .cbp__plus {
      display: inline-grid;
      flex: 0 0 auto;
      place-items: center;
      width: 1.75rem;
      height: 1.75rem;
      color: var(--color-text-secondary);
    }
    .cbp__state {
      margin: 0;
      padding: 1rem 0.5rem;
      font-size: 0.875rem;
      color: var(--color-text-secondary);
      text-align: center;
    }
    .cbp__retry {
      display: block;
      margin: 0.5rem auto 0;
    }
    .cbp__tip {
      margin: 0;
      font-size: 0.8125rem;
      line-height: 1.45;
      color: var(--color-text-muted);
    }
  `,
  template: `
    <div class="cbp__head">
      <h2 class="cbp__title" [id]="titleId">{{ title() }}</h2>
      @if (role()) {
        <button type="button" class="cbp__all" (click)="roleChange.emit(null)">
          {{ t('compEditor.picker.allRoles') }}
        </button>
      }
    </div>

    <label class="cbp__search">
      <span class="sr-only">{{ t('comps.searchBuilds') }}</span>
      <app-icon name="search" size="1rem" />
      <input
        #searchInput
        type="search"
        [placeholder]="t('comps.searchBuilds')"
        [value]="search()"
        (input)="onSearch($event)"
      />
    </label>

    <app-ownership-scope-toggle [scope]="scope()" (scopeChange)="setScope($event)" />

    <div [attr.aria-busy]="loading()">
      @if (failed()) {
        <p class="cbp__state" role="alert">
          {{ t('compDetail.add.loadFailed') }}
          <button type="button" class="btn btn--ghost btn--sm cbp__retry" (click)="reload()">
            {{ t('common.retry') }}
          </button>
        </p>
      } @else if (loading() && options().length === 0) {
        <p class="cbp__state" role="status">{{ t('common.loading') }}</p>
      } @else if (options().length === 0) {
        <p class="cbp__state">{{ t('comps.noBuildsAvailable') }}</p>
      } @else {
        <ul class="cbp__list" [attr.aria-labelledby]="titleId">
          @for (build of options(); track build.id) {
            @let seats = seatCounts().get(build.id) ?? 0;
            <li>
              <button
                type="button"
                class="cbp__option"
                [disabled]="saving()"
                [attr.aria-label]="t('compEditor.picker.addNamed', { name: build.name, version: build.version })"
                (click)="pick.emit(build)"
              >
                <app-weapon-icon [weaponKey]="build.weapon_key" [fallback]="glyph(build.role)" />
                <span class="cbp__text">
                  <span class="cbp__name">{{ build.name }}</span>
                  <span class="cbp__meta">
                    v{{ build.version }}
                    @if (!role()) {
                      · {{ t(roleKey(build.role)) }}
                    }
                    · {{ build.created_by_username }}
                    @if (seats > 0) {
                      · <strong>{{ t('compEditor.picker.inComp', { count: seats }) }}</strong>
                    }
                  </span>
                </span>
                <span class="cbp__plus" aria-hidden="true"><app-icon name="plus" size="1.125rem" /></span>
              </button>
            </li>
          }
        </ul>
      }
    </div>

    <p class="cbp__tip">{{ t('compEditor.picker.tip') }}</p>
  `,
})
export class CompBuildPicker {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  /** Role the list is narrowed to; `null` lists every role. */
  readonly role = input<BuildRole | null>(null);
  /** Seats per build id already in the composition, shown next to each option. */
  readonly seatCounts = input<ReadonlyMap<number, number>>(new Map());
  /** True while the parent saves an addition; the options are disabled meanwhile. */
  readonly saving = input(false);

  /** The officer asked to add one seat of this build. */
  readonly pick = output<BuildSummary>();
  /** The officer widened (or narrowed) the role. */
  readonly roleChange = output<BuildRole | null>();

  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');

  protected readonly titleId = `cbp-title-${nextId++}`;
  protected readonly roleKey = roleLabelKey;
  protected readonly glyph = roleGlyph;

  protected readonly search = signal('');
  protected readonly scope = signal<OwnershipScope>('mine');
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  private readonly results = signal<readonly BuildSummary[]>([]);

  protected readonly title = computed(() => {
    const role = this.role();
    return role
      ? this.t('compEditor.picker.titleRole', { role: this.t(roleLabelKey(role)) })
      : this.t('compEditor.picker.title');
  });

  /** Name order, newest version first within a name. */
  protected readonly options = computed(() =>
    [...this.results()].sort(
      (left, right) =>
        left.name.localeCompare(right.name, this.translate.locale()) || right.version - left.version,
    ),
  );

  private timer: ReturnType<typeof setTimeout> | null = null;
  private sequence = 0;

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.sequence += 1;
      if (this.timer !== null) {
        clearTimeout(this.timer);
      }
    });
    // Load on creation and again whenever the parent changes the role.
    effect(() => {
      this.role();
      untracked(() => void this.load());
    });
  }

  /** Moves focus to the search box, after an "Add a Tank build" tile picked the role. */
  focusSearch(): void {
    const element = this.searchInput()?.nativeElement;
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  protected onSearch(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.load();
    }, 250);
  }

  protected setScope(scope: OwnershipScope): void {
    if (scope === this.scope()) {
      return;
    }
    this.scope.set(scope);
    void this.load();
  }

  protected reload(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    const seq = ++this.sequence;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const query = this.search().trim();
      const role = this.role();
      const response = await firstValueFrom(
        this.api.get<PaginatedData<BuildSummary>>('api/comps/builds', {
          page: 1,
          limit: 200,
          sort: 'name',
          order: 'asc',
          q: query || undefined,
          role: role ?? undefined,
          ...ownershipListParams(this.scope()),
        }),
      );
      if (seq !== this.sequence) return;
      this.results.set(response.items);
    } catch {
      if (seq !== this.sequence) return;
      this.results.set([]);
      this.failed.set(true);
    } finally {
      if (seq === this.sequence) {
        this.loading.set(false);
      }
    }
  }
}

let nextId = 0;
