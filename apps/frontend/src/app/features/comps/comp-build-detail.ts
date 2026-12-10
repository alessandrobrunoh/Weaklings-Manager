import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';

import type {
  BuildCategoryView,
  BuildDetail,
  BuildItemSlot,
  BuildPerformanceView,
  BuildPriceView,
  BuildRole,
  BuildSlot,
  BuildSummary,
  CreateBuildRequest,
  ItemIpBreakdown,
  ItemPowerView,
  OpenAlbionItemAbilities,
  PaginatedData,
  UpdateBuildRequest,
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
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { BUILD_ROLES, roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { VersionDiffList } from '../../shared/components/version-diff-list/version-diff-list';
import { VersionSwitcher } from '../../shared/components/version-switcher/version-switcher';
import { albionTierLabel } from '../../shared/data/albion-item-enchantment';
import { normalizeAlbionItemQuality } from '../../shared/data/albion-item-quality';
import { AlbionAbilitiesService } from '../../shared/services/albion-abilities.service';
import { buildNeedsWeapon } from '../../shared/validation/build-validation';
import { sameBuildIdentity, type BuildIdentity } from './build-create-model';
import { BuildItemIcon } from './build-item-icon';
import { isTwoHandedWeaponKey, SLOT_LABEL_KEYS, SLOT_ORDER, itemsForLoadout } from './build-loadouts';
import { BUILD_ROLE_STYLES } from './build-role-styles';
import {
  CARRY_SLOTS,
  PREVIEW_SLOTS,
  ROLE_ICONS,
  compactSilver,
  itemHasActiveSpells,
  itemIconUrl,
  mainItem,
  spellChips,
  spellNameIndex,
  swapLines,
  weaponIconUrl,
  type SpellChip,
  type SwapLine,
} from './build-view-model';
import { canChangeAuthored } from './comp-access';
import {
  DEFAULT_BUILD_DIFF_LABELS,
  abilityNameLookup,
  diffBuildVersions,
  type BuildDiffLabels,
  type VersionDiffEntry,
} from './version-diff';

interface AllianceShareStatus {
  shared: boolean;
  share?: {
    published_id: number;
    shared_at: string;
  };
}

/** One slot of the item power and price table. */
interface SlotFigure {
  readonly slot: BuildSlot;
  readonly label: string;
  readonly itemName: string | null;
  readonly tier: string;
  /** Item power of the slot at max spec, or `null` when the figure is not available. */
  readonly itemPower: number | null;
  /** Why the slot has no specialization bonus, when that is worth saying. */
  readonly itemPowerNote: string | null;
  readonly price: number | string | null;
  readonly city: string | null;
}

/** One armour piece card. */
interface PieceView {
  readonly slot: BuildSlot;
  readonly label: string;
  readonly item: BuildItemSlot | null;
  readonly active: SpellChip | null;
  /** The item has no active spell to pick (cape, or catalog says so). */
  readonly passiveOnly: boolean;
}

/** Longest build name the lists lay out without truncating awkwardly. */
const MAX_NAME_LENGTH = 80;

/**
 * Build page (`/builds/:buildId`).
 *
 * A hero (weapon picture, role and version pills, name, description, price and item power, Edit
 * and Duplicate) over the loadout read like a player would: Weapon (main hand with its spells and
 * the off-hand), Armor (four pieces with their active spell), then Also bring, the swap to keep in
 * the bag and the battle numbers. Item power and price per slot sit in a closed details panel.
 *
 * Editing the loadout happens on its own page (`/builds/:buildId/edit`); name, category, role and
 * description are edited in a dialog from the overflow menu, which also holds compare versions, new
 * version, alliance sharing and archiving.
 */
@Component({
  selector: 'app-comp-build-detail-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    BuildItemIcon,
    Dialog,
    EmptyState,
    ErrorState,
    Icon,
    Menu,
    Select,
    VersionDiffList,
    VersionSwitcher,
  ],
  styles: [
    BUILD_ROLE_STYLES,
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 2.5rem;
        color: var(--color-text);
      }
      .bd-muted {
        color: var(--color-text-secondary);
      }
      .bd-faint {
        color: var(--color-text-muted);
      }

      /* ---- hero ---------------------------------------------------------- */
      .bd-hero {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: 1.75rem;
      }
      .bd-title {
        display: flex;
        flex: 1 1 24rem;
        flex-direction: column;
        gap: 0.625rem;
        min-width: 0;
      }
      .bd-tags {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.625rem;
      }
      .bd-h1 {
        margin: 0;
        font-size: 2.5rem;
        font-weight: 800;
        line-height: 1.15;
        letter-spacing: -0.01em;
        overflow-wrap: anywhere;
      }
      .bd-desc {
        max-width: 40rem;
        margin: 0;
        color: var(--color-text-secondary);
        font-size: 1.0625rem;
        font-weight: 500;
        line-height: 1.5;
        white-space: pre-line;
      }
      .bd-byline {
        margin: 0;
        color: var(--color-text-muted);
        font-size: 0.8125rem;
      }
      .bd-actions {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 0.625rem;
        margin-inline-start: auto;
        text-align: end;
      }
      .bd-price {
        margin: 0;
        font-size: 1.375rem;
        font-weight: 800;
      }
      .bd-power {
        margin: 0;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
        font-weight: 500;
      }
      .bd-buttons {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 0.625rem;
        padding-top: 0.5rem;
      }
      .bd-notice {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        padding: 0.875rem 1rem;
        border-radius: var(--radius-lg);
        background: var(--color-warning-container);
        color: var(--color-warning);
        font-size: 0.875rem;
      }

      /* ---- sections ------------------------------------------------------ */
      .bd-section {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
      }
      .bd-weapon {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 1rem;
      }
      @media (min-width: 64rem) {
        .bd-weapon {
          grid-template-columns: minmax(0, 1fr) 18.75rem;
        }
      }
      .bd-card {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding: 1.5rem;
        border-radius: var(--radius-2xl);
        background: var(--color-surface);
        min-width: 0;
      }
      .bd-card--outline {
        background: transparent;
        border: 1px solid var(--color-border);
      }
      .bd-slot-top {
        display: flex;
        align-items: center;
        gap: 0.875rem;
        min-width: 0;
      }
      .bd-slot-name {
        margin: 0;
        font-size: 1.125rem;
        font-weight: 700;
        overflow-wrap: anywhere;
      }
      .bd-slot-sub {
        margin: 0.125rem 0 0;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .bd-spells {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr));
        gap: 0.625rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .bd-spell {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        padding: 0.5rem 0.75rem 0.5rem 0.5rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        min-width: 0;
      }
      .bd-spell__key {
        display: block;
        color: var(--color-text-muted);
        font-size: 0.6875rem;
        font-weight: 700;
      }
      .bd-spell__name {
        display: block;
        font-size: 0.875rem;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .bd-note {
        margin: 0;
        color: var(--color-text-muted);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .bd-armor {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr));
        gap: 1rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .bd-piece {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        height: 100%;
        padding: 1.25rem;
        border-radius: var(--radius-stat);
        background: var(--color-surface);
      }
      .bd-piece__name {
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 700;
        overflow-wrap: anywhere;
      }
      .bd-piece__slot {
        color: var(--color-text-muted);
        font-size: 0.6875rem;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .bd-piece__spell {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .bd-extras {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
        gap: 1rem;
        align-items: start;
      }
      .bd-card-title {
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 700;
      }
      .bd-list {
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .bd-list li {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-width: 0;
        font-size: 0.875rem;
        font-weight: 600;
      }
      .bd-swap-name {
        display: block;
        font-size: 0.9375rem;
        font-weight: 600;
      }
      .bd-swap-sub {
        display: block;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .bd-facts {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.5rem 1rem;
        margin: 0;
        font-size: 0.875rem;
      }
      .bd-facts dt {
        color: var(--color-text-secondary);
      }
      .bd-facts dd {
        margin: 0;
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        text-align: end;
      }

      /* ---- numbers ------------------------------------------------------- */
      .bd-details {
        border-radius: var(--radius-2xl);
        background: var(--color-surface);
      }
      .bd-details > summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;
        padding: 1.25rem 1.5rem;
        border-radius: inherit;
        font-size: 0.9375rem;
        font-weight: 700;
        cursor: pointer;
        list-style: none;
      }
      .bd-details > summary::-webkit-details-marker {
        display: none;
      }
      .bd-details > summary:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .bd-details[open] > summary app-icon {
        transform: rotate(180deg);
      }
      .bd-details__body {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 0 1.5rem 1.5rem;
      }
      .bd-table-scroll {
        overflow-x: auto;
      }
      .bd-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.875rem;
      }
      .bd-table th,
      .bd-table td {
        padding: 0.625rem 0.75rem;
        border-bottom: 1px solid var(--color-border);
        text-align: start;
        vertical-align: top;
      }
      .bd-table thead th {
        color: var(--color-text-secondary);
        font-size: 0.75rem;
        font-weight: 600;
      }
      .bd-table tfoot th,
      .bd-table tfoot td {
        border-bottom: 0;
        font-weight: 700;
      }
      .bd-num {
        text-align: end !important;
        font-variant-numeric: tabular-nums;
      }
      .bd-cell__item,
      .bd-cell__sub {
        display: block;
        color: var(--color-text-secondary);
        font-size: 0.75rem;
        font-weight: 400;
      }

      /* ---- skeleton ------------------------------------------------------ */
      .bd-skel {
        border-radius: var(--radius-lg);
        background: var(--color-surface);
        animation: bd-pulse 1.4s ease-in-out infinite;
      }
      @keyframes bd-pulse {
        50% {
          opacity: 0.55;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .bd-skel {
          animation: none;
        }
      }
      @media (max-width: 40rem) {
        .bd-h1 {
          font-size: 2rem;
        }
        .bd-actions {
          align-items: flex-start;
          margin-inline-start: 0;
          text-align: start;
          width: 100%;
        }
        .bd-buttons {
          justify-content: flex-start;
        }
      }
    `,
  ],
  template: `
    <a class="br-back" routerLink="/builds">
      <app-icon name="chevron-left" size="1rem" />
      {{ t('comps.builds') }}
    </a>

    @if (loading()) {
      <div role="status" aria-busy="true">
        <span class="sr-only">{{ t('common.loading') }}</span>
        <div aria-hidden="true" style="display: flex; flex-direction: column; gap: 1.5rem">
          <div style="display: flex; gap: 1.75rem">
            <div class="bd-skel" style="width: 120px; height: 120px; border-radius: var(--radius-2xl)"></div>
            <div style="flex: 1; display: grid; gap: 0.75rem; align-content: start">
              <div class="bd-skel" style="width: 10rem; height: 1.75rem"></div>
              <div class="bd-skel" style="width: 60%; height: 2.5rem"></div>
            </div>
          </div>
          <div class="bd-skel" style="height: 10rem; border-radius: var(--radius-2xl)"></div>
          <div class="bd-skel" style="height: 9rem; border-radius: var(--radius-2xl)"></div>
        </div>
      </div>
    } @else if (build(); as current) {
      <header class="bd-hero br-tone--{{ current.role }}">
        <app-build-item-icon [src]="heroIcon()" [size]="120" radius="20px" [fallback]="glyph(current.role)" />
        <div class="bd-title">
          <div class="bd-tags">
            <span class="br-pill">
              <app-icon [name]="roleIcon(current.role)" size="0.875rem" />
              {{ t(roleKey(current.role)) }}
            </span>
            <span class="br-pill br-pill--neutral">
              <app-icon name="package" size="0.875rem" />
              {{ current.category_name || t('comps.noCategory') }}
            </span>
            @if ((current.versions ?? []).length > 1) {
              <app-version-switcher
                [versions]="current.versions ?? []"
                [currentId]="current.id"
                [busy]="saving()"
                [label]="t('comps.version')"
                [compact]="true"
                (select)="openVersion($event)"
              />
            } @else if (current.version > 1) {
              <span class="br-pill br-pill--neutral">v{{ current.version }}</span>
            }
            @if (current.archived_at) {
              <span class="br-pill br-pill--warning">{{ t('comps.archived') }}</span>
            }
            @if (isGuildTenant() && shareStatus()?.shared) {
              <span class="br-pill br-pill--neutral">{{ t('comps.sharedWithAlliance') }}</span>
            }
          </div>
          <h1 class="bd-h1">{{ current.name }}</h1>
          @if (current.description) {
            <p class="bd-desc">{{ current.description }}</p>
          }
          <p class="bd-byline">
            {{ t('buildDetail.byAuthor', { name: current.created_by_username }) }} ·
            {{ t('buildDetail.updatedOn', { date: formatDate(current.updated_at) }) }}
          </p>
        </div>

        <div class="bd-actions">
          @if (metricsLoading()) {
            <div class="bd-skel" style="width: 11rem; height: 1.75rem" aria-hidden="true"></div>
          } @else {
            @if (marketPrice(); as price) {
              <p class="bd-price">{{ t('buildDetail.hero.price', { amount: compact(price.total) }) }}</p>
            }
            @if (powerLine(); as line) {
              <p class="bd-power">{{ line }}</p>
            }
          }
          <div class="bd-buttons">
            @if (canManage()) {
              <a class="btn btn--outline" [routerLink]="['/builds', current.id, 'edit']">
                <app-icon name="edit" size="1rem" />
                {{ t('buildDetail.action.editShort') }}
              </a>
            }
            @if (canCreate()) {
              <button type="button" class="btn btn--soft" [disabled]="saving()" (click)="duplicate()">
                <app-icon name="plus" size="1rem" />
                {{ t('buildDetail.action.duplicate') }}
              </button>
            }
            <app-menu
              appearance="outline"
              [items]="menuItems()"
              [label]="t('entityHeader.moreActions')"
              (itemSelect)="onMenu($event)"
            />
          </div>
        </div>
      </header>

      @if (missingWeapon()) {
        <div class="bd-notice" role="status">
          <app-icon name="alert" size="1rem" />
          <span>{{ t('comps.weaponMissingWarning') }}</span>
        </div>
      }

      <!-- ================= WEAPON ================= -->
      <section class="bd-section" aria-labelledby="bd-weapon-title">
        <h2 class="br-section-title" id="bd-weapon-title">{{ t('buildDetail.section.weapon') }}</h2>
        <div class="bd-weapon">
          <div class="bd-card">
            @if (weapon(); as item) {
              <div class="bd-slot-top">
                <app-build-item-icon [src]="icon(item)" [size]="64" radius="12px" [fallback]="item.openalbion_item_name.charAt(0)" />
                <div>
                  <h3 class="bd-slot-name">{{ item.openalbion_item_name }}</h3>
                  <p class="bd-slot-sub">{{ t('buildDetail.slot.mainHand') }} · {{ tier(item) }}</p>
                </div>
              </div>
              @if (weaponSpells().length > 0) {
                <ul class="bd-spells" [attr.aria-label]="t('loadout.spells')">
                  @for (spell of weaponSpells(); track spell.kind + spell.id) {
                    <li class="bd-spell">
                      <app-build-item-icon [src]="spell.iconUrl" [size]="36" radius="8px" [fallback]="spell.key ?? 'P'" />
                      <span>
                        <span class="bd-spell__key">{{ spell.key ? t('buildDetail.spell.key', { key: spell.key }) : t('loadout.passive') }}</span>
                        <span class="bd-spell__name">{{ spell.name }}</span>
                      </span>
                    </li>
                  }
                </ul>
              } @else {
                <p class="bd-note">{{ t('buildDetail.spell.nonePicked') }}</p>
              }
            } @else {
              <p class="bd-note">{{ t('buildDetail.slot.noWeapon') }}</p>
            }
          </div>

          <div class="bd-card">
            @if (offHand(); as item) {
              <div class="bd-slot-top">
                <app-build-item-icon [src]="icon(item)" [size]="64" radius="12px" [fallback]="item.openalbion_item_name.charAt(0)" />
                <div>
                  <h3 class="bd-slot-name">{{ item.openalbion_item_name }}</h3>
                  <p class="bd-slot-sub">{{ t('equipment.slot.offHand') }} · {{ tier(item) }}</p>
                </div>
              </div>
              <p class="bd-note">{{ t('buildDetail.spell.noneToPick') }}</p>
            } @else {
              <h3 class="bd-slot-name">{{ t('equipment.slot.offHand') }}</h3>
              <p class="bd-note">
                {{ twoHanded() ? t('buildDetail.slot.twoHanded') : t('loadout.slotEmpty') }}
              </p>
            }
          </div>
        </div>
      </section>

      <!-- ================= ARMOR ================= -->
      <section class="bd-section" aria-labelledby="bd-armor-title">
        <h2 class="br-section-title" id="bd-armor-title">{{ t('buildDetail.section.armor') }}</h2>
        <ul class="bd-armor">
          @for (piece of pieces(); track piece.slot) {
            <li class="bd-piece">
              <span class="bd-piece__slot">{{ piece.label }}</span>
              @if (piece.item; as item) {
                <app-build-item-icon [src]="icon(item)" [size]="64" radius="12px" [fallback]="item.openalbion_item_name.charAt(0)" />
                <h3 class="bd-piece__name">{{ item.openalbion_item_name }}</h3>
                @if (piece.active; as spell) {
                  <span class="bd-piece__spell">
                    <app-build-item-icon [src]="spell.iconUrl" [size]="24" radius="6px" [fallback]="spell.key ?? ''" />
                    <span><span class="sr-only">{{ spell.key }}: </span>{{ spell.name }}</span>
                  </span>
                } @else {
                  <p class="bd-note">
                    {{ piece.passiveOnly ? t('buildDetail.spell.passiveOnly') : t('buildDetail.spell.nonePicked') }}
                  </p>
                }
              } @else {
                <p class="bd-note">{{ t('loadout.slotEmpty') }}</p>
              }
            </li>
          }
        </ul>
      </section>

      <!-- ================= EXTRAS ================= -->
      <div class="bd-extras">
        <section class="bd-card" aria-labelledby="bd-bring-title">
          <h2 class="bd-card-title" id="bd-bring-title">{{ t('buildDetail.bring.title') }}</h2>
          @if (carried().length > 0) {
            <ul class="bd-list">
              @for (item of carried(); track item.slot) {
                <li>
                  <app-build-item-icon [src]="icon(item)" [size]="40" radius="8px" [fallback]="item.openalbion_item_name.charAt(0)" />
                  <span>
                    {{ item.openalbion_item_name }}
                    <span class="sr-only">({{ t(slotKey(item.slot)) }})</span>
                  </span>
                </li>
              }
            </ul>
          } @else {
            <p class="bd-note">{{ t('buildDetail.bring.none') }}</p>
          }
        </section>

        <section class="bd-card bd-card--outline" aria-labelledby="bd-swap-title">
          <h2 class="bd-card-title" id="bd-swap-title">{{ t('buildDetail.swap.title') }}</h2>
          @if (swaps().length > 0) {
            <ul class="bd-list">
              @for (line of swaps(); track line.swap.slot) {
                <li>
                  <app-build-item-icon
                    [src]="icon(line.swap)"
                    [size]="48"
                    radius="10px"
                    [fallback]="line.swap.openalbion_item_name.charAt(0)"
                  />
                  <span>
                    <span class="bd-swap-name">{{ line.swap.openalbion_item_name }}</span>
                    <span class="bd-swap-sub">{{ swapText(line) }}</span>
                  </span>
                </li>
              }
            </ul>
          } @else {
            <p class="bd-note">{{ t('buildDetail.swap.none') }}</p>
          }
        </section>

        <section class="bd-card" aria-labelledby="bd-battle-title">
          <h2 class="bd-card-title" id="bd-battle-title">{{ t('buildDetail.battle.title') }}</h2>
          @if (metricsLoading()) {
            <div class="bd-skel" style="height: 4rem" aria-hidden="true"></div>
            <span class="sr-only">{{ t('common.loading') }}</span>
          } @else if (performance(); as report) {
            <dl class="bd-facts">
              <dt>{{ t('buildDetail.stat.signups') }}</dt>
              <dd>{{ signupsText() }}</dd>
              <dt>{{ t('comps.winrate') }}</dt>
              <dd>{{ winRateText() }}</dd>
              @if (report.stats; as stats) {
                <dt>{{ t('buildDetail.performance.battles') }}</dt>
                <dd>{{ formatNumber(stats.battles) }}</dd>
                <dt>{{ t('buildDetail.performance.killsDeaths') }}</dt>
                <dd>{{ formatNumber(stats.kills) }} / {{ formatNumber(stats.deaths) }}</dd>
                <dt>{{ t('buildDetail.performance.kd') }}</dt>
                <dd>{{ kdRatioText() }}</dd>
                <dt>{{ t('buildDetail.performance.killFame') }}</dt>
                <dd>{{ formatNumber(stats.kill_fame) }}</dd>
              }
            </dl>
            <p class="bd-note">{{ signupsHint() }} · {{ winRateHint() }}</p>
          } @else {
            <p class="bd-note">{{ t('compDetail.perf.unavailableShort') }}</p>
          }
        </section>
      </div>

      <!-- ================= ITEM POWER AND PRICE ================= -->
      <details class="bd-details">
        <summary>
          {{ t('buildDetail.slots.title') }}
          <app-icon name="chevron-down" size="1rem" />
        </summary>
        <div class="bd-details__body">
          @if (metricsLoading()) {
            <p class="bd-note" role="status">{{ t('common.loading') }}</p>
          } @else if (slotFigures().length === 0) {
            <p class="bd-note">{{ t('buildDetail.slots.unavailable') }}</p>
          } @else {
            @if (itemPowerAtMax()?.breakdown?.mastery_levels_known === false) {
              <p class="bd-note" role="note">{{ t('buildDetail.slots.lowerBound') }}</p>
            }
            <div class="bd-table-scroll">
              <table class="bd-table">
                <caption class="sr-only">{{ t('buildDetail.slots.caption') }}</caption>
                <thead>
                  <tr>
                    <th scope="col">{{ t('buildDetail.slots.col.slot') }}</th>
                    <th scope="col" class="bd-num">{{ t('buildDetail.slots.col.itemPower') }}</th>
                    <th scope="col" class="bd-num">{{ t('buildDetail.slots.col.price') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of slotFigures(); track row.slot) {
                    <tr>
                      <th scope="row">
                        {{ row.label }}
                        <span class="bd-cell__item">
                          {{ row.itemName ?? t('loadout.slotEmpty') }}
                          @if (row.tier) {
                            · {{ row.tier }}
                          }
                        </span>
                      </th>
                      <td class="bd-num">
                        {{ row.itemPower === null ? '—' : formatNumber(row.itemPower) }}
                        @if (row.itemPowerNote) {
                          <span class="bd-cell__sub">{{ row.itemPowerNote }}</span>
                        }
                      </td>
                      <td class="bd-num">
                        {{ row.price === null ? '—' : formatSilver(row.price) }}
                        @if (row.city) {
                          <span class="bd-cell__sub">{{ row.city }}</span>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">{{ t('buildDetail.slots.wholeSet') }}</th>
                    <td class="bd-num">
                      {{ itemPowerAtMax() ? formatNumber(itemPowerAtMax()!.breakdown.average) : '—' }}
                      <span class="bd-cell__sub">{{ t('buildDetail.slots.average') }}</span>
                    </td>
                    <td class="bd-num">
                      {{ marketPrice() ? formatSilver(marketPrice()!.total) : '—' }}
                      <span class="bd-cell__sub">{{ t('buildDetail.slots.total') }}</span>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            @if (!itemPowerAtMax()) {
              <p class="bd-note">{{ t('buildDetail.slots.itemPowerUnavailable') }}</p>
            } @else if (emptySlotCount() > 0) {
              <p class="bd-note">{{ t('buildDetail.slots.emptyNote', { count: emptySlotCount() }) }}</p>
            }
            @if (!marketPrice()) {
              <p class="bd-note">{{ t('comps.price.unavailable') }}</p>
            }
          }
        </div>
      </details>

      <!-- ================= EDIT DETAILS ================= -->
      @if (editMetaOpen()) {
        <app-dialog [title]="t('comps.editBuildDetails')" size="md" (closed)="closeEditMeta()">
          <form id="bd-meta-form" class="grid gap-4" (submit)="saveEdit($event)">
            <p class="text-xs bd-muted">{{ t('validation.requiredLegend') }}</p>
            <div class="grid gap-4 md:grid-cols-2">
              <label>
                <span class="label">{{ t('common.name') }} <span class="text-error" aria-hidden="true">*</span></span>
                <input
                  class="input"
                  type="text"
                  required
                  [attr.aria-invalid]="nameError() ? 'true' : null"
                  [attr.aria-describedby]="nameError() ? 'bd-name-error' : null"
                  [value]="editName()"
                  (input)="onEditNameChange($event)"
                />
                @if (nameError(); as message) {
                  <span id="bd-name-error" class="text-xs text-error" role="alert">{{ message }}</span>
                }
              </label>
              <div>
                <span class="label" id="bd-category-label">
                  {{ t('common.category') }} <span class="text-error" aria-hidden="true">*</span>
                </span>
                <app-select
                  ariaLabelledBy="bd-category-label"
                  [required]="true"
                  [options]="editCategorySelectOptions()"
                  [value]="editCategoryId()"
                  (valueChange)="editCategoryId.set($event)"
                />
              </div>
            </div>
            <div>
              <span class="label" id="bd-role-label">{{ t('common.role') }}</span>
              <app-select
                ariaLabelledBy="bd-role-label"
                [options]="roleSelectOptions()"
                [value]="editRole()"
                (valueChange)="editRole.set($event)"
              />
            </div>
            <label>
              <span class="label">{{ t('common.description') }}</span>
              <textarea class="textarea" rows="4" [value]="editDescription()" (input)="onEditDescriptionChange($event)"></textarea>
            </label>
          </form>
          <div dialogFooter>
            <button type="button" class="btn btn--ghost" (click)="closeEditMeta()">{{ t('common.cancel') }}</button>
            <button type="submit" form="bd-meta-form" class="btn btn--primary" [disabled]="saving()">
              {{ t('common.save') }}
            </button>
          </div>
        </app-dialog>
      }

      <!-- ================= COMPARE VERSIONS ================= -->
      @if (comparing()) {
        <app-dialog [title]="t('comps.compare')" size="lg" (closed)="closeCompare()">
          <div class="grid gap-4">
            <div>
              <span class="label" id="bd-compare-label">{{ t('comps.compareWith') }}</span>
              <app-select
                ariaLabelledBy="bd-compare-label"
                [options]="compareOptions()"
                [value]="compareWithId()"
                (valueChange)="onCompareTargetChange($event)"
              />
            </div>

            @if (comparison(); as pair) {
              <p class="text-sm bd-muted">
                {{ t('compDetail.compare.direction', { from: 'v' + pair.before.version, to: 'v' + pair.after.version }) }}
              </p>
              <div class="grid gap-3 sm:grid-cols-2">
                <section class="bd-card">
                  <h3 class="bd-card-title">{{ t('compDetail.compare.older', { version: pair.before.version }) }}</h3>
                  <p class="bd-note">{{ performanceSummary(pair.beforePerformance) }}</p>
                </section>
                <section class="bd-card">
                  <h3 class="bd-card-title">{{ t('compDetail.compare.newer', { version: pair.after.version }) }}</h3>
                  <p class="bd-note">{{ performanceSummary(pair.afterPerformance) }}</p>
                </section>
              </div>

              <app-version-diff-list
                [entries]="compareDiff()"
                [emptyLabel]="t('comps.noDifferences')"
                [subjectLabel]="t('versionDiff.what')"
                [beforeLabel]="'v' + pair.before.version"
                [afterLabel]="'v' + pair.after.version"
                [changeLabel]="t('versionDiff.change')"
                [noneLabel]="t('versionDiff.none')"
                [addedLabel]="t('comps.added')"
                [removedLabel]="t('comps.removed')"
                [changedLabel]="t('comps.changed')"
              />
            } @else if (compareLoading()) {
              <p class="text-sm bd-muted" role="status">{{ t('common.loading') }}</p>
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
          <p class="mt-2 text-sm bd-muted">{{ current.name }}</p>
          <div dialogFooter>
            <button type="button" class="btn btn--ghost" (click)="closeArchiveConfirm()">{{ t('common.cancel') }}</button>
            <button type="button" class="btn btn--danger" [disabled]="saving()" (click)="confirmArchiveBuild()">
              {{ t('comps.archive') }}
            </button>
          </div>
        </app-dialog>
      }
    } @else if (notFound()) {
      <app-empty-state icon="package" [message]="t('comps.buildNotFound')" [hint]="t('buildDetail.notFound.hint')">
        <a class="btn btn--soft btn--sm" routerLink="/builds">
          <app-icon name="chevron-left" size="0.875rem" />
          {{ t('buildDetail.notFound.back') }}
        </a>
      </app-empty-state>
    } @else {
      <app-error-state
        [message]="t('common.error')"
        [hint]="t('buildDetail.error.load')"
        [retryLabel]="t('common.retry')"
        (retry)="load(buildId())"
      />
    }
  `,
})
export class CompBuildDetailPage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly albionAbilities = inject(AlbionAbilitiesService);

  protected readonly roles: readonly BuildRole[] = BUILD_ROLES;
  protected readonly glyph = roleGlyph;
  protected readonly roleKey = roleLabelKey;
  protected readonly roleIcon = (role: BuildRole) => ROLE_ICONS[role];
  protected readonly slotKey = (slot: BuildSlot) => SLOT_LABEL_KEYS[slot];
  protected readonly icon = itemIconUrl;

  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly notFound = signal(false);
  protected readonly saving = signal(false);
  protected readonly build = signal<BuildDetail | null>(null);
  /** The key numbers (item power, win rate, price, signups) are still being fetched. */
  protected readonly metricsLoading = signal(true);
  /** A non-mount build without a main-hand weapon in its main loadout cannot be saved. */
  protected readonly missingWeapon = computed(() => {
    const current = this.build();
    return current !== null && buildNeedsWeapon(current.role) && !current.weapon_key;
  });
  protected readonly buildCategories = signal<BuildCategoryView[]>([]);
  // Keep the current category on offer even if the category list is incomplete.
  protected readonly editCategoryOptions = computed(() => {
    const current = this.build();
    const categories = this.buildCategories();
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

  protected readonly editCategorySelectOptions = computed<SelectOption[]>(() =>
    this.editCategoryOptions().map((category) => ({ value: String(category.id), label: category.name })),
  );

  protected readonly roleSelectOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return this.roles.map((role) => ({ value: role, label: this.t(this.roleKey(role)) }));
  });

  /** The other versions of this build, for the compare dialog. */
  protected readonly compareOptions = computed<SelectOption[]>(() => {
    const current = this.build();
    return (current?.versions ?? [])
      .filter((entry) => entry.id !== current?.id)
      .map((entry) => ({ value: String(entry.id), label: `v${entry.version}` }));
  });

  protected readonly editMetaOpen = signal(false);
  protected readonly pendingArchive = signal(false);
  protected readonly editName = signal('');
  protected readonly editDescription = signal('');
  protected readonly editCategoryId = signal('');
  protected readonly editRole = signal('');
  protected readonly nameError = signal<string | null>(null);
  /** Existing builds, fetched lazily so a rename or re-role can be checked for duplicates. */
  private readonly existingBuilds = signal<readonly BuildIdentity[]>([]);

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  /** Edit and delete apply to builds the caller authored; `comps.builds.manage` covers anyone's. */
  private canChange(own: string): boolean {
    return canChangeAuthored(
      this.build(),
      this.auth.profile()?.user_id,
      this.auth.hasPermission(own),
      this.auth.hasPermission('comps.builds.manage'),
    );
  }

  protected readonly canManage = computed(() => this.canChange('comps.builds.edit'));
  protected readonly canDelete = computed(() => this.canChange('comps.builds.delete'));
  /** A new version joins its author's group, so it follows the same author-or-manage rule. */
  protected readonly canVersion = computed(() => this.canChange('comps.builds.create'));
  /** Duplicating makes a new build of the caller's own, so creating builds is enough. */
  protected readonly canCreate = computed(() => this.auth.hasPermission('comps.builds.create'));
  protected readonly isGuildTenant = computed(() => this.auth.profile()?.tenant_kind !== 'alliance');
  protected readonly canShare = computed(() => this.isGuildTenant() && this.auth.hasPermission('alliance.share'));
  protected readonly shareStatus = signal<AllianceShareStatus | null>(null);
  /** The bundled ability catalog, loaded once, for spell names and the version diff. */
  protected readonly abilityCatalog = signal<Record<string, OpenAlbionItemAbilities>>({});
  protected readonly performance = signal<BuildPerformanceView | null>(null);
  /**
   * This build's Item Power with every specialization node at 100 — the ceiling every member is
   * measured against, not any one person's actual figure. `null` while loading or on failure.
   */
  protected readonly itemPowerAtMax = signal<ItemPowerView | null>(null);
  /** The build's total market price; `null` while loading or when pricing failed. */
  protected readonly marketPrice = signal<BuildPriceView | null>(null);

  protected readonly comparing = signal(false);
  protected readonly compareLoading = signal(false);
  protected readonly compareWithId = signal('');
  protected readonly compareWith = signal<BuildDetail | null>(null);
  protected readonly comparePerformance = signal<BuildPerformanceView | null>(null);

  // ---- loadout views ------------------------------------------------------------------------

  private readonly items = computed(() => this.build()?.items ?? []);
  private readonly spellNames = computed(() => spellNameIndex(this.abilityCatalog()));

  protected readonly weapon = computed(() => mainItem(this.items(), 'weapon'));
  protected readonly offHand = computed(() => mainItem(this.items(), 'off_hand'));
  protected readonly twoHanded = computed(() => isTwoHandedWeaponKey(this.build()?.weapon_key));
  protected readonly heroIcon = computed(() => {
    const weapon = this.weapon();
    return weapon ? itemIconUrl(weapon) : weaponIconUrl(this.build()?.weapon_key);
  });
  protected readonly weaponSpells = computed(() => {
    const weapon = this.weapon();
    return weapon ? spellChips(weapon, this.spellNames()) : [];
  });

  protected readonly pieces = computed<PieceView[]>(() => {
    const names = this.spellNames();
    const catalog = this.abilityCatalog();
    const catalogLoaded = Object.keys(catalog).length > 0;
    return PREVIEW_SLOTS.map((slot) => {
      const item = mainItem(this.items(), slot);
      const active = item ? (spellChips(item, names).find((spell) => spell.kind === 'active') ?? null) : null;
      const passiveOnly =
        !!item && !active && (slot === 'cape' || (catalogLoaded && !itemHasActiveSpells(item, catalog)));
      return { slot, label: this.t(SLOT_LABEL_KEYS[slot]), item, active, passiveOnly };
    });
  });

  protected readonly carried = computed(() =>
    CARRY_SLOTS.flatMap((slot) => {
      const item = mainItem(this.items(), slot);
      return item ? [item] : [];
    }),
  );

  protected readonly swaps = computed(() => swapLines(this.items()));

  /** `1,520 IP at max spec · T8`, from the item power average and the weapon tier. */
  protected readonly powerLine = computed(() => {
    const view = this.itemPowerAtMax();
    const weapon = this.weapon();
    const parts: string[] = [];
    if (view) {
      parts.push(this.t('buildDetail.hero.itemPower', { ip: this.formatNumber(view.breakdown.average) }));
    }
    const tier = weapon ? albionTierLabel(weapon.openalbion_item_tier, weapon.openalbion_item_enchantment) : '';
    if (tier) {
      parts.push(tier);
    }
    return parts.join(' · ');
  });

  /** The pair being compared, oldest first, so the diff always reads older to newer. */
  protected readonly comparison = computed(() => {
    const current = this.build();
    const other = this.compareWith();
    if (!current || !other) {
      return null;
    }
    return other.version < current.version
      ? { before: other, after: current, beforePerformance: this.comparePerformance(), afterPerformance: this.performance() }
      : { before: current, after: other, beforePerformance: this.performance(), afterPerformance: this.comparePerformance() };
  });

  protected readonly compareDiff = computed<VersionDiffEntry[]>(() => {
    const pair = this.comparison();
    return pair
      ? diffBuildVersions(pair.before, pair.after, abilityNameLookup(this.abilityCatalog()), this.diffLabels())
      : [];
  });

  /** The words the diff uses, in the active language. */
  private readonly diffLabels = computed<BuildDiffLabels>(() => {
    const slot = { ...DEFAULT_BUILD_DIFF_LABELS.slot };
    for (const key of SLOT_ORDER) {
      slot[key] = this.t(SLOT_LABEL_KEYS[key]);
    }
    return {
      loadout: { main: this.t('loadout.main'), swap: this.t('loadout.swap') },
      slot,
      passive: this.t('loadout.passive'),
      item: this.t('versionDiff.item'),
      quality: (quality) => this.t(`loadout.quality.${normalizeAlbionItemQuality(quality)}` as TranslationKey),
    };
  });

  protected readonly menuItems = computed<MenuItem[]>(() => {
    const current = this.build();
    if (!current) {
      return [];
    }
    const disabled = this.saving();
    const items: MenuItem[] = [];
    if (this.canManage()) {
      items.push({ id: 'editDetails', label: this.t('buildDetail.action.editDetails'), disabled });
    }
    if ((current.versions ?? []).length > 1) {
      items.push({ id: 'compare', label: this.t('buildDetail.action.compareVersions') });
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
          ? { id: 'unarchive', label: this.t('comps.unarchive'), disabled, separatorBefore: items.length > 0 }
          : { id: 'archive', label: this.t('comps.archive'), disabled, danger: true, separatorBefore: items.length > 0 },
      );
    }
    return items;
  });

  // ---- key numbers ------------------------------------------------------------------------

  protected readonly winRateText = computed(() => {
    const stats = this.performance()?.stats;
    return stats ? this.winRate(stats.wins, stats.losses) : '—';
  });

  protected readonly winRateHint = computed(() => {
    const report = this.performance();
    if (!report) {
      return this.t('compDetail.perf.unavailableShort');
    }
    return report.stats
      ? this.t('compDetail.stat.record', { wins: report.stats.wins, losses: report.stats.losses })
      : this.t('compDetail.perf.noBattles');
  });

  protected readonly signupsText = computed(() => {
    const report = this.performance();
    return report ? this.formatNumber(report.signups_as_primary + report.signups_as_secondary) : '—';
  });

  protected readonly signupsHint = computed(() => {
    const report = this.performance();
    return report
      ? this.t('buildDetail.stat.signupsHint', {
          primary: report.signups_as_primary,
          secondary: report.signups_as_secondary,
        })
      : this.t('compDetail.perf.unavailableShort');
  });

  protected readonly kdRatioText = computed(() => {
    const stats = this.performance()?.stats;
    if (!stats) {
      return '—';
    }
    return stats.deaths > 0 ? (stats.kills / stats.deaths).toFixed(2) : String(stats.kills);
  });

  /** One row per slot of the main loadout, with its item power and price side by side. */
  protected readonly slotFigures = computed<SlotFigure[]>(() => {
    const current = this.build();
    if (!current) {
      return [];
    }
    const main = new Map(itemsForLoadout(current.items ?? [], 'main').map((item) => [item.slot, item]));
    const power = new Map<BuildSlot, ItemIpBreakdown>(
      (this.itemPowerAtMax()?.breakdown.items ?? []).map((row) => [row.slot, row]),
    );
    const price = new Map((this.marketPrice()?.items ?? []).map((row) => [row.slot, row]));
    return SLOT_ORDER.flatMap((slot) => {
      const item = main.get(slot);
      const powerRow = power.get(slot);
      const priceRow = price.get(slot);
      if (!item && !powerRow && !priceRow) {
        return [];
      }
      return [
        {
          slot,
          label: this.t(SLOT_LABEL_KEYS[slot]),
          itemName: item?.openalbion_item_name ?? priceRow?.openalbion_item_name ?? null,
          tier: powerRow
            ? this.ipTierLabel(powerRow)
            : item
              ? albionTierLabel(item.openalbion_item_tier, item.openalbion_item_enchantment)
              : '',
          itemPower: powerRow ? Math.round(powerRow.total) : null,
          itemPowerNote: powerRow?.unknown_item
            ? this.t('buildDetail.slots.unknownItem')
            : powerRow && !powerRow.spec_node
              ? this.t('buildDetail.slots.noSpec')
              : null,
          price: priceRow ? priceRow.unit_price : null,
          city: priceRow?.city ?? null,
        },
      ];
    });
  });

  protected readonly emptySlotCount = computed(() => this.itemPowerAtMax()?.breakdown.empty_slots.length ?? 0);

  /**
   * The build row on screen.
   *
   * Switching versions navigates within the same route, so Angular reuses this component and the
   * snapshot never changes — the id has to come from the live `paramMap` instead.
   */
  protected readonly buildId = signal(Number(this.route.snapshot.paramMap.get('buildId')));

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const id = Number(params.get('buildId'));
      if (id === this.buildId() && this.build()) {
        return;
      }
      this.buildId.set(id);
      this.comparing.set(false);
      this.editMetaOpen.set(false);
      void this.load(id);
    });
    // Static application data; one fetch serves every build page in the session.
    void this.albionAbilities
      .load()
      .then((abilities) => this.abilityCatalog.set(abilities))
      .catch(() => this.abilityCatalog.set({}));
  }

  protected tier(item: BuildItemSlot): string {
    return albionTierLabel(item.openalbion_item_tier, item.openalbion_item_enchantment);
  }

  protected compact(value: number | string): string {
    return compactSilver(value, this.translate.locale());
  }

  protected swapText(line: SwapLine): string {
    return line.replaces
      ? this.t('buildDetail.swap.instead', { item: line.replaces.openalbion_item_name })
      : this.t('buildDetail.swap.extra', { slot: this.t(SLOT_LABEL_KEYS[line.swap.slot]) });
  }

  // ===========================================================================
  // Header
  // ===========================================================================

  protected onMenu(id: string): void {
    switch (id) {
      case 'editDetails':
        this.openEditMeta();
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
        void this.unarchiveBuild();
        break;
    }
  }

  /** Duplicate copies the whole build, main and swap, under a "(copy)" name, then opens the copy. */
  protected async duplicate(): Promise<void> {
    const build = this.build();
    if (!build || this.saving()) {
      return;
    }
    const request: CreateBuildRequest = {
      name: this.t('compDetail.cloneName', { name: build.name }),
      category_id: build.category_id,
      role: build.role,
      items: build.items,
    };
    if (build.description) {
      request.description = build.description;
    }
    this.saving.set(true);
    try {
      const created = await firstValueFrom(this.api.post<BuildDetail>('api/comps/builds', request));
      this.toasts.success(this.t('comps.cloneSuccess'));
      await this.router.navigate(['/builds', created.id]);
    } catch {
      this.toasts.error(this.t('buildDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  // ===========================================================================
  // Edit details dialog
  // ===========================================================================

  /** Fetches every build name once, so a rename can be checked for duplicates like the create path. */
  private async loadExistingBuildNames(): Promise<void> {
    try {
      const response = await firstValueFrom(
        this.api.get<PaginatedData<BuildSummary>>('api/comps/builds', { page: 1, limit: 500 }),
      );
      this.existingBuilds.set(response.items);
    } catch {
      this.existingBuilds.set([]);
    }
  }

  protected openEditMeta(): void {
    const current = this.build();
    if (!current) return;
    this.editName.set(current.name);
    this.editCategoryId.set(current.category_id ? String(current.category_id) : '');
    this.editRole.set(current.role);
    this.editDescription.set(current.description ?? '');
    this.nameError.set(null);
    this.editMetaOpen.set(true);
    void this.loadExistingBuildNames();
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


  /** The name rules, as translated messages: required, not too long, not already taken. */
  private validateName(name: string, current: BuildDetail): string | null {
    const trimmed = name.trim();
    if (!trimmed) {
      return this.t('validation.required');
    }
    if (trimmed.length > MAX_NAME_LENGTH) {
      return this.t('compDetail.validation.nameLong', { max: MAX_NAME_LENGTH });
    }
    // Identity is (creator, name, category, role). The build's own versions share its current
    // identity and move with it, so they never count as a clash.
    const candidate: BuildIdentity = {
      name: trimmed,
      category_id: this.editCategoryId() ? Number(this.editCategoryId()) : current.category_id,
      role: (this.editRole() || current.role) as BuildRole,
      created_by_id: current.created_by_id,
    };
    const taken = this.existingBuilds().some(
      (existing) => !sameBuildIdentity(existing, current) && sameBuildIdentity(existing, candidate),
    );
    return taken ? this.t('buildDetail.validation.nameTaken') : null;
  }

  protected async saveEdit(event: Event): Promise<void> {
    event.preventDefault();
    const build = this.build();
    if (!build) {
      return;
    }
    const error = this.validateName(this.editName(), build);
    this.nameError.set(error);
    if (error) {
      return;
    }

    // The server refuses to save a build without a main-hand weapon (battle mounts excepted), so
    // say so here instead of after the round trip.
    const effectiveRole = this.editRole() || build.role;
    if (buildNeedsWeapon(effectiveRole) && !build.weapon_key) {
      this.toasts.error(this.t('comps.weaponRequired'));
      return;
    }

    const request: UpdateBuildRequest = {};
    const name = this.editName().trim();
    if (name !== build.name) request.name = name;
    // Compared against the current value rather than tested for truthiness, so an emptied
    // description actually clears instead of being ignored.
    if (this.editDescription() !== (build.description ?? '')) {
      request.description = this.editDescription();
    }
    const categoryId = this.editCategoryId() ? Number(this.editCategoryId()) : undefined;
    if (categoryId && categoryId !== build.category_id) request.category_id = categoryId;
    if (this.editRole() && this.editRole() !== build.role) request.role = this.editRole() as BuildRole;

    if (Object.keys(request).length === 0) {
      this.editMetaOpen.set(false);
      return;
    }

    this.saving.set(true);
    try {
      await firstValueFrom(this.api.patch<BuildDetail>(`api/comps/builds/${build.id}`, request));
      this.editMetaOpen.set(false);
      await this.load(this.buildId(), true);
      this.toasts.success(this.t('buildDetail.toast.detailsSaved'));
    } catch {
      this.toasts.error(this.t('buildDetail.error.save'));
    } finally {
      this.saving.set(false);
    }
  }

  // ===========================================================================
  // Archive
  // ===========================================================================

  protected closeArchiveConfirm(): void {
    this.pendingArchive.set(false);
  }

  /** Archives the build in place; it never fails on references, so the page stays. */
  protected async confirmArchiveBuild(): Promise<void> {
    const build = this.build();
    if (!build) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/comps/builds/${build.id}/archive`, {}));
      this.pendingArchive.set(false);
      this.toasts.success(this.t('comps.archiveSuccess'));
      await this.load(this.buildId(), true);
    } catch {
      this.toasts.error(this.t('buildDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  /** Unarchiving is always safe — no dialog, one click, back into every picker. */
  protected async unarchiveBuild(): Promise<void> {
    const build = this.build();
    if (!build) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/comps/builds/${build.id}/unarchive`, {}));
      this.toasts.success(this.t('comps.unarchiveSuccess'));
      await this.load(this.buildId(), true);
    } catch {
      this.toasts.error(this.t('buildDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  // ===========================================================================
  // Numbers
  // ===========================================================================

  /** Formats a win rate, or a dash when there is nothing to divide (never a fake 0%). */
  protected winRate(wins: number, losses: number): string {
    const decided = wins + losses;
    return decided === 0 ? '—' : `${Math.round((wins / decided) * 100)}%`;
  }

  /** A one-line performance summary, saying "no data" rather than implying a 0% win rate. */
  protected performanceSummary(report: BuildPerformanceView | null): string {
    const stats = report?.stats;
    if (!stats) {
      return this.t('comps.noBattleData');
    }
    return this.t('compDetail.compare.summary', {
      rate: this.winRate(stats.wins, stats.losses),
      kills: stats.kills,
      deaths: stats.deaths,
      battles: stats.battles,
    });
  }

  protected formatSilver(value: number | string): string {
    const numeric = typeof value === 'string' ? Number(value) : value;
    if (Number.isNaN(numeric)) {
      return String(value);
    }
    return numeric.toLocaleString(this.translate.locale(), { maximumFractionDigits: 0 });
  }

  protected formatNumber(value: number): string {
    return new Intl.NumberFormat(this.translate.locale(), { maximumFractionDigits: 0 }).format(value);
  }

  protected formatDate(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? value
      : new Intl.DateTimeFormat(this.translate.locale(), { dateStyle: 'medium' }).format(date);
  }

  /** `T8.2` from a tier and an enchantment, the way the game writes it. */
  private ipTierLabel(entry: { tier: number; enchantment: number }): string {
    return entry.enchantment > 0 ? `T${entry.tier}.${entry.enchantment}` : `T${entry.tier}`;
  }

  // ===========================================================================
  // Compare versions
  // ===========================================================================

  protected openCompare(): void {
    const versions = this.build()?.versions ?? [];
    const other = versions.find((entry) => entry.id !== this.build()?.id);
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

  protected onCompareTargetChange(value: string): void {
    this.compareWithId.set(value);
    void this.loadComparison(Number(value));
  }

  private async loadComparison(buildId: number): Promise<void> {
    this.compareLoading.set(true);
    this.compareWith.set(null);
    try {
      const [detail, performance] = await Promise.all([
        firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${buildId}`)),
        firstValueFrom(this.api.get<BuildPerformanceView>(`api/comps/builds/${buildId}/performance`)).catch(
          () => null,
        ),
      ]);
      // Discard if the user has since picked a different comparison target.
      if (Number(this.compareWithId()) !== buildId) return;
      this.compareWith.set(detail);
      this.comparePerformance.set(performance);
    } catch {
      if (Number(this.compareWithId()) !== buildId) return;
      this.toasts.error(this.t('buildDetail.error.compare'));
    } finally {
      if (Number(this.compareWithId()) === buildId) {
        this.compareLoading.set(false);
      }
    }
  }

  // ===========================================================================
  // Versions
  // ===========================================================================

  protected openVersion(buildId: number): void {
    if (buildId !== this.build()?.id) {
      void this.router.navigate(['/builds', buildId]);
    }
  }

  protected async createVersion(): Promise<void> {
    const build = this.build();
    if (!build) {
      return;
    }
    this.saving.set(true);
    try {
      const created = await firstValueFrom(this.api.post<BuildDetail>(`api/comps/builds/${build.id}/versions`, {}));
      this.toasts.success(this.t('comps.versionCreated'));
      await this.router.navigate(['/builds', created.id]);
    } catch {
      this.toasts.error(this.t('buildDetail.error.action'));
    } finally {
      this.saving.set(false);
    }
  }

  // ===========================================================================
  // Alliance sharing
  // ===========================================================================

  protected async shareWithAlliance(): Promise<void> {
    const build = this.build();
    if (!build) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(
        this.api.post<AllianceShareStatus['share']>('api/alliance/shares', { type: 'build', id: build.id }),
      );
      this.toasts.success(this.t('comps.shareSuccess'));
      await this.loadShareStatus(build.id);
    } catch (error) {
      this.toasts.error(this.shareErrorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  protected async unshareWithAlliance(): Promise<void> {
    const build = this.build();
    if (!build) {
      return;
    }
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.delete(`api/alliance/shares/build/${build.id}`));
      this.toasts.success(this.t('comps.unshareSuccess'));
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
    return this.t('buildDetail.error.action');
  }

  private async loadShareStatus(buildId: number): Promise<void> {
    if (!this.isGuildTenant()) {
      this.shareStatus.set(null);
      return;
    }
    try {
      const status = await firstValueFrom(this.api.get<AllianceShareStatus>(`api/alliance/shares/build/${buildId}`));
      if (buildId !== this.buildId()) {
        return;
      }
      this.shareStatus.set(status);
    } catch {
      if (buildId !== this.buildId()) {
        return;
      }
      this.shareStatus.set({ shared: false });
    }
  }

  // ===========================================================================
  // Loading
  // ===========================================================================

  /** Performance is per version, so it reloads whenever the page shows a different build row. */
  private async loadPerformance(buildId: number): Promise<void> {
    try {
      const performance = await firstValueFrom(
        this.api.get<BuildPerformanceView>(`api/comps/builds/${buildId}/performance`),
      );
      if (buildId !== this.buildId()) return;
      this.performance.set(performance);
    } catch {
      if (buildId !== this.buildId()) return;
      this.performance.set(null);
    }
  }

  private async loadMarketPrice(buildId: number): Promise<void> {
    try {
      const price = await firstValueFrom(this.api.get<BuildPriceView>(`api/comps/builds/${buildId}/price`));
      if (buildId !== this.buildId()) return;
      this.marketPrice.set(price);
    } catch {
      if (buildId !== this.buildId()) return;
      this.marketPrice.set(null);
    }
  }

  private async loadItemPowerAtMax(buildId: number): Promise<void> {
    try {
      const itemPower = await firstValueFrom(
        this.api.get<ItemPowerView>(`api/comps/builds/${buildId}/item-power?spec=max`),
      );
      if (buildId !== this.buildId()) return;
      this.itemPowerAtMax.set(itemPower);
    } catch {
      if (buildId !== this.buildId()) return;
      this.itemPowerAtMax.set(null);
    }
  }

  /** Item power, price and battle numbers, fetched together so the key numbers appear as one. */
  private async loadMetrics(buildId: number): Promise<void> {
    this.metricsLoading.set(true);
    await Promise.all([
      this.loadPerformance(buildId),
      this.loadItemPowerAtMax(buildId),
      this.loadMarketPrice(buildId),
    ]);
    if (buildId === this.buildId()) {
      this.metricsLoading.set(false);
    }
  }

  /**
   * Loads the build and the numbers around it.
   *
   * `silent` refreshes in place (after saving details, an archive) without swapping the page for
   * the loading skeleton.
   */
  protected async load(buildId: number, silent = false): Promise<void> {
    if (!Number.isFinite(buildId) || buildId <= 0) {
      this.build.set(null);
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
      const [build, categories] = await Promise.all([
        firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${buildId}`)),
        firstValueFrom(this.api.get<BuildCategoryView[]>('api/comps/build-categories')).catch(() => []),
      ]);
      // Discard if the page has since switched to a different version's build id.
      if (buildId !== this.buildId()) return;
      this.build.set(build);
      this.buildCategories.set(categories);
      void this.loadMetrics(buildId);
      void this.loadShareStatus(buildId);
    } catch (error) {
      if (buildId !== this.buildId()) return;
      if (silent) {
        this.toasts.error(this.t('buildDetail.error.action'));
      } else if (error instanceof ApiError && error.status === 404) {
        this.build.set(null);
        this.notFound.set(true);
      } else {
        this.build.set(null);
        this.loadFailed.set(true);
      }
    } finally {
      if (buildId === this.buildId()) {
        this.loading.set(false);
      }
    }
  }
}
