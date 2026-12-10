import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  output,
  signal,
  type OnInit,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  BuildRole,
  BuildSummary,
  CompDetail,
  CompSummary,
  CreateCompRequest,
  PaginatedData,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { Icon } from '../../shared/components/icon/icon';
import { roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { CompBuildPicker } from './comp-build-picker';
import { categoryIcon } from './comp-card-model';
import {
  addToComposition,
  compositionTotals,
  MAX_COMP_NAME_LENGTH,
  overlapWithParent,
  roleMixText,
  setQuantity,
  validateCompDraft,
  versionClashes,
  type AddedBuild,
  type CompDraftError,
} from './comp-create-model';
import { LIST_FETCH_LIMIT, partyCount } from './comps-list-model';
import type { FilterCategory } from './list-filter-bar';

/** "Start from": an empty composition, a copy of a recent one, or a copy of any other one. */
type StartChoice = 'empty' | 'other' | `copy:${number}`;

/** Recent compositions offered as one-click "Copy …" tiles. */
const RECENT_COPIES = 2;

/**
 * "New composition" (and "New variant of X").
 *
 * The basics only: a name, a style (the composition category, as tiles) and where to start from:
 * empty, or a copy of an existing composition (the two newest as tiles, any other through a
 * search). "Create & add builds" creates it and the page opens the editor, where the seats are
 * filled.
 *
 * Opened as "New variant of X" (from a card menu) the composition keeps X's builds and must add at
 * least one more, since a variant is bigger than its parent: the dialog then shows the build
 * picker and the builds added on top of X, with live totals and warnings for a build present in
 * several versions or already in X.
 *
 * Nothing is validated until the officer tries to create; errors then show next to their field.
 */
@Component({
  selector: 'app-comp-create-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CompBuildPicker, Dialog, Icon, SearchableSelect, WeaponIcon],
  styles: `
    .cc {
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
    }
    .cc-field {
      display: flex;
      flex-direction: column;
      gap: 0.625rem;
      min-width: 0;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .cc-label {
      margin: 0;
      padding: 0;
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--color-text-secondary);
    }
    .cc-input {
      width: 100%;
      min-height: 3rem;
      font-size: 1rem;
    }
    .cc-tiles {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 8.5rem), 1fr));
      gap: 0.625rem;
    }
    .cc-tiles--start {
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 11rem), 1fr));
    }
    .cc-tile {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 0.5rem;
      min-height: 2.75rem;
      padding: 0.5rem 0.875rem;
      border: 1px solid transparent;
      border-radius: var(--radius-buttons, 0.75rem);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: 0.9375rem;
      font-weight: 600;
      text-align: center;
      cursor: pointer;
    }
    .cc-tiles--start .cc-tile {
      justify-content: flex-start;
      text-align: start;
    }
    .cc-tile:hover {
      color: var(--color-text);
    }
    .cc-tile span {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .cc-tile input {
      position: absolute;
      opacity: 0;
      pointer-events: none;
    }
    .cc-tile:has(input:checked),
    .cc-tile--static {
      border-color: var(--color-text-muted);
      color: var(--color-text);
    }
    .cc-tiles--style .cc-tile:has(input:checked) {
      border-color: var(--color-primary);
      background: color-mix(in oklab, var(--color-primary) 16%, var(--color-surface-2));
    }
    .cc-tile:has(input:focus-visible) {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .cc-hint {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--color-text-muted);
    }
    .cc-error {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 500;
      color: var(--color-error);
    }
    .cc-variant {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1.25rem;
    }
    @media (min-width: 48rem) {
      .cc-variant {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }
    }
    .cc-variant app-comp-build-picker {
      --cbp-list-height: 16rem;
    }
    .cc-added {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      min-width: 0;
    }
    .cc-added h3 {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
    }
    .cc-list {
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .cc-item {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-height: 3rem;
      padding: 0.375rem 0.5rem;
      border-radius: var(--radius-md, 0.75rem);
      background: var(--color-surface-2);
    }
    .cc-item__name {
      flex: 1 1 auto;
      min-width: 0;
      font-size: 0.875rem;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .cc-item__name small {
      margin-inline-start: 0.375rem;
      font-weight: 500;
      color: var(--color-text-muted);
    }
    .cc-stepper {
      display: inline-flex;
      align-items: center;
    }
    .cc-step,
    .cc-icon-btn {
      display: inline-grid;
      place-items: center;
      width: 2rem;
      height: 2rem;
      border: 0;
      border-radius: var(--radius-sm, 0.5rem);
      background: none;
      color: var(--color-text-secondary);
      font-size: 1.125rem;
      cursor: pointer;
    }
    .cc-step:hover:not(:disabled),
    .cc-icon-btn:hover {
      background: var(--color-surface);
      color: var(--color-text);
    }
    .cc-step:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .cc-step:focus-visible,
    .cc-icon-btn:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 1px;
    }
    .cc-qty {
      min-width: 1.75rem;
      text-align: center;
      font-weight: 700;
    }
    .cc-warn {
      margin: 0;
      padding: 0.75rem 1rem;
      border-radius: var(--radius-md, 0.75rem);
      background: color-mix(in oklab, var(--color-warning) 12%, transparent);
      color: var(--color-warning);
      font-size: 0.8125rem;
      list-style: none;
    }
    .cc-foot {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 0.625rem;
      width: 100%;
    }
  `,
  template: `
    <app-dialog [title]="title()" [subtitle]="subtitle()" [size]="isVariant() ? 'lg' : 'md'" (closed)="closed.emit()">
      <form id="comp-create-form" class="cc" novalidate (submit)="onSubmit($event)">
        <div class="cc-field">
          <label class="cc-label" for="cc-name">{{ t('common.name') }}</label>
          <input
            id="cc-name"
            class="input cc-input"
            type="text"
            autocomplete="off"
            required
            [attr.aria-invalid]="errorFor('name') ? 'true' : null"
            [attr.aria-describedby]="errorFor('name') ? 'cc-name-error' : null"
            [value]="name()"
            (input)="name.set($any($event.target).value)"
          />
          @if (errorFor('name'); as error) {
            <p id="cc-name-error" class="cc-error" role="alert">{{ message(error) }}</p>
          }
        </div>

        <fieldset class="cc-field">
          <legend class="cc-label">{{ t('compCreate.style') }}</legend>
          @if (categories().length === 0) {
            <p class="cc-hint">{{ t('compsList.cat.emptyComps') }}</p>
          } @else {
            <div class="cc-tiles cc-tiles--style">
              @for (category of categories(); track category.id) {
                <label class="cc-tile">
                  <input
                    type="radio"
                    name="cc-style"
                    [value]="category.id"
                    [checked]="categoryId() === category.id"
                    (change)="categoryId.set(category.id)"
                  />
                  <app-icon [name]="styleIcon(category)" size="1rem" />
                  <span>{{ category.name }}</span>
                </label>
              }
            </div>
          }
          @if (errorFor('category'); as error) {
            <p class="cc-error" role="alert">{{ message(error) }}</p>
          }
        </fieldset>

        @if (!isVariant()) {
          <fieldset class="cc-field">
            <legend class="cc-label">{{ t('compCreate.startFrom.legend') }}</legend>
            <div class="cc-tiles cc-tiles--start">
              <label class="cc-tile">
                <input type="radio" name="cc-start" value="empty" [checked]="start() === 'empty'" (change)="setStart('empty')" />
                <app-icon name="plus" size="1rem" />
                <span>{{ t('compCreate.startFrom.empty') }}</span>
              </label>
              @for (comp of recentComps(); track comp.id) {
                <label class="cc-tile">
                  <input
                    type="radio"
                    name="cc-start"
                    [value]="'copy:' + comp.id"
                    [checked]="start() === 'copy:' + comp.id"
                    (change)="setStart('copy:' + comp.id)"
                  />
                  <app-icon name="list" size="1rem" />
                  <span>{{ t('compCreate.startFrom.copy', { name: comp.name }) }}</span>
                </label>
              }
              @if (allComps().length > recentComps().length) {
                <label class="cc-tile">
                  <input type="radio" name="cc-start" value="other" [checked]="start() === 'other'" (change)="setStart('other')" />
                  <app-icon name="search" size="1rem" />
                  <span>{{ t('compCreate.startFrom.other') }}</span>
                </label>
              }
            </div>
            @if (start() === 'other') {
              <app-searchable-select
                [options]="sourceOptions()"
                [value]="otherSourceId()"
                [allowEmpty]="false"
                [loading]="optionsLoading()"
                [ariaLabel]="t('compCreate.startFrom.source')"
                [searchPlaceholder]="t('common.search')"
                [emptyOptionsLabel]="t('compCreate.startFrom.noParents')"
                (valueChange)="setOtherSource($event)"
              />
            }
            @if (sourceDetail(); as source) {
              <p class="cc-hint">{{ copySummary(source) }}</p>
            }
            @if (sourceError(); as error) {
              <p class="cc-error" role="alert">{{ error }}</p>
            }
          </fieldset>
        } @else {
          <section class="cc-field" aria-labelledby="cc-start-label">
            <h3 class="cc-label" id="cc-start-label">{{ t('compCreate.startFrom.legend') }}</h3>
            <div class="cc-tiles cc-tiles--start">
              <div class="cc-tile cc-tile--static">
                <app-icon name="list" size="1rem" />
                <span>{{ t('compCreate.startFrom.expand', { name: parent()?.name ?? '' }) }}</span>
              </div>
            </div>
            <p class="cc-hint">{{ t('compCreate.startFrom.variantHint') }}</p>
            @if (parentLoadFailed()) {
              <p class="cc-error" role="alert">{{ t('compCreate.startFrom.loadFailed') }}</p>
            }

            <div class="cc-variant">
              <app-comp-build-picker
                [role]="pickerRole()"
                [seatCounts]="addedCounts()"
                (pick)="add($event)"
                (roleChange)="pickerRole.set($event)"
              />
              <div class="cc-added">
                <h3>{{ t('compCreate.comp.additions') }}</h3>
                @if (added().length === 0) {
                  <p class="cc-hint">{{ t('compCreate.comp.empty') }}</p>
                } @else {
                  <ul class="cc-list">
                    @for (entry of added(); track entry.build.id) {
                      @let b = entry.build;
                      <li class="cc-item">
                        <app-weapon-icon size="sm" [weaponKey]="b.weapon_key" [fallback]="glyph(b.role)" />
                        <span class="cc-item__name">{{ b.name }}<small>v{{ b.version }} · {{ t(roleKey(b.role)) }}</small></span>
                        <span class="cc-stepper" role="group" [attr.aria-label]="t('compDetail.quantity.of', { name: b.name })">
                          <button
                            type="button"
                            class="cc-step"
                            [disabled]="entry.quantity <= 1"
                            [attr.aria-label]="t('compDetail.quantity.decreaseNamed', { name: b.name })"
                            (click)="changeQuantity(b.id, entry.quantity - 1)"
                          >
                            −
                          </button>
                          <output class="cc-qty">{{ entry.quantity }}</output>
                          <button
                            type="button"
                            class="cc-step"
                            [attr.aria-label]="t('compDetail.quantity.increaseNamed', { name: b.name })"
                            (click)="changeQuantity(b.id, entry.quantity + 1)"
                          >
                            +
                          </button>
                        </span>
                        <button
                          type="button"
                          class="cc-icon-btn"
                          [attr.aria-label]="t('compDetail.remove', { name: b.name })"
                          (click)="changeQuantity(b.id, 0)"
                        >
                          <app-icon name="close" size="0.875rem" />
                        </button>
                      </li>
                    }
                  </ul>
                }
                <p class="cc-hint">{{ totalsText() }}</p>
                @if (warnings().length > 0) {
                  <ul class="cc-warn" [attr.aria-label]="t('compCreate.warn.label')">
                    @for (warning of warnings(); track warning) {
                      <li>{{ warning }}</li>
                    }
                  </ul>
                }
                @if (errorFor('builds'); as error) {
                  <p class="cc-error" role="alert">{{ message(error) }}</p>
                }
              </div>
            </div>
          </section>
        }

        <p class="sr-only" role="status" aria-live="polite">{{ announcement() }}</p>
      </form>

      <div dialogFooter class="cc-foot">
        <button type="button" class="btn btn--ghost" (click)="closed.emit()">
          {{ t('common.cancel') }}
        </button>
        <button type="submit" class="btn btn--primary" form="comp-create-form" [disabled]="saving() || copyLoading()">
          <app-icon name="arrow-right" size="1rem" />
          {{ isVariant() ? t('compCreate.submitVariant') : t('compCreate.submit') }}
        </button>
      </div>
    </app-dialog>
  `,
})
export class CompCreateDialog implements OnInit {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Composition categories ("styles") to file the new composition under. */
  readonly categories = input.required<readonly FilterCategory[]>();
  /** Opens the dialog as "a variant of this composition", with the parent already chosen. */
  readonly parent = input<CompSummary | null>(null);

  /** The composition was created. */
  readonly created = output<CompDetail>();
  readonly closed = output<void>();

  protected readonly roleKey = roleLabelKey;
  protected readonly glyph = roleGlyph;
  protected readonly styleIcon = categoryIcon;

  protected readonly name = signal('');
  protected readonly categoryId = signal<number | null>(null);
  protected readonly start = signal<StartChoice>('empty');
  protected readonly otherSourceId = signal('');
  protected readonly sourceDetail = signal<CompDetail | null>(null);
  protected readonly sourceLoadFailed = signal(false);
  protected readonly parentDetail = signal<CompDetail | null>(null);
  protected readonly parentLoadFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly submitted = signal(false);
  protected readonly announcement = signal('');
  protected readonly pickerRole = signal<BuildRole | null>(null);

  protected readonly added = signal<readonly AddedBuild[]>([]);
  protected readonly allComps = signal<readonly CompSummary[]>([]);
  protected readonly optionsLoading = signal(false);

  private sourceSeq = 0;
  private parentSeq = 0;

  protected readonly isVariant = computed(() => this.parent() !== null);

  protected readonly title = computed(() => {
    const parent = this.parent();
    return parent
      ? this.t('compCreate.titleVariant', { name: parent.name })
      : this.t('compCreate.title');
  });

  protected readonly subtitle = computed(() =>
    this.isVariant() ? this.t('compCreate.subtitleVariant') : this.t('compCreate.subtitle'),
  );

  /** The newest compositions (one per name), offered as one-click copy tiles. */
  protected readonly recentComps = computed(() => {
    const seen = new Set<string>();
    const recent: CompSummary[] = [];
    for (const comp of [...this.allComps()].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
      const key = comp.name.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      recent.push(comp);
      if (recent.length === RECENT_COPIES) break;
    }
    return recent;
  });

  protected readonly sourceOptions = computed<SearchableSelectOption[]>(() =>
    [...this.allComps()]
      .sort((left, right) => left.name.localeCompare(right.name, this.translate.locale()) || right.version - left.version)
      .map((comp) => ({
        id: String(comp.id),
        label: `${comp.name} v${comp.version}`,
        hint: `${comp.category_name ?? this.t('comps.noCategory')} · ${comp.created_by_username}`,
      })),
  );

  /** The composition being copied, if any. */
  private readonly sourceId = computed<number | null>(() => {
    const start = this.start();
    if (start.startsWith('copy:')) {
      return Number(start.slice('copy:'.length));
    }
    if (start === 'other' && this.otherSourceId()) {
      return Number(this.otherSourceId());
    }
    return null;
  });

  /** A copy source is chosen but its builds have not arrived yet. */
  protected readonly copyLoading = computed(
    () => this.sourceId() !== null && !this.sourceDetail() && !this.sourceLoadFailed(),
  );

  protected readonly sourceError = computed<string | null>(() => {
    if (!this.submitted() || this.start() === 'empty') {
      return null;
    }
    if (this.sourceId() === null) {
      return this.t('compCreate.err.source');
    }
    return this.sourceLoadFailed() ? this.t('compCreate.err.sourceFailed') : null;
  });

  protected readonly addedCounts = computed(
    () => new Map(this.added().map((entry) => [entry.build.id, entry.quantity])),
  );

  private readonly inherited = computed(() => this.parentDetail()?.builds ?? []);
  private readonly totals = computed(() => compositionTotals(this.inherited(), this.added()));

  protected readonly totalsText = computed(() => {
    const totals = this.totals();
    const mix = totals.mix.length === 0 ? '' : ` · ${roleMixText(totals.mix, (role) => this.t(roleLabelKey(role)))}`;
    return `${this.t('compCreate.totals.summary', {
      players: totals.players,
      parent: totals.inheritedPlayers,
      parties: totals.parties,
    })}${mix}`;
  });

  protected readonly warnings = computed<string[]>(() => {
    const all = [...this.inherited(), ...this.added().map((entry) => ({ build: entry.build }))];
    const out = versionClashes(all).map((clash) =>
      this.t('compCreate.warn.versions', {
        name: clash.name,
        versions: clash.versions.map((version) => `v${version}`).join(', '),
      }),
    );
    for (const entry of overlapWithParent(this.added(), this.inherited())) {
      out.push(this.t('compCreate.warn.inParent', { name: entry.build.name, parent: this.parent()?.name ?? '' }));
    }
    return out;
  });

  protected readonly errors = computed<CompDraftError[]>(() =>
    validateCompDraft(
      {
        name: this.name(),
        categoryId: this.categoryId(),
        variant: this.isVariant(),
        parentId: this.parent()?.id ?? null,
        buildCount: this.added().length,
      },
      this.allComps().map((comp) => comp.name),
    ),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.sourceSeq += 1;
      this.parentSeq += 1;
    });
    void this.loadComps();
  }

  /** Applies the `parent` input once, when the dialog is created for "New variant". */
  ngOnInit(): void {
    const parent = this.parent();
    if (parent) {
      this.categoryId.set(parent.category_id);
      void this.loadParent(parent.id);
    }
  }

  protected errorFor(field: CompDraftError['field']): CompDraftError | null {
    return this.submitted() ? (this.errors().find((error) => error.field === field) ?? null) : null;
  }

  protected message(error: CompDraftError): string {
    switch (error.field) {
      case 'name':
        return error.code === 'tooLong'
          ? this.t('compDetail.validation.nameLong', { max: MAX_COMP_NAME_LENGTH })
          : error.code === 'taken'
            ? this.t('compDetail.validation.nameTaken')
            : this.t('compCreate.err.name');
      case 'category':
        return this.t('compCreate.err.category');
      case 'parent':
        return this.t('compCreate.err.parent');
      case 'builds':
        return this.t('compCreate.err.builds');
    }
  }

  protected copySummary(source: CompDetail): string {
    const players = source.builds.reduce((sum, entry) => sum + entry.quantity, 0);
    return this.t('compCreate.startFrom.copySummary', {
      players,
      parties: partyCount(players),
      builds: source.builds.length,
    });
  }

  protected setStart(choice: string): void {
    this.start.set(choice as StartChoice);
    void this.loadSource();
  }

  protected setOtherSource(id: string): void {
    this.otherSourceId.set(id);
    void this.loadSource();
  }

  protected add(build: BuildSummary): void {
    this.added.update((list) => addToComposition(list, build));
    const count = this.added().find((entry) => entry.build.id === build.id)?.quantity ?? 0;
    this.announcement.set(this.t('compCreate.announce.added', { name: build.name, count }));
  }

  protected changeQuantity(buildId: number, quantity: number): void {
    const name = this.added().find((entry) => entry.build.id === buildId)?.build.name ?? '';
    this.added.update((list) => setQuantity(list, buildId, quantity));
    this.announcement.set(
      quantity <= 0
        ? this.t('compCreate.announce.removed', { name })
        : this.t('compCreate.announce.added', { name, count: quantity }),
    );
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.submitted.set(true);
    if (this.errors().length > 0 || this.sourceError() !== null) {
      return;
    }
    if (this.sourceId() !== null && !this.sourceDetail()) {
      // The copy is still loading; the officer can submit again in a moment.
      return;
    }
    void this.create();
  }

  /** Every composition: the copy sources, and the names a new one must not collide with. */
  private async loadComps(): Promise<void> {
    this.optionsLoading.set(true);
    try {
      const response = await firstValueFrom(
        this.api.get<PaginatedData<CompSummary>>('api/comps', {
          page: 1,
          limit: LIST_FETCH_LIMIT,
          sort: 'name',
          order: 'asc',
        }),
      );
      this.allComps.set(response.items);
    } catch {
      this.allComps.set([]);
    } finally {
      this.optionsLoading.set(false);
    }
  }

  private async loadSource(): Promise<void> {
    const seq = ++this.sourceSeq;
    const id = this.sourceId();
    this.sourceDetail.set(null);
    this.sourceLoadFailed.set(false);
    if (id === null) {
      return;
    }
    const summary = this.allComps().find((comp) => comp.id === id);
    if (summary && this.categoryId() === null) {
      this.categoryId.set(summary.category_id);
    }
    try {
      const detail = await firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`));
      if (seq === this.sourceSeq) {
        this.sourceDetail.set(detail);
      }
    } catch {
      if (seq === this.sourceSeq) {
        this.sourceLoadFailed.set(true);
      }
    }
  }

  private async loadParent(id: number): Promise<void> {
    const seq = ++this.parentSeq;
    try {
      const detail = await firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`));
      if (seq === this.parentSeq) {
        this.parentDetail.set(detail);
      }
    } catch {
      if (seq === this.parentSeq) {
        this.parentLoadFailed.set(true);
      }
    }
  }

  private async create(): Promise<void> {
    const parent = this.parent();
    const source = this.sourceDetail();
    const request: CreateCompRequest = {
      name: this.name().trim(),
      category_id: Number(this.categoryId()),
      builds: parent
        ? this.added().map((entry) => ({ build_id: entry.build.id, quantity: entry.quantity }))
        : (source?.builds ?? []).map((entry) => ({ build_id: entry.build_id, quantity: entry.quantity })),
    };
    if (parent) {
      request.parent_id = parent.id;
    } else if (source?.description) {
      request.description = source.description;
    }
    this.saving.set(true);
    try {
      const created = await firstValueFrom(this.api.post<CompDetail>('api/comps', request));
      this.toasts.success(this.t('compCreate.created'));
      this.created.emit(created);
    } catch {
      this.toasts.error(this.t('compDetail.error.save'));
    } finally {
      this.saving.set(false);
    }
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
