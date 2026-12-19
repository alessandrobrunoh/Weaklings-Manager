import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, type Params } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AssignBuffRequest,
  BuffAssignmentView,
  BuffDefinitionView,
  BuffStacking,
  BuffTarget,
  PaginatedData,
  UpdateBuffAssignmentRequest,
  UserProfile,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { formatSignedPercent, toPercent } from '../../shared/components/buff-chips/buff-format';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { ChoiceGroup, type ChoiceOption } from '../../shared/components/choice-group/choice-group';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { DateInput } from '../../shared/components/date-input/date-input';
import { Dialog } from '../../shared/components/dialog/dialog';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import {
  assignableDefinitions,
  assignLimits,
  BUFF_STACKINGS,
  BUFF_TARGETS,
  canArchiveDefinition,
  canChangeAssignment,
  createDefinitionRequest,
  type DefinitionDraft,
  type DefinitionErrors,
  draftFromDefinition,
  effectMultiplier,
  emptyDefinitionDraft,
  endOfLocalDayIso,
  filterAssignments,
  toLocalDateInput,
  updateDefinitionRequest,
  validateDefinitionDraft,
  valueWithinLimits,
} from './buff-rules';

type ExpiryMode = 'default' | 'date' | 'permanent';

/** Pause after the last keystroke before a member search hits the server. */
const MEMBER_SEARCH_DEBOUNCE_MS = 250;
/** Pause after the last keystroke before a filter-bar search is written to the URL. */
const URL_SEARCH_DEBOUNCE_MS = 300;
/** Query-param prefix of the catalog table, so it does not share keys with the assignments filters. */
const CATALOG_URL_KEY = 'catalog';

/**
 * Buffs and debuffs admin (`/admin/buffs`).
 *
 * Two stacked sections. "Active now": who holds which buff, filtered by status (sent to the API),
 * member (sent to the API) and definition or text (client side), with assign, edit and revoke
 * dialogs. Officers with `buffs.assign` only see officer-assignable definitions and stay inside their
 * limit; nobody can pick themselves. "Catalog" (`buffs.manage` only): create, edit, archive and
 * restore definitions. Effects read as an XP-style multiplier tag ("XP ×1.25"), green for a buff and
 * red for a debuff.
 *
 * Both filter bars are mirrored to the URL: `search`, `status=all`, `member`, `definition` for the
 * assignments, and `catalog.search` (read by the catalog table) and `catalog.archived` for the catalog.
 */
