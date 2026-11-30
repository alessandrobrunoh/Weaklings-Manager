import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { PaginatedData, UserProfile } from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { Dialog } from '../../shared/components/dialog/dialog';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  achievementIcon,
  displayName,
  formatRarity,
  grantableDefinitions,
  isTitleOnly,
  type AchievementDefinition,
  type EvaluationSummary,
  type GrantAchievementRequest,
  type UserAchievement,
} from '../../shared/components/profile-achievements/achievement-format';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { Stat, SummaryBand } from '../../shared/components/summary-band/summary-band';
import {
  activeFilterCount,
  categoriesOf,
  DESCRIPTION_MAX,
  draftFromDefinition,
  EMPTY_FILTERS,
  emptyDraft,
  filterCatalog,
  ICON_MAX,
  isKnownMetric,
  isYesNoMetric,
  metricsForScope,
  NAME_MAX,
  CATEGORY_MAX,
  normalizeDraft,
  toCreateRequest,
  toUpdateRequest,
  validateDraft,
  XP_MAX,
  type AchievementKind,
  type AchievementScope,
  type CatalogFilters,
  type DefinitionDraft,
  type DraftField,
} from './achievement-catalog';

const REASON_MAX = 280;

/**
 * Achievement administration: the catalog with its filters, the definition editor, a manual
 * grant panel and the "Evaluate now" trigger.
 *
 * Reads `GET api/progression/achievements/definitions?include_archived=true` (hidden and retired
 * definitions come back for `achievements.grant` and `achievements.manage` holders only).
 * Creating, editing, retiring and evaluating need `achievements.manage`; granting needs
 * `achievements.grant`. The XP of an achievement is set in the catalog only, so the grant panel
 * has no XP field. Final leaderboard titles cannot be granted and always pay 0 XP.
 */
