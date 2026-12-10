import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';

import type {
  BuildDetail,
  BuildRole,
  BuildSummary,
  CompBuildEntry,
  CompCategoryView,
  CompDetail,
  CompPerformanceView,
  CompPriceView,
  CompSummary,
  CreateCompRequest,
  OpponentPerformanceView,
  PaginatedData,
  UpdateCompRequest,
} from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { LoadoutView } from '../../shared/components/loadout-view/loadout-view';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { OwnershipScopeToggle } from '../../shared/components/ownership-scope-toggle/ownership-scope-toggle';
import {
  BUILD_ROLES,
  RoleTag,
  roleGlyph,
  roleLabelKey,
} from '../../shared/components/role-tag/role-tag';
import { VersionDiffList } from '../../shared/components/version-diff-list/version-diff-list';
import { VersionSwitcher } from '../../shared/components/version-switcher/version-switcher';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import {
  ownershipListParams,
  ownershipOptionLabel,
  type OwnershipScope,
} from '../../shared/data/ownership-scope';
import { CompBuildPicker } from './comp-build-picker';
import { canChangeAuthored } from './comp-access';
import { categoryTone } from './comp-card-model';
import {
  COMP_PARTY_SIZE,
  seatsByRole,
  simulateCompParties,
  withPendingQuantities,
  type CompPartySeat,
} from './comp-parties';
import { COMP_PILL_STYLES, roleColorVar, roleIcon } from './comp-styles';
import { diffCompVersions, type VersionDiffEntry } from './version-diff';

interface AllianceShareStatus {
  shared: boolean;
  share?: {
    published_id: number;
    shared_at: string;
  };
}

/** Which seats the board shows: every seat, or one simulated party. */
type PartyFilter = 'all' | number;

/** State of the last save while editing, for the header pill. */
type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** Longest composition name the lists lay out without truncating awkwardly. */
const MAX_NAME_LENGTH = 80;

/** How long a seat change waits for more clicks before it saves. */
const QUANTITY_SAVE_DELAY_MS = 450;

/** Roles the editor always offers a section (and an "Add a … build" tile) for. */
const EDITOR_ROLES: readonly BuildRole[] = ['tank', 'healer', 'support', 'dps'];

/**
 * Composition page and editor (`/comps/:compId`).
 *
 * The header carries the category, version and save state, the name, one primary action (Edit,
 * then Done) and an overflow menu. Below it, party pills pick which seats the board shows (every
 * seat, or one simulated party of {@link COMP_PARTY_SIZE}), and the board lays the seats out in
 * role sections. A seat opens the build's loadout. In edit mode every seat gets a remove button,
 * each role section ends in an "Add a Tank build" tile, and the build picker sits beside the board;
 * adding a build already in the composition adds one more seat. Seat changes save after a short
 * pause and the header says when they are saved. Analytics (role balance, weapons, battles, market
 * price) follow the board.
 *
 * Build loadouts are fetched lazily, the first time a seat is inspected, and cached for the
 * lifetime of the page. Opening the page with `?edit=1` (after "Create & add builds") starts in
 * edit mode for someone allowed to edit.
 */
