import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  BuildDetail,
  BuildItemSlot,
  BuildLoadout,
  BuildRole,
  BuildSlot,
  OpenAlbionItem,
  OpenAlbionItemAbilities,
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
import { roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import { Select, type SelectOption } from '../../shared/components/select/select';
import {
  abilityKeyForItem,
  abilitySlotsFor,
  albionAbilityIconUrl,
  withAbilityChoice,
  type AbilitySlotView,
} from '../../shared/data/albion-abilities';
import {
  albionEquipmentIconUrl,
  albionItemSupportsEnchantment,
  albionItemSupportsQuality,
  filterAlbionEquipmentCatalog,
} from '../../shared/data/albion-equipment-catalog';
import {
  ALBION_ITEM_ENCHANTMENTS,
  albionTierLabel,
  normalizeAlbionItemEnchantment,
} from '../../shared/data/albion-item-enchantment';
import { ALBION_ITEM_QUALITIES, normalizeAlbionItemQuality } from '../../shared/data/albion-item-quality';
import { AlbionAbilitiesService } from '../../shared/services/albion-abilities.service';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { buildNeedsWeapon } from '../../shared/validation/build-validation';
import {
  baselineMap,
  cloneSpells,
  draftChanges,
  draftKey,
  effectiveItem,
  hasMainWeaponAfter,
  identifierOfItem,
  itemFromCatalog,
  withOverride,
  type BuildLoadoutChange,
  type DraftOverrides,
} from './build-draft';
import { BuildItemIcon } from './build-item-icon';
import {
  BUILD_ITEM_TIERS,
  DEFAULT_BUILD_ITEM_TIER,
  SLOT_LABEL_KEYS,
  SLOT_ORDER,
  slotSupportsEnchantment,
  slotSupportsQuality,
} from './build-loadouts';
import { BUILD_ROLE_STYLES } from './build-role-styles';
import {
  ROLE_ICONS,
  itemIconUrl,
  spellChips,
  spellNameIndex,
  tierEnchantLabel,
  type SpellChip,
} from './build-view-model';
import { canChangeAuthored } from './comp-access';

/** How long the item search waits for more typing. */
const SEARCH_DELAY_MS = 200;

/** One slot card of the editor grid. */
interface SlotCard {
  readonly slot: BuildSlot;
  readonly label: string;
  readonly item: BuildItemSlot | null;
  readonly actives: readonly SpellChip[];
  readonly passives: readonly SpellChip[];
  readonly edited: boolean;
}

/** One swap line of the editor. */
interface SwapRow {
  readonly slot: BuildSlot;
  readonly label: string;
  readonly item: BuildItemSlot;
  readonly mainName: string | null;
  readonly edited: boolean;
}

/** The slot the inspector is open on. */
interface Target {
  readonly loadout: BuildLoadout;
  readonly slot: BuildSlot;
}

/**
 * Build editor (`/builds/:buildId/edit`).
 *
 * A grid of slot cards (weapon, off-hand, the armour, bag, food, potion, mount) with the swaps
 * underneath, and an inspector beside them for the slot being changed: tier and enchantment,
 * quality, an item search, the active and passive spells, then Clear slot or Use this. Changes in
 * the inspector are staged until "Use this"; changes to the loadout are a draft until "Save build",
 * which sends every changed slot (one request each, stopping at the first failure) and returns to
 * the build page. Leaving with unsaved changes asks first, in the app and in the browser.
 *
 * Name, category, role and description stay in the build page's Edit details dialog.
 */
@Component({
  selector: 'app-build-editor-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, BuildItemIcon, Dialog, EmptyState, ErrorState, Icon, Menu, Select],
  host: {
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
  styles: [
    BUILD_ROLE_STYLES,
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 2.5rem;
        color: var(--color-text);
      }
      .be-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 1.25rem;
      }
      .be-title {
        display: flex;
        flex: 1 1 20rem;
        flex-direction: column;
        gap: 0.5rem;
        min-width: 0;
      }
      .be-tags {
        display: flex;
        flex-wrap: wrap;
        gap: 0.625rem;
      }
      .be-h1 {
        margin: 0;
        font-size: 2.125rem;
        font-weight: 800;
        line-height: 1.2;
        overflow-wrap: anywhere;
      }
      .be-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.625rem;
      }
      .be-notice {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        margin: 0;
        padding: 0.875rem 1rem;
        border-radius: var(--radius-lg);
        background: var(--color-warning-container);
        color: var(--color-warning);
        font-size: 0.875rem;
      }
      .be-body {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 1.75rem;
        align-items: start;
      }
      @media (min-width: 64rem) {
        .be-body--open {
          grid-template-columns: minmax(0, 1fr) 28.75rem;
        }
      }
      .be-slots {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        min-width: 0;
      }
      .be-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
        gap: 1rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .be-card {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
        width: 100%;
        height: 100%;
        padding: 1.25rem;
        border: 0;
        border-radius: var(--radius-stat);
        background: var(--color-surface);
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .be-card:hover {
        background: var(--color-surface-2);
      }
      .be-card:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .be-card[aria-expanded='true'] {
        background: color-mix(in oklab, var(--color-primary) 7%, var(--color-surface));
        box-shadow: inset 0 0 0 2px var(--color-primary);
      }
      .be-card__top {
        display: flex;
        align-items: center;
        gap: 0.875rem;
        min-width: 0;
        padding-inline-end: 1.5rem;
      }
      .be-card__icon {
        position: absolute;
        top: 1.25rem;
        right: 1.25rem;
        color: var(--color-text-muted);
      }
      .be-card[aria-expanded='true'] .be-card__icon {
        color: var(--color-primary);
      }
      .be-empty-tile {
        display: grid;
        place-items: center;
        width: 64px;
        height: 64px;
        flex-shrink: 0;
        border: 1px dashed var(--color-border);
        border-radius: var(--radius-lg);
        color: var(--color-text-muted);
      }
      .be-eyebrow {
        display: block;
        color: var(--color-text-muted);
        font-size: 0.6875rem;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .be-item-name {
        display: block;
        margin-top: 0.1875rem;
        font-size: 0.9375rem;
        font-weight: 700;
        overflow-wrap: anywhere;
      }
      .be-item-name--empty {
        color: var(--color-text-muted);
        font-weight: 500;
      }
      .be-edited {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        margin-top: 0.25rem;
        color: var(--color-warning);
        font-size: 0.75rem;
        font-weight: 700;
      }
      .be-spells {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.375rem;
      }
      .be-divider {
        width: 1px;
        height: 1.25rem;
        background: var(--color-border);
      }
      .be-swaps {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding: 1.25rem;
        border: 1px dashed var(--color-border);
        border-radius: var(--radius-stat);
      }
      .be-swaps__head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
      }
      .be-swaps__title {
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 700;
      }
      .be-swaps__hint {
        margin: 0.125rem 0 0;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
      }
      .be-swaps__head app-menu {
        margin-inline-start: auto;
      }
      .be-swap-list {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .be-swap {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        width: 100%;
        padding: 0.5rem;
        border: 0;
        border-radius: var(--radius-lg);
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .be-swap:hover {
        background: var(--color-surface);
      }
      .be-swap:focus-visible {
        outline: 2px solid var(--color-primary);
      }
      .be-swap[aria-expanded='true'] {
        box-shadow: inset 0 0 0 2px var(--color-primary);
      }
      .be-swap__sub {
        display: block;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
      }

      /* ---- inspector ----------------------------------------------------- */
      .be-inspector {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
        padding: 1.5rem;
        border-radius: var(--radius-2xl);
        background: var(--color-surface);
        box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-primary) 35%, transparent);
      }
      @media (min-width: 64rem) {
        .be-inspector {
          position: sticky;
          top: 1.5rem;
          max-height: calc(100vh - 3rem);
          overflow-y: auto;
        }
      }
      @media (max-width: 63.99rem) {
        .be-inspector {
          position: fixed;
          inset: 0;
          z-index: 60;
          overflow-y: auto;
          border-radius: 0;
          padding: 1.25rem 1rem calc(1.25rem + env(safe-area-inset-bottom));
        }
      }
      .be-insp-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .be-insp-title {
        margin: 0;
        font-size: 1.375rem;
        font-weight: 700;
      }
      .be-insp-title:focus {
        outline: none;
      }
      .be-group {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        border: 0;
        min-width: 0;
      }
      .be-group > legend,
      .be-group-label {
        margin-bottom: 0.5rem;
        padding: 0;
        color: var(--color-text-muted);
        font-size: 0.8125rem;
        font-weight: 700;
      }
      .be-pick-row {
        display: flex;
        flex-wrap: wrap;
        gap: 0.375rem;
      }
      .be-pick-row--split {
        column-gap: 1.25rem;
      }
      .be-pick {
        min-width: 2.75rem;
        min-height: 2.25rem;
        padding: 0.5rem 0.75rem;
        border: 0;
        border-radius: var(--radius-md);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font: inherit;
        font-size: 0.875rem;
        font-weight: 700;
        cursor: pointer;
      }
      .be-pick:hover:not(:disabled) {
        color: var(--color-text);
      }
      .be-pick[aria-checked='true'] {
        background: var(--color-text);
        color: var(--color-bg);
      }
      .be-pick:focus-visible,
      .be-tile:focus-visible,
      .be-spell:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .be-pick:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
      .be-results {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 0.5rem;
        max-height: 22rem;
        margin: 0;
        padding: 0.125rem;
        overflow-y: auto;
        list-style: none;
      }
      .be-tile {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.375rem;
        width: 100%;
        height: 100%;
        padding: 0.75rem 0.375rem;
        border: 0;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font: inherit;
        font-size: 0.75rem;
        font-weight: 600;
        line-height: 1.2;
        text-align: center;
        cursor: pointer;
      }
      .be-tile:hover {
        color: var(--color-text);
      }
      .be-tile[aria-pressed='true'] {
        background: color-mix(in oklab, var(--color-primary) 10%, var(--color-surface-2));
        box-shadow: inset 0 0 0 2px var(--color-primary);
        color: var(--color-text);
      }
      .be-tile__name {
        display: -webkit-box;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
      }
      .be-spell-row {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .be-spell {
        display: grid;
        place-items: center;
        width: 3.25rem;
        height: 3.25rem;
        padding: 0.25rem;
        border: 0;
        border-radius: var(--radius-lg);
        background: transparent;
        cursor: pointer;
      }
      .be-spell:hover {
        background: var(--color-surface-2);
      }
      .be-spell[aria-checked='true'] {
        box-shadow: inset 0 0 0 2px var(--color-primary);
      }
      .be-spell-desc {
        margin: 0;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
      }
      .be-current {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.75rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        font-size: 0.875rem;
        font-weight: 600;
      }
      .be-muted {
        margin: 0;
        color: var(--color-text-muted);
        font-size: 0.8125rem;
      }
      .be-insp-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 0.625rem;
        margin-top: 0.25rem;
      }
      .be-skel {
        border-radius: var(--radius-stat);
        background: var(--color-surface);
        animation: be-pulse 1.4s ease-in-out infinite;
      }
      @keyframes be-pulse {
        50% {
          opacity: 0.55;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .be-skel {
          animation: none;
        }
      }
    `,
  ],
  template: `
    @if (loading()) {
      <div role="status" aria-busy="true">
        <span class="sr-only">{{ t('common.loading') }}</span>
        <div aria-hidden="true" style="display: grid; gap: 1rem">
          <div class="be-skel" style="height: 4.5rem; width: 50%"></div>
          <div class="be-skel" style="height: 8rem"></div>
          <div class="be-skel" style="height: 8rem"></div>
        </div>
      </div>
    } @else if (build(); as current) {
      <a class="br-back" [routerLink]="['/builds', current.id]">
        <app-icon name="chevron-left" size="1rem" />
        {{ current.name }}
      </a>

      @if (!canEdit()) {
        <app-empty-state icon="lock" [message]="t('buildEditor.noAccess')" [hint]="t('buildEditor.noAccessHint')">
          <a class="btn btn--soft btn--sm" [routerLink]="['/builds', current.id]">{{ t('buildEditor.backToBuild') }}</a>
        </app-empty-state>
      } @else {
        <header class="be-head br-tone--{{ current.role }}">
          <app-build-item-icon [src]="headIcon()" [size]="72" radius="14px" [fallback]="glyph(current.role)" />
          <div class="be-title">
            <div class="be-tags">
              <span class="br-pill">
                <app-icon [name]="roleIcon(current.role)" size="0.875rem" />
                {{ t(roleKey(current.role)) }}
              </span>
              @if (dirty() > 0) {
                <span class="br-pill br-pill--warning" role="status">
                  <app-icon name="circle-dot" size="0.875rem" />
                  {{ t('buildEditor.unsaved') }}
                  <span class="sr-only">({{ t('loadoutEditor.unsaved', { count: dirty() }) }})</span>
                </span>
              }
            </div>
            <h1 class="be-h1">{{ t('buildEditor.title', { name: current.name }) }}</h1>
          </div>
          <div class="be-actions">
            <button type="button" class="btn btn--outline" [disabled]="saving()" (click)="cancel()">
              {{ t('common.cancel') }}
            </button>
            <button type="button" class="btn btn--primary" [disabled]="saving() || dirty() === 0" (click)="save()">
              <app-icon name="check" size="1rem" />
              {{ saving() ? t('loadoutEditor.saving') : t('buildEditor.save') }}
            </button>
          </div>
        </header>

        @if (weaponMissing()) {
          <p class="be-notice" role="status">
            <app-icon name="alert" size="1rem" />
            {{ t('buildCreate.loadout.weaponRequired') }}
          </p>
        }

        <div class="be-body" [class.be-body--open]="!!target()">
          <div class="be-slots">
            <ul class="be-grid" [attr.aria-label]="t('loadout.main')">
              @for (card of cards(); track card.slot) {
                <li>
                  <button
                    type="button"
                    class="be-card"
                    [id]="'be-slot-main-' + card.slot"
                    [attr.aria-expanded]="isOpen('main', card.slot)"
                    aria-controls="be-inspector"
                    [attr.aria-label]="cardLabel(card)"
                    (click)="openSlot('main', card.slot)"
                  >
                    <span class="be-card__top">
                      @if (card.item; as item) {
                        <app-build-item-icon [src]="icon(item)" [size]="64" radius="12px" [fallback]="item.openalbion_item_name.charAt(0)" />
                      } @else {
                        <span class="be-empty-tile" aria-hidden="true"><app-icon name="plus" size="1.25rem" /></span>
                      }
                      <span style="min-width: 0">
                        <span class="be-eyebrow">{{ card.label }}</span>
                        @if (card.item; as item) {
                          <span class="be-item-name">{{ item.openalbion_item_name }} · {{ tierText(item) }}</span>
                        } @else {
                          <span class="be-item-name be-item-name--empty">{{ t('loadout.slotEmpty') }}</span>
                        }
                        @if (card.edited) {
                          <span class="be-edited"><app-icon name="circle-dot" size="0.625rem" />{{ t('loadoutEditor.row.edited') }}</span>
                        }
                      </span>
                    </span>
                    <span class="be-card__icon" aria-hidden="true">
                      <app-icon [name]="isOpen('main', card.slot) ? 'chevron-right' : 'edit'" size="1rem" />
                    </span>
                    @if (card.actives.length > 0 || card.passives.length > 0) {
                      <span class="be-spells" aria-hidden="true">
                        @for (spell of card.actives; track spell.id) {
                          <app-build-item-icon [src]="spell.iconUrl" [size]="28" radius="6px" [fallback]="spell.key ?? ''" />
                        }
                        @if (card.actives.length > 0 && card.passives.length > 0) {
                          <span class="be-divider"></span>
                        }
                        @for (spell of card.passives; track spell.id) {
                          <app-build-item-icon [src]="spell.iconUrl" [size]="28" radius="6px" fallback="P" />
                        }
                      </span>
                    }
                  </button>
                </li>
              }
            </ul>

            <section class="be-swaps" aria-labelledby="be-swaps-title">
              <div class="be-swaps__head">
                <app-icon name="refresh" size="1.25rem" />
                <div>
                  <h2 class="be-swaps__title" id="be-swaps-title">{{ t('buildEditor.swaps', { count: swaps().length }) }}</h2>
                  <p class="be-swaps__hint">{{ t('loadoutEditor.swap.hint') }}</p>
                </div>
                <app-menu
                  [items]="swapMenu()"
                  [label]="t('buildEditor.addSwap')"
                  [triggerLabel]="t('buildEditor.addSwap')"
                  (itemSelect)="addSwap($event)"
                />
              </div>
              @if (swaps().length > 0) {
                <ul class="be-swap-list">
                  @for (row of swaps(); track row.slot) {
                    <li>
                      <button
                        type="button"
                        class="be-swap"
                        [id]="'be-slot-swap-' + row.slot"
                        [attr.aria-expanded]="isOpen('swap', row.slot)"
                        aria-controls="be-inspector"
                        (click)="openSlot('swap', row.slot)"
                      >
                        <app-build-item-icon [src]="icon(row.item)" [size]="44" radius="10px" [fallback]="row.item.openalbion_item_name.charAt(0)" />
                        <span style="min-width: 0">
                          <span class="be-item-name" style="margin: 0">{{ row.item.openalbion_item_name }} · {{ tierText(row.item) }}</span>
                          <span class="be-swap__sub">
                            {{ row.mainName ? t('buildDetail.swap.instead', { item: row.mainName }) : row.label }}
                            @if (row.edited) {
                              · {{ t('loadoutEditor.row.edited') }}
                            }
                          </span>
                        </span>
                      </button>
                    </li>
                  }
                </ul>
              }
            </section>
          </div>

          @if (target(); as open) {
            <aside id="be-inspector" class="be-inspector" aria-labelledby="be-insp-title" (keydown.escape)="closeSlot()">
              <div class="be-insp-head">
                <h2 class="be-insp-title" id="be-insp-title" tabindex="-1" #inspectorTitleEl>{{ inspectorTitle() }}</h2>
                <button type="button" class="btn btn--ghost btn--icon" [attr.aria-label]="t('common.close')" (click)="closeSlot()">
                  <app-icon name="close" size="1.125rem" />
                </button>
              </div>

              @if (open.loadout === 'swap' && mainOfTarget(); as main) {
                <p class="be-muted">{{ t('loadoutEditor.swap.sameAsMainWith', { item: main.openalbion_item_name }) }}</p>
              }

              <div class="be-group">
                <span class="be-group-label" id="be-tier-label">{{ t('buildEditor.tierEnchant') }}</span>
                <div class="be-pick-row be-pick-row--split">
                  <div class="be-pick-row" role="radiogroup" aria-labelledby="be-tier-label">
                    @for (tier of tiers(); track tier) {
                      <button
                        type="button"
                        role="radio"
                        class="be-pick"
                        [attr.aria-checked]="searchTier() === tier"
                        (click)="onTierChange(tier)"
                      >
                        {{ tier }}
                      </button>
                    }
                  </div>
                  @if (enchantable()) {
                    <div class="be-pick-row" role="radiogroup" [attr.aria-label]="t('buildEditor.enchantment')">
                      @for (level of enchantments; track level) {
                        <button
                          type="button"
                          role="radio"
                          class="be-pick"
                          [attr.aria-checked]="pendingEnchantment() === level"
                          (click)="setEnchantment(level)"
                        >
                          .{{ level }}
                        </button>
                      }
                    </div>
                  }
                </div>
              </div>

              @if (qualityEditable()) {
                <div class="be-group">
                  <span class="be-group-label" id="be-quality-label">{{ t('buildEditor.quality') }}</span>
                  <app-select
                    size="sm"
                    ariaLabelledBy="be-quality-label"
                    [options]="qualityOptions()"
                    [value]="'' + pendingQuality()"
                    (valueChange)="setQuality($event)"
                  />
                </div>
              }

              <label class="input-icon">
                <app-icon name="search" size="1rem" />
                <span class="sr-only">{{ t('buildEditor.search', { slot: slotName(open.slot) }) }}</span>
                <input
                  class="input"
                  type="search"
                  autocomplete="off"
                  [placeholder]="t('buildEditor.search', { slot: slotName(open.slot) })"
                  [value]="query()"
                  (input)="onQueryChange($any($event.target).value)"
                />
              </label>

              <div [attr.aria-busy]="searching()">
                @if (searchFailed()) {
                  <p class="be-muted" role="alert">{{ t('loadoutEditor.inspector.searchFailed') }}</p>
                } @else if (!searching() && results().length === 0) {
                  <p class="be-muted">{{ t('buildEditor.noResults') }}</p>
                } @else {
                  <ul class="be-results" [attr.aria-label]="t('loadoutEditor.inspector.resultsCount', { count: results().length })">
                    @for (result of results(); track result.id) {
                      <li>
                        <button
                          type="button"
                          class="be-tile"
                          [attr.aria-pressed]="pending()?.openalbion_item_id === result.id"
                          (click)="pickItem(result)"
                        >
                          <app-build-item-icon [src]="resultIcon(result)" [size]="56" radius="10px" [fallback]="result.name.charAt(0)" />
                          <span class="be-tile__name">{{ result.name }}</span>
                        </button>
                      </li>
                    }
                  </ul>
                  @if (results().length >= 100) {
                    <p class="be-muted">{{ t('loadoutEditor.inspector.resultsCapped', { count: results().length }) }}</p>
                  }
                }
              </div>

              @for (group of abilityGroups(); track group.kind + group.index) {
                <div class="be-group">
                  <span class="be-group-label" [id]="'be-ab-' + group.kind + group.index">{{ groupLabel(group) }}</span>
                  <div class="be-spell-row" role="radiogroup" [attr.aria-labelledby]="'be-ab-' + group.kind + group.index">
                    @for (choice of group.choices; track choice.id) {
                      <button
                        type="button"
                        role="radio"
                        class="be-spell"
                        [attr.aria-checked]="group.selected === choice.id"
                        [attr.aria-label]="choice.name"
                        [attr.title]="choice.name"
                        (click)="setAbility(group, choice.id)"
                      >
                        <app-build-item-icon [src]="spellIcon(choice.id)" [size]="44" radius="8px" [fallback]="choice.name.charAt(0)" />
                      </button>
                    }
                  </div>
                  <p class="be-spell-desc">{{ selectedAbilityName(group) ?? t('buildDetail.spell.nonePicked') }}</p>
                </div>
              }

              <div class="be-insp-actions">
                <button type="button" class="btn btn--outline" (click)="clearSlot()">
                  {{ open.loadout === 'swap' ? t('buildEditor.removeSwap') : t('loadoutEditor.inspector.clear') }}
                </button>
                <button type="button" class="btn btn--primary" [disabled]="!pending()" (click)="useThis()">
                  <app-icon name="check" size="1rem" />
                  {{ t('buildEditor.useThis') }}
                </button>
              </div>
            </aside>
          }
        </div>
      }
    } @else if (notFound()) {
      <app-empty-state icon="package" [message]="t('comps.buildNotFound')" [hint]="t('buildDetail.notFound.hint')">
        <a class="btn btn--soft btn--sm" routerLink="/builds">{{ t('buildDetail.notFound.back') }}</a>
      </app-empty-state>
    } @else {
      <app-error-state
        [message]="t('common.error')"
        [hint]="t('buildDetail.error.load')"
        [retryLabel]="t('common.retry')"
        (retry)="load()"
      />
    }

    @if (pendingLeave()) {
      <app-dialog [title]="t('buildDetail.discard.title')" size="sm" (closed)="resolveLeave(false)">
        <p>{{ t('buildDetail.discard.message', { count: dirty() }) }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="resolveLeave(false)">{{ t('buildDetail.discard.keep') }}</button>
          <button type="button" class="btn btn--danger" (click)="resolveLeave(true)">{{ t('buildDetail.discard.confirm') }}</button>
        </div>
      </app-dialog>
    }
  `,
})
export class BuildEditorPage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly catalogService = inject(AlbionCatalogService);
  private readonly abilitiesService = inject(AlbionAbilitiesService);

  private readonly inspectorTitleRef = viewChild<ElementRef<HTMLElement>>('inspectorTitleEl');

  protected readonly glyph = roleGlyph;
  protected readonly roleKey = roleLabelKey;
  protected readonly roleIcon = (role: BuildRole) => ROLE_ICONS[role];
  protected readonly icon = itemIconUrl;
  protected readonly spellIcon = albionAbilityIconUrl;
  protected readonly enchantments = ALBION_ITEM_ENCHANTMENTS;
  protected readonly qualities = ALBION_ITEM_QUALITIES;
  protected readonly qualityKey = (id: number) => `loadout.quality.${id}` as TranslationKey;
  protected readonly qualityOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return this.qualities.map((quality) => ({
      value: String(quality.id),
      label: this.t(this.qualityKey(quality.id)),
    }));
  });

  protected readonly loading = signal(true);
  protected readonly notFound = signal(false);
  protected readonly saving = signal(false);
  protected readonly build = signal<BuildDetail | null>(null);

  /** Slot edits since the saved build; `null` = slot cleared. */
  protected readonly overrides = signal<DraftOverrides>(new Map());
  private readonly abilityCatalog = signal<Readonly<Record<string, OpenAlbionItemAbilities>>>({});

  // ---- inspector ----------------------------------------------------------------------------
  protected readonly target = signal<Target | null>(null);
  /** The item staged in the inspector; it reaches the draft on "Use this". */
  protected readonly pending = signal<BuildItemSlot | null>(null);
  protected readonly query = signal('');
  protected readonly searchTier = signal(DEFAULT_BUILD_ITEM_TIER);
  protected readonly results = signal<readonly OpenAlbionItem[]>([]);
  protected readonly searching = signal(false);
  protected readonly searchFailed = signal(false);
  private catalog: readonly OpenAlbionItem[] | null = null;
  private searchRun = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  // ---- leaving ------------------------------------------------------------------------------
  protected readonly pendingLeave = signal(false);
  private leaveResolver: ((leave: boolean) => void) | null = null;
  /** Set once a save succeeded, so the leave guard lets the navigation to the build page through. */
  private allowLeave = false;

  private readonly buildId = Number(this.route.snapshot.paramMap.get('buildId'));

  protected readonly canEdit = computed(() =>
    canChangeAuthored(
      this.build(),
      this.auth.profile()?.user_id,
      this.auth.hasPermission('comps.builds.edit'),
      this.auth.hasPermission('comps.builds.manage'),
    ),
  );

  private readonly baseline = computed(() => baselineMap(this.build()?.items ?? []));
  private readonly spellNames = computed(() => spellNameIndex(this.abilityCatalog()));

  protected readonly changes = computed<BuildLoadoutChange[]>(() => draftChanges(this.baseline(), this.overrides()));
  protected readonly dirty = computed(() => this.changes().length);

  protected readonly weaponMissing = computed(() => {
    const current = this.build();
    return !!current && buildNeedsWeapon(current.role) && !this.effective('main', 'weapon');
  });

  protected readonly headIcon = computed(() => {
    const weapon = this.effective('main', 'weapon');
    return weapon ? itemIconUrl(weapon) : null;
  });

  protected readonly cards = computed<SlotCard[]>(() => {
    const overrides = this.overrides();
    const names = this.spellNames();
    return SLOT_ORDER.map((slot) => {
      const item = this.effective('main', slot);
      const spells = item ? spellChips(item, names) : [];
      return {
        slot,
        label: this.t(SLOT_LABEL_KEYS[slot]),
        item,
        actives: spells.filter((spell) => spell.kind === 'active'),
        passives: spells.filter((spell) => spell.kind === 'passive'),
        edited: overrides.has(draftKey('main', slot)),
      };
    });
  });

  protected readonly swaps = computed<SwapRow[]>(() => {
    const overrides = this.overrides();
    return SLOT_ORDER.flatMap((slot) => {
      const item = this.effective('swap', slot);
      if (!item) {
        return [];
      }
      return [
        {
          slot,
          label: this.t(SLOT_LABEL_KEYS[slot]),
          item,
          mainName: this.effective('main', slot)?.openalbion_item_name ?? null,
          edited: overrides.has(draftKey('swap', slot)),
        },
      ];
    });
  });

  /** "Add swap" offers every slot that has no swap item yet. */
  protected readonly swapMenu = computed<MenuItem[]>(() => {
    const taken = new Set(this.swaps().map((row) => row.slot));
    return SLOT_ORDER.filter((slot) => !taken.has(slot)).map((slot) => ({
      id: slot,
      label: this.t(SLOT_LABEL_KEYS[slot]),
    }));
  });

  protected readonly inspectorTitle = computed(() => {
    const open = this.target();
    if (!open) {
      return '';
    }
    const name = this.slotName(open.slot);
    return open.loadout === 'swap' ? this.t('buildEditor.swapSlot', { slot: name }) : name;
  });

  protected readonly mainOfTarget = computed(() => {
    const open = this.target();
    return open ? this.effective('main', open.slot) : null;
  });

  /** Tiers offered, plus the staged item's own tier so an older tier never vanishes. */
  protected readonly tiers = computed(() => {
    const tiers = [...BUILD_ITEM_TIERS];
    const own = albionTierLabel(this.pending()?.openalbion_item_tier, 0);
    if (own && !tiers.includes(own)) {
      tiers.push(own);
      tiers.sort((left, right) => Number(left.slice(1)) - Number(right.slice(1)));
    }
    return tiers;
  });

  protected readonly enchantable = computed(() => {
    const open = this.target();
    const item = this.pending();
    return !!open && !!item && slotSupportsEnchantment(open.slot) && albionItemSupportsEnchantment(identifierOfItem(item));
  });

  protected readonly qualityEditable = computed(() => {
    const open = this.target();
    const item = this.pending();
    return !!open && !!item && slotSupportsQuality(open.slot) && albionItemSupportsQuality(identifierOfItem(item));
  });

  protected readonly pendingEnchantment = computed(() => normalizeAlbionItemEnchantment(this.pending()?.openalbion_item_enchantment));
  protected readonly pendingQuality = computed(() => normalizeAlbionItemQuality(this.pending()?.openalbion_item_quality));

  protected readonly abilityGroups = computed<AbilitySlotView[]>(() => {
    const open = this.target();
    const item = this.pending();
    if (!open || !item) {
      return [];
    }
    const key = abilityKeyForItem(item);
    return abilitySlotsFor(open.slot, key ? this.abilityCatalog()[key] : undefined, item.spells, this.t('loadout.passive'));
  });

  constructor() {
    void this.load();
    void this.abilitiesService
      .load()
      .then((abilities) => this.abilityCatalog.set(abilities))
      .catch(() => this.abilityCatalog.set({}));
    inject(DestroyRef).onDestroy(() => {
      this.clearSearchTimer();
      this.leaveResolver?.(false);
      this.leaveResolver = null;
    });
  }

  private effective(loadout: BuildLoadout, slot: BuildSlot): BuildItemSlot | null {
    return effectiveItem(this.baseline(), this.overrides(), loadout, slot);
  }

  protected slotName(slot: BuildSlot): string {
    return this.t(SLOT_LABEL_KEYS[slot]);
  }

  protected tierText(item: BuildItemSlot): string {
    return tierEnchantLabel(item.openalbion_item_tier, item.openalbion_item_enchantment);
  }

  protected resultIcon(result: OpenAlbionItem): string {
    return result.icon || (result.identifier ? albionEquipmentIconUrl(result.identifier) : '');
  }

  protected isOpen(loadout: BuildLoadout, slot: BuildSlot): boolean {
    const open = this.target();
    return open?.loadout === loadout && open.slot === slot;
  }

  protected cardLabel(card: SlotCard): string {
    const state = card.item
      ? `${card.item.openalbion_item_name} ${this.tierText(card.item)}`
      : this.t('loadout.slotEmpty');
    const spells = [...card.actives, ...card.passives]
      .map((spell) => `${spell.key ?? this.t('loadout.passive')} ${spell.name}`)
      .join(', ');
    const edited = card.edited ? `, ${this.t('loadoutEditor.row.edited')}` : '';
    return `${card.label}: ${state}${spells ? `, ${spells}` : ''}${edited}`;
  }

  protected groupLabel(group: AbilitySlotView): string {
    return group.kind === 'passive'
      ? group.label
      : this.t('buildEditor.activeSpell', { key: group.label });
  }

  protected selectedAbilityName(group: AbilitySlotView): string | null {
    if (!group.selected) {
      return null;
    }
    return group.choices.find((choice) => choice.id === group.selected)?.name ?? group.selected;
  }

  // ---- inspector ----------------------------------------------------------------------------

  protected openSlot(loadout: BuildLoadout, slot: BuildSlot): void {
    if (this.isOpen(loadout, slot)) {
      this.closeSlot();
      return;
    }
    const item = this.effective(loadout, slot);
    const reference = item ?? (loadout === 'swap' ? this.effective('main', slot) : null);
    this.target.set({ loadout, slot });
    this.pending.set(item ? { ...item, spells: cloneSpells(item) } : null);
    this.query.set('');
    this.searchTier.set(
      reference ? albionTierLabel(reference.openalbion_item_tier, 0) || DEFAULT_BUILD_ITEM_TIER : DEFAULT_BUILD_ITEM_TIER,
    );
    void this.runSearch();
    afterNextRender(() => this.inspectorTitleRef()?.nativeElement.focus(), { injector: this.injector });
  }

  protected closeSlot(): void {
    const open = this.target();
    this.target.set(null);
    this.pending.set(null);
    this.clearSearchTimer();
    this.results.set([]);
    if (open) {
      afterNextRender(
        () => document.getElementById(`be-slot-${open.loadout}-${open.slot}`)?.focus(),
        { injector: this.injector },
      );
    }
  }

  protected addSwap(slot: string): void {
    if ((SLOT_ORDER as readonly string[]).includes(slot)) {
      this.openSlot('swap', slot as BuildSlot);
    }
  }

  protected pickItem(result: OpenAlbionItem): void {
    const open = this.target();
    if (!open) {
      return;
    }
    const previous = this.pending() ?? this.effective(open.loadout, open.slot);
    this.pending.set(itemFromCatalog(open, result, previous));
  }

  protected setEnchantment(level: number): void {
    this.pending.update((item) =>
      item ? { ...item, openalbion_item_enchantment: normalizeAlbionItemEnchantment(level) } : item,
    );
  }

  protected setQuality(value: string): void {
    this.pending.update((item) =>
      item ? { ...item, openalbion_item_quality: normalizeAlbionItemQuality(Number(value)) } : item,
    );
  }

  /** Picking the chosen spell again clears it, so a slot can go back to "none". */
  protected setAbility(group: AbilitySlotView, spellId: string): void {
    const next = group.selected === spellId ? null : spellId;
    this.pending.update((item) =>
      item ? { ...item, spells: withAbilityChoice(item.spells, group.kind, group.index, next) } : item,
    );
  }

  /**
   * Changing the tier re-tiers the staged item (the same family at the new tier) and filters the
   * search to it. When the family does not exist at that tier only the search moves.
   */
  protected onTierChange(tier: string): void {
    this.searchTier.set(tier);
    const open = this.target();
    const item = this.pending();
    const identifier = item ? identifierOfItem(item) : null;
    if (open && item && identifier && this.catalog) {
      const retiered = `${tier}_${identifier.replace(/^T\d+_/i, '')}`.toUpperCase();
      const match = this.catalog.find((entry) => entry.identifier?.toUpperCase() === retiered);
      if (match) {
        this.pending.set(itemFromCatalog(open, match, item));
      }
    }
    void this.runSearch();
  }

  protected onQueryChange(query: string): void {
    this.query.set(query);
    this.clearSearchTimer();
    this.searchTimer = setTimeout(() => void this.runSearch(), SEARCH_DELAY_MS);
  }

  protected useThis(): void {
    const open = this.target();
    const item = this.pending();
    if (!open || !item) {
      return;
    }
    this.overrides.set(withOverride(this.baseline(), this.overrides(), open.loadout, open.slot, { ...item, loadout: open.loadout }));
    this.closeSlot();
  }

  /** "Clear slot" on the main set, "Remove swap" on a swap: both empty the slot in the draft. */
  protected clearSlot(): void {
    const open = this.target();
    if (!open) {
      return;
    }
    this.overrides.set(withOverride(this.baseline(), this.overrides(), open.loadout, open.slot, null));
    this.closeSlot();
  }

  private async runSearch(): Promise<void> {
    const open = this.target();
    if (!open) {
      this.results.set([]);
      return;
    }
    const run = ++this.searchRun;
    this.searching.set(true);
    this.searchFailed.set(false);
    try {
      const catalog = this.catalog ?? (await this.catalogService.load());
      this.catalog = catalog;
      if (run !== this.searchRun) {
        return;
      }
      this.results.set(filterAlbionEquipmentCatalog(catalog, this.query(), open.slot, this.searchTier()));
    } catch {
      if (run !== this.searchRun) {
        return;
      }
      this.results.set([]);
      this.searchFailed.set(true);
    } finally {
      if (run === this.searchRun) {
        this.searching.set(false);
      }
    }
  }

  private clearSearchTimer(): void {
    if (this.searchTimer !== null) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
  }

  // ---- save and leave -----------------------------------------------------------------------

  /**
   * Saves every changed slot, one request each, then returns to the build page.
   *
   * The requests run in order and stop at the first failure. The build is then reloaded, so only
   * what is still different stays counted as unsaved, and the editor stays open.
   */
  async save(): Promise<void> {
    const build = this.build();
    const changes = this.changes();
    if (!build || changes.length === 0 || this.saving()) {
      return;
    }
    // The server refuses a build without a main-hand weapon (battle mounts excepted), so say so
    // before sending anything instead of leaving half the changes applied.
    if (buildNeedsWeapon(build.role) && !hasMainWeaponAfter(build.items ?? [], changes)) {
      this.toasts.error(this.t('comps.weaponRequired'));
      return;
    }
    this.saving.set(true);
    try {
      for (const change of changes) {
        await this.applyChange(build.id, change);
      }
      this.toasts.success(this.t('buildDetail.toast.loadoutSaved'));
      this.allowLeave = true;
      await this.router.navigate(['/builds', build.id]);
    } catch {
      this.toasts.error(this.t('buildDetail.error.save'));
      try {
        this.build.set(await firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${build.id}`)));
      } catch {
        // The error toast above already told the user; the draft is kept.
      }
    } finally {
      this.saving.set(false);
    }
  }

  private async applyChange(buildId: number, change: BuildLoadoutChange): Promise<void> {
    const url = `api/comps/builds/${buildId}/items/${change.slot}?loadout=${change.loadout}`;
    const item = change.item;
    if (!item) {
      await firstValueFrom(this.api.delete(url));
      return;
    }
    // The abilities always travel with the item so the server stores both or neither; sending an
    // empty selection clears what the slot had instead of keeping spells the draft removed.
    await firstValueFrom(
      this.api.put<BuildDetail>(url, {
        openalbion_item_type: item.openalbion_item_type,
        openalbion_item_id: item.openalbion_item_id,
        openalbion_item_name: item.openalbion_item_name,
        openalbion_item_icon: item.openalbion_item_icon ?? null,
        openalbion_item_tier: item.openalbion_item_tier ?? null,
        openalbion_item_quality: normalizeAlbionItemQuality(item.openalbion_item_quality),
        openalbion_item_enchantment: item.openalbion_item_enchantment ?? 0,
        spells: item.spells ?? { active: {}, passive: {} },
      }),
    );
  }

  protected cancel(): void {
    const build = this.build();
    void this.router.navigate(build ? ['/builds', build.id] : ['/builds']);
  }

  /** Used by the route's leave guard: leave at once when nothing changed, otherwise ask. */
  canLeave(): boolean | Promise<boolean> {
    if (this.allowLeave || this.dirty() === 0) {
      return true;
    }
    this.leaveResolver?.(false);
    this.pendingLeave.set(true);
    return new Promise<boolean>((resolve) => (this.leaveResolver = resolve));
  }

  protected resolveLeave(leave: boolean): void {
    this.pendingLeave.set(false);
    const resolve = this.leaveResolver;
    this.leaveResolver = null;
    resolve?.(leave);
  }

  /** Closing the tab or reloading with unsaved changes asks the browser to confirm. */
  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!this.allowLeave && this.dirty() > 0) {
      event.preventDefault();
    }
  }

  // ---- loading ------------------------------------------------------------------------------

  protected async load(): Promise<void> {
    if (!Number.isFinite(this.buildId) || this.buildId <= 0) {
      this.notFound.set(true);
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.notFound.set(false);
    try {
      this.build.set(await firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${this.buildId}`)));
      this.overrides.set(new Map());
    } catch (error) {
      this.build.set(null);
      this.notFound.set(error instanceof ApiError && error.status === 404);
    } finally {
      this.loading.set(false);
    }
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