@Component({
  selector: 'app-admin-buffs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    COMPACT_FEATURE_STYLES,
    ADMIN_ACTIVITY_STYLES,
    `
      .buffs-strong {
        color: var(--color-text);
        font-weight: 600;
      }

      .buffs-effect {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.25rem 0.5rem;
      }

      .buffs-why {
        display: block;
        max-width: 22rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--color-text-secondary);
      }

      .buffs-actions {
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        gap: 0.25rem;
      }
    `,
  ],
  imports: [
    Checkbox,
    ChoiceGroup,
    DataTable,
    DataTableCell,
    DateInput,
    Dialog,
    FilterBar,
    Icon,
    Menu,
    PageHeader,
    SearchableSelect,
    Select,
    StatusChip,
  ],
  template: `
    <app-page-header [title]="t('admin.buffs.title')" [subtitle]="t('admin.buffs.subtitle')">
      @if (canAssign()) {
        <button type="button" class="btn btn--primary" (click)="openAssign()">
          <app-icon name="plus" size="1.125rem" />
          {{ t('admin.buffs.assign') }}
        </button>
      }
    </app-page-header>

    <div class="act-stack">
      <section class="act-section" aria-labelledby="buffs-active-title">
        <h2 id="buffs-active-title" class="section-title">
          {{ t(activeOnly() ? 'admin.buffs.activeNow' : 'admin.buffs.tab.assignments') }}
        </h2>

        <app-filter-bar
          [searchLabel]="t('admin.buffs.filter.search')"
          [searchPlaceholder]="t('admin.buffs.filter.searchPlaceholder')"
          [query]="search()"
          [activeCount]="activeFilterCount()"
          (queryChange)="onSearch($event)"
          (clear)="clearFilters()"
        >
          <label class="filter-field">
            <span class="filter-field__label">{{ t('admin.buffs.filter.status') }}</span>
            <app-select
              size="sm"
              data-filter="status"
              [options]="statusFilterOptions()"
              [value]="activeOnly() ? 'active' : 'all'"
              [ariaLabel]="t('admin.buffs.filter.status')"
              (valueChange)="onStatusFilter($event)"
            />
          </label>
          <div class="filter-field">
            <span class="filter-field__label">{{ t('admin.buffs.filter.member') }}</span>
            <app-searchable-select
              [options]="filterMemberOptions()"
              [value]="filterMemberId()"
              [remote]="true"
              [emptyLabel]="t('admin.buffs.filter.anyMember')"
              [searchPlaceholder]="t('admin.buffs.field.searchMembers')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('admin.buffs.field.typeToSearch')"
              [ariaLabel]="t('admin.buffs.filter.member')"
              (valueChange)="onFilterMember($event)"
              (searchChange)="onFilterMemberSearch($event)"
            />
          </div>
          <label class="filter-field">
            <span class="filter-field__label">{{ t('admin.buffs.filter.definition') }}</span>
            <app-select
              size="sm"
              data-filter="definition"
              [options]="definitionFilterOptions()"
              [value]="filterDefinitionId() === null ? '' : '' + filterDefinitionId()"
              [ariaLabel]="t('admin.buffs.filter.definition')"
              (valueChange)="onDefinitionFilter($event)"
            />
          </label>
        </app-filter-bar>

        <app-data-table
          [columns]="assignmentColumns"
          [rows]="visibleAssignments()"
          [loading]="assignmentsLoading()"
          [error]="assignmentsFailed()"
          (retry)="loadAssignments()"
          [trackBy]="trackById"
          [hideSearch]="true"
          [syncUrl]="false"
          [pageSize]="25"
          [mobileLayout]="'stack'"
          [ariaLabel]="t('admin.buffs.tab.assignments')"
          emptyLabel="admin.buffs.empty"
          exportFileName="buff-assignments"
        >
          <ng-template dataTableCell="username" let-row>
            <span class="buffs-strong">{{ row.username }}</span>
          </ng-template>
          <ng-template dataTableCell="buff" let-row>
            <span class="buffs-effect">
              <span
                class="act-tag"
                [class]="effectTone(row.value_percent)"
                [title]="targetLabel(row.target) + ' ' + signed(row.value_percent)"
              >{{ effectTag(row.target, row.value_percent) }}</span>
              <span class="hint">{{ row.name }}</span>
            </span>
          </ng-template>
          <ng-template dataTableCell="expires_at" let-row>
            @if (row.revoked_at) {
              <app-status-chip value="revoked" [label]="t('admin.buffs.revoked')" toneOverride="neutral" />
            } @else if (!row.active) {
              <app-status-chip value="ended" [label]="t('admin.buffs.ended')" toneOverride="neutral" />
            } @else {
              {{ row.expires_at ? formatDate(row.expires_at) : t('admin.buffs.permanent') }}
            }
          </ng-template>
          <ng-template dataTableCell="reason" let-row>
            <span class="buffs-why" [title]="row.reason">{{ row.reason }}</span>
            <span class="hint block">
              {{ row.assigned_by
                ? t('admin.buffs.assignedVia', { source: sourceLabel(row.source), name: row.assigned_by })
                : sourceLabel(row.source) }}
            </span>
            @if (row.revoke_reason) {
              <span class="hint block max-w-xs truncate" [title]="row.revoke_reason">
                {{ t('admin.buffs.revokedBecause', { reason: row.revoke_reason }) }}
              </span>
            }
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            @if (canChange(row)) {
              <span class="buffs-actions">
                <button
                  type="button"
                  class="btn btn--ghost btn--icon btn--sm"
                  [attr.aria-label]="t('admin.buffs.editNamed', { name: row.name, member: row.username })"
                  [title]="t('common.edit')"
                  (click)="openEdit(row)"
                >
                  <app-icon name="edit" size="1rem" />
                  <span class="sr-only">{{ t('common.edit') }}</span>
                </button>
                <button
                  type="button"
                  class="btn btn--ghost btn--icon btn--sm"
                  [attr.aria-label]="t('admin.buffs.revokeTitle', { name: row.name, member: row.username })"
                  [title]="t('admin.buffs.revoke')"
                  (click)="openRevoke(row)"
                >
                  <app-icon name="close" size="1rem" />
                  <span class="sr-only">{{ t('admin.buffs.revoke') }}</span>
                </button>
              </span>
            }
          </ng-template>
        </app-data-table>
      </section>

      @if (canManage()) {
        <section class="act-section" aria-labelledby="buffs-catalog-title">
          <div class="act-section__head">
            <div class="grid gap-1">
              <h2 id="buffs-catalog-title" class="section-title">{{ t('admin.buffs.tab.definitions') }}</h2>
              <p class="hint">{{ t('admin.buffs.definitions.hint') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-3">
              <button type="button" class="btn btn--soft" (click)="openDefinition(null)">
                <app-icon name="plus" size="1rem" />
                {{ t('admin.buffs.definitions.create') }}
              </button>
            </div>
          </div>

        <app-filter-bar
          [searchLabel]="t('admin.buffs.definitions.search')"
          [query]="catalogSearch()"
          [activeCount]="catalogFilterCount()"
          (queryChange)="onCatalogSearch($event)"
          (clear)="clearCatalogFilters()"
        >
          <app-checkbox
            inputId="buff-definitions-archived"
            [label]="t('admin.buffs.definitions.showArchived')"
            [checked]="showArchived()"
            (checkedChange)="onShowArchived($event)"
          />
        </app-filter-bar>

        <app-data-table
          [columns]="definitionColumns"
          [rows]="visibleDefinitions()"
          [loading]="definitionsLoading()"
          [error]="definitionsFailed()"
          (retry)="loadDefinitions()"
          [trackBy]="trackById"
          [hideSearch]="true"
          [urlKey]="CATALOG_URL_KEY"
          [pageSize]="25"
          [mobileLayout]="'stack'"
          [ariaLabel]="t('admin.buffs.tab.definitions')"
          emptyLabel="admin.buffs.definitions.empty"
          exportFileName="buff-definitions"
        >
          <ng-template dataTableCell="name" let-row>
            <span class="buffs-strong">{{ row.name }}</span>
            @if (row.system || row.key) {
              <span class="chip chip--sm chip--neutral ms-2">{{ t('admin.buffs.definitions.system') }}</span>
            }
            @if (row.archived_at) {
              <span class="chip chip--sm chip--muted ms-2">{{ t('admin.buffs.definitions.archived') }}</span>
            }
            <span class="hint block">
              {{ targetLabel(row.target) }} · {{ stackingLabel(row.stacking) }} ·
              {{ row.officer_assignable
                ? (row.max_percent
                    ? t('admin.buffs.definitions.officer') + ' ' + t('admin.buffs.definitions.upTo', { value: row.max_percent })
                    : t('admin.buffs.definitions.officer'))
                : t('admin.buffs.definitions.adminOnly') }}
              · {{ t('admin.buffs.definitions.activeCount', { count: row.active_count }) }}
            </span>
            @if (row.description) {
              <span class="hint block max-w-md truncate" [title]="row.description">{{ row.description }}</span>
            }
          </ng-template>
          <ng-template dataTableCell="value" let-row>
            <span
              class="act-tag"
              [class]="effectTone(row.value_percent)"
              [title]="targetLabel(row.target) + ' ' + signed(row.value_percent)"
            >{{ effectTag(row.target, row.value_percent) }}</span>
          </ng-template>
          <ng-template dataTableCell="duration" let-row>
            {{ row.default_duration_days != null
              ? t('admin.buffs.days', { count: row.default_duration_days })
              : t('admin.buffs.permanent') }}
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            <span class="buffs-actions">
              <button
                type="button"
                class="btn btn--ghost btn--icon btn--sm"
                [attr.aria-label]="t('admin.buffs.definitions.editNamed', { name: row.name })"
                [title]="t('common.edit')"
                (click)="openDefinition(row)"
              >
                <app-icon name="edit" size="1rem" />
                <span class="sr-only">{{ t('common.edit') }}</span>
              </button>
              @if (canArchive(row)) {
                <app-menu
                  [items]="row.archived_at ? restoreMenu() : archiveMenu()"
                  [label]="t('admin.buffs.definitions.moreNamed', { name: row.name })"
                  (itemSelect)="setArchived(row, $event === 'archive')"
                />
              }
            </span>
          </ng-template>
        </app-data-table>
        </section>
      }
    </div>

    <!-- Assign / edit assignment -->
    @if (assignOpen()) {
      <app-dialog
        [title]="editing() ? t('admin.buffs.edit') : t('admin.buffs.assign')"
        [subtitle]="editing() ? editing()!.username + ' · ' + editing()!.name : undefined"
        size="md"
        (closed)="closeAssign()"
      >
        <form id="buff-assign-form" class="grid gap-4" novalidate (submit)="submitAssign($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>

          @if (!editing()) {
            <div class="grid gap-1">
              <span class="label" id="buff-assign-member-label">
                {{ t('admin.buffs.field.member') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-searchable-select
                [options]="assignMemberOptions()"
                [value]="assignMemberId()"
                [remote]="true"
                [required]="true"
                [emptyLabel]="t('admin.buffs.field.pickMember')"
                [searchPlaceholder]="t('admin.buffs.field.searchMembers')"
                [noMatchesLabel]="t('picker.noMatches')"
                [emptyOptionsLabel]="t('admin.buffs.field.typeToSearch')"
                [ariaLabel]="t('admin.buffs.field.member')"
                (valueChange)="onAssignMember($event)"
                (searchChange)="onAssignMemberSearch($event)"
              />
              @if (selfAssign()) {
                <span class="text-xs" role="alert" style="color: var(--color-error)">{{ t('admin.buffs.error.self') }}</span>
              } @else {
                <span class="hint">{{ t('admin.buffs.field.memberHint') }}</span>
              }
            </div>

            <label class="grid gap-1">
              <span class="label">
                {{ t('admin.buffs.field.definition') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-select
                data-field="definition"
                [required]="true"
                [options]="assignDefinitionOptions()"
                [value]="assignDefinitionId() === null ? '' : '' + assignDefinitionId()"
                [placeholder]="t('admin.buffs.field.pickDefinition')"
                [ariaLabel]="t('admin.buffs.field.definition')"
                (valueChange)="onAssignDefinition($event)"
              />
              @if (assignable().length === 0 && !definitionsLoading()) {
                <span class="hint">{{ t('admin.buffs.field.noAssignable') }}</span>
              } @else if (assignDefinition()?.description) {
                <span class="hint">{{ assignDefinition()!.description }}</span>
              }
            </label>
          }

          @if (assignDefinition(); as definition) {
            <label class="grid gap-1">
              <span class="label">
                {{ t('admin.buffs.field.value') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <span class="flex items-center gap-2">
                <span class="mono font-semibold" aria-hidden="true">{{ assignLimitsFor()!.sign < 0 ? '−' : '+' }}</span>
                <input
                  class="input num"
                  type="number"
                  inputmode="decimal"
                  step="0.01"
                  min="0.01"
                  data-field="value"
                  [attr.max]="assignLimitsFor()!.max"
                  [attr.aria-invalid]="assignTried() && !valueOk() ? 'true' : null"
                  aria-describedby="buff-assign-value-hint"
                  [value]="assignValue()"
                  (input)="assignValue.set(inputValue($event))"
                />
                <span aria-hidden="true">%</span>
              </span>
              <span id="buff-assign-value-hint" class="hint" [style.color]="assignTried() && !valueOk() ? 'var(--color-error)' : null">
                {{ assignLimitsFor()!.sign < 0 ? t('admin.buffs.field.valueHintDebuff', { max: assignLimitsFor()!.max }) : t('admin.buffs.field.valueHintBuff', { max: assignLimitsFor()!.max }) }}
              </span>
            </label>

            <fieldset class="grid gap-2">
              <legend class="label">{{ t('admin.buffs.field.expiry') }}</legend>
              <app-choice-group
                data-field="expiry"
                [options]="expiryOptions()"
                [value]="expiryMode()"
                [ariaLabel]="t('admin.buffs.field.expiry')"
                (valueChange)="expiryMode.set($any($event))"
              />
              @if (expiryMode() === 'date') {
                <div class="grid gap-1">
                  <label class="label" for="buff-assign-expires">{{ t('admin.buffs.field.expiresAt') }}</label>
                  <app-date-input
                    inputId="buff-assign-expires"
                    data-field="expires"
                    [min]="today()"
                    [invalid]="assignTried() && !dateOk()"
                    [value]="assignDate()"
                    (valueChange)="assignDate.set($event)"
                  />
                  @if (assignTried() && !dateOk()) {
                    <span class="text-xs" role="alert" style="color: var(--color-error)">{{ t('admin.buffs.error.date') }}</span>
                  }
                </div>
              }
            </fieldset>

            @if (!editing() && definition.stacking === 'unique') {
              <p class="hint">{{ t('admin.buffs.uniqueReplaces') }}</p>
            }
          }

          <label class="grid gap-1">
            <span class="label">
              {{ t('admin.buffs.field.reason') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <textarea
              class="textarea"
              rows="3"
              maxlength="280"
              required
              data-field="reason"
              [attr.aria-invalid]="assignTried() && !assignReason().trim() ? 'true' : null"
              [value]="assignReason()"
              (input)="assignReason.set(inputValue($event))"
            ></textarea>
            <span class="hint">{{ t('admin.buffs.field.reasonHint') }}</span>
          </label>
        </form>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="closeAssign()">{{ t('common.cancel') }}</button>
          <button type="submit" form="buff-assign-form" class="btn btn--primary" [disabled]="savingAssign() || selfAssign()">
            {{ editing() ? t('common.save') : t('admin.buffs.assign') }}
          </button>
        </div>
      </app-dialog>
    }

    <!-- Revoke -->
    @if (revoking(); as row) {
      <app-dialog
        [title]="t('admin.buffs.revokeTitle', { name: row.name, member: row.username })"
        [subtitle]="t('admin.buffs.revokeHint')"
        size="sm"
        (closed)="revoking.set(null)"
      >
        <form id="buff-revoke-form" class="grid gap-3" novalidate (submit)="submitRevoke($event)">
          <label class="grid gap-1">
            <span class="label">
              {{ t('admin.buffs.field.revokeReason') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <textarea
              class="textarea"
              rows="3"
              maxlength="280"
              required
              data-field="revoke-reason"
              [value]="revokeReason()"
              (input)="revokeReason.set(inputValue($event))"
            ></textarea>
          </label>
        </form>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="revoking.set(null)">{{ t('common.cancel') }}</button>
          <button
            type="submit"
            form="buff-revoke-form"
            class="btn btn--danger"
            [disabled]="savingAssign() || !revokeReason().trim()"
          >
            {{ t('admin.buffs.revoke') }}
          </button>
        </div>
      </app-dialog>
    }

    <!-- Definition create / edit -->
    @if (definitionOpen()) {
      <app-dialog
        [title]="editingDefinition() ? t('admin.buffs.definitions.edit') : t('admin.buffs.definitions.create')"
        size="lg"
        (closed)="definitionOpen.set(false)"
      >
        <form id="buff-definition-form" class="grid gap-4 sm:grid-cols-2" novalidate (submit)="submitDefinition($event)">
          <p class="hint sm:col-span-2">{{ t('validation.requiredLegend') }}</p>
          @if (editingDefinition()?.key; as key) {
            <label class="grid gap-1 sm:col-span-2">
              <span class="label">{{ t('admin.buffs.def.key') }}</span>
              <input class="input mono" [value]="key" readonly />
              <span class="hint">{{ t('admin.buffs.def.keyHint') }}</span>
            </label>
          }
          <label class="grid gap-1">
            <span class="label">
              {{ t('admin.buffs.def.name') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input
              class="input"
              maxlength="60"
              required
              data-field="def-name"
              [attr.aria-invalid]="definitionErrors().name ? 'true' : null"
              [value]="draft().name"
              (input)="patchDraft({ name: inputValue($event) })"
            />
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('admin.buffs.def.icon') }}</span>
            <input class="input" maxlength="40" [value]="draft().icon" (input)="patchDraft({ icon: inputValue($event) })" />
            <span class="hint">{{ t('admin.buffs.def.iconHint') }}</span>
          </label>
          <label class="grid gap-1 sm:col-span-2">
            <span class="label">{{ t('admin.buffs.def.description') }}</span>
            <textarea
              class="textarea"
              rows="2"
              maxlength="280"
              [value]="draft().description"
              (input)="patchDraft({ description: inputValue($event) })"
            ></textarea>
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('admin.buffs.def.kind') }}</span>
            <app-select
              data-field="def-kind"
              [options]="kindOptions()"
              [value]="draft().kind"
              [disabled]="!!editingDefinition()"
              [ariaLabel]="t('admin.buffs.def.kind')"
              (valueChange)="patchDraft({ kind: $any($event) })"
            />
            <span class="hint">{{ t('admin.buffs.def.kindHint') }}</span>
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('admin.buffs.def.target') }}</span>
            <app-select
              data-field="def-target"
              [options]="targetOptions()"
              [value]="draft().target"
              [disabled]="!!editingDefinition()"
              [ariaLabel]="t('admin.buffs.def.target')"
              (valueChange)="patchDraft({ target: $any($event) })"
            />
            @if (draft().target === 'split_weight') {
              <span class="hint">{{ t('admin.buffs.def.splitHint') }}</span>
            }
          </label>
          <label class="grid gap-1">
            <span class="label">
              {{ t('admin.buffs.def.value') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input
              class="input num"
              type="number"
              inputmode="decimal"
              step="0.01"
              min="0"
              max="400"
              required
              data-field="def-value"
              [attr.aria-invalid]="definitionErrors().value ? 'true' : null"
              [value]="draft().value"
              (input)="patchDraft({ value: inputValue($event) })"
            />
            <span class="hint">{{ t('admin.buffs.def.valueHint') }}</span>
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('admin.buffs.def.max') }}</span>
            <input
              class="input num"
              type="number"
              inputmode="decimal"
              step="0.01"
              min="0"
              max="400"
              data-field="def-max"
              [attr.aria-invalid]="definitionErrors().max ? 'true' : null"
              [value]="draft().max"
              (input)="patchDraft({ max: inputValue($event) })"
            />
            <span class="hint">{{ t('admin.buffs.def.maxHint') }}</span>
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('admin.buffs.def.stacking') }}</span>
            <app-select
              data-field="def-stacking"
              [options]="stackingOptions()"
              [value]="draft().stacking"
              [disabled]="definitionIsSystem()"
              [ariaLabel]="t('admin.buffs.def.stacking')"
              (valueChange)="patchDraft({ stacking: $any($event) })"
            />
          </label>
          <label class="grid gap-1">
            <span class="label">{{ t('admin.buffs.def.duration') }}</span>
            <input
              class="input num"
              type="number"
              inputmode="numeric"
              step="1"
              min="1"
              max="3650"
              data-field="def-duration"
              [attr.aria-invalid]="definitionErrors().duration ? 'true' : null"
              [value]="draft().duration"
              (input)="patchDraft({ duration: inputValue($event) })"
            />
            <span class="hint">{{ t('admin.buffs.def.durationHint') }}</span>
          </label>
          <div class="sm:col-span-2">
            <app-checkbox
              inputId="buff-definition-officer"
              [label]="t('admin.buffs.def.officerAssignable')"
              [hint]="definitionIsSystem() ? t('admin.buffs.systemNote') : ''"
              [disabled]="definitionIsSystem()"
              [checked]="draft().officerAssignable"
              (checkedChange)="patchDraft({ officerAssignable: $event })"
            />
          </div>
          @if (definitionTried() && hasDefinitionErrors()) {
            <p class="text-xs sm:col-span-2" role="alert" style="color: var(--color-error)">{{ t('admin.buffs.error.required') }}</p>
          }
        </form>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="definitionOpen.set(false)">{{ t('common.cancel') }}</button>
          <button type="submit" form="buff-definition-form" class="btn btn--primary" [disabled]="savingDefinition()">
            {{ t('common.save') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminBuffs {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(TranslateService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly initialParams = this.route.snapshot.queryParamMap;

  protected readonly CATALOG_URL_KEY = CATALOG_URL_KEY;
  protected readonly targets = BUFF_TARGETS;
  protected readonly stackings = BUFF_STACKINGS;

  protected readonly canManage = computed(() => this.auth.hasPermission('buffs.manage'));
  protected readonly canAssign = computed(() => this.canManage() || this.auth.hasPermission('buffs.assign'));
  private readonly myUserId = computed(() => this.auth.profile()?.user_id ?? null);

  // ------------------------------------------------------------ catalog state
  protected readonly definitions = signal<BuffDefinitionView[]>([]);
  protected readonly definitionsLoading = signal(true);
  protected readonly definitionsFailed = signal(false);
  protected readonly showArchived = signal(this.initialParams.get(`${CATALOG_URL_KEY}.archived`) === 'true');
  /** Catalog search box; the catalog table filters by the `catalog.search` param it writes. */
  protected readonly catalogSearch = signal(this.initialParams.get(`${CATALOG_URL_KEY}.search`) ?? '');
  protected readonly catalogFilterCount = computed(
    () => Number(this.showArchived()) + Number(!!this.catalogSearch().trim()),
  );
  protected readonly visibleDefinitions = computed(() =>
    this.showArchived() ? this.definitions() : this.definitions().filter((definition) => !definition.archived_at),
  );
  protected readonly assignable = computed(() => assignableDefinitions(this.definitions(), this.canManage()));

  // ------------------------------------------------------- assignment state
  protected readonly assignments = signal<BuffAssignmentView[]>([]);
  protected readonly assignmentsLoading = signal(true);
  protected readonly assignmentsFailed = signal(false);
  protected readonly activeOnly = signal(this.initialParams.get('status') !== 'all');
  protected readonly search = signal(this.initialParams.get('search') ?? '');
  protected readonly filterDefinitionId = signal<number | null>(positiveIdParam(this.initialParams.get('definition')));
  protected readonly filterMemberId = signal(String(positiveIdParam(this.initialParams.get('member')) ?? ''));
  private readonly filterMemberResults = signal<SearchableSelectOption[]>([]);
  private readonly filterMemberPicked = signal<SearchableSelectOption | null>(null);
  protected readonly filterMemberOptions = computed(() => withPicked(this.filterMemberResults(), this.filterMemberPicked()));
  protected readonly visibleAssignments = computed(() =>
    filterAssignments(this.assignments(), { definitionId: this.filterDefinitionId(), search: this.search() }),
  );
  protected readonly activeFilterCount = computed(
    () =>
      Number(!this.activeOnly()) +
      Number(this.filterDefinitionId() !== null) +
      Number(!!this.filterMemberId()) +
      Number(!!this.search().trim()),
  );

  // ------------------------------------------------- assign / edit dialog
  protected readonly assignOpen = signal(false);
  protected readonly editing = signal<BuffAssignmentView | null>(null);
  protected readonly assignMemberId = signal('');
  private readonly assignMemberResults = signal<SearchableSelectOption[]>([]);
  private readonly assignMemberPicked = signal<SearchableSelectOption | null>(null);
  protected readonly assignMemberOptions = computed(() => withPicked(this.assignMemberResults(), this.assignMemberPicked()));
  protected readonly assignDefinitionId = signal<number | null>(null);
  protected readonly assignValue = signal('');
  protected readonly expiryMode = signal<ExpiryMode>('default');
  protected readonly assignDate = signal('');
  protected readonly assignReason = signal('');
  protected readonly assignTried = signal(false);
  protected readonly savingAssign = signal(false);
  protected readonly today = signal(toLocalDateInput(new Date().toISOString()));

  protected readonly assignDefinition = computed(() => {
    const id = this.editing()?.definition_id ?? this.assignDefinitionId();
    return id === null ? null : (this.definitions().find((definition) => definition.id === id) ?? null);
  });
  protected readonly assignLimitsFor = computed(() => {
    const definition = this.assignDefinition();
    return definition ? assignLimits(definition, this.canManage()) : null;
  });
  protected readonly selfAssign = computed(() => {
    const me = this.myUserId();
    return !this.editing() && me !== null && this.assignMemberId() === String(me);
  });
  protected readonly valueOk = computed(() => {
    const limits = this.assignLimitsFor();
    const magnitude = Number(this.assignValue());
    return !!limits && this.assignValue().trim() !== '' && valueWithinLimits(magnitude * limits.sign, limits);
  });
  protected readonly dateOk = computed(() => {
    if (this.expiryMode() !== 'date') return true;
    const iso = endOfLocalDayIso(this.assignDate());
    return !!iso && new Date(iso).getTime() > Date.now();
  });

  // ------------------------------------------------------------ revoke
  protected readonly revoking = signal<BuffAssignmentView | null>(null);
  protected readonly revokeReason = signal('');

  // ------------------------------------------------- definition dialog
  protected readonly definitionOpen = signal(false);
  protected readonly editingDefinition = signal<BuffDefinitionView | null>(null);
  protected readonly draft = signal<DefinitionDraft>(emptyDefinitionDraft());
  protected readonly definitionTried = signal(false);
  protected readonly savingDefinition = signal(false);
  protected readonly definitionIsSystem = computed(() => {
    const definition = this.editingDefinition();
    return !!definition && (definition.system || !!definition.key);
  });
  protected readonly definitionErrors = computed<DefinitionErrors>(() =>
    this.definitionTried() ? validateDefinitionDraft(this.draft(), this.definitionIsSystem()) : {},
  );
  protected readonly hasDefinitionErrors = computed(() => Object.keys(this.definitionErrors()).length > 0);
  protected readonly archiveMenu = computed<MenuItem[]>(() => [
    { id: 'archive', label: this.t('admin.buffs.definitions.archive'), disabled: this.savingDefinition() },
  ]);
  protected readonly restoreMenu = computed<MenuItem[]>(() => [
    { id: 'restore', label: this.t('admin.buffs.definitions.restore'), disabled: this.savingDefinition() },
  ]);

  // ------------------------------------------------------- picker options
  protected readonly statusFilterOptions = computed<SelectOption[]>(() => [
    { value: 'active', label: this.t('admin.buffs.filter.active') },
    { value: 'all', label: this.t('admin.buffs.filter.all') },
  ]);
  protected readonly definitionFilterOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('admin.buffs.filter.anyDefinition') },
    ...this.definitions().map((definition) => ({ value: String(definition.id), label: definition.name })),
  ]);
  protected readonly assignDefinitionOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t('admin.buffs.field.pickDefinition') },
    ...this.assignable().map((definition) => ({
      value: String(definition.id),
      label: `${definition.name} (${this.signed(definition.value_percent)} · ${this.targetLabel(definition.target)})`,
    })),
  ]);
  protected readonly expiryOptions = computed<ChoiceOption[]>(() => {
    const definition = this.assignDefinition();
    const options: ChoiceOption[] = [];
    if (!this.editing()) {
      options.push({
        id: 'default',
        label: definition?.default_duration_days
          ? this.t('admin.buffs.field.expiryDefault', { days: definition.default_duration_days })
          : this.t('admin.buffs.field.expiryDefaultNone'),
      });
    }
    options.push(
      { id: 'date', label: this.t('admin.buffs.field.expiryDate') },
      { id: 'permanent', label: this.t('admin.buffs.field.expiryPermanent') },
    );
    return options;
  });
  protected readonly kindOptions = computed<SelectOption[]>(() => [
    { value: 'buff', label: this.t('buffs.kind.buff') },
    { value: 'debuff', label: this.t('buffs.kind.debuff') },
  ]);
  protected readonly targetOptions = computed<SelectOption[]>(() =>
    this.targets.map((target) => ({ value: target, label: this.targetLabel(target) })),
  );
  protected readonly stackingOptions = computed<SelectOption[]>(() =>
    this.stackings.map((stacking) => ({ value: stacking, label: this.stackingLabel(stacking) })),
  );

  private filterSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private assignSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private memberSearchRequest = 0;

  protected readonly trackById = (row: { id: number }): number => row.id;

  protected readonly assignmentColumns: DataTableColumn<BuffAssignmentView>[] = [
    { key: 'username', label: 'admin.buffs.col.member', sortable: true, accessor: (row) => row.username },
    {
      key: 'buff',
      label: 'admin.buffs.col.effect',
      sortable: true,
      accessor: (row) => row.name,
      comparator: (a, b) => toPercent(a.value_percent) - toPercent(b.value_percent),
      exportValue: (row) => `${row.name} (${this.targetLabel(row.target)} ${row.value_percent}%)`,
    },
    {
      key: 'reason',
      label: 'admin.buffs.col.why',
      accessor: (row) => row.reason,
      exportValue: (row) => [row.reason, this.sourceLabel(row.source), row.assigned_by ?? ''].filter(Boolean).join(' · '),
    },
    {
      key: 'expires_at',
      label: 'admin.buffs.col.expires',
      sortable: true,
      accessor: (row) => row.expires_at ?? '',
      comparator: (a, b) => expirySortValue(a) - expirySortValue(b),
    },
    { key: 'actions', label: '', align: 'right' },
  ];

  protected readonly definitionColumns: DataTableColumn<BuffDefinitionView>[] = [
    { key: 'name', label: 'admin.buffs.def.name', sortable: true, searchable: true, accessor: (row) => row.name },
    {
      key: 'value',
      label: 'admin.buffs.col.effect',
      sortable: true,
      accessor: (row) => toPercent(row.value_percent),
      exportValue: (row) => `${this.targetLabel(row.target)} ${row.value_percent}%`,
    },
    {
      key: 'duration',
      label: 'admin.buffs.col.length',
      sortable: true,
      accessor: (row) => (row.default_duration_days != null ? row.default_duration_days : ''),
      comparator: (a, b) =>
        (a.default_duration_days ?? Number.MAX_SAFE_INTEGER) - (b.default_duration_days ?? Number.MAX_SAFE_INTEGER),
    },
    { key: 'actions', label: '', align: 'right' },
  ];

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.filterSearchTimer) clearTimeout(this.filterSearchTimer);
      if (this.assignSearchTimer) clearTimeout(this.assignSearchTimer);
      this.clearUrlSearchTimer();
    });
    void this.loadDefinitions();
    void this.loadAssignments();
  }

  protected t(key: TranslationKey, params?: Record<string, string | number>): string {
    return this.i18n.t(key, params);
  }

  protected inputValue(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  protected targetLabel(target: BuffTarget): string {
    return this.t(`buffs.target.${target}` as TranslationKey);
  }

  protected stackingLabel(stacking: BuffStacking): string {
    return this.t(`buffs.stacking.${stacking}` as TranslationKey);
  }

  protected sourceLabel(source: string): string {
    const key = `buffs.source.${source}` as TranslationKey;
    const label = this.t(key);
    return label === key ? source : label;
  }

  protected signed(value: string | number): string {
    return formatSignedPercent(value, this.i18n.locale());
  }

  protected formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(this.i18n.locale(), { dateStyle: 'medium' });
  }

  /** "XP ×1.25": the short target and the multiplier the value applies. */
  protected effectTag(target: BuffTarget, value: string | number): string {
    return `${this.t(`admin.buffs.effect.${target}` as TranslationKey)} ${effectMultiplier(value, this.i18n.locale())}`;
  }

  /** Green for a buff, red for a debuff; the sign of the multiplier says it too. */
  protected effectTone(value: string | number): string {
    return toPercent(value) < 0 ? 'act-tone-error' : 'act-tone-success';
  }

  protected canChange(row: BuffAssignmentView): boolean {
    return this.canAssign() && canChangeAssignment(row, this.myUserId(), this.canManage());
  }

  protected canArchive(row: BuffDefinitionView): boolean {
    // System buffs cannot be retired, except the split rules (switched off by archiving them).
    return canArchiveDefinition(row);
  }

  // ------------------------------------------------------------------ filters

  protected onSearch(text: string): void {
    this.search.set(text);
    this.writeQueryLater('search', text);
  }

  protected onCatalogSearch(text: string): void {
    this.catalogSearch.set(text);
    this.writeQueryLater(`${CATALOG_URL_KEY}.search`, text);
  }

  protected onShowArchived(checked: boolean): void {
    this.showArchived.set(checked);
    this.writeQuery({ [`${CATALOG_URL_KEY}.archived`]: checked ? 'true' : null });
  }

  protected clearCatalogFilters(): void {
    this.clearUrlSearchTimer(`${CATALOG_URL_KEY}.search`);
    this.catalogSearch.set('');
    this.showArchived.set(false);
    this.writeQuery({ [`${CATALOG_URL_KEY}.search`]: null, [`${CATALOG_URL_KEY}.archived`]: null });
  }

  protected onStatusFilter(value: string): void {
    this.activeOnly.set(value !== 'all');
    this.writeQuery({ status: this.activeOnly() ? null : 'all' });
    void this.loadAssignments();
  }

  protected onDefinitionFilter(value: string): void {
    this.filterDefinitionId.set(value ? Number(value) : null);
    this.writeQuery({ definition: value || null });
  }

  protected onFilterMember(id: string): void {
    this.filterMemberId.set(id);
    this.filterMemberPicked.set(this.filterMemberOptions().find((option) => option.id === id) ?? null);
    this.writeQuery({ member: id || null });
    void this.loadAssignments();
  }

  protected onFilterMemberSearch(term: string): void {
    if (this.filterSearchTimer) clearTimeout(this.filterSearchTimer);
    this.filterSearchTimer = setTimeout(() => {
      void this.searchMembers(term).then((options) => options && this.filterMemberResults.set(options));
    }, MEMBER_SEARCH_DEBOUNCE_MS);
  }

  protected clearFilters(): void {
    const reload = !this.activeOnly() || !!this.filterMemberId();
    this.clearUrlSearchTimer('search');
    this.search.set('');
    this.filterDefinitionId.set(null);
    this.filterMemberId.set('');
    this.filterMemberPicked.set(null);
    this.activeOnly.set(true);
    this.writeQuery({ search: null, status: null, definition: null, member: null });
    if (reload) void this.loadAssignments();
  }

  /** Mirrors filter state to the URL (replacing the entry), so a shared link restores the view. */
  private writeQuery(queryParams: Params): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  /** Pending debounced URL writes of the search boxes, by query param. */
  private readonly urlSearchTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private writeQueryLater(key: string, text: string): void {
    this.clearUrlSearchTimer(key);
    this.urlSearchTimers.set(
      key,
      setTimeout(() => {
        this.urlSearchTimers.delete(key);
        this.writeQuery({ [key]: text.trim() || null });
      }, URL_SEARCH_DEBOUNCE_MS),
    );
  }

  private clearUrlSearchTimer(key?: string): void {
    for (const [timerKey, timer] of this.urlSearchTimers) {
      if (key === undefined || key === timerKey) {
        clearTimeout(timer);
        this.urlSearchTimers.delete(timerKey);
      }
    }
  }

  // ------------------------------------------------------------------ assign

  protected openAssign(): void {
    this.editing.set(null);
    this.assignMemberId.set('');
    this.assignMemberPicked.set(null);
    this.assignMemberResults.set([]);
    this.assignDefinitionId.set(null);
    this.assignValue.set('');
    this.expiryMode.set('default');
    this.assignDate.set('');
    this.assignReason.set('');
    this.assignTried.set(false);
    this.today.set(toLocalDateInput(new Date().toISOString()));
    this.assignOpen.set(true);
  }

  protected openEdit(row: BuffAssignmentView): void {
    this.editing.set(row);
    this.assignDefinitionId.set(row.definition_id);
    this.assignValue.set(String(Math.abs(toPercent(row.value_percent))));
    this.expiryMode.set(row.expires_at ? 'date' : 'permanent');
    this.assignDate.set(toLocalDateInput(row.expires_at));
    this.assignReason.set(row.reason);
    this.assignTried.set(false);
    this.today.set(toLocalDateInput(new Date().toISOString()));
    this.assignOpen.set(true);
  }

  protected closeAssign(): void {
    this.assignOpen.set(false);
    this.editing.set(null);
  }

  protected onAssignMember(id: string): void {
    this.assignMemberId.set(id);
    this.assignMemberPicked.set(this.assignMemberOptions().find((option) => option.id === id) ?? null);
  }

  protected onAssignMemberSearch(term: string): void {
    if (this.assignSearchTimer) clearTimeout(this.assignSearchTimer);
    this.assignSearchTimer = setTimeout(() => {
      void this.searchMembers(term).then((options) => options && this.assignMemberResults.set(options));
    }, MEMBER_SEARCH_DEBOUNCE_MS);
  }

  protected onAssignDefinition(value: string): void {
    const id = value ? Number(value) : null;
    this.assignDefinitionId.set(id);
    const definition = this.definitions().find((item) => item.id === id);
    this.assignValue.set(definition ? String(Math.abs(toPercent(definition.value_percent))) : '');
  }

  protected async submitAssign(event: Event): Promise<void> {
    event.preventDefault();
    this.assignTried.set(true);
    const definition = this.assignDefinition();
    const limits = this.assignLimitsFor();
    const reason = this.assignReason().trim();
    const editing = this.editing();
    if (this.selfAssign()) {
      this.toasts.error(this.t('admin.buffs.error.self'));
      return;
    }
    if (!definition || !limits || !reason || (!editing && !this.assignMemberId())) {
      this.toasts.error(this.t('admin.buffs.error.required'));
      return;
    }
    if (!this.valueOk()) {
      this.toasts.error(this.t('admin.buffs.error.value'));
      return;
    }
    if (!this.dateOk()) {
      this.toasts.error(this.t('admin.buffs.error.date'));
      return;
    }
    const value = Number(this.assignValue()) * limits.sign;
    const expiresAt = this.expiryMode() === 'date' ? (endOfLocalDayIso(this.assignDate()) ?? undefined) : undefined;

    this.savingAssign.set(true);
    try {
      if (editing) {
        const body: UpdateBuffAssignmentRequest = {};
        if (value !== toPercent(editing.value_percent)) body.value_percent = value;
        if (this.expiryMode() === 'permanent' && editing.expires_at) body.expires_at = '';
        if (this.expiryMode() === 'date' && this.assignDate() !== toLocalDateInput(editing.expires_at)) {
          body.expires_at = expiresAt;
        }
        if (reason !== editing.reason) body.reason = reason;
        await firstValueFrom(this.api.patch(`api/progression/buffs/assignments/${editing.id}`, body));
        this.toasts.success(this.t('admin.buffs.updated'));
      } else {
        const body: AssignBuffRequest = {
          user_id: Number(this.assignMemberId()),
          definition_id: definition.id,
          reason,
        };
        if (value !== toPercent(definition.value_percent)) body.value_percent = value;
        if (this.expiryMode() === 'permanent') body.permanent = true;
        if (expiresAt) body.expires_at = expiresAt;
        await firstValueFrom(this.api.post('api/progression/buffs/assignments', body));
        this.toasts.success(this.t('admin.buffs.assigned'));
      }
      this.closeAssign();
      await Promise.all([this.loadAssignments(), this.loadDefinitions()]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.savingAssign.set(false);
    }
  }

  // ------------------------------------------------------------------ revoke

  protected openRevoke(row: BuffAssignmentView): void {
    this.revokeReason.set('');
    this.revoking.set(row);
  }

  protected async submitRevoke(event: Event): Promise<void> {
    event.preventDefault();
    const row = this.revoking();
    const reason = this.revokeReason().trim();
    if (!row || !reason) return;
    this.savingAssign.set(true);
    try {
      await firstValueFrom(this.api.post(`api/progression/buffs/assignments/${row.id}/revoke`, { reason }));
      this.toasts.success(this.t('admin.buffs.revokedToast'));
      this.revoking.set(null);
      await Promise.all([this.loadAssignments(), this.loadDefinitions()]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.savingAssign.set(false);
    }
  }

  // ------------------------------------------------------------- definitions

  protected openDefinition(definition: BuffDefinitionView | null): void {
    this.editingDefinition.set(definition);
    this.draft.set(definition ? draftFromDefinition(definition) : emptyDefinitionDraft());
    this.definitionTried.set(false);
    this.definitionOpen.set(true);
  }

  protected patchDraft(patch: Partial<DefinitionDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...patch }));
  }

  protected async submitDefinition(event: Event): Promise<void> {
    event.preventDefault();
    this.definitionTried.set(true);
    if (this.hasDefinitionErrors()) {
      return;
    }
    const existing = this.editingDefinition();
    this.savingDefinition.set(true);
    try {
      if (existing) {
        const body = updateDefinitionRequest(existing, this.draft());
        if (Object.keys(body).length > 0) {
          await firstValueFrom(this.api.patch(`api/progression/buffs/definitions/${existing.id}`, body));
        }
      } else {
        await firstValueFrom(this.api.post('api/progression/buffs/definitions', createDefinitionRequest(this.draft())));
      }
      this.toasts.success(this.t('admin.buffs.definitions.saved'));
      this.definitionOpen.set(false);
      await this.loadDefinitions();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.savingDefinition.set(false);
    }
  }

  protected async setArchived(definition: BuffDefinitionView, archived: boolean): Promise<void> {
    this.savingDefinition.set(true);
    try {
      await firstValueFrom(this.api.patch(`api/progression/buffs/definitions/${definition.id}`, { archived }));
      this.toasts.success(this.t(archived ? 'admin.buffs.definitions.archivedToast' : 'admin.buffs.definitions.restoredToast'));
      await this.loadDefinitions();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.savingDefinition.set(false);
    }
  }

  // ------------------------------------------------------------------ loading

  protected async loadDefinitions(): Promise<void> {
    this.definitionsFailed.set(false);
    try {
      const rows = await firstValueFrom(
        this.api.get<BuffDefinitionView[]>('api/progression/buffs/definitions', { include_archived: true }),
      );
      this.definitions.set(rows);
    } catch {
      this.definitionsFailed.set(true);
    } finally {
      this.definitionsLoading.set(false);
    }
  }

  protected async loadAssignments(): Promise<void> {
    this.assignmentsLoading.set(true);
    this.assignmentsFailed.set(false);
    try {
      const memberId = this.filterMemberId();
      const rows = await firstValueFrom(
        this.api.get<BuffAssignmentView[]>('api/progression/buffs/assignments', {
          active_only: this.activeOnly(),
          user_id: memberId ? Number(memberId) : undefined,
        }),
      );
      this.assignments.set(rows);
      // A shared link names the member by id only; take the picker's label from their rows.
      const holder = memberId && !this.filterMemberPicked() ? rows.find((row) => String(row.user_id) === memberId) : null;
      if (holder) {
        this.filterMemberPicked.set({ id: memberId, label: holder.username });
      }
    } catch {
      this.assignmentsFailed.set(true);
    } finally {
      this.assignmentsLoading.set(false);
    }
  }

  /** Members whose name matches; `null` when a newer search superseded this one. */
  private async searchMembers(query: string): Promise<SearchableSelectOption[] | null> {
    const request = ++this.memberSearchRequest;
    const term = query.trim();
    if (!term) return [];
    try {
      const page = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', { username: term, limit: 25 }),
      );
      if (request !== this.memberSearchRequest) return null;
      return page.items.map((member) => ({ id: String(member.id), label: member.username }));
    } catch {
      return request === this.memberSearchRequest ? [] : null;
    }
  }
}

/** Keeps the chosen option in the list after a new search, so its label stays visible. */
function withPicked(
  results: readonly SearchableSelectOption[],
  picked: SearchableSelectOption | null,
): SearchableSelectOption[] {
  if (!picked || results.some((option) => option.id === picked.id)) return [...results];
  return [picked, ...results];
}

/** A positive integer id from a query param, or `null`. */
function positiveIdParam(raw: string | null): number | null {
  const id = Number(raw);
  return raw && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Permanent assignments sort after every dated one. */
function expirySortValue(row: BuffAssignmentView): number {
  if (!row.expires_at) return Number.MAX_SAFE_INTEGER;
  const time = new Date(row.expires_at).getTime();
  return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time;
}
