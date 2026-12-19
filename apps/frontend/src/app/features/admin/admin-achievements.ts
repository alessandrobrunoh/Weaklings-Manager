import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { PaginatedData, UserProfile } from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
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
import { Stat, SummaryBand } from '../../shared/components/summary-band/summary-band';
import { AdminActivityIcon, type ActivityIconName } from './admin-activity-icon';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import {
  achievementTone,
  activeFilterCount,
  categoriesOf,
  DESCRIPTION_MAX,
  draftFromDefinition,
  EMPTY_FILTERS,
  emptyDraft,
  filterCatalog,
  filtersFromParams,
  filtersToParams,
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
/** Pause after the last keystroke before the catalog search is written to the URL. */
const FILTER_URL_DEBOUNCE_MS = 300;

/** Catalog icon names drawn with the local lucide set; others fall back to the shared glyph. */
const ACTIVITY_GLYPHS: Readonly<Record<string, ActivityIconName>> = {
  crown: 'crown',
  medal: 'medal',
  flame: 'flame',
  mountain: 'mountain',
  castle: 'castle',
  map: 'map',
  video: 'video',
  'calendar-check': 'calendar-check',
  'calendar-plus': 'calendar-plus',
  'message-circle': 'message-square',
  gift: 'gift',
};

/**
 * Achievement administration: the catalog as a card grid with its filters, the definition
 * editor, the manual grant dialog ("Grant manually") and the "Evaluate now" trigger.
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
    AdminActivityIcon,
    Checkbox,
    Dialog,
    EmptyState,
    ErrorState,
    FilterBar,
    Icon,
    Loading,
    Menu,
    PageHeader,
    SearchableSelect,
    Select,
    Stat,
    SummaryBand,
  ],
  styles: [
    ADMIN_ACTIVITY_STYLES,
    `
      :host {
        display: block;
        min-width: 0;
      }

      .achv-list {
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .achv-tile {
        position: relative;
      }

      .achv-tile--retired {
        opacity: 0.6;
      }

      .achv-tile__menu {
        flex-shrink: 0;
        margin: -0.375rem -0.5rem 0 0;
      }

      .achv-tile__rule {
        margin: 0;
        color: var(--color-text-tertiary);
        font-size: 0.75rem;
        font-weight: 500;
      }

      .achv-tile__desc {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }

      .achv-flags {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem 0.375rem;
        margin-top: 0.25rem;
      }

      .achv-panel {
        padding-bottom: 1rem;
      }
    `,
  ],
  template: `
    <app-page-header [title]="t('admin.achievements.title')" [subtitle]="t('admin.achievements.subtitle')">
      @if (canGrant()) {
        <button type="button" class="btn btn--soft" (click)="openGrant()">
          <app-admin-activity-icon name="gift" size="1.125rem" />
          {{ t('admin.achievements.grantManually') }}
        </button>
      }
      <!-- One root element per block: app-page-header projects by selector. -->
      @if (canManage()) {
        <button type="button" class="btn btn--primary" (click)="openCreate()">
          <app-icon name="plus" size="1.125rem" />
          {{ t('admin.achievements.create') }}
        </button>
      }
    </app-page-header>

    <div class="act-stack">
      @if (evaluation(); as summary) {
        <section class="act-panel achv-panel" aria-labelledby="achv-eval-heading" data-testid="achievements-evaluation">
          <div class="act-panel__head">
            <h2 id="achv-eval-heading" class="act-panel__title">
              {{ t('admin.achievements.evaluation.title') }}
            </h2>
          </div>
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

      @if (grantOpen()) {
        <app-dialog [title]="t('admin.achievements.grant.title')" icon="trophy" (closed)="closeGrant()">
        <form id="achv-grant-form" class="grid gap-4" aria-labelledby="achv-grant-heading" (submit)="submitGrant($event)" novalidate>
          <p id="achv-grant-heading" class="hint">{{ t('admin.achievements.grant.hint') }}</p>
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
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeGrant()">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn--primary" form="achv-grant-form" [disabled]="granting()">
            {{ t('achievements.grant.submit') }}
          </button>
        </div>
        </app-dialog>
      }

      <section class="act-section" aria-labelledby="achv-catalog-heading">
        <div class="act-section__head">
          <h2 id="achv-catalog-heading" class="section-title">{{ t('admin.achievements.catalog') }}</h2>
          @if (canManage()) {
            <button type="button" class="btn btn--ghost btn--sm" [disabled]="evaluating()" (click)="evaluate()">
              <app-icon name="refresh" size="0.875rem" />
              {{ evaluating() ? t('admin.achievements.evaluating') : t('admin.achievements.evaluate') }}
            </button>
          }
        </div>
        <app-filter-bar
          [searchLabel]="t('admin.achievements.search')"
          [searchPlaceholder]="t('admin.achievements.searchPlaceholder')"
          [query]="filters().query"
          [activeCount]="filterCount()"
          (queryChange)="setFilter('query', $event)"
          (clear)="clearFilters()"
        >
          <div class="filter-field">
            <label class="filter-field__label" for="achv-filter-scope">{{ t('admin.achievements.filter.scope') }}</label>
            <app-select
              inputId="achv-filter-scope"
              size="sm"
              [options]="scopeFilterOptions()"
              [value]="filters().scope"
              (valueChange)="setFilter('scope', $event)"
            />
          </div>
          <div class="filter-field">
            <label class="filter-field__label" for="achv-filter-kind">{{ t('admin.achievements.filter.kind') }}</label>
            <app-select
              inputId="achv-filter-kind"
              size="sm"
              [options]="kindFilterOptions()"
              [value]="filters().kind"
              (valueChange)="setFilter('kind', $event)"
            />
          </div>
          <div class="filter-field">
            <label class="filter-field__label" for="achv-filter-category">{{ t('admin.achievements.filter.category') }}</label>
            <app-select
              inputId="achv-filter-category"
              size="sm"
              [options]="categoryFilterOptions()"
              [value]="filters().category"
              (valueChange)="setFilter('category', $event)"
            />
          </div>
          <app-checkbox
            class="filter-check"
            inputId="achv-filter-archived"
            [label]="t('admin.achievements.filter.archived')"
            [checked]="filters().showArchived"
            (checkedChange)="setFilter('showArchived', $event)"
          />
        </app-filter-bar>

        @if (loading()) {
          <app-loading variant="lines" [label]="t('common.loading')" />
        } @else if (loadFailed()) {
          <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
        } @else if (filtered().length === 0) {
          <app-empty-state icon="trophy" [message]="t('admin.achievements.empty')" />
        } @else {
          <ul class="achv-list act-tiles" [attr.aria-label]="t('admin.achievements.tableLabel')">
            @for (row of filtered(); track row.id) {
              <li class="act-tile achv-tile" [class.achv-tile--retired]="!!row.archived_at">
                <span class="act-badge act-tone-{{ tone(row) }}">
                  @if (glyph(row.icon); as activityGlyph) {
                    <app-admin-activity-icon [name]="activityGlyph" size="1.625rem" />
                  } @else {
                    <app-icon [name]="icon(row.icon)" size="1.625rem" />
                  }
                </span>
                <div class="act-tile__body">
                  <h3 class="act-tile__title">{{ name(row) }}</h3>
                  @if (row.description) {
                    <p class="act-tile__sub achv-tile__desc">{{ row.description }}</p>
                    <p class="achv-tile__rule">{{ ruleLabel(row) }}</p>
                  } @else {
                    <p class="act-tile__sub">{{ ruleLabel(row) }}</p>
                  }
                  <div class="act-tile__meta">
                    <span class="act-tag" [class.act-tone-special]="row.kind === 'manual'">
                      {{ t(row.kind === 'manual' ? 'admin.achievements.kind.manual' : 'admin.achievements.kind.auto') }}
                    </span>
                    <span>{{ t('admin.achievements.haveIt', { percent: rarity(row.rarity_percent), count: amount(row.holders) }) }}</span>
                    @if (!titleOnly(row)) {
                      <span>· {{ t('admin.achievements.xpReward', { xp: amount(row.xp_reward) }) }}</span>
                    }
                  </div>
                  <div class="achv-flags">
                    <span class="act-tag">{{ scopeLabel(row.scope) }}</span>
                    <span class="act-tag">{{ row.category }}</span>
                    @if (row.archived_at) {
                      <span class="act-tag act-tone-error">{{ t('admin.achievements.flag.archived') }}</span>
                    }
                    @if (titleOnly(row)) {
                      <span class="act-tag act-tone-warning">{{ t('admin.achievements.flag.titleOnly') }}</span>
                    }
                    @if (row.hidden) {
                      <span class="act-tag">{{ t('admin.achievements.flag.hidden') }}</span>
                    }
                    @if (row.repeatable) {
                      <span class="act-tag">{{ t('admin.achievements.flag.repeatable') }}</span>
                    }
                    @if (row.announce) {
                      <span class="act-tag act-tone-info">{{ t('admin.achievements.flag.announce') }}</span>
                    }
                  </div>
                </div>
                @if (canManage()) {
                  <div class="achv-tile__menu">
                    <app-menu
                      [items]="rowMenu(row)"
                      [label]="t('admin.achievements.rowMenu', { name: name(row) })"
                      (itemSelect)="onRowAction(row, $event)"
                    />
                  </div>
                }
              </li>
            }
          </ul>
        }
      </section>
    </div>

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
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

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
  /** Filter-bar state, mirrored to the URL so a shared link opens the same view. */
  protected readonly filters = signal<CatalogFilters>(filtersFromParams(this.route.snapshot.queryParamMap));
  protected readonly filtered = computed(() => filterCatalog(this.definitions(), this.filters()));
  protected readonly filterCount = computed(() => activeFilterCount(this.filters()));
  protected readonly categories = computed(() => categoriesOf(this.definitions()));
  protected readonly scopeFilterOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('common.all') },
    { value: 'seasonal', label: this.t('achievements.scope.seasonal') },
    { value: 'permanent', label: this.t('achievements.scope.permanent') },
  ]);
  protected readonly kindFilterOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('common.all') },
    { value: 'auto', label: this.t('admin.achievements.kind.auto') },
    { value: 'manual', label: this.t('admin.achievements.kind.manual') },
  ]);
  protected readonly categoryFilterOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('common.all') },
    ...this.categories().map((category) => ({ value: category, label: category })),
  ]);

  // Evaluation
  protected readonly evaluating = signal(false);
  protected readonly evaluation = signal<EvaluationSummary | null>(null);

  // Grant dialog
  protected readonly grantOpen = signal(false);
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

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.memberSearchTimer);
      clearTimeout(this.filterUrlTimer);
    });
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
  protected tone = achievementTone;

  /** The local lucide glyph for a catalog icon name, when the shared set has no close match. */
  protected glyph(icon: string | null | undefined): ActivityIconName | null {
    return ACTIVITY_GLYPHS[icon?.trim().toLowerCase() ?? ''] ?? null;
  }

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


  protected asScope(value: string): AchievementScope {
    return value === 'seasonal' ? 'seasonal' : 'permanent';
  }

  protected asKind(value: string): AchievementKind {
    return value === 'auto' ? 'auto' : 'manual';
  }

  protected setFilter<K extends keyof CatalogFilters>(key: K, value: CatalogFilters[K] | string | boolean): void {
    this.filters.update((current) => ({ ...current, [key]: value }));
    this.syncFiltersToUrl(key === 'query');
  }

  protected clearFilters(): void {
    this.filters.set(EMPTY_FILTERS);
    this.syncFiltersToUrl(false);
  }

  private filterUrlTimer: ReturnType<typeof setTimeout> | undefined;

  /** Writes the filters to the URL; typing in the search box is debounced. */
  private syncFiltersToUrl(debounce: boolean): void {
    clearTimeout(this.filterUrlTimer);
    const write = () =>
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: filtersToParams(this.filters()),
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    if (debounce) {
      this.filterUrlTimer = setTimeout(write, FILTER_URL_DEBOUNCE_MS);
    } else {
      write();
    }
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

  protected openGrant(): void {
    this.grantSubmitted.set(false);
    this.grantOpen.set(true);
  }

  protected closeGrant(): void {
    this.grantOpen.set(false);
  }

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
      this.grantOpen.set(false);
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