@Component({
  selector: 'app-comp-detail-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    CompBuildPicker,
    Dialog,
    EmptyState,
    ErrorState,
    Icon,
    LoadoutView,
    Menu,
    OwnershipScopeToggle,
    RoleTag,
    VersionDiffList,
    VersionSwitcher,
    WeaponIcon,
  ],
  styles: [
    COMP_PILL_STYLES,
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 2rem;
        color: var(--color-text);
      }
      .ce-muted {
        color: var(--color-text-secondary);
      }
      .ce-mono {
        font-family: var(--font-mono);
      }
      .ce-stack {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      /* ---- header ------------------------------------------------------ */
      .ce-back {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        align-self: flex-start;
        color: var(--color-text-secondary);
        font-size: 0.9375rem;
        font-weight: 500;
        text-decoration: none;
      }
      .ce-back:hover {
        color: var(--color-text);
      }
      .ce-back:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 3px;
        border-radius: var(--radius-sm);
      }
      .ce-head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 1.25rem;
        margin-top: -0.75rem;
      }
      .ce-head__main {
        display: flex;
        flex: 1 1 22rem;
        flex-direction: column;
        gap: 0.625rem;
        min-width: 0;
      }
      .ce-tags {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.625rem;
      }
      .ce-title {
        margin: 0;
        font-size: clamp(1.75rem, 1.2rem + 2vw, 2.5rem);
        font-weight: 800;
        line-height: 1.1;
        letter-spacing: -0.01em;
        color: var(--color-text-heading, var(--color-text));
        overflow-wrap: anywhere;
      }
      .ce-desc {
        margin: 0;
        max-width: 48rem;
        font-size: 1rem;
        font-weight: 500;
        color: var(--color-text-secondary);
      }
      .ce-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem 0.875rem;
        margin: 0;
        font-size: 0.875rem;
        font-weight: 500;
        color: var(--color-text-muted);
      }
      .ce-meta a {
        color: var(--color-text-secondary);
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .ce-meta a:hover {
        color: var(--color-text);
      }
      .ce-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.625rem;
      }

      /* ---- party pills ------------------------------------------------- */
      .ce-parties {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.625rem;
      }
      .ce-party {
        min-height: 2.5rem;
        padding: 0.5rem 1.125rem;
        border: 1px solid transparent;
        border-radius: var(--radius-buttons, 0.75rem);
        background: var(--color-surface);
        color: var(--color-text-secondary);
        font: inherit;
        font-size: 0.9375rem;
        font-weight: 600;
        cursor: pointer;
      }
      .ce-party:hover {
        color: var(--color-text);
      }
      .ce-party[aria-pressed='true'] {
        border-color: var(--color-text-muted);
        background: var(--color-surface-2);
        color: var(--color-text);
      }
      .ce-party:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }

      /* ---- board ------------------------------------------------------- */
      .ce-body {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 1.75rem;
        align-items: start;
      }
      @media (min-width: 64rem) {
        .ce-body--editing {
          grid-template-columns: minmax(0, 1fr) 21.25rem;
        }
      }
      .ce-board {
        display: flex;
        flex-direction: column;
        gap: 1.375rem;
        min-width: 0;
        padding: 1.5rem;
        border-radius: var(--radius-2xl, 1.25rem);
        background: var(--color-surface);
      }
      @media (max-width: 40rem) {
        .ce-board {
          padding: 1rem;
        }
      }
      .ce-role {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
      }
      .ce-role__label {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        margin: 0;
        color: var(--ce-role, var(--color-text-secondary));
        font-size: 0.8125rem;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .ce-slots {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
        gap: 0.625rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .ce-slot {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        min-height: 4rem;
        padding-inline-end: 0.5rem;
        border-radius: var(--radius-xl, 0.875rem);
        background: var(--color-surface-2);
      }
      .ce-slot__main {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        gap: 0.75rem;
        min-width: 0;
        min-height: 4rem;
        padding: 0 0.25rem 0 0.75rem;
        border: 0;
        border-radius: var(--radius-xl, 0.875rem);
        background: none;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .ce-slot__main:focus-visible,
      .ce-slot__remove:focus-visible,
      .ce-slot--add:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .ce-slot:hover {
        background: var(--color-surface-hover, var(--color-surface-2));
      }
      .ce-slot app-weapon-icon {
        width: 2.5rem;
        height: 2.5rem;
        border-radius: var(--radius-sm, 0.5rem);
      }
      .ce-slot__text {
        display: flex;
        flex: 1 1 auto;
        flex-direction: column;
        gap: 0.125rem;
        min-width: 0;
      }
      .ce-slot__name {
        font-size: 0.9375rem;
        font-weight: 600;
        line-height: 1.3;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ce-slot__sub {
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--color-text-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ce-slot__remove {
        display: inline-grid;
        flex: 0 0 auto;
        place-items: center;
        width: 2.25rem;
        height: 2.25rem;
        border: 0;
        border-radius: var(--radius-sm, 0.5rem);
        background: none;
        color: var(--color-text-muted);
        cursor: pointer;
      }
      .ce-slot__remove:hover:not(:disabled) {
        background: var(--color-surface);
        color: var(--color-error);
      }
      .ce-slot__remove:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .ce-slot--add {
        display: flex;
        width: 100%;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        min-height: 4rem;
        border: 1px dashed var(--color-border);
        border-radius: var(--radius-xl, 0.875rem);
        background: transparent;
        color: var(--color-text-muted);
        font: inherit;
        font-size: 0.875rem;
        font-weight: 600;
        cursor: pointer;
      }
      .ce-slot--add:hover,
      .ce-slot--add[aria-pressed='true'] {
        border-color: var(--ce-role, var(--color-text-muted));
        color: var(--color-text);
      }
      .ce-picker {
        min-width: 0;
        padding: 1.5rem;
        border: 1px solid color-mix(in oklab, var(--color-primary) 33%, transparent);
        border-radius: var(--radius-2xl, 1.25rem);
        background: var(--color-surface);
      }
      @media (min-width: 64rem) {
        .ce-picker {
          position: sticky;
          top: 1.5rem;
        }
      }

      /* ---- analytics --------------------------------------------------- */
      .ce-section-title {
        margin: 0;
        font-size: 1.375rem;
        font-weight: 700;
        color: var(--color-text-heading, var(--color-text));
      }
      .ce-analytics {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr));
        gap: 1.25rem;
        align-items: start;
      }
      .ce-panel {
        min-width: 0;
        padding: 1.5rem;
        border-radius: var(--radius-2xl, 1.25rem);
        background: var(--color-surface);
      }
      .ce-panel__title {
        margin: 0 0 1rem;
        font-size: 1.125rem;
        font-weight: 700;
        color: var(--color-text-heading, var(--color-text));
      }
      .ce-panel__note {
        margin: 0;
        font-size: 0.875rem;
        color: var(--color-text-secondary);
      }
      .ce-balance {
        display: grid;
        grid-template-columns: auto minmax(3rem, 1fr) auto;
        align-items: center;
        gap: 0.625rem 0.75rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .ce-balance li {
        display: contents;
      }
      .ce-balance__role {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        color: var(--ce-role);
        font-size: 0.875rem;
        font-weight: 600;
      }
      .ce-bar {
        height: 0.375rem;
        border-radius: 2px;
        background: var(--color-surface-2);
        overflow: hidden;
      }
      .ce-bar > span {
        display: block;
        height: 100%;
        background: var(--ce-role, var(--color-text-muted));
      }
      .ce-balance__value {
        font-size: 0.8125rem;
        font-weight: 600;
        text-align: end;
        white-space: nowrap;
        color: var(--color-text-secondary);
      }
      .ce-weapons {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .ce-weapons li {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-height: 2.75rem;
      }
      .ce-weapons li + li {
        border-top: 1px solid var(--color-border);
      }
      .ce-kv {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
        gap: 0.875rem 1rem;
        margin: 0 0 1rem;
      }
      .ce-stat dt {
        font-size: 0.75rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--color-text-muted);
      }
      .ce-stat dd {
        margin: 0;
      }
      .ce-stat__value {
        font-size: 1.375rem;
        font-weight: 700;
        line-height: 1.75rem;
        color: var(--color-text-heading, var(--color-text));
      }
      .ce-stat__hint {
        font-size: 0.75rem;
        color: var(--color-text-secondary);
      }
      .ce-data {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.875rem;
      }
      .ce-data th,
      .ce-data td {
        padding: 0.5rem;
        border-top: 1px solid var(--color-border);
        text-align: start;
      }
      .ce-data thead th {
        border-top: 0;
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--color-text-muted);
      }
      .ce-num,
      .ce-data .ce-num {
        text-align: end;
        white-space: nowrap;
      }
      .ce-table-scroll {
        overflow-x: auto;
      }
      .ce-outcome {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
      }
      .ce-outcome--ahead {
        color: var(--color-success);
      }
      .ce-outcome--behind {
        color: var(--color-error);
      }
      .ce-panel__head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.5rem;
      }

      /* ---- skeleton ---------------------------------------------------- */
      .ce-skel {
        border-radius: var(--radius-md);
        background: var(--color-surface);
      }
      .ce-skel--title {
        width: min(22rem, 70%);
        height: 2.5rem;
      }
      .ce-skel--pills {
        width: min(16rem, 50%);
        height: 2.5rem;
        margin-top: 1.5rem;
      }
      .ce-skel--board {
        height: 22rem;
        margin-top: 1.5rem;
        border-radius: var(--radius-2xl, 1.25rem);
      }
      @media (prefers-reduced-motion: no-preference) {
        .ce-skel {
          animation: ce-pulse 1.4s ease-in-out infinite;
        }
      }
      @keyframes ce-pulse {
        50% {
          opacity: 0.5;
        }
      }
    `,
  ],
  template: `
    <a class="ce-back" routerLink="/comps">
      <app-icon name="chevron-left" size="1rem" />
      {{ t('comps.title') }}
    </a>

    @if (loading()) {
      <div role="status" aria-busy="true">
        <span class="sr-only">{{ t('common.loading') }}</span>
        <div aria-hidden="true">
          <div class="ce-skel ce-skel--title"></div>
          <div class="ce-skel ce-skel--pills"></div>
          <div class="ce-skel ce-skel--board"></div>
        </div>
      </div>
    } @else if (comp(); as current) {
      <header class="ce-head">
        <div class="ce-head__main">
          <div class="ce-tags">
            <span class="cp-pill" [attr.data-tone]="tone()">{{ current.category_name || t('comps.noCategory') }}</span>
            @if ((current.versions ?? []).length > 1) {
              <app-version-switcher
                [versions]="current.versions ?? []"
                [currentId]="current.id"
                [busy]="saving()"
                [label]="t('comps.version')"
                [compact]="true"
                (select)="openVersion($event)"
              />
            } @else {
              <span class="cp-pill">v{{ current.version }}</span>
            }
            @if (current.archived_at) {
              <span class="cp-pill" data-tone="warning">{{ t('comps.archived') }}</span>
            }
            @if (isGuildTenant() && shareStatus()?.shared) {
              <span class="cp-pill" data-tone="info">{{ t('comps.sharedWithAlliance') }}</span>
            }
            @if (editing()) {
              <span class="cp-pill" role="status" [attr.data-tone]="saveTone()">
                @switch (saveState()) {
                  @case ('saving') {
                    <app-icon name="loader" size="0.875rem" />
                    {{ t('compEditor.save.saving') }}
                  }
                  @case ('failed') {
                    <app-icon name="alert" size="0.875rem" />
                    {{ t('compEditor.save.failed') }}
                  }
                  @case ('saved') {
                    <app-icon name="check" size="0.875rem" />
                    {{ t('compEditor.save.saved') }}
                  }
                  @default {
                    <app-icon name="edit" size="0.875rem" />
                    {{ t('compEditor.save.editing') }}
                  }
                }
              </span>
            }
          </div>
          <h1 class="ce-title">{{ current.name }}</h1>
          @if (current.description) {
            <p class="ce-desc">{{ current.description }}</p>
          }
          <p class="ce-meta">
            <span>{{ t('compDetail.byAuthor', { name: current.created_by_username }) }}</span>
            <span>{{ t('compDetail.createdOn', { date: formatDate(current.created_at) }) }}</span>
            @if (parentComp(); as parent) {
              <a [routerLink]="['/comps', parent.id]">{{ t('compDetail.variantOf', { name: parent.name }) }}</a>
            }
          </p>
        </div>

        <div class="ce-actions">
          @if (canManage()) {
            <button type="button" class="btn btn--primary" [disabled]="saving() && !editing()" (click)="toggleEdit()">
              <app-icon [name]="editing() ? 'check' : 'edit'" size="1rem" />
              {{ editing() ? t('compDetail.action.done') : t('compDetail.action.edit') }}
            </button>
          }
          @if (menuItems().length > 0) {
            <app-menu
              appearance="outline"
              [items]="menuItems()"
              [label]="t('entityHeader.moreActions')"
              (itemSelect)="onMenu($event)"
            />
          }
        </div>
      </header>

      @if (displayedBuilds().length === 0 && !editing()) {
        <app-empty-state
          icon="users"
          [message]="t('comps.noBuilds')"
          [hint]="canManage() ? t('compDetail.empty.hint') : undefined"
        >
          @if (canManage()) {
            <button type="button" class="btn btn--primary btn--sm" (click)="startAdding()">
              <app-icon name="plus" size="0.875rem" />
              {{ t('compEditor.empty.action') }}
            </button>
          }
        </app-empty-state>
      } @else {
        @if (parties().length > 0) {
          <div class="ce-parties" role="group" [attr.aria-label]="t('compEditor.parties.label')">
            @if (parties().length > 1) {
              <button
                type="button"
                class="ce-party"
                [attr.aria-pressed]="activeParty() === 'all'"
                (click)="partyFilter.set('all')"
              >
                {{ t('compEditor.parties.all', { count: seatTotal() }) }}
              </button>
            }
            @for (party of parties(); track party.partyNumber) {
              <button
                type="button"
                class="ce-party"
                [attr.aria-pressed]="activeParty() === party.partyNumber"
                (click)="partyFilter.set(party.partyNumber)"
              >
                {{ t('compEditor.parties.party', { number: party.partyNumber, count: party.seats.length }) }}
              </button>
            }
          </div>
        }

        <div class="ce-body" [class.ce-body--editing]="editing()">
          <section class="ce-board" [attr.aria-label]="t('compEditor.seats')">
            @for (section of roleSections(); track section.role) {
              <div class="ce-role" [style.--ce-role]="roleColor(section.role)">
                <h2 class="ce-role__label">
                  <app-icon [name]="icon(section.role)" size="0.875rem" />
                  {{ t(roleKey(section.role)) }} · {{ section.seats.length }}
                </h2>
                <ul class="ce-slots">
                  @for (seat of section.seats; track seat.globalIndex) {
                    <li class="ce-slot">
                      <button
                        type="button"
                        class="ce-slot__main"
                        [attr.aria-label]="t('comps.inspectBuild', { name: seat.build.name })"
                        (click)="inspect(seat.buildId)"
                      >
                        <app-weapon-icon [weaponKey]="seat.build.weapon_key" [fallback]="glyph(seat.role)" />
                        <span class="ce-slot__text">
                          <span class="ce-slot__name">{{ seat.build.name }}</span>
                          <span class="ce-slot__sub">
                            v{{ seat.build.version }} · {{ seat.build.weapon_name || t('comps.noWeapon') }}
                          </span>
                        </span>
                      </button>
                      @if (editing()) {
                        <button
                          type="button"
                          class="ce-slot__remove"
                          [disabled]="saving()"
                          [attr.aria-label]="t('compEditor.removeSeat', { name: seat.build.name })"
                          [title]="t('compDetail.removeShort')"
                          (click)="removeSeat(seat)"
                        >
                          <app-icon name="close" size="1rem" />
                        </button>
                      }
                    </li>
                  }
                  @if (editing()) {
                    <li>
                      <button
                        type="button"
                        class="ce-slot--add"
                        [attr.aria-pressed]="pickerRole() === section.role"
                        (click)="choosePickerRole(section.role)"
                      >
                        <app-icon name="plus" size="1rem" />
                        {{ t('compEditor.addSeatRole', { role: t(roleKey(section.role)) }) }}
                      </button>
                    </li>
                  }
                </ul>
              </div>
            }
          </section>

          @if (editing()) {
            <aside class="ce-picker">
              <app-comp-build-picker
                [role]="pickerRole()"
                [seatCounts]="seatCounts()"
                [saving]="saving()"
                (pick)="addSeat($event)"
                (roleChange)="pickerRole.set($event)"
              />
            </aside>
          }
        </div>
      }

      @if (current.builds.length > 0) {
        <section class="ce-stack" aria-labelledby="ce-analytics-title">
          <h2 class="ce-section-title" id="ce-analytics-title">{{ t('compDetail.tab.analytics') }}</h2>
          <div class="ce-analytics">
            <div class="ce-stack">
              <section class="ce-panel" aria-labelledby="ce-balance-title">
                <h3 class="ce-panel__title" id="ce-balance-title">{{ t('comps.roleBalance') }}</h3>
                <ul class="ce-balance">
                  @for (dist of roleDistribution(); track dist.role) {
                    <li [style.--ce-role]="roleColor(dist.role)">
                      <span class="ce-balance__role">
                        <app-icon [name]="icon(dist.role)" size="0.875rem" />
                        {{ t(roleKey(dist.role)) }}
                      </span>
                      <span class="ce-bar" aria-hidden="true">
                        <span [style.width.%]="rolePercent(dist.quantity)"></span>
                      </span>
                      <span class="ce-balance__value">{{ dist.quantity }} · {{ rolePercent(dist.quantity) }}%</span>
                    </li>
                  }
                </ul>
              </section>

              <section class="ce-panel" aria-labelledby="ce-weapons-title">
                <h3 class="ce-panel__title" id="ce-weapons-title">{{ t('comps.weaponsInComp') }}</h3>
                <ul class="ce-weapons">
                  @for (weapon of weapons(); track weapon.key) {
                    <li>
                      <app-weapon-icon size="sm" [weaponKey]="weapon.key" fallback="–" />
                      <span class="flex-1 min-w-0 text-sm font-medium">{{ weapon.name }}</span>
                      <span class="text-sm ce-muted">×{{ weapon.players }}</span>
                    </li>
                  }
                </ul>
              </section>
            </div>

            <div class="ce-stack">
              <section class="ce-panel" aria-labelledby="ce-perf-title">
                <h3 class="ce-panel__title" id="ce-perf-title">{{ t('comps.battlePerformance') }}</h3>
                @if (performance(); as perf) {
                  @if (perf.stats.total_battles === 0) {
                    <p class="ce-panel__note">{{ t('compDetail.perf.none') }}</p>
                  } @else {
                    <dl class="ce-kv">
                      <div class="ce-stat">
                        <dt>{{ t('comps.winrate') }}</dt>
                        <dd class="ce-stat__value">{{ percentText(perf.stats.win_rate) }}</dd>
                        <dd class="ce-stat__hint">{{ t('compDetail.stat.record', { wins: perf.stats.wins, losses: perf.stats.losses }) }}</dd>
                      </div>
                      <div class="ce-stat">
                        <dt>{{ t('comps.totalBattles') }}</dt>
                        <dd class="ce-stat__value">{{ perf.stats.total_battles }}</dd>
                        <dd class="ce-stat__hint">{{ t('compCards.usedEvents', { count: perf.events_with_battles }) }}</dd>
                      </div>
                      <div class="ce-stat">
                        <dt>{{ t('comps.kdRatio') }}</dt>
                        <dd class="ce-stat__value">{{ formatRatio(perf.stats.kill_death_ratio) }}</dd>
                        <dd class="ce-stat__hint">{{ perf.stats.total_kills }} / {{ perf.stats.total_deaths }}</dd>
                      </div>
                      <div class="ce-stat">
                        <dt>{{ t('comps.killFame') }}</dt>
                        <dd class="ce-stat__value">{{ formatNumber(perf.stats.total_kill_fame) }}</dd>
                      </div>
                    </dl>

                    @if (perf.stats.top_opponents.length > 0) {
                      <h4 class="text-sm font-semibold mb-1">{{ t('comps.topOpponents') }}</h4>
                      <div class="ce-table-scroll">
                        <table class="ce-data">
                          <thead>
                            <tr>
                              <th scope="col">{{ t('comps.opponent') }}</th>
                              <th scope="col" class="ce-num">{{ t('compDetail.perf.wins') }}</th>
                              <th scope="col" class="ce-num">{{ t('compDetail.perf.losses') }}</th>
                              <th scope="col" class="ce-num">{{ t('comps.winPercent') }}</th>
                            </tr>
                          </thead>
                          <tbody>
                            @for (opponent of perf.stats.top_opponents; track opponentKey(opponent)) {
                              <tr>
                                <th scope="row" class="font-medium">{{ opponent.guild_name }}</th>
                                <td class="ce-num">{{ opponent.wins }}</td>
                                <td class="ce-num">{{ opponent.losses }}</td>
                                <td class="ce-num">
                                  <span
                                    class="ce-outcome"
                                    [class.ce-outcome--ahead]="outcome(opponent) === 'ahead'"
                                    [class.ce-outcome--behind]="outcome(opponent) === 'behind'"
                                  >
                                    @switch (outcome(opponent)) {
                                      @case ('ahead') { <app-icon name="check" size="0.875rem" /> }
                                      @case ('behind') { <app-icon name="close" size="0.875rem" /> }
                                    }
                                    <span class="sr-only">{{ outcomeLabel(opponent) }}</span>
                                    {{ percentText(opponentWinRate(opponent)) }}
                                  </span>
                                </td>
                              </tr>
                            }
                          </tbody>
                        </table>
                      </div>
                    }
                  }
                } @else {
                  <p class="ce-panel__note">{{ t('compDetail.perf.unavailable') }}</p>
                }
              </section>

              <section class="ce-panel" aria-labelledby="ce-price-title">
                <div class="ce-panel__head">
                  <h3 class="ce-panel__title" id="ce-price-title">{{ t('comps.price.title') }}</h3>
                  @if (compPrice(); as price) {
                    <span class="text-sm font-semibold">{{ formatSilver(price.total) }}</span>
                  }
                </div>
                @if (compPrice(); as price) {
                  @if (price.builds.length > 0) {
                    <div class="ce-table-scroll">
                      <table class="ce-data">
                        <thead>
                          <tr>
                            <th scope="col">{{ t('compDetail.col.build') }}</th>
                            <th scope="col" class="ce-num">{{ t('compDetail.col.players') }}</th>
                            <th scope="col" class="ce-num">{{ t('comps.price.perItem') }}</th>
                            <th scope="col" class="ce-num">{{ t('comps.price.total') }}</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (row of price.builds; track row.build_id) {
                            <tr>
                              <th scope="row" class="font-medium">{{ row.build_name }}</th>
                              <td class="ce-num">×{{ row.quantity }}</td>
                              <td class="ce-num">{{ formatSilver(row.unit_total) }}</td>
                              <td class="ce-num">{{ formatSilver(row.subtotal) }}</td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <p class="ce-panel__note">{{ t('comps.price.unavailable') }}</p>
                  }
                } @else {
                  <p class="ce-panel__note">{{ t('comps.price.unavailable') }}</p>
                }
              </section>
            </div>
          </div>
        </section>
      }

      <!-- ================= INSPECT ================= -->
      @if (inspectedEntry(); as inspected) {
        <app-dialog
          [title]="inspected.build.name"
          [subtitle]="t('compDetail.inspect.subtitle', { version: inspected.build.version })"
          size="lg"
          (closed)="inspectedBuildId.set(null)"
        >
          <div class="ce-stack">
            <div class="ce-meta">
              <app-role-tag [role]="inspected.build.role" />
              <span>{{ inspected.build.category_name || t('comps.noCategory') }}</span>
              <span>{{ t('compDetail.byAuthor', { name: inspected.build.created_by_username }) }}</span>
              <span>×{{ inspected.quantity }}</span>
            </div>
            <app-loadout-view
              [items]="buildDetails().get(inspected.build_id)?.items"
              [loading]="isBuildLoading(inspected.build_id)"
              [unavailable]="isBuildFailed(inspected.build_id)"
            />
          </div>
          <div dialogFooter class="flex items-center justify-end gap-2 w-full">
            <button type="button" class="btn btn--ghost btn--sm" (click)="inspectedBuildId.set(null)">
              {{ t('common.close') }}
            </button>
            <a
              class="btn btn--soft btn--sm"
              [routerLink]="['/builds', inspected.build_id]"
              (click)="inspectedBuildId.set(null)"
            >
              {{ t('compDetail.inspect.open') }}
              <app-icon name="arrow-right" size="0.875rem" />
            </a>
          </div>
        </app-dialog>
      }

      <!-- ================= EDIT DETAILS ================= -->
      @if (editMetaOpen()) {
        <app-dialog [title]="t('comps.editComp')" size="md" (closed)="closeEditMeta()">
          <form class="grid gap-4" (submit)="saveEdit($event)">
            <p class="text-xs text-secondary">{{ t('validation.requiredLegend') }}</p>
            <div class="grid gap-4 md:grid-cols-2">
              <label>
                <span class="label">{{ t('common.name') }} <span class="text-error" aria-hidden="true">*</span></span>
                <input
                  class="input"
                  type="text"
                  required
                  [attr.aria-invalid]="nameError() ? 'true' : null"
                  [attr.aria-describedby]="nameError() ? 'ce-name-error' : null"
                  [value]="editName()"
                  (input)="onEditNameChange($event)"
                />
                @if (nameError(); as message) {
                  <span id="ce-name-error" class="text-xs text-error" role="alert">{{ message }}</span>
                }
              </label>
              <label>
                <span class="label">{{ t('common.category') }} <span class="text-error" aria-hidden="true">*</span></span>
                <select class="select" required [value]="editCategoryId()" (change)="onEditCategoryChange($event)">
                  @for (category of editCategoryOptions(); track category.id) {
                    <option [value]="category.id" [selected]="isSelectedId(editCategoryId(), category.id)">
                      {{ category.name }}
                    </option>
                  }
                </select>
                <span class="text-xs text-secondary">{{ t('comps.categoryRequired') }}</span>
              </label>
            </div>
            <label>
              <span class="label">{{ t('common.description') }}</span>
              <textarea class="textarea" rows="3" [value]="editDescription()" (input)="onEditDescriptionChange($event)"></textarea>
            </label>
            <div class="grid gap-2">
              <app-ownership-scope-toggle [scope]="editParentScope()" (scopeChange)="setEditParentScope($event)" />
              <label>
                <span class="label">{{ t('comps.parent') }}</span>
                <select class="select" (change)="onEditParentChange($event)">
                  <option value="" [selected]="!editParentId()">{{ t('comps.noParent') }}</option>
                  @for (sibling of editParentOptions(); track sibling.id) {
                    <option [value]="sibling.id" [selected]="isSelectedId(editParentId(), sibling.id)">
                      {{ ownershipLabel(sibling.name, sibling.created_by_username) }}
                    </option>
                  }
                </select>
              </label>
            </div>
            <div class="flex justify-end gap-2 pt-2 border-t border-[var(--color-border)]">
              <button type="button" class="btn btn--ghost" (click)="closeEditMeta()">{{ t('common.cancel') }}</button>
              <button type="submit" class="btn btn--primary" [disabled]="saving()">{{ t('common.save') }}</button>
            </div>
          </form>
        </app-dialog>
      }

      <!-- ================= COMPARE VERSIONS ================= -->
      @if (comparing()) {
        <app-dialog [title]="t('comps.compare')" size="lg" (closed)="closeCompare()">
          <div class="grid gap-4">
            <label>
              <span class="label">{{ t('comps.compareWith') }}</span>
              <select class="select" [value]="compareWithId()" (change)="onCompareTargetChange($event)">
                @for (entry of current.versions ?? []; track entry.id) {
                  @if (entry.id !== current.id) {
                    <option [value]="entry.id" [selected]="compareWithId() === '' + entry.id">v{{ entry.version }}</option>
                  }
                }
              </select>
            </label>

            @if (comparison(); as pair) {
              <p class="text-sm ce-muted">
                {{ t('compDetail.compare.direction', { from: 'v' + pair.before.version, to: 'v' + pair.after.version }) }}
              </p>
              <div class="grid gap-3 sm:grid-cols-2">
                <section class="ce-panel">
                  <h3 class="text-sm font-semibold">{{ t('compDetail.compare.older', { version: pair.before.version }) }}</h3>
                  <p class="text-sm ce-muted mt-1">{{ performanceSummary(pair.beforePerformance) }}</p>
                </section>
                <section class="ce-panel">
                  <h3 class="text-sm font-semibold">{{ t('compDetail.compare.newer', { version: pair.after.version }) }}</h3>
                  <p class="text-sm ce-muted mt-1">{{ performanceSummary(pair.afterPerformance) }}</p>
                </section>
              </div>

              <app-version-diff-list
                [entries]="compareDiff()"
                [emptyLabel]="t('comps.noDifferences')"
                [subjectLabel]="t('compDetail.compare.build')"
                [beforeLabel]="'v' + pair.before.version"
                [afterLabel]="'v' + pair.after.version"
                [changeLabel]="t('compDetail.compare.change')"
                [noneLabel]="t('versionDiff.none')"
                [addedLabel]="t('comps.added')"
                [removedLabel]="t('comps.removed')"
                [changedLabel]="t('comps.changed')"
              />
            } @else if (compareLoading()) {
              <p class="text-sm ce-muted" role="status">{{ t('common.loading') }}</p>
            }
          </div>
          <div dialogFooter>
            <button type="button" class="btn btn--ghost" (click)="closeCompare()">{{ t('common.close') }}</button>
          </div>
        </app-dialog>
      }

      <!-- ================= ARCHIVE CONFIRM ================= -->
      @if (pendingArchive()) {
        <app-dialog [title]="t('common.confirm')" size="sm" (closed)="closeArchiveConfirm()">
          <p>{{ t('comps.archiveConfirm') }}</p>
          <p class="mt-2 text-sm ce-muted">{{ current.name }}</p>
          <div dialogFooter>
            <button type="button" class="btn btn--ghost" (click)="closeArchiveConfirm()">{{ t('common.cancel') }}</button>
            <button type="button" class="btn btn--danger" [disabled]="saving()" (click)="confirmArchiveComp()">
              {{ t('comps.archive') }}
            </button>
          </div>
        </app-dialog>
      }
    } @else if (notFound()) {
      <app-empty-state icon="package" [message]="t('comps.notFound')" [hint]="t('compDetail.notFound.hint')">
        <a class="btn btn--soft btn--sm" routerLink="/comps">
          <app-icon name="chevron-left" size="0.875rem" />
          {{ t('compDetail.notFound.back') }}
        </a>
      </app-empty-state>
    } @else {
      <app-error-state
        [message]="t('common.error')"
        [hint]="t('compDetail.error.load')"
        [retryLabel]="t('common.retry')"
        (retry)="load(compId())"
      />
    }
  `,
})
export class CompDetailPage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  private readonly picker = viewChild(CompBuildPicker);

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly notFound = signal(false);
  protected readonly saving = signal(false);

  protected readonly comp = signal<CompDetail | null>(null);
  protected readonly parentComp = signal<CompSummary | null>(null);
  protected readonly performance = signal<CompPerformanceView | null>(null);
  /** The comp's total market price, priced live from Albion Online Data (sum of build x quantity). */
  protected readonly compPrice = signal<CompPriceView | null>(null);
  protected readonly shareStatus = signal<AllianceShareStatus | null>(null);

  protected readonly editing = signal(false);
  protected readonly saveState = signal<SaveState>('idle');
  protected readonly partyFilter = signal<PartyFilter>('all');
  /** Role the build picker is narrowed to; `null` lists every role. */
  protected readonly pickerRole = signal<BuildRole | null>(null);
  protected readonly partySize = COMP_PARTY_SIZE;
  protected readonly glyph = roleGlyph;
  protected readonly roleKey = roleLabelKey;
  protected readonly roleColor = roleColorVar;
  protected readonly icon = roleIcon;

  // ---- lazily loaded build loadouts ----------------------------------------
  protected readonly buildDetails = signal<ReadonlyMap<number, BuildDetail>>(new Map());
  private readonly buildLoading = signal<ReadonlySet<number>>(new Set());
  private readonly buildFailed = signal<ReadonlySet<number>>(new Set());
  protected readonly inspectedBuildId = signal<number | null>(null);

  // ---- editing ---------------------------------------------------------------
  protected readonly pendingQuantity = signal<ReadonlyMap<number, number>>(new Map());
  private readonly quantityTimers = new Map<number, ReturnType<typeof setTimeout>>();

  protected readonly editMetaOpen = signal(false);
  protected readonly editName = signal('');
  protected readonly editDescription = signal('');
  protected readonly editCategoryId = signal('');
  protected readonly editParentId = signal('');
  protected readonly editParentScope = signal<OwnershipScope>('mine');
  protected readonly nameError = signal<string | null>(null);
  protected readonly compCategories = signal<CompCategoryView[]>([]);
  protected readonly compSummaries = signal<CompSummary[]>([]);
  protected readonly pendingArchive = signal(false);

  // ---- compare ---------------------------------------------------------------
  protected readonly comparing = signal(false);
  protected readonly compareLoading = signal(false);
  protected readonly compareWithId = signal('');
  private readonly compareWith = signal<CompDetail | null>(null);
  private readonly comparePerformance = signal<CompPerformanceView | null>(null);

  /** Older version first, so the diff always reads in chronological order. */
  protected readonly comparison = computed(() => {
    const current = this.comp();
    const other = this.compareWith();
    if (!current || !other) {
      return null;
    }
    const otherIsOlder = other.version < current.version;
    return otherIsOlder
      ? { before: other, after: current, beforePerformance: this.comparePerformance(), afterPerformance: this.performance() }
      : { before: current, after: other, beforePerformance: this.performance(), afterPerformance: this.comparePerformance() };
  });

  protected readonly compareDiff = computed<VersionDiffEntry[]>(() => {
    const pair = this.comparison();
    return pair
      ? diffCompVersions(pair.before, pair.after, {
          version: this.t('versionDiff.version'),
          players: this.t('versionDiff.players'),
        })
      : [];
  });

  /**
   * The comp row on screen.
   *
   * Switching versions navigates within the same route, so Angular reuses this component and the
   * snapshot never changes - the id has to come from the live `paramMap` instead.
   */
  protected readonly compId = signal(Number(this.route.snapshot.paramMap.get('compId')));

  // ---- permissions -----------------------------------------------------------
  /** Edit and delete apply to comps the caller authored; `comps.comps.manage` covers anyone's. */
  private canChange(own: string): boolean {
    return canChangeAuthored(
      this.comp(),
      this.auth.profile()?.user_id,
      this.auth.hasPermission(own),
      this.auth.hasPermission('comps.comps.manage'),
    );
  }

  protected readonly canManage = computed(() => this.canChange('comps.comps.edit'));
  protected readonly canDelete = computed(() => this.canChange('comps.comps.delete'));
  /** A new version joins its author's group, so it follows the same author-or-manage rule. */
  protected readonly canVersion = computed(() => this.canChange('comps.comps.create'));
  protected readonly isGuildTenant = computed(() => this.auth.profile()?.tenant_kind !== 'alliance');
  protected readonly canShare = computed(
    () => this.isGuildTenant() && this.auth.hasPermission('alliance.share'),
  );

  // ---- derived view data -----------------------------------------------------
  protected readonly tone = computed(() => {
    const current = this.comp();
    return current ? categoryTone({ id: current.category_id, name: current.category_name }) : 'info';
  });

  protected readonly saveTone = computed(() => {
    switch (this.saveState()) {
      case 'saved':
        return 'success';
      case 'failed':
        return 'danger';
      default:
        return null;
    }
  });

  protected readonly menuItems = computed<MenuItem[]>(() => {
    const current = this.comp();
    if (!current) {
      return [];
    }
    const disabled = this.saving();
    const items: MenuItem[] = [];
    if (this.canManage()) {
      items.push({ id: 'editDetails', label: this.t('compDetail.action.editDetails'), disabled });
      items.push({ id: 'clone', label: this.t('common.clone'), disabled });
    }
    if ((current.versions ?? []).length > 1) {
      items.push({ id: 'compare', label: this.t('compDetail.action.compareVersions') });
    }
    if (this.canVersion()) {
      items.push({ id: 'newVersion', label: this.t('comps.newVersion'), disabled });
    }
    if (this.canShare()) {
      items.push(
        this.shareStatus()?.shared
          ? { id: 'unshare', label: this.t('comps.unshareWithAlliance'), disabled }
          : { id: 'share', label: this.t('comps.shareWithAlliance'), disabled },
      );
    }
    if (this.canDelete()) {
      items.push(
        current.archived_at
          ? { id: 'unarchive', label: this.t('comps.unarchive'), disabled, separatorBefore: true }
          : { id: 'archive', label: this.t('comps.archive'), disabled, danger: true, separatorBefore: true },
      );
    }
    return items;
  });

  /** Roster order: front line first (role priority), then by name and version. */
  protected readonly rosterEntries = computed<CompBuildEntry[]>(() => {
    const entries = [...(this.comp()?.builds ?? [])];
    return entries.sort(
      (left, right) =>
        BUILD_ROLES.indexOf(left.build.role) - BUILD_ROLES.indexOf(right.build.role) ||
        left.build.name.localeCompare(right.build.name, this.translate.locale()) ||
        left.build.version - right.build.version,
    );
  });

  /** The roster with seat changes not saved yet applied, so the board follows every click. */
  protected readonly displayedBuilds = computed(() =>
    withPendingQuantities(this.rosterEntries(), this.pendingQuantity()),
  );

  protected readonly parties = computed(() => simulateCompParties(this.displayedBuilds()));

  protected readonly seatTotal = computed(() =>
    this.displayedBuilds().reduce((sum, entry) => sum + entry.quantity, 0),
  );

  /** The selected party, falling back to every seat when it no longer exists. */
  protected readonly activeParty = computed<PartyFilter>(() => {
    const parties = this.parties();
    const filter = this.partyFilter();
    if (parties.length === 1) {
      return 1;
    }
    return filter !== 'all' && parties.some((party) => party.partyNumber === filter) ? filter : 'all';
  });

  protected readonly roleSections = computed(() => {
    const filter = this.activeParty();
    const seats =
      filter === 'all'
        ? this.parties().flatMap((party) => party.seats)
        : (this.parties().find((party) => party.partyNumber === filter)?.seats ?? []);
    return seatsByRole(seats, this.editing() ? EDITOR_ROLES : []);
  });

  /** Seats per build id, shown next to the picker's options. */
  protected readonly seatCounts = computed(
    () => new Map(this.displayedBuilds().map((entry) => [entry.build_id, entry.quantity])),
  );

  protected readonly roleDistribution = computed(() => {
    const quantities = new Map<BuildRole, number>();
    for (const entry of this.comp()?.builds ?? []) {
      quantities.set(entry.build.role, (quantities.get(entry.build.role) ?? 0) + entry.quantity);
    }
    return BUILD_ROLES.filter((role) => quantities.has(role)).map((role) => ({
      role,
      quantity: quantities.get(role) ?? 0,
    }));
  });

  /** One line per weapon with the players carrying it, most used first. */
  protected readonly weapons = computed(() => {
    const byWeapon = new Map<string, { key: string; name: string; players: number }>();
    for (const entry of this.comp()?.builds ?? []) {
      const key = entry.build.weapon_key ?? '';
      const existing = byWeapon.get(key);
      if (existing) {
        existing.players += entry.quantity;
      } else {
        byWeapon.set(key, {
          key,
          name: entry.build.weapon_name ?? this.t('comps.noWeapon'),
          players: entry.quantity,
        });
      }
    }
    return [...byWeapon.values()].sort(
      (left, right) => right.players - left.players || left.name.localeCompare(right.name),
    );
  });

  protected readonly inspectedEntry = computed(() => {
    const id = this.inspectedBuildId();
    return id === null ? null : (this.comp()?.builds.find((entry) => entry.build_id === id) ?? null);
  });

  // Keep the current values visible even when the options request is paginated or temporarily
  // unavailable. Native selects otherwise fall back to the first option (usually "No ...").
  protected readonly editCategoryOptions = computed(() => {
    const current = this.comp();
    const categories = this.compCategories();
    if (!current || categories.some((category) => category.id === current.category_id)) {
      return categories;
    }
    return [
      {
        id: current.category_id,
        name: current.category_name ?? `${this.t('common.category')} #${current.category_id}`,
      },
      ...categories,
    ];
  });

  protected readonly editParentOptions = computed(() => {
    const current = this.comp();
    const parents = this.compSummaries().filter((sibling) => sibling.id !== current?.id);
    const parent = this.parentComp();
    if (!current || !parent || parents.some((candidate) => candidate.id === parent.id)) {
      return parents;
    }
    return [parent, ...parents];
  });

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const id = Number(params.get('compId'));
      if (id === this.compId() && this.comp()) {
        return;
      }
      this.compId.set(id);
      this.resetForNewComp();
      void this.load(id).then(() => this.applyEditQuery());
    });
    this.destroyRef.onDestroy(() => this.clearQuantityTimers());
  }

  // ===========================================================================
  // Header
  // ===========================================================================

  protected onMenu(id: string): void {
    switch (id) {
      case 'editDetails':
        this.openEditMeta();
        break;
      case 'clone':
        void this.cloneComp();
        break;
      case 'compare':
        this.openCompare();
        break;
      case 'newVersion':
        void this.createVersion();
        break;
      case 'share':
        void this.shareWithAlliance();
        break;
      case 'unshare':
        void this.unshareWithAlliance();
        break;
      case 'archive':
        this.pendingArchive.set(true);
        break;
      case 'unarchive':
        void this.unarchiveComp();
        break;
    }
  }

  protected async openVersion(compId: number): Promise<void> {
    if (compId === this.comp()?.id) {
      return;
    }
    await this.router.navigate(['/comps', compId]);
  }

  /** `?edit=1` (after "Create & add builds") opens the editor for someone allowed to edit. */
  private applyEditQuery(): void {
    const wantsEdit = this.route.snapshot.queryParamMap?.get('edit');
    if (wantsEdit && this.canManage() && this.comp()) {
      this.editing.set(true);
    }
  }

  // ===========================================================================
  // Seats
  // ===========================================================================

  protected isBuildLoading(buildId: number): boolean {
    return this.buildLoading().has(buildId);
  }

  protected isBuildFailed(buildId: number): boolean {
    return this.buildFailed().has(buildId) && !this.buildDetails().has(buildId);
  }

  protected inspect(buildId: number): void {
    this.inspectedBuildId.set(buildId);
    void this.loadBuildDetail(buildId);
  }

  /** Fetches one build's loadout the first time it is needed; later calls reuse the cache. */
  private async loadBuildDetail(buildId: number): Promise<void> {
    if (this.buildDetails().has(buildId) || this.buildLoading().has(buildId)) {
      return;
    }
    this.buildLoading.update((current) => new Set(current).add(buildId));
    this.buildFailed.update((current) => withoutId(current, buildId));
    try {
      const detail = await firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${buildId}`));
      this.buildDetails.update((current) => new Map(current).set(buildId, detail));
    } catch {
      this.buildFailed.update((current) => new Set(current).add(buildId));
    } finally {
      this.buildLoading.update((current) => withoutId(current, buildId));
    }
  }

  // ===========================================================================
  // Edit mode: seats, add, remove
  // ===========================================================================

  protected async toggleEdit(): Promise<void> {
    if (this.editing()) {
      await this.flushAllQuantities();
      this.editing.set(false);
      this.saveState.set('idle');
      return;
    }
    this.saveState.set('idle');
    this.editing.set(true);
  }

  /** The empty state's action: switch to the editor with the picker ready. */
  protected startAdding(): void {
    this.editing.set(true);
    this.saveState.set('idle');
    setTimeout(() => this.picker()?.focusSearch());
  }

  /** An "Add a Tank build" tile: narrow the picker to that role and move focus to it. */
  protected choosePickerRole(role: BuildRole): void {
    this.pickerRole.set(role);
    setTimeout(() => this.picker()?.focusSearch());
  }

  protected displayedQuantity(entry: CompBuildEntry): number {
    return this.pendingQuantity().get(entry.build_id) ?? entry.quantity;
  }

  /** Adds one seat of a build: a build already in the composition gets one more seat. */
  protected addSeat(build: BuildSummary): void {
    const entry = this.comp()?.builds.find((candidate) => candidate.build_id === build.id);
    if (entry) {
      this.step(entry, 1);
    } else {
      void this.addBuild(build, 1);
    }
  }

  /** Removes one seat; the last seat of a build removes the build from the composition. */
  protected removeSeat(seat: CompPartySeat): void {
    const entry = this.comp()?.builds.find((candidate) => candidate.build_id === seat.buildId);
    if (!entry) {
      return;
    }
    if (this.displayedQuantity(entry) > 1) {
      this.step(entry, -1);
    } else {
      void this.removeBuild(entry.build_id);
    }
  }

  /**
   * Steps a quantity. The seats on screen change at once; the save waits a moment so several
   * clicks in a row become one request.
   */
  protected step(entry: CompBuildEntry, delta: number): void {
    const next = Math.max(1, this.displayedQuantity(entry) + delta);
    if (next === this.displayedQuantity(entry)) {
      return;
    }
    this.pendingQuantity.update((current) => new Map(current).set(entry.build_id, next));
    this.saveState.set('saving');
    const timer = this.quantityTimers.get(entry.build_id);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    this.quantityTimers.set(
      entry.build_id,
      setTimeout(() => void this.flushQuantity(entry.build_id), QUANTITY_SAVE_DELAY_MS),
    );
  }

  private async flushAllQuantities(): Promise<void> {
    for (const buildId of [...this.pendingQuantity().keys()]) {
      await this.flushQuantity(buildId);
    }
  }

  private async flushQuantity(buildId: number): Promise<void> {
    const comp = this.comp();
    const quantity = this.pendingQuantity().get(buildId);
    const timer = this.quantityTimers.get(buildId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.quantityTimers.delete(buildId);
    }
    if (!comp || quantity === undefined) {
      return;
    }
    this.saving.set(true);
    try {
      const updated = await firstValueFrom(
        this.api.patch<CompDetail>(`api/comps/${comp.id}/builds/${buildId}`, { quantity }),
      );
      this.comp.set(updated);
      this.saveState.set('saved');
    } catch {
      this.saveState.set('failed');
      this.toasts.error(this.t('compDetail.error.save'));
    } finally {
      this.pendingQuantity.update((current) => withoutKey(current, buildId));
      this.saving.set(false);
    }
  }

  private clearQuantityTimers(): void {
    for (const timer of this.quantityTimers.values()) {
      clearTimeout(timer);
    }
    this.quantityTimers.clear();
  }

  protected async addBuild(build: BuildSummary, quantity: number): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    this.saving.set(true);
    this.saveState.set('saving');
    try {
      const updated = await firstValueFrom(
        this.api.post<CompDetail>(`api/comps/${comp.id}/builds`, {
          build_id: build.id,
          quantity,
        }),
      );
      this.comp.set(updated);
      this.saveState.set('saved');
    } catch {
      this.saveState.set('failed');
      this.toasts.error(this.t('compDetail.error.save'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async removeBuild(buildId: number): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    // A seat change still waiting to save would patch a build that is no longer there.
    const timer = this.quantityTimers.get(buildId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.quantityTimers.delete(buildId);
    }
    this.pendingQuantity.update((current) => withoutKey(current, buildId));
    this.saving.set(true);
    this.saveState.set('saving');
    try {
      await firstValueFrom(this.api.delete(`api/comps/${comp.id}/builds/${buildId}`));
      await this.load(this.compId(), true);
      this.saveState.set('saved');
    } catch {
      this.saveState.set('failed');
      this.toasts.error(this.t('compDetail.error.save'));
    } finally {
      this.saving.set(false);
    }
  }

  // ===========================================================================
  // Analytics helpers
  // ===========================================================================

  protected rolePercent(quantity: number): number {
    const total = this.comp()?.total_quantity ?? 0;
    return total > 0 ? Math.round((quantity / total) * 100) : 0;
  }

  protected opponentKey(opponent: OpponentPerformanceView): string {
    return opponent.guild_id ?? opponent.guild_name;
  }

  protected opponentWinRate(opponent: OpponentPerformanceView): number {
    return opponent.battles === 0 ? 0 : (opponent.wins / opponent.battles) * 100;
  }

  /** Win or loss against an opponent, stated as an icon and a hidden label as well as a colour. */
  protected outcome(opponent: OpponentPerformanceView): 'ahead' | 'behind' | 'even' {
    if (opponent.wins > opponent.losses) return 'ahead';
    if (opponent.wins < opponent.losses) return 'behind';
    return 'even';
  }

  protected outcomeLabel(opponent: OpponentPerformanceView): string {
    switch (this.outcome(opponent)) {
      case 'ahead':
        return this.t('compDetail.outcome.ahead');
      case 'behind':
        return this.t('compDetail.outcome.behind');
      default:
        return this.t('compDetail.outcome.even');
    }
  }

  // ===========================================================================
  // Formatting
  // ===========================================================================

  protected formatDate(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? value
      : new Intl.DateTimeFormat(this.translate.locale(), { dateStyle: 'medium' }).format(date);
  }

  protected formatNumber(value: number): string {
    return new Intl.NumberFormat(this.translate.locale()).format(value);
  }

  protected percentText(value: number): string {
    return `${Math.round(value)}%`;
  }

  protected formatRatio(value: number): string {
    return value.toFixed(2);
  }

  /** Comp/build prices arrive as `Decimal` strings from the backend; format them like silver. */
  protected formatSilver(value: number | string): string {
    const numeric = typeof value === 'string' ? Number(value) : value;
    if (Number.isNaN(numeric)) {
      return String(value);
    }
    return numeric.toLocaleString(this.translate.locale(), { maximumFractionDigits: 0 });
  }

  /**
   * A one-line performance summary, saying "no data" rather than implying a 0% win rate.
   *
   * A version with battles but none decided must not read as a loss either, hence the dash.
   */
  protected performanceSummary(report: CompPerformanceView | null): string {
    const stats = report?.stats;
    if (!stats || stats.total_battles === 0) {
      return this.t('comps.noBattleData');
    }
    const decided = stats.wins + stats.losses;
    return this.t('compDetail.compare.summary', {
      rate: decided === 0 ? '—' : `${Math.round((stats.wins / decided) * 100)}%`,
      kills: stats.total_kills,
      deaths: stats.total_deaths,
      battles: stats.total_battles,
    });
  }

  // ===========================================================================
  // Edit details dialog
  // ===========================================================================

  protected openEditMeta(): void {
    const current = this.comp();
    if (!current) return;
    this.editName.set(current.name);
    this.editCategoryId.set(current.category_id ? String(current.category_id) : '');
    this.editParentId.set(current.parent_id ? String(current.parent_id) : '');
    this.editDescription.set(current.description ?? '');
    this.editParentScope.set('mine');
    this.nameError.set(null);
    this.editMetaOpen.set(true);
    // The category and parent selects read `compCategories()` / `compSummaries()`, and only this
    // call fills them. Without it the dialog opens with nothing to switch to.
    void this.loadEditOptions();
  }

  protected closeEditMeta(): void {
    this.editMetaOpen.set(false);
  }

  protected onEditNameChange(event: Event): void {
    this.editName.set((event.target as HTMLInputElement).value);
    this.nameError.set(null);
  }

  protected onEditDescriptionChange(event: Event): void {
    this.editDescription.set((event.target as HTMLTextAreaElement).value);
  }

  /**
   * Options for these selects load asynchronously, so a `[value]` binding on the `<select>` is
   * applied while the list is still empty and the browser silently resets it. Marking the matching
   * `<option>` as selected instead keeps the current value visible once the options arrive.
   */
  protected isSelectedId(selected: string, id: number | null | undefined): boolean {
    return id != null && selected === String(id);
  }

  protected onEditCategoryChange(event: Event): void {
    this.editCategoryId.set((event.target as HTMLSelectElement).value);
  }

  protected onEditParentChange(event: Event): void {
    this.editParentId.set((event.target as HTMLSelectElement).value);
  }

  protected setEditParentScope(scope: OwnershipScope): void {
    if (this.editParentScope() === scope) {
      return;
    }
    this.editParentScope.set(scope);
    void this.loadEditOptions();
  }

  protected ownershipLabel(name: string, createdBy: string): string {
    return ownershipOptionLabel(name, createdBy, this.editParentScope());
  }

  /** The name rules, as translated messages: required, not too long, not already taken. */
  private validateName(name: string, current: string): string | null {
    const trimmed = name.trim();
    if (!trimmed) {
      return this.t('validation.required');
    }
    if (trimmed.length > MAX_NAME_LENGTH) {
      return this.t('compDetail.validation.nameLong', { max: MAX_NAME_LENGTH });
    }
    const lowered = trimmed.toLowerCase();
    const taken = this.compSummaries().some((summary) => {
      const existing = summary.name.trim().toLowerCase();
      return existing === lowered && existing !== current.trim().toLowerCase();
    });
    return taken ? this.t('compDetail.validation.nameTaken') : null;
  }

  protected async saveEdit(event: Event): Promise<void> {
    event.preventDefault();
    const comp = this.comp();
    if (!comp) {
      return;
    }

    const error = this.validateName(this.editName(), comp.name);
    this.nameError.set(error);
    if (error) {
      return;
    }

    const request: UpdateCompRequest = {};
    const name = this.editName().trim();
    if (name !== comp.name) request.name = name;
    // Compared against the current value rather than tested for truthiness, so an emptied
    // description actually clears instead of being dropped.
    if (this.editDescription() !== (comp.description ?? '')) {
      request.description = this.editDescription();
    }
    const categoryId = this.editCategoryId() ? Number(this.editCategoryId()) : undefined;
    if (categoryId && categoryId !== comp.category_id) request.category_id = categoryId;
    const parentId = this.editParentId() ? Number(this.editParentId()) : null;
    if ((parentId ?? null) !== (comp.parent_id ?? null)) {
      request.parent_id = parentId;
    }

    if (Object.keys(request).length === 0) {
      this.editMetaOpen.set(false);
      return;
    }

    this.saving.set(true);
    try {
      await firstValueFrom(this.api.patch<CompDetail>(`api/comps/${comp.id}`, request));
      this.editMetaOpen.set(false);
      await this.load(this.compId(), true);
      this.toasts.success(this.t('common.save'));
    } catch {
      this.toasts.error(this.t('compDetail.error.save'));
    } finally {
      this.saving.set(false);
    }
  }

  private async loadEditOptions(): Promise<void> {
    const [categories, summaries] = await Promise.all([
      firstValueFrom(this.api.get<CompCategoryView[]>('api/comps/comp-categories')).catch(() => []),
      firstValueFrom(
        this.api.get<PaginatedData<CompSummary>>('api/comps', {
          page: 1,
          limit: 500,
          sort: 'name',
          order: 'asc',
          ...ownershipListParams(this.editParentScope()),
        }),
      ).catch(() => ({ items: [] as CompSummary[] })),
    ]);
    this.compCategories.set(categories);
    this.compSummaries.set(summaries.items);
  }

  // ===========================================================================
  // Compare versions
  // ===========================================================================

  protected openCompare(): void {
    const versions = this.comp()?.versions ?? [];
    const other = versions.find((entry) => entry.id !== this.comp()?.id);
    this.comparing.set(true);
    if (other) {
      this.compareWithId.set(String(other.id));
      void this.loadComparison(other.id);
    }
  }

  protected closeCompare(): void {
    this.comparing.set(false);
    this.compareWith.set(null);
    this.comparePerformance.set(null);
  }

  protected onCompareTargetChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.compareWithId.set(value);
    void this.loadComparison(Number(value));
  }

  private async loadComparison(compId: number): Promise<void> {
    this.compareLoading.set(true);
    this.compareWith.set(null);
    try {
      const [detail, performance] = await Promise.all([
        firstValueFrom(this.api.get<CompDetail>(`api/comps/${compId}`)),
        firstValueFrom(this.api.get<CompPerformanceView>(`api/comps/${compId}/performance`)).catch(
          () => null,
        ),
      ]);
      // Discard if the user has since picked a different comparison target.
      if (Number(this.compareWithId()) !== compId) return;
      this.compareWith.set(detail);
      this.comparePerformance.set(performance);
    } catch {
      if (Number(this.compareWithId()) !== compId) return;
      this.toasts.error(this.t('compDetail.error.compare'));
    } finally {
      if (Number(this.compareWithId()) === compId) {
        this.compareLoading.set(false);
      }
    }
  }

  // ===========================================================================
  // Actions: version, clone, archive, share
  // ===========================================================================

  protected async createVersion(): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    this.saving.set(true);
    try {
      const created = await firstValueFrom(
        this.api.post<CompDetail>(`api/comps/${comp.id}/versions`, {}),
      );
      this.toasts.success(this.t('comps.versionCreated'));
      await this.router.navigate(['/comps', created.id]);
    } catch {
      this.toasts.error(this.t('compDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async cloneComp(): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    this.saving.set(true);
    try {
      const request: CreateCompRequest = {
        name: this.t('compDetail.cloneName', { name: comp.name }),
        category_id: comp.category_id,
        builds: comp.builds.map((entry) => ({
          build_id: entry.build_id,
          quantity: entry.quantity,
        })),
      };
      const created = await firstValueFrom(this.api.post<CompDetail>('api/comps', request));
      this.toasts.success(this.t('comps.cloneSuccess'));
      await this.router.navigate(['/comps', created.id]);
    } catch {
      this.toasts.error(this.t('compDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  protected closeArchiveConfirm(): void {
    this.pendingArchive.set(false);
  }

  /**
   * Archives the comp in place - unlike the old hard delete, this never fails on references, so
   * there's no blocking-reference branch to fall back to and no need to leave the page.
   */
  protected async confirmArchiveComp(): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/comps/${comp.id}/archive`, {}));
      this.pendingArchive.set(false);
      this.toasts.success(this.t('comps.archiveSuccess'));
      await this.load(this.compId(), true);
    } catch {
      this.toasts.error(this.t('compDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  /** Unarchiving is always safe - no dialog, one click, back into every picker. */
  protected async unarchiveComp(): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/comps/${comp.id}/unarchive`, {}));
      this.toasts.success(this.t('comps.unarchiveSuccess'));
      await this.load(this.compId(), true);
    } catch {
      this.toasts.error(this.t('compDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async shareWithAlliance(): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(
        this.api.post<AllianceShareStatus['share']>('api/alliance/shares', {
          type: 'comp',
          id: comp.id,
        }),
      );
      this.toasts.success(this.t('comps.shareCompSuccess'));
      await this.loadShareStatus(comp.id);
    } catch (error) {
      this.toasts.error(this.shareErrorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  protected async unshareWithAlliance(): Promise<void> {
    const comp = this.comp();
    if (!comp) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.delete(`api/alliance/shares/comp/${comp.id}`));
      this.toasts.success(this.t('comps.unshareCompSuccess'));
      this.shareStatus.set({ shared: false });
    } catch (error) {
      this.toasts.error(this.shareErrorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  /** Only the one conflict a person can act on gets its own message; the rest stay generic. */
  private shareErrorMessage(error: unknown): string {
    if (
      error instanceof ApiError &&
      error.status === 409 &&
      error.message === 'guild is not an active member of an alliance'
    ) {
      return this.t('comps.shareNoAlliance');
    }
    return this.t('compDetail.error.action');
  }

  private async loadShareStatus(compId: number): Promise<void> {
    if (!this.isGuildTenant()) {
      this.shareStatus.set(null);
      return;
    }
    try {
      const status = await firstValueFrom(
        this.api.get<AllianceShareStatus>(`api/alliance/shares/comp/${compId}`),
      );
      if (compId !== this.compId()) {
        return;
      }
      this.shareStatus.set(status);
    } catch {
      if (compId !== this.compId()) {
        return;
      }
      this.shareStatus.set({ shared: false });
    }
  }

  // ===========================================================================
  // Loading
  // ===========================================================================

  private resetForNewComp(): void {
    this.editing.set(false);
    this.saveState.set('idle');
    this.partyFilter.set('all');
    this.pickerRole.set(null);
    this.inspectedBuildId.set(null);
    this.pendingQuantity.set(new Map());
    this.clearQuantityTimers();
    this.comparing.set(false);
    this.parentComp.set(null);
    this.compPrice.set(null);
  }

  private async loadCompPrice(compId: number): Promise<void> {
    try {
      const price = await firstValueFrom(this.api.get<CompPriceView>(`api/comps/${compId}/price`));
      if (compId !== this.compId()) return;
      this.compPrice.set(price);
    } catch {
      if (compId !== this.compId()) return;
      this.compPrice.set(null);
    }
  }

  /**
   * Loads the composition and its performance.
   *
   * `silent` refreshes in place (after a remove, an archive, a save) without swapping the page for
   * the loading skeleton.
   */
  protected async load(compId: number, silent = false): Promise<void> {
    if (!Number.isFinite(compId) || compId <= 0) {
      this.comp.set(null);
      this.notFound.set(true);
      this.loading.set(false);
      return;
    }
    if (!silent) {
      this.loading.set(true);
    }
    this.loadFailed.set(false);
    this.notFound.set(false);
    try {
      const [comp, performance] = await Promise.all([
        firstValueFrom(this.api.get<CompDetail>(`api/comps/${compId}`)),
        firstValueFrom(this.api.get<CompPerformanceView>(`api/comps/${compId}/performance`)).catch(
          () => null,
        ),
      ]);
      // Discard if the page has since switched to a different version's comp id.
      if (compId !== this.compId()) return;
      this.comp.set(comp);
      this.performance.set(performance);
      void this.loadShareStatus(compId);
      void this.loadCompPrice(compId);
      if (comp.parent_id) {
        const parent = await firstValueFrom(
          this.api.get<CompSummary>(`api/comps/${comp.parent_id}`),
        ).catch(() => null);
        if (compId !== this.compId()) return;
        this.parentComp.set(parent);
      } else {
        this.parentComp.set(null);
      }
    } catch (error) {
      if (compId !== this.compId()) return;
      if (silent) {
        this.toasts.error(this.t('compDetail.error.action'));
      } else if (error instanceof ApiError && error.status === 404) {
        this.comp.set(null);
        this.notFound.set(true);
      } else {
        this.comp.set(null);
        this.loadFailed.set(true);
      }
    } finally {
      if (compId === this.compId()) {
        this.loading.set(false);
      }
    }
  }
}

/** A copy of `set` without `id`, for the immutable signal sets above. */
function withoutId(set: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set(set);
  next.delete(id);
  return next;
}

/** A copy of `map` without `key`. */
function withoutKey(map: ReadonlyMap<number, number>, key: number): Map<number, number> {
  const next = new Map(map);
  next.delete(key);
  return next;
}