@Component({
  selector: 'app-admin-achievements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Checkbox,
    DataTable,
    DataTableCell,
    Dialog,
    FilterBar,
    Icon,
    Menu,
    PageHeader,
    PageStack,
    SearchableSelect,
    Select,
    Stat,
    StatusChip,
    SummaryBand,
  ],
  styles: `
    .achv-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 1.75rem;
      height: 1.75rem;
      flex-shrink: 0;
      border-radius: var(--radius-inputs);
      background: var(--color-surface-2);
      color: var(--color-text);
    }
  `,
  template: `
    <app-page-header [title]="t('admin.achievements.title')" [subtitle]="t('admin.achievements.subtitle')">
      @if (canManage()) {
        <button type="button" class="btn btn--primary" (click)="openCreate()">
          <app-icon name="plus" size="0.875rem" />
          {{ t('admin.achievements.create') }}
        </button>
      }
      <!-- One root element per block: app-page-header projects by selector. -->
      @if (canManage()) {
        <button type="button" class="btn btn--outline" [disabled]="evaluating()" (click)="evaluate()">
          <app-icon name="refresh" size="0.875rem" />
          {{ evaluating() ? t('admin.achievements.evaluating') : t('admin.achievements.evaluate') }}
        </button>
      }
    </app-page-header>

    <app-page-stack>
      @if (evaluation(); as summary) {
        <section class="card p-4 grid gap-3" aria-labelledby="achv-eval-heading" data-testid="achievements-evaluation">
          <h2 id="achv-eval-heading" class="section-title section-title--sm">
            {{ t('admin.achievements.evaluation.title') }}
          </h2>
          <app-summary-band [ariaLabel]="t('admin.achievements.evaluation.title')">
            <app-stat
              [label]="t('admin.achievements.evaluation.unlocked')"
              [value]="amount(summary.unlocked)"
              [hint]="t('admin.achievements.evaluation.unlockedHint')"
            />
            <app-stat
              [label]="t('admin.achievements.evaluation.backfilled')"
              [value]="amount(summary.backfilled)"
              [hint]="t('admin.achievements.evaluation.backfilledHint')"
            />
            <app-stat [label]="t('admin.achievements.evaluation.xp')" [value]="amount(summary.xp_awarded)" />
          </app-summary-band>
        </section>
      }

      @if (canGrant()) {
        <form class="card p-4 grid gap-4" aria-labelledby="achv-grant-heading" (submit)="submitGrant($event)" novalidate>
          <div>
            <h2 id="achv-grant-heading" class="section-title section-title--sm">{{ t('admin.achievements.grant.title') }}</h2>
            <p class="hint mt-1">{{ t('admin.achievements.grant.hint') }}</p>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="grid gap-1.5">
              <span class="label" id="achv-grant-member-label">
                {{ t('admin.achievements.grant.member') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-searchable-select
                [options]="memberOptions()"
                [value]="grantUserId()"
                [remote]="true"
                [loading]="memberSearching()"
                [required]="true"
                [emptyLabel]="t('admin.achievements.grant.pickMember')"
                [searchPlaceholder]="t('admin.achievements.grant.searchMembers')"
                [noMatchesLabel]="t('picker.noMatches')"
                [emptyOptionsLabel]="t('admin.achievements.grant.typeToSearch')"
                [ariaLabel]="t('admin.achievements.grant.member')"
                (searchChange)="searchMembers($event)"
                (valueChange)="grantUserId.set($event)"
              />
              @if (grantSubmitted() && memberError(); as error) {
                <span class="block text-xs text-error" role="alert">{{ t(error) }}</span>
              }
            </div>
            <div class="grid gap-1.5">
              <span class="label" id="achv-grant-def-label">
                {{ t('achievements.grant.definition') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-searchable-select
                [options]="grantOptions()"
                [value]="grantDefinitionId()"
                [required]="true"
                [emptyLabel]="t('achievements.grant.pick')"
                [searchPlaceholder]="t('achievements.grant.search')"
                [noMatchesLabel]="t('picker.noMatches')"
                [emptyOptionsLabel]="t('achievements.grant.none')"
                [ariaLabel]="t('achievements.grant.definition')"
                (valueChange)="grantDefinitionId.set($event)"
              />
              @if (grantSubmitted() && !grantDefinitionId()) {
                <span class="block text-xs text-error" role="alert">{{ t('achievements.definitionRequired') }}</span>
              }
            </div>
          </div>
          <label class="grid gap-1.5">
            <span class="label">
              {{ t('achievements.grant.reason') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <textarea
              id="achv-grant-reason"
              class="input min-h-20"
              required
              [attr.maxlength]="reasonMax"
              [placeholder]="t('achievements.grant.reasonPlaceholder')"
              [value]="grantReason()"
              [attr.aria-invalid]="grantSubmitted() && !grantReason().trim() ? 'true' : null"
              [attr.aria-describedby]="grantSubmitted() && !grantReason().trim() ? 'achv-grant-reason-error' : null"
              (input)="grantReason.set(textValue($event))"
            ></textarea>
            @if (grantSubmitted() && !grantReason().trim()) {
              <span id="achv-grant-reason-error" class="block text-xs text-error">{{ t('achievements.reasonRequired') }}</span>
            }
          </label>
          <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-3" style="border-color: var(--color-border)">
            <p class="hint">{{ t('validation.requiredLegend') }}</p>
            <button type="submit" class="btn btn--outline btn--sm" [disabled]="granting()">
              {{ t('achievements.grant.submit') }}
            </button>
          </div>
        </form>
      }

      <section class="grid gap-3" aria-labelledby="achv-catalog-heading">
        <h2 id="achv-catalog-heading" class="section-title section-title--sm">{{ t('admin.achievements.catalog') }}</h2>
        <app-filter-bar
          [searchLabel]="t('admin.achievements.search')"
          [searchPlaceholder]="t('admin.achievements.searchPlaceholder')"
          [query]="filters().query"
          [activeCount]="filterCount()"
          (queryChange)="setFilter('query', $event)"
          (clear)="filters.set(emptyFilters)"
        >
          <label class="filter-field">
            <span class="filter-field__label">{{ t('admin.achievements.filter.scope') }}</span>
            <select class="select select--sm" (change)="setFilter('scope', selectValue($event))">
              <option value="" [selected]="!filters().scope">{{ t('common.all') }}</option>
              <option value="seasonal" [selected]="filters().scope === 'seasonal'">{{ t('achievements.scope.seasonal') }}</option>
              <option value="permanent" [selected]="filters().scope === 'permanent'">{{ t('achievements.scope.permanent') }}</option>
            </select>
          </label>
          <label class="filter-field">
            <span class="filter-field__label">{{ t('admin.achievements.filter.kind') }}</span>
            <select class="select select--sm" (change)="setFilter('kind', selectValue($event))">
              <option value="" [selected]="!filters().kind">{{ t('common.all') }}</option>
              <option value="auto" [selected]="filters().kind === 'auto'">{{ t('admin.achievements.kind.auto') }}</option>
              <option value="manual" [selected]="filters().kind === 'manual'">{{ t('admin.achievements.kind.manual') }}</option>
            </select>
          </label>
          <label class="filter-field">
            <span class="filter-field__label">{{ t('admin.achievements.filter.category') }}</span>
            <select class="select select--sm" (change)="setFilter('category', selectValue($event))">
              <option value="" [selected]="!filters().category">{{ t('common.all') }}</option>
              @for (category of categories(); track category) {
                <option [value]="category" [selected]="filters().category === category">{{ category }}</option>
              }
            </select>
          </label>
          <label class="filter-check">
            <input
              type="checkbox"
              [checked]="filters().showArchived"
              (change)="setFilter('showArchived', checkedValue($event))"
            />
            {{ t('admin.achievements.filter.archived') }}
          </label>
        </app-filter-bar>

        <app-data-table
          [columns]="columns"
          [rows]="filtered()"
          [loading]="loading()"
          [error]="loadFailed()"
          (retry)="load()"
          [trackBy]="trackById"
          [hideSearch]="true"
          [syncUrl]="false"
          [bordered]="true"
          [stickyFirstColumn]="true"
          [exportable]="false"
          [pageSize]="50"
          [ariaLabel]="t('admin.achievements.tableLabel')"
          emptyIcon="trophy"
          emptyLabel="admin.achievements.empty"
        >
          <ng-template dataTableCell="name" let-row>
            <div class="flex min-w-0 items-center gap-2">
              <span class="achv-icon" aria-hidden="true">
                <app-icon [name]="icon(row.icon)" size="0.875rem" />
              </span>
              <div class="min-w-0">
                <div class="text-sm font-medium" style="color: var(--color-text)">{{ name(row) }}</div>
                <div class="mono text-xs" style="color: var(--color-text-secondary)">{{ row.key }}</div>
              </div>
            </div>
          </ng-template>
          <ng-template dataTableCell="scope" let-row>
            <app-status-chip
              [value]="row.scope"
              [label]="scopeLabel(row.scope)"
              [icon]="row.scope === 'seasonal' ? 'calendar' : 'lock'"
              toneOverride="neutral"
            />
          </ng-template>
          <ng-template dataTableCell="rule" let-row>
            <span class="text-xs">{{ ruleLabel(row) }}</span>
          </ng-template>
          <ng-template dataTableCell="xp" let-row>
            <span class="num">{{ amount(row.xp_reward) }}</span>
          </ng-template>
          <ng-template dataTableCell="holders" let-row>
            <span class="num">{{ amount(row.holders) }} · {{ rarity(row.rarity_percent) }}</span>
          </ng-template>
          <ng-template dataTableCell="flags" let-row>
            <div class="flex flex-wrap gap-1">
              @if (row.archived_at) {
                <app-status-chip value="archived" [label]="t('admin.achievements.flag.archived')" icon="lock" toneOverride="neutral" />
              }
              @if (titleOnly(row)) {
                <app-status-chip value="title" [label]="t('admin.achievements.flag.titleOnly')" icon="trophy" toneOverride="neutral" />
              }
              @if (row.hidden) {
                <app-status-chip value="hidden" [label]="t('admin.achievements.flag.hidden')" toneOverride="neutral" />
              }
              @if (row.repeatable) {
                <app-status-chip value="repeatable" [label]="t('admin.achievements.flag.repeatable')" icon="refresh" toneOverride="neutral" />
              }
              @if (row.announce) {
                <app-status-chip value="announce" [label]="t('admin.achievements.flag.announce')" icon="bell" toneOverride="neutral" />
              }
            </div>
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            @if (canManage()) {
              <div class="flex items-center justify-end">
                <app-menu
                  [items]="rowMenu(row)"
                  [label]="t('admin.achievements.rowMenu', { name: name(row) })"
                  (itemSelect)="onRowAction(row, $event)"
                />
              </div>
            }
          </ng-template>
        </app-data-table>
      </section>
    </app-page-stack>

    @if (editorOpen()) {
      <app-dialog
        size="lg"
        [title]="editing() ? t('admin.achievements.edit') : t('admin.achievements.create')"
        icon="trophy"
        (closed)="closeEditor()"
      >
        <form id="achv-definition-form" class="grid gap-4" novalidate (submit)="saveDefinition($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          @if (editing()) {
            <p class="hint">{{ t('admin.achievements.field.fixed') }}</p>
          }

          <div class="grid gap-4 sm:grid-cols-2">
            <label class="grid gap-1.5">
              <span class="label">
                {{ t('admin.achievements.field.key') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input
                id="achv-field-key"
                class="input mono"
                maxlength="48"
                autocomplete="off"
                [value]="draft().key"
                [disabled]="!!editing()"
                [attr.aria-invalid]="fieldError('key') ? 'true' : null"
                aria-describedby="achv-field-key-hint"
                (input)="patchDraft({ key: textValue($event) })"
              />
              <span id="achv-field-key-hint" class="hint">{{ t('admin.achievements.field.keyHint') }}</span>
              @if (fieldError('key')) {
                <span class="block text-xs text-error">{{ t('admin.achievements.error.key') }}</span>
              }
            </label>
            <label class="grid gap-1.5">
              <span class="label">
                {{ t('admin.achievements.field.name') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input
                id="achv-field-name"
                class="input"
                [attr.maxlength]="nameMax"
                [value]="draft().name"
                [attr.aria-invalid]="fieldError('name') ? 'true' : null"
                (input)="patchDraft({ name: textValue($event) })"
              />
              @if (fieldError('name')) {
                <span class="block text-xs text-error">{{ t('admin.achievements.error.name') }}</span>
              }
            </label>
          </div>

          <label class="grid gap-1.5">
            <span class="label">{{ t('admin.achievements.field.description') }}</span>
            <textarea
              class="input min-h-16"
              [attr.maxlength]="descriptionMax"
              [value]="draft().description"
              (input)="patchDraft({ description: textValue($event) })"
            ></textarea>
          </label>

          <div class="grid gap-4 sm:grid-cols-3">
            <label class="grid gap-1.5">
              <span class="label">
                {{ t('admin.achievements.field.category') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input
                class="input"
                list="achv-category-list"
                [attr.maxlength]="categoryMax"
                [value]="draft().category"
                [attr.aria-invalid]="fieldError('category') ? 'true' : null"
                (input)="patchDraft({ category: textValue($event) })"
              />
              <datalist id="achv-category-list">
                @for (category of categories(); track category) {
                  <option [value]="category"></option>
                }
              </datalist>
              @if (fieldError('category')) {
                <span class="block text-xs text-error">{{ t('admin.achievements.error.category') }}</span>
              }
            </label>
            <label class="grid gap-1.5">
              <span class="label">{{ t('admin.achievements.field.icon') }}</span>
              <input
                class="input"
                [attr.maxlength]="iconMax"
                [value]="draft().icon"
                aria-describedby="achv-field-icon-hint"
                (input)="patchDraft({ icon: textValue($event) })"
              />
              <span id="achv-field-icon-hint" class="hint">{{ t('admin.achievements.field.iconHint') }}</span>
            </label>
            <label class="grid gap-1.5">
              <span class="label">{{ t('admin.achievements.field.tier') }}</span>
              <input
                class="input"
                type="number"
                min="1"
                max="10"
                step="1"
                [value]="draft().tier"
                [attr.aria-invalid]="fieldError('tier') ? 'true' : null"
                aria-describedby="achv-field-tier-hint"
                (input)="patchDraft({ tier: textValue($event) })"
              />
              <span id="achv-field-tier-hint" class="hint">{{ t('admin.achievements.field.tierHint') }}</span>
              @if (fieldError('tier')) {
                <span class="block text-xs text-error">{{ t('admin.achievements.error.tier') }}</span>
              }
            </label>
          </div>

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="grid gap-1.5">
              <span class="label" id="achv-field-scope-label">{{ t('admin.achievements.field.scope') }}</span>
              <app-select
                [options]="scopeOptions()"
                [value]="draft().scope"
                [disabled]="!!editing()"
                ariaLabelledBy="achv-field-scope-label"
                ariaDescribedBy="achv-field-scope-hint"
                (valueChange)="patchDraft({ scope: asScope($event) })"
              />
              <span id="achv-field-scope-hint" class="hint">{{ t('admin.achievements.field.scopeHint') }}</span>
            </div>
            <div class="grid gap-1.5">
              <span class="label" id="achv-field-kind-label">{{ t('admin.achievements.field.kind') }}</span>
              <app-select
                [options]="kindOptions()"
                [value]="draft().kind"
                [disabled]="!!editing()"
                ariaLabelledBy="achv-field-kind-label"
                (valueChange)="patchDraft({ kind: asKind($event) })"
              />
            </div>
          </div>

          @if (draft().kind === 'auto') {
            <div class="grid gap-4 sm:grid-cols-2">
              <div class="grid gap-1.5">
                <span class="label" id="achv-field-metric-label">
                  {{ t('admin.achievements.field.metric') }}
                  <span style="color: var(--color-error)" aria-hidden="true">*</span>
                </span>
                <app-select
                  [options]="metricOptions()"
                  [value]="draft().metric"
                  [disabled]="!!editing()"
                  [required]="true"
                  [placeholder]="t('admin.achievements.field.metricPick')"
                  ariaLabelledBy="achv-field-metric-label"
                  ariaDescribedBy="achv-field-metric-hint"
                  (valueChange)="patchDraft({ metric: $event })"
                />
                <span id="achv-field-metric-hint" class="hint">{{ t('admin.achievements.field.metricHint') }}</span>
                @if (fieldError('metric')) {
                  <span class="block text-xs text-error">{{ t('admin.achievements.error.metric') }}</span>
                }
              </div>
              <label class="grid gap-1.5">
                <span class="label">
                  {{ t('admin.achievements.field.threshold') }}
                  <span style="color: var(--color-error)" aria-hidden="true">*</span>
                </span>
                <input
                  id="achv-field-threshold"
                  class="input"
                  type="number"
                  min="1"
                  step="1"
                  [value]="draft().threshold"
                  [attr.aria-invalid]="fieldError('threshold') ? 'true' : null"
                  (input)="patchDraft({ threshold: textValue($event) })"
                />
                @if (fieldError('threshold')) {
                  <span class="block text-xs text-error">{{ t('admin.achievements.error.threshold') }}</span>
                }
              </label>
            </div>
          }

          <label class="grid gap-1.5 sm:max-w-xs">
            <span class="label">
              {{ t('admin.achievements.field.xp') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input
              id="achv-field-xp"
              class="input"
              type="number"
              min="0"
              [attr.max]="xpMax"
              step="1"
              [value]="draft().xpReward"
              [disabled]="draftTitleOnly()"
              [attr.aria-invalid]="fieldError('xpReward') ? 'true' : null"
              aria-describedby="achv-field-xp-hint"
              (input)="patchDraft({ xpReward: textValue($event) })"
            />
            <span id="achv-field-xp-hint" class="hint">
              {{ draftTitleOnly() ? t('admin.achievements.field.xpTitleOnly') : t('admin.achievements.field.xpHint') }}
            </span>
            @if (fieldError('xpReward')) {
              <span class="block text-xs text-error">{{ t('admin.achievements.error.xp') }}</span>
            }
          </label>

          <div class="grid gap-2">
            <app-checkbox
              inputId="achv-field-hidden"
              [label]="t('admin.achievements.field.hidden')"
              [hint]="t('admin.achievements.field.hiddenHint')"
              [checked]="draft().hidden"
              (checkedChange)="patchDraft({ hidden: $event })"
            />
            @if (draft().kind === 'manual') {
              <app-checkbox
                inputId="achv-field-repeatable"
                [label]="t('admin.achievements.field.repeatable')"
                [hint]="t('admin.achievements.field.repeatableHint')"
                [checked]="draft().repeatable"
                (checkedChange)="patchDraft({ repeatable: $event })"
              />
            }
            <app-checkbox
              inputId="achv-field-announce"
              [label]="t('admin.achievements.field.announce')"
              [hint]="t('admin.achievements.field.announceHint')"
              [checked]="draft().announce"
              (checkedChange)="patchDraft({ announce: $event })"
            />
          </div>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeEditor()">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn--primary" form="achv-definition-form" [disabled]="saving()">
            {{ editing() ? t('common.save') : t('admin.achievements.create') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminAchievements {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly reasonMax = REASON_MAX;
  protected readonly nameMax = NAME_MAX;
  protected readonly categoryMax = CATEGORY_MAX;
  protected readonly descriptionMax = DESCRIPTION_MAX;
  protected readonly iconMax = ICON_MAX;
  protected readonly xpMax = XP_MAX;
  protected readonly emptyFilters = EMPTY_FILTERS;

  protected readonly canManage = computed(() => this.auth.hasPermission('achievements.manage'));
  protected readonly canGrant = computed(
    () => this.auth.hasPermission('achievements.grant') || this.canManage(),
  );

  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly definitions = signal<AchievementDefinition[]>([]);
  protected readonly filters = signal<CatalogFilters>(EMPTY_FILTERS);
  protected readonly filtered = computed(() => filterCatalog(this.definitions(), this.filters()));
  protected readonly filterCount = computed(() => activeFilterCount(this.filters()));
  protected readonly categories = computed(() => categoriesOf(this.definitions()));

  // Evaluation
  protected readonly evaluating = signal(false);
  protected readonly evaluation = signal<EvaluationSummary | null>(null);

  // Grant panel
  protected readonly grantUserId = signal('');
  protected readonly grantDefinitionId = signal('');
  protected readonly grantReason = signal('');
  protected readonly grantSubmitted = signal(false);
  protected readonly granting = signal(false);
  protected readonly memberOptions = signal<SearchableSelectOption[]>([]);
  protected readonly memberSearching = signal(false);
  private memberSearchSeq = 0;
  private memberSearchTimer: ReturnType<typeof setTimeout> | undefined;
  protected readonly grantOptions = computed<SearchableSelectOption[]>(() =>
    grantableDefinitions(this.definitions()).map((def) => ({
      id: String(def.id),
      label: displayName(def.name, def.tier),
      hint: this.t('achievements.grant.optionHint', {
        scope: this.scopeLabel(def.scope),
        xp: this.amount(def.xp_reward),
      }),
      group: def.category,
    })),
  );
  /** Missing member, or the officer picked themselves (the server refuses self-grants). */
  protected readonly memberError = computed<TranslationKey | null>(() => {
    const id = Number(this.grantUserId());
    if (!id) return 'admin.achievements.grant.memberRequired';
    if (id === this.auth.profile()?.user_id) return 'admin.achievements.grant.self';
    return null;
  });

  // Editor
  protected readonly editorOpen = signal(false);
  protected readonly editing = signal<AchievementDefinition | null>(null);
  protected readonly draft = signal<DefinitionDraft>(emptyDraft());
  protected readonly submitted = signal(false);
  protected readonly saving = signal(false);
  protected readonly errors = computed(() => validateDraft(this.draft(), this.editing() ? 'edit' : 'create'));
  protected readonly draftTitleOnly = computed(() => isTitleOnly({ metric: this.draft().metric }));

  protected readonly scopeOptions = computed<SelectOption[]>(() => [
    { value: 'permanent', label: this.t('achievements.scope.permanent') },
    { value: 'seasonal', label: this.t('achievements.scope.seasonal') },
  ]);
  protected readonly kindOptions = computed<SelectOption[]>(() => [
    { value: 'manual', label: this.t('admin.achievements.kind.manual') },
    { value: 'auto', label: this.t('admin.achievements.kind.auto') },
  ]);
  /** Metrics allowed for the draft's scope; in edit mode the fixed metric is the only option. */
  protected readonly metricOptions = computed<SelectOption[]>(() => {
    const draft = this.draft();
    const metrics = this.editing() && draft.metric ? [draft.metric] : metricsForScope(draft.scope);
    return metrics.map((metric) => ({ value: metric, label: this.metricLabel(metric) }));
  });

  protected readonly columns: readonly DataTableColumn<AchievementDefinition>[] = [
    { key: 'name', label: 'admin.achievements.col.name', sortable: true, accessor: (row) => row.name },
    {
      key: 'category',
      label: 'admin.achievements.col.category',
      sortable: true,
      accessor: (row) => row.category,
    },
    { key: 'scope', label: 'admin.achievements.col.scope', sortable: true, accessor: (row) => row.scope },
    { key: 'rule', label: 'admin.achievements.col.rule', accessor: (row) => row.metric ?? row.kind },
    {
      key: 'xp',
      label: 'admin.achievements.col.xp',
      sortable: true,
      align: 'right',
      accessor: (row) => row.xp_reward,
    },
    {
      key: 'holders',
      label: 'admin.achievements.col.holders',
      sortable: true,
      align: 'right',
      accessor: (row) => row.holders,
    },
    { key: 'flags', label: 'admin.achievements.col.flags' },
    { key: 'actions', label: '' },
  ];

  protected readonly trackById = (row: AchievementDefinition): number => row.id;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.memberSearchTimer));
    void this.load();
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>): string =>
    this.translate.t(key, params);

  async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const rows = await firstValueFrom(
        this.api.get<AchievementDefinition[]>('api/progression/achievements/definitions', {
          include_archived: true,
        }),
      );
      this.definitions.set(Array.isArray(rows) ? rows : []);
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  // --- presentation -------------------------------------------------------------------------

  protected icon = achievementIcon;
  protected titleOnly = isTitleOnly;

  protected name(def: Pick<AchievementDefinition, 'name' | 'tier'>): string {
    return displayName(def.name, def.tier);
  }

  protected scopeLabel(scope: string): string {
    return this.t(scope === 'seasonal' ? 'achievements.scope.seasonal' : 'achievements.scope.permanent');
  }

  protected metricLabel(metric: string): string {
    return isKnownMetric(metric) ? this.t(`admin.achievements.metric.${metric}` as TranslationKey) : metric;
  }

  protected ruleLabel(def: AchievementDefinition): string {
    if (def.kind !== 'auto' || !def.metric) return this.t('admin.achievements.rule.manual');
    if (isTitleOnly(def)) {
      return this.t('admin.achievements.rule.finalRank', { threshold: this.amount(def.threshold ?? 1) });
    }
    if (isYesNoMetric(def.metric)) return this.metricLabel(def.metric);
    return this.t('admin.achievements.rule.auto', {
      metric: this.metricLabel(def.metric),
      threshold: this.amount(def.threshold ?? 1),
    });
  }

  protected amount(value: number): string {
    return new Intl.NumberFormat(this.translate.locale()).format(value);
  }

  protected rarity(percent: number): string {
    return formatRarity(percent, this.translate.locale());
  }

  protected textValue(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  protected selectValue(event: Event): string {
    return (event.target as HTMLSelectElement).value;
  }

  protected checkedValue(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected asScope(value: string): AchievementScope {
    return value === 'seasonal' ? 'seasonal' : 'permanent';
  }

  protected asKind(value: string): AchievementKind {
    return value === 'auto' ? 'auto' : 'manual';
  }

  protected setFilter<K extends keyof CatalogFilters>(key: K, value: CatalogFilters[K] | string | boolean): void {
    this.filters.update((current) => ({ ...current, [key]: value }));
  }

  // --- catalog actions ----------------------------------------------------------------------

  protected rowMenu(def: AchievementDefinition): MenuItem[] {
    return [
      { id: 'edit', label: this.t('common.edit'), icon: 'edit' },
      def.archived_at
        ? { id: 'restore', label: this.t('admin.achievements.restore'), separatorBefore: true }
        : { id: 'archive', label: this.t('admin.achievements.archive'), separatorBefore: true },
    ];
  }

  protected onRowAction(def: AchievementDefinition, action: string): void {
    if (action === 'edit') this.openEdit(def);
    else if (action === 'archive') void this.setArchived(def, true);
    else if (action === 'restore') void this.setArchived(def, false);
  }

  private async setArchived(def: AchievementDefinition, archived: boolean): Promise<void> {
    try {
      const updated = await firstValueFrom(
        this.api.patch<AchievementDefinition>(`api/progression/achievements/definitions/${def.id}`, {
          archived,
        }),
      );
      this.replace(updated);
      this.toasts.success(this.t(archived ? 'admin.achievements.archived' : 'admin.achievements.restored'));
    } catch {
      this.toasts.error(this.t('common.error'));
    }
  }

  private replace(updated: AchievementDefinition | null | undefined): void {
    if (!updated) return;
    this.definitions.update((rows) => {
      const index = rows.findIndex((row) => row.id === updated.id);
      if (index === -1) return [...rows, updated];
      const next = rows.slice();
      next[index] = updated;
      return next;
    });
  }

  protected async evaluate(): Promise<void> {
    if (this.evaluating()) return;
    this.evaluating.set(true);
    try {
      const summary = await firstValueFrom(
        this.api.post<EvaluationSummary>('api/progression/achievements/evaluate'),
      );
      this.evaluation.set(summary);
      this.toasts.success(this.t('admin.achievements.evaluation.done'));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.evaluating.set(false);
    }
  }

  // --- editor -------------------------------------------------------------------------------

  protected openCreate(): void {
    this.editing.set(null);
    this.draft.set(emptyDraft());
    this.submitted.set(false);
    this.editorOpen.set(true);
  }

  protected openEdit(def: AchievementDefinition): void {
    this.editing.set(def);
    this.draft.set(draftFromDefinition(def));
    this.submitted.set(false);
    this.editorOpen.set(true);
  }

  protected closeEditor(): void {
    this.editorOpen.set(false);
  }

  protected patchDraft(patch: Partial<DefinitionDraft>): void {
    this.draft.update((current) => normalizeDraft({ ...current, ...patch }));
  }

  protected fieldError(field: DraftField): boolean {
    return this.submitted() && this.errors().includes(field);
  }

  protected async saveDefinition(event: Event): Promise<void> {
    event.preventDefault();
    this.submitted.set(true);
    if (this.errors().length > 0 || this.saving()) return;
    this.saving.set(true);
    const original = this.editing();
    try {
      if (original) {
        const body = toUpdateRequest(this.draft(), original);
        if (Object.keys(body).length > 0) {
          this.replace(
            await firstValueFrom(
              this.api.patch<AchievementDefinition>(
                `api/progression/achievements/definitions/${original.id}`,
                body,
              ),
            ),
          );
        }
        this.toasts.success(this.t('admin.achievements.saved'));
      } else {
        this.replace(
          await firstValueFrom(
            this.api.post<AchievementDefinition>(
              'api/progression/achievements/definitions',
              toCreateRequest(this.draft()),
            ),
          ),
        );
        this.toasts.success(this.t('admin.achievements.created'));
      }
      this.editorOpen.set(false);
    } catch (error) {
      this.toasts.error(
        error instanceof ApiError && error.status === 409
          ? this.t('admin.achievements.error.keyTaken')
          : this.t('common.error'),
      );
    } finally {
      this.saving.set(false);
    }
  }

  // --- grant --------------------------------------------------------------------------------

  protected searchMembers(query: string): void {
    clearTimeout(this.memberSearchTimer);
    const trimmed = query.trim();
    if (!trimmed) {
      this.memberOptions.set([]);
      this.memberSearching.set(false);
      return;
    }
    this.memberSearching.set(true);
    this.memberSearchTimer = setTimeout(() => void this.runMemberSearch(trimmed), 250);
  }

  private async runMemberSearch(query: string): Promise<void> {
    const seq = ++this.memberSearchSeq;
    try {
      const page = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', { username: query, limit: 25 }),
      );
      if (seq !== this.memberSearchSeq) return;
      const ownId = this.auth.profile()?.user_id;
      this.memberOptions.set(
        (page?.items ?? []).map((member) => ({
          id: String(member.id),
          label: member.username,
          hint: member.id === ownId ? this.t('admin.achievements.grant.you') : undefined,
        })),
      );
    } catch {
      if (seq === this.memberSearchSeq) this.toasts.error(this.t('common.error'));
    } finally {
      if (seq === this.memberSearchSeq) this.memberSearching.set(false);
    }
  }

  protected async submitGrant(event: Event): Promise<void> {
    event.preventDefault();
    this.grantSubmitted.set(true);
    const reason = this.grantReason().trim();
    const definitionId = Number(this.grantDefinitionId());
    if (this.memberError() || !definitionId || !reason || this.granting()) return;
    this.granting.set(true);
    try {
      const body: GrantAchievementRequest = {
        user_id: Number(this.grantUserId()),
        definition_id: definitionId,
        reason,
      };
      await firstValueFrom(this.api.post<UserAchievement>('api/progression/achievements/grants', body));
      this.toasts.success(this.t('achievements.grant.done'));
      this.grantDefinitionId.set('');
      this.grantReason.set('');
      this.grantSubmitted.set(false);
      await this.load();
    } catch (error) {
      let key: TranslationKey = 'common.error';
      if (error instanceof ApiError && error.status === 409) key = 'achievements.grant.alreadyHeld';
      else if (error instanceof ApiError && error.status === 403) key = 'achievements.forbidden';
      this.toasts.error(this.t(key));
    } finally {
      this.granting.set(false);
    }
  }
}
