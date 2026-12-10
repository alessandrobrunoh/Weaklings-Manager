import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  CertifyWeaponRequest,
  OpenAlbionItem,
  UserWeapon,
  WeaponProficiency,
} from '../../../core/models/api.models';
import { ApiService } from '../../../core/services/api.service';
import { ToastService } from '../../../core/services/toast.service';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import {
  weaponFamilyLabelKey,
  weaponFamilyOrder,
  type WeaponFamilyId,
} from '../../data/albion-weapon-families';
import { albionCombatIconUrl } from '../../data/albion-equipment-catalog';
import {
  buildWeaponEntries,
  countWeaponDraftChanges,
  draftsFromWeapons,
  filterWeaponEntries,
  groupWeaponEntries,
  manageUserWeaponsRequest,
  sortWeaponDrafts,
  summarizeWeaponDrafts,
  updateMyWeaponsRequest,
  weaponFiltersActive,
  weaponOptionsFromCatalog,
  withCertification,
  type WeaponDraft,
  type WeaponEntry,
  type WeaponLevelFilter,
} from '../../data/user-weapons';
import { AlbionCatalogService } from '../../services/albion-catalog.service';
import { EmptyState } from '../empty-state/empty-state';
import { ErrorState } from '../error-state/error-state';
import { Icon } from '../icon/icon';
import { Loading } from '../loading/loading';
import { Select, type SelectOption } from '../select/select';

const PROFICIENCY_LABEL: Readonly<Record<WeaponProficiency, TranslationKey>> = {
  main: 'weapons.proficiency.main',
  basic: 'weapons.proficiency.basic',
};

/** Same tones the event bench uses for these levels, so a level reads the same everywhere. */
const PROFICIENCY_TONE: Readonly<Record<WeaponProficiency, 'success' | 'info' | 'neutral'>> = {
  main: 'success',
  basic: 'info',
};

/** One line of the legend above the list: what a level or a mark means. */
interface LegendItem {
  readonly id: 'none' | WeaponProficiency | 'certified' | 'locked';
  readonly label: TranslationKey;
  readonly text: TranslationKey;
}

const LEGEND: readonly LegendItem[] = [
  { id: 'none', label: 'weapons.proficiency.none', text: 'weapons.legend.none' },
  { id: 'basic', label: 'weapons.proficiency.basic', text: 'weapons.legend.basic' },
  { id: 'main', label: 'weapons.proficiency.main', text: 'weapons.legend.main' },
  { id: 'certified', label: 'weapons.certified', text: 'weapons.legend.certified' },
  { id: 'locked', label: 'weapons.locked', text: 'weapons.legend.locked' },
];

/** One choice of a weapon's rating control, weakest first; `none` clears the declaration. */
interface LevelChoice {
  readonly id: 'none' | WeaponProficiency;
  readonly level: WeaponProficiency | null;
  readonly label: TranslationKey;
}

const LEVEL_CHOICES: readonly LevelChoice[] = [
  { id: 'none', level: null, label: 'weapons.proficiency.none' },
  { id: 'basic', level: 'basic', label: 'weapons.proficiency.basic' },
  { id: 'main', level: 'main', label: 'weapons.proficiency.main' },
];

/** Level filter choices, in the order the level `app-select` lists them. */
const LEVEL_FILTERS: readonly { id: WeaponLevelFilter; label: TranslationKey }[] = [
  { id: 'all', label: 'weapons.filter.levelAll' },
  { id: 'declared', label: 'weapons.filter.levelDeclared' },
  { id: 'main', label: 'weapons.proficiency.main' },
  { id: 'basic', label: 'weapons.proficiency.basic' },
  { id: 'certified', label: 'weapons.certified' },
  { id: 'undeclared', label: 'weapons.notDeclared' },
];

let nextRosterId = 0;

/**
 * "My weapons": every weapon of the catalog at once, grouped by family, each with an inline
 * None / Base / Main rating the member sets with one click. A legend on top says what each level,
 * a certification and a lock mean. A filter bar (name search, family, level, "declared only")
 * narrows the grid client-side.
 *
 * Only declared, certified or locked weapons are stored; the catalog supplies the rest. The API
 * replaces the whole list, so level and lock edits are drafts saved together from a sticky bar
 * that counts unsaved changes. Weapons are alphabetical inside a family, so changing a level never
 * moves a row. `self` mode edits the signed-in member's list. `manage` mode is the officer view of
 * another member: it adds a per-weapon lock (with `editable`) and a per-weapon Certify toggle
 * (with `canCertify`). A certification is saved at once through its own endpoint, never with the
 * draft, and leaves unsaved level edits alone.
 */
@Component({
  selector: 'app-weapon-roster',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, Select],
  styles: `
    .wr__header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.75rem 1rem;
      margin-bottom: 1rem;
    }
    .wr__titles {
      flex: 1 1 18rem;
      min-width: 0;
    }
    .wr__title {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      color: var(--color-text);
    }
    .wr__subtitle {
      margin: 0.25rem 0 0;
      font-size: 0.75rem;
      color: var(--color-text-secondary);
    }
    .wr__summary {
      display: flex;
      flex-wrap: wrap;
      gap: 0.375rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .wr__summary strong {
      font-family: var(--font-mono);
      font-weight: 700;
      color: var(--color-text-heading);
    }

    .wr__legend {
      margin: 0 0 1rem;
      padding: 0.75rem 0.875rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-md);
      background: var(--color-surface-muted);
    }
    .wr__legend-title {
      margin: 0 0 0.5rem;
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--color-text-secondary);
    }
    .wr__legend-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
      gap: 0.5rem 1rem;
      margin: 0;
    }
    .wr__legend-item {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      min-width: 0;
    }
    .wr__legend-item dt {
      flex: none;
      width: 6.5rem;
    }
    .wr__legend-item dd {
      margin: 0;
      font-size: 0.75rem;
      line-height: 1.4;
      color: var(--color-text);
    }
    .wr__swatch {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      min-height: 1.5rem;
      padding: 0.125rem 0.5rem;
      border: 1px solid var(--color-border-strong);
      border-radius: var(--radius-sm);
      background: var(--color-surface);
      font-size: 0.75rem;
      font-weight: 700;
      color: var(--color-text-heading);
    }
    .wr__swatch--none {
      font-weight: 500;
      color: var(--color-text-secondary);
    }
    .wr__swatch--basic {
      background: var(--color-info-container);
      box-shadow: inset 0 -2px 0 var(--color-info);
    }
    .wr__swatch--main {
      background: var(--color-success-container);
      box-shadow: inset 0 -2px 0 var(--color-success);
    }
    .wr__swatch--certified {
      border-color: var(--color-success);
      color: var(--color-success);
    }
    .wr__swatch--locked {
      border-style: dashed;
      color: var(--color-text-secondary);
    }

    .wr__certified {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--color-success);
    }
    .wr__row--certified {
      border-inline-start-color: var(--color-success);
    }
    .wr__certify {
      display: inline-flex;
      flex: none;
      min-height: 2rem;
      align-items: center;
      gap: 0.25rem;
      padding: 0 0.5rem;
      border: 1px solid var(--color-border-strong);
      border-radius: var(--radius-sm);
      background: transparent;
      font: inherit;
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--color-text-secondary);
      cursor: pointer;
    }
    .wr__certify:hover:not(:disabled) {
      background: var(--color-surface-hover);
      color: var(--color-text);
    }
    .wr__certify[aria-pressed='true'] {
      border-color: var(--color-success);
      background: var(--color-success-container);
      color: var(--color-success);
    }
    .wr__certify:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }
    .wr__certify:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    .wr__hint {
      display: flex;
      align-items: flex-start;
      gap: 0.375rem;
      margin: 0 0 0.75rem;
      font-size: 0.75rem;
      line-height: 1.4;
      color: var(--color-text-secondary);
    }
    .wr__hint app-icon {
      flex: none;
      margin-top: 0.0625rem;
    }

    .wr__filters {
      display: grid;
      grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) auto;
      align-items: end;
      gap: 0.5rem 0.75rem;
      margin-bottom: 0.5rem;
    }
    .wr__field {
      display: flex;
      min-width: 0;
      flex-direction: column;
      gap: 0.25rem;
    }
    .wr__field-label {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--color-text-secondary);
    }
    .wr__search {
      position: relative;
    }
    .wr__search app-icon {
      position: absolute;
      inset-block-start: 50%;
      inset-inline-start: 0.625rem;
      transform: translateY(-50%);
      color: var(--color-text-secondary);
      pointer-events: none;
    }
    .wr__search .input {
      padding-inline-start: 2rem;
    }
    .wr__toggle {
      justify-content: center;
      white-space: nowrap;
    }
    .wr__toggle[aria-pressed='true'] {
      border-color: var(--color-primary);
      background: var(--color-surface-2);
      color: var(--color-text-heading);
      font-weight: 700;
    }

    .wr__toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.5rem;
      margin-bottom: 0.75rem;
    }
    .wr__count {
      margin-inline-end: auto;
      font-size: 0.75rem;
      color: var(--color-text-secondary);
    }

    .wr__empty {
      border: 1px dashed var(--color-border-strong);
      border-radius: var(--radius-md);
    }

    .wr__groups {
      display: grid;
      gap: 1rem;
    }
    .wr__group {
      container-type: inline-size;
    }
    .wr__group-title {
      margin: 0 0 0.375rem;
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--color-text-secondary);
    }
    .wr__group-toggle {
      display: flex;
      width: 100%;
      min-height: 2rem;
      align-items: center;
      gap: 0.5rem;
      padding: 0.25rem 0.375rem;
      border: 0;
      border-radius: var(--radius-sm);
      background: transparent;
      font: inherit;
      letter-spacing: inherit;
      text-align: start;
      text-transform: inherit;
      color: inherit;
      cursor: pointer;
    }
    .wr__group-toggle:hover {
      background: var(--color-surface-hover);
      color: var(--color-text);
    }
    .wr__group-toggle:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .wr__group-count {
      min-width: 1.25rem;
      padding: 0 0.375rem;
      border-radius: var(--radius-pills);
      background: var(--color-surface-2);
      font-family: var(--font-mono);
      font-size: 0.75rem;
      text-align: center;
      letter-spacing: 0;
      color: var(--color-text-secondary);
    }
    .wr__list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr));
      gap: 0.375rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .wr__row {
      display: flex;
      align-items: center;
      gap: 0.5rem 0.625rem;
      min-width: 0;
      padding: 0.375rem 0.5rem;
      border: 1px solid var(--color-border);
      border-inline-start: 3px solid var(--color-border);
      border-radius: var(--radius-md);
    }
    .wr__row--on {
      border-color: var(--color-border-strong);
      border-inline-start-color: var(--color-text-secondary);
      background: var(--color-surface-muted);
    }
    .wr__row--locked {
      border-style: dashed;
      border-inline-start-style: solid;
      border-inline-start-color: var(--color-border-strong);
      background: var(--color-surface-muted);
    }

    .wr__tile {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: 2.25rem;
      height: 2.25rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-md);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
    }
    .wr__icon {
      width: 1.875rem;
      height: 1.875rem;
      object-fit: contain;
    }
    .wr__who {
      display: flex;
      flex: 1 1 0;
      min-width: 5rem;
      flex-direction: column;
      gap: 0.125rem;
    }
    .wr__name {
      overflow-wrap: anywhere;
      font-size: 0.8125rem;
      font-weight: 500;
      line-height: 1.25;
      color: var(--color-text);
    }
    .wr__row--on .wr__name {
      font-weight: 700;
      color: var(--color-text-heading);
    }
    .wr__state {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      font-size: 0.75rem;
      color: var(--color-text-secondary);
    }

    .wr__levels {
      display: inline-grid;
      grid-auto-flow: column;
      flex: none;
      margin: 0;
      padding: 0;
      border: 1px solid var(--color-border-strong);
      border-radius: var(--radius-sm);
      overflow: hidden;
      background: var(--color-surface);
    }
    .wr__level {
      position: relative;
      display: inline-flex;
      min-height: 2rem;
      min-width: 3.75rem;
      align-items: center;
      justify-content: center;
      gap: 0.25rem;
      padding: 0.25rem 0.5rem;
      border: 0;
      border-inline-start: 1px solid var(--color-border);
      background: transparent;
      font: inherit;
      font-size: 0.75rem;
      font-weight: 500;
      color: var(--color-text-secondary);
      cursor: pointer;
      user-select: none;
    }
    .wr__level:first-of-type {
      border-inline-start: 0;
    }
    .wr__level:hover {
      background: var(--color-surface-hover);
      color: var(--color-text);
    }
    .wr__level--none {
      --wr-tone: var(--color-border-strong);
      --wr-tone-bg: transparent;
    }
    .wr__level--main {
      --wr-tone: var(--color-success);
      --wr-tone-bg: var(--color-success-container);
    }
    .wr__level--basic {
      --wr-tone: var(--color-info);
      --wr-tone-bg: var(--color-info-container);
    }
    .wr__level--on,
    .wr__level--on:hover {
      background: var(--wr-tone-bg);
      box-shadow: inset 0 -2px 0 var(--wr-tone);
      color: var(--color-text-heading);
      font-weight: 700;
    }
    .wr__level--none.wr__level--on,
    .wr__level--none.wr__level--on:hover {
      font-weight: 500;
      color: var(--color-text-secondary);
    }
    .wr__level--on app-icon {
      color: var(--wr-tone);
    }
    .wr__level:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: -2px;
    }
    .wr__levels[aria-disabled='true'] .wr__level {
      cursor: default;
    }
    .wr__levels[aria-disabled='true'] .wr__level:not(.wr__level--on):hover {
      background: transparent;
      color: var(--color-text-secondary);
    }

    .wr__lock {
      display: inline-flex;
      flex: none;
      width: 2rem;
      height: 2rem;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--color-border-strong);
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--color-text-secondary);
      cursor: pointer;
    }
    .wr__lock:hover {
      background: var(--color-surface-hover);
      color: var(--color-text);
    }
    .wr__lock[aria-pressed='true'] {
      border-color: var(--color-text-secondary);
      background: var(--color-surface-2);
      color: var(--color-text-heading);
    }
    .wr__lock:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    .wr__locked-hint {
      display: flex;
      align-items: center;
      gap: 0.375rem;
      margin: 0.75rem 0 0;
      font-size: 0.75rem;
      color: var(--color-text-secondary);
    }

    .wr__bar {
      position: sticky;
      inset-block-end: 0;
      z-index: 2;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: 0.5rem 0.75rem;
      margin: 1rem -1.5rem -1.5rem;
      padding: 0.75rem 1.5rem;
      border-top: 1px solid var(--color-border-strong);
      border-radius: 0 0 var(--radius-cards) var(--radius-cards);
      background: var(--color-surface);
    }
    .wr__dirty {
      margin-inline-end: auto;
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--color-text-heading);
    }

    @container (max-width: 30rem) {
      .wr__row {
        flex-wrap: wrap;
      }
      .wr__levels {
        order: 3;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        flex: 1 1 100%;
      }
      .wr__level {
        min-width: 0;
        min-height: 2.25rem;
      }
    }
    @media (max-width: 56rem) {
      .wr__filters {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }
      .wr__search {
        grid-column: 1 / -1;
      }
    }
    @media (max-width: 30rem) {
      .wr__filters {
        grid-template-columns: minmax(0, 1fr);
      }
      .wr__bar {
        margin-inline: -1rem;
        padding-inline: 1rem;
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      .wr__level,
      .wr__lock,
      .wr__certify,
      .wr__group-toggle {
        transition: background-color var(--motion-fast), color var(--motion-fast);
      }
    }
  `,
  template: `
    <article class="card p-6" [attr.aria-labelledby]="headingId">
      <header class="wr__header">
        <div class="wr__titles">
          <h2 class="wr__title" [id]="headingId">
            {{ isManage() ? t('weapons.admin.title') : t('weapons.title') }}
          </h2>
          <p class="wr__subtitle">
            {{ isManage() ? t('weapons.admin.subtitle') : t('weapons.subtitle') }}
          </p>
        </div>
        @if (!loading() && !loadFailed()) {
          <ul class="wr__summary" [attr.aria-label]="t('weapons.summaryLabel')">
            @for (level of proficiencies; track level) {
              <li>
                <span class="chip" [class]="'chip chip--' + tone(level)">
                  {{ t(labelKey(level)) }} <strong>{{ summary()[level] }}</strong>
                </span>
              </li>
            }
            <li>
              <span class="chip chip--success">
                <app-icon name="shield-check" size="0.75rem" />
                {{ t('weapons.certified') }} <strong>{{ summary().certified }}</strong>
              </span>
            </li>
            @if (summary().locked > 0) {
              <li>
                <span class="chip chip--neutral">
                  <app-icon name="lock" size="0.75rem" />
                  {{ t('weapons.lockedCount', { count: summary().locked }) }}
                </span>
              </li>
            }
          </ul>
        }
      </header>

      <section class="wr__legend" [attr.aria-labelledby]="legendId">
        <h3 class="wr__legend-title" [id]="legendId">{{ t('weapons.legend.title') }}</h3>
        <dl class="wr__legend-list">
          @for (item of legend; track item.id) {
            <div class="wr__legend-item">
              <dt>
                <span [class]="'wr__swatch wr__swatch--' + item.id">
                  @if (item.id === 'certified') {
                    <app-icon name="shield-check" size="0.75rem" />
                  } @else if (item.id === 'locked') {
                    <app-icon name="lock" size="0.75rem" />
                  } @else if (item.id !== 'none') {
                    <app-icon name="check" size="0.75rem" />
                  }
                  {{ t(item.label) }}
                </span>
              </dt>
              <dd>{{ t(item.text) }}</dd>
            </div>
          }
        </dl>
      </section>

      @if (loading()) {
        <app-loading [label]="t('common.loading')" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('weapons.loadError')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else if (
        entries().length === 0 ||
        (!editable() && !canCertify() && declaredCount() === 0 && summary().locked === 0 && summary().certified === 0)
      ) {
        <div class="wr__empty">
          <app-empty-state
            [message]="entries().length === 0 ? t('weapons.catalogEmpty') : t('weapons.emptyAdmin')"
            icon="swords"
          />
        </div>
      } @else {
        @if (isManage() && (editable() || canCertify())) {
          <p class="wr__hint">
            <app-icon name="info" size="0.875rem" />
            {{ canCertify() ? t('weapons.certifyHint') : t('weapons.levelsHintAdmin') }}
          </p>
        } @else if (editable()) {
          <p class="wr__hint">
            <app-icon name="info" size="0.875rem" />
            {{ t('weapons.levelsHint') }}
          </p>
        }

        <div class="wr__filters" role="search" [attr.aria-label]="t('weapons.filter.label')">
          <label class="wr__field">
            <span class="wr__field-label">{{ t('weapons.filter.search') }}</span>
            <span class="wr__search">
              <app-icon name="search" size="0.875rem" />
              <input
                type="search"
                class="input input--sm"
                autocomplete="off"
                [value]="query()"
                [placeholder]="t('weapons.filter.searchPlaceholder')"
                (input)="onQuery($event)"
              />
            </span>
          </label>
          <div class="wr__field">
            <span class="wr__field-label" [id]="familyLabelId">{{ t('weapons.filter.family') }}</span>
            <app-select
              data-field="family"
              size="sm"
              [ariaLabelledBy]="familyLabelId"
              [options]="familyOptions()"
              [value]="family()"
              (valueChange)="onFamily($event)"
            />
          </div>
          <div class="wr__field">
            <span class="wr__field-label" [id]="levelLabelId">{{ t('weapons.filter.level') }}</span>
            <app-select
              data-field="level"
              size="sm"
              [ariaLabelledBy]="levelLabelId"
              [options]="levelFilterOptions()"
              [value]="levelFilter()"
              (valueChange)="onLevel($event)"
            />
          </div>
          <button
            type="button"
            class="btn btn--outline btn--sm wr__toggle"
            [attr.aria-pressed]="levelFilter() === 'declared'"
            (click)="toggleDeclaredOnly()"
          >
            @if (levelFilter() === 'declared') {
              <app-icon name="check" size="0.875rem" />
            }
            {{ t('weapons.filter.declaredOnly') }}
          </button>
        </div>

        <div class="wr__toolbar">
          <span class="wr__count" role="status" aria-live="polite">
            {{ t('weapons.filter.count', { shown: visible().length, total: entries().length }) }}
          </span>
          @if (filtersActive()) {
            <button type="button" class="btn btn--ghost btn--sm" (click)="clearFilters()">
              {{ t('weapons.filter.clear') }}
            </button>
          }
          <button type="button" class="btn btn--ghost btn--sm" (click)="collapseAll()">
            {{ t('weapons.groups.collapseAll') }}
          </button>
          <button type="button" class="btn btn--ghost btn--sm" (click)="expandAll()">
            {{ t('weapons.groups.expandAll') }}
          </button>
        </div>

        @if (groups().length === 0) {
          <div class="wr__empty">
            <app-empty-state
              [message]="t('weapons.filter.noMatch')"
              [hint]="t('weapons.filter.noMatchHint')"
              icon="search"
            >
              <button type="button" class="btn btn--outline btn--sm" (click)="clearFilters()">
                {{ t('weapons.filter.clear') }}
              </button>
            </app-empty-state>
          </div>
        } @else {
          <div class="wr__groups">
            @for (group of groups(); track group.family) {
              <section class="wr__group">
                <h3 class="wr__group-title">
                  <button
                    type="button"
                    class="wr__group-toggle"
                    [attr.aria-expanded]="isOpen(group.family)"
                    [attr.aria-controls]="groupId(group.family)"
                    (click)="toggleGroup(group.family)"
                  >
                    <app-icon
                      [name]="isOpen(group.family) ? 'chevron-down' : 'chevron-right'"
                      size="0.875rem"
                    />
                    {{ t(familyLabel(group.family)) }}
                    <span class="wr__group-count" aria-hidden="true">
                      {{ group.declared }}/{{ group.entries.length }}
                    </span>
                    <span class="sr-only">
                      {{
                        t('weapons.group.counts', {
                          declared: group.declared,
                          total: group.entries.length,
                        })
                      }}
                    </span>
                  </button>
                </h3>
                @if (isOpen(group.family)) {
                  <ul class="wr__list" [id]="groupId(group.family)">
                    @for (entry of group.entries; track entry.key) {
                      <li
                        class="wr__row"
                        [class.wr__row--on]="entry.proficiency !== null"
                        [class.wr__row--locked]="entry.locked"
                        [class.wr__row--certified]="entry.certified"
                      >
                        <span class="wr__tile" aria-hidden="true">
                          @if (isIconBroken(entry.key)) {
                            <app-icon name="swords" size="1.125rem" />
                          } @else {
                            <img
                              class="wr__icon"
                              [src]="iconFor(entry.key)"
                              alt=""
                              width="30"
                              height="30"
                              loading="lazy"
                              decoding="async"
                              (error)="markIconBroken(entry.key)"
                            />
                          }
                        </span>
                        <div class="wr__who">
                          <span class="wr__name">{{ entry.name }}</span>
                          @if (entry.certified) {
                            <span class="wr__certified">
                              <app-icon name="shield-check" size="0.75rem" />
                              {{
                                entry.certifiedBy
                                  ? t('weapons.certifiedBy', { name: entry.certifiedBy })
                                  : t('weapons.certified')
                              }}
                            </span>
                          }
                          @if (entry.locked) {
                            <span class="wr__state">
                              <app-icon name="lock" size="0.75rem" />
                              {{ isManage() ? t('weapons.locked') : t('weapons.lockedByOfficer') }}
                            </span>
                          }
                        </div>

                        <div
                          class="wr__levels"
                          role="radiogroup"
                          [attr.data-group]="radioName(entry.key)"
                          [attr.aria-label]="t('weapons.proficiency.level', { name: entry.name })"
                          [attr.aria-disabled]="canEditRow(entry) ? null : 'true'"
                          (keydown)="onLevelKeydown($event, entry)"
                        >
                          @for (choice of levelChoices; track choice.id) {
                            <button
                              type="button"
                              role="radio"
                              [class]="'wr__level wr__level--' + choice.id"
                              [class.wr__level--on]="entry.proficiency === choice.level"
                              [attr.data-value]="choice.id"
                              [attr.aria-checked]="entry.proficiency === choice.level"
                              [tabIndex]="entry.proficiency === choice.level ? 0 : -1"
                              [disabled]="!canEditRow(entry)"
                              (click)="setLevel(entry.key, choice.level)"
                            >
                              @if (choice.level !== null && entry.proficiency === choice.level) {
                                <app-icon name="check" size="0.75rem" />
                              }
                              {{ t(choice.label) }}
                            </button>
                          }
                        </div>

                        @if (isManage() && canCertify()) {
                          <button
                            type="button"
                            class="wr__certify"
                            [attr.aria-pressed]="entry.certified"
                            [attr.aria-label]="
                              entry.certified
                                ? t('weapons.uncertifyFor', { name: entry.name })
                                : t('weapons.certifyFor', { name: entry.name })
                            "
                            [attr.title]="entry.locked ? t('weapons.certifyLocked') : null"
                            [disabled]="entry.locked || certifying().has(entry.key)"
                            (click)="toggleCertified(entry)"
                          >
                            <app-icon name="shield-check" size="0.875rem" />
                            {{ entry.certified ? t('weapons.certified') : t('weapons.certify') }}
                          </button>
                        }
                        @if (isManage() && editable()) {
                          <button
                            type="button"
                            class="wr__lock"
                            [attr.aria-pressed]="entry.locked"
                            [attr.aria-label]="t('weapons.lockFor', { name: entry.name })"
                            [attr.title]="t('weapons.lockToggle')"
                            (click)="toggleLock(entry.key)"
                          >
                            <app-icon name="lock" size="0.875rem" />
                          </button>
                        }
                      </li>
                    }
                  </ul>
                }
              </section>
            }
          </div>
          @if (!isManage() && summary().locked > 0) {
            <p class="wr__locked-hint">
              <app-icon name="lock" size="0.75rem" />
              {{ t('weapons.lockedHint') }}
            </p>
          }
        }

        @if (editable() && (dirty() || saving())) {
          <div class="wr__bar">
            <span class="wr__dirty" role="status">
              {{ t('weapons.unsavedCount', { count: changeCount() }) }}
            </span>
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              [disabled]="saving()"
              (click)="discard()"
            >
              {{ t('weapons.discard') }}
            </button>
            <button
              type="button"
              class="btn btn--primary btn--sm"
              [disabled]="!dirty() || saving()"
              (click)="save()"
            >
              {{ saving() ? t('weapons.saving') : t('weapons.save') }}
            </button>
          </div>
        }
      }
      <p class="sr-only" role="status" aria-live="polite">{{ announcement() }}</p>
    </article>
  `,
})
export class WeaponRoster {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly albionCatalog = inject(AlbionCatalogService);
  private readonly uid = nextRosterId++;

  /** `self` edits the signed-in member; `manage` is the officer view of another member. */
  readonly mode = input<'self' | 'manage'>('self');
  /** Member to load and save in `manage` mode. Ignored in `self` mode. */
  readonly userId = input<number | null>(null);
  /** False renders the list read-only (an officer without the manage permission). */
  readonly editable = input(true);
  /** `manage` mode only: shows a Certify toggle per weapon (`users.weapons.certify`). */
  readonly canCertify = input(false);

  protected readonly headingId = `weapon-roster-heading-${this.uid}`;
  protected readonly legendId = `weapon-roster-legend-${this.uid}`;
  protected readonly familyLabelId = `weapon-roster-family-${this.uid}`;
  protected readonly levelLabelId = `weapon-roster-level-${this.uid}`;
  protected readonly proficiencies = Object.keys(PROFICIENCY_LABEL) as WeaponProficiency[];
  protected readonly levelChoices = LEVEL_CHOICES;
  protected readonly legend = LEGEND;
  /** Weapons whose certification request is in flight. */
  protected readonly certifying = signal<ReadonlySet<string>>(new Set());
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);
  /** Polite live-region text for changes that have no other visible confirmation. */
  protected readonly announcement = signal('');
  private readonly catalog = signal<readonly OpenAlbionItem[]>([]);
  private readonly saved = signal<readonly WeaponDraft[]>([]);
  /** Declared or locked weapons only; a weapon with neither is simply absent. */
  protected readonly drafts = signal<readonly WeaponDraft[]>([]);
  private readonly brokenIcons = signal<ReadonlySet<string>>(new Set());

  protected readonly query = signal('');
  protected readonly family = signal<WeaponFamilyId | 'all'>('all');
  /** The member's own pick; `null` falls back to the default for the current mode. */
  private readonly levelOverride = signal<WeaponLevelFilter | null>(null);
  private readonly collapsed = signal<ReadonlySet<WeaponFamilyId>>(new Set());

  protected readonly isManage = computed(() => this.mode() === 'manage');
  /**
   * A read-only view starts on the declared weapons: the rest are all "none". An officer who can
   * certify sees everything, since any weapon can be certified.
   */
  protected readonly levelFilter = computed<WeaponLevelFilter>(
    () =>
      this.levelOverride() ?? (this.editable() || this.canCertify() ? 'all' : 'declared'),
  );
  protected readonly dirty = computed(() => this.changeCount() > 0);
  protected readonly changeCount = computed(() =>
    countWeaponDraftChanges(this.saved(), this.drafts()),
  );
  protected readonly summary = computed(() => summarizeWeaponDrafts(this.drafts()));
  protected readonly declaredCount = computed(
    () => this.drafts().filter((draft) => draft.proficiency !== null).length,
  );

  private readonly options = computed(() => weaponOptionsFromCatalog(this.catalog()));
  private readonly optionNames = computed(
    () => new Map(this.options().map((option) => [option.key, option.name] as const)),
  );
  protected readonly entries = computed(() => buildWeaponEntries(this.options(), this.drafts()));
  protected readonly familyIds = computed<readonly WeaponFamilyId[]>(() => {
    const present = new Set(this.entries().map((entry) => entry.family));
    return weaponFamilyOrder().filter((id) => present.has(id));
  });
  protected readonly levelFilters = computed(() =>
    this.isManage() || this.summary().locked > 0
      ? [...LEVEL_FILTERS, { id: 'locked' as const, label: 'weapons.locked' as TranslationKey }]
      : LEVEL_FILTERS,
  );
  protected readonly familyOptions = computed<SelectOption[]>(() => [
    { value: 'all', label: this.t('weapons.filter.familyAll') },
    ...this.familyIds().map((id) => ({ value: id, label: this.t(this.familyLabel(id)) })),
  ]);
  protected readonly levelFilterOptions = computed<SelectOption[]>(() =>
    this.levelFilters().map((option) => ({ value: option.id, label: this.t(option.label) })),
  );
  private readonly filters = computed(() => ({
    query: this.query(),
    family: this.family(),
    level: this.levelFilter(),
  }));
  protected readonly filtersActive = computed(() => weaponFiltersActive(this.filters()));
  protected readonly visible = computed(() => filterWeaponEntries(this.entries(), this.filters()));
  protected readonly groups = computed(() => groupWeaponEntries(this.visible()));

  private loadedFor: string | null = null;
  private requestSeq = 0;

  constructor() {
    effect(() => {
      const path = this.apiPath();
      untracked(() => {
        if (path && path !== this.loadedFor) void this.load();
      });
    });
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  private apiPath(): string | null {
    if (this.mode() === 'self') return 'api/users/me/weapons';
    const id = this.userId();
    return id !== null && Number.isFinite(id) && id > 0 ? `api/users/${id}/weapons` : null;
  }

  protected labelKey(level: WeaponProficiency): TranslationKey {
    return PROFICIENCY_LABEL[level];
  }

  protected tone(level: WeaponProficiency): 'success' | 'info' | 'neutral' {
    return PROFICIENCY_TONE[level];
  }

  protected familyLabel(family: WeaponFamilyId): TranslationKey {
    return weaponFamilyLabelKey(family) as TranslationKey;
  }

  protected groupId(family: WeaponFamilyId): string {
    return `weapon-roster-${this.uid}-${family}`;
  }

  protected radioName(weaponKey: string): string {
    return `weapon-level-${weaponKey}`;
  }

  protected iconFor(weaponKey: string): string {
    return albionCombatIconUrl(weaponKey.replace(/^weapon:/, ''));
  }

  protected isIconBroken(weaponKey: string): boolean {
    return this.brokenIcons().has(weaponKey);
  }

  /** Some weapons have no render on the CDN; fall back to a generic icon instead of a broken image. */
  protected markIconBroken(weaponKey: string): void {
    this.brokenIcons.update((current) => new Set(current).add(weaponKey));
  }

  /** A member cannot touch a weapon an officer locked; an officer can edit any row. */
  protected canEditRow(entry: WeaponEntry): boolean {
    return this.editable() && (this.isManage() || !entry.locked);
  }

  /* ----------------------------------------------------------------- filters */

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    this.expandAll();
  }

  protected onFamily(value: string): void {
    this.family.set(value as WeaponFamilyId | 'all');
    this.expandAll();
  }

  protected onLevel(value: string): void {
    this.levelOverride.set(value as WeaponLevelFilter);
    this.expandAll();
  }

  /** Arrow keys, Home and End move and select inside a weapon's level radio group. */
  protected onLevelKeydown(event: KeyboardEvent, entry: WeaponEntry): void {
    if (!this.canEditRow(entry)) return;
    const index = LEVEL_CHOICES.findIndex((choice) => choice.level === entry.proficiency);
    const last = LEVEL_CHOICES.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = index >= last ? 0 : index + 1;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = index <= 0 ? last : index - 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    const choice = LEVEL_CHOICES[next];
    this.setLevel(entry.key, choice.level);
    const group = event.currentTarget as HTMLElement;
    group.querySelector<HTMLButtonElement>(`[data-value="${choice.id}"]`)?.focus();
  }

  protected toggleDeclaredOnly(): void {
    this.levelOverride.set(this.levelFilter() === 'declared' ? 'all' : 'declared');
    this.expandAll();
  }

  protected clearFilters(): void {
    this.query.set('');
    this.family.set('all');
    this.levelOverride.set('all');
    this.expandAll();
  }

  /* ------------------------------------------------------------------ groups */

  protected isOpen(family: WeaponFamilyId): boolean {
    return !this.collapsed().has(family);
  }

  protected toggleGroup(family: WeaponFamilyId): void {
    this.collapsed.update((current) => {
      const next = new Set(current);
      if (!next.delete(family)) next.add(family);
      return next;
    });
  }

  protected collapseAll(): void {
    this.collapsed.set(new Set(this.groups().map((group) => group.family)));
  }

  protected expandAll(): void {
    if (this.collapsed().size > 0) this.collapsed.set(new Set());
  }

  /* -------------------------------------------------------------------- data */

  protected async load(): Promise<void> {
    const path = this.apiPath();
    if (!path) return;
    this.loadedFor = path;
    const request = ++this.requestSeq;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const [rows, catalog] = await Promise.all([
        firstValueFrom(this.api.get<UserWeapon[]>(path)),
        this.albionCatalog.load(),
      ]);
      // A newer load (another member, or a retry) owns the state now.
      if (request !== this.requestSeq) return;
      this.catalog.set(catalog);
      this.adopt(Array.isArray(rows) ? rows : []);
    } catch (error) {
      if (request !== this.requestSeq) return;
      this.loadFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('weapons.loadError'));
    } finally {
      if (request === this.requestSeq) this.loading.set(false);
    }
  }

  private adopt(rows: readonly UserWeapon[]): void {
    const drafts = draftsFromWeapons(rows);
    this.saved.set(drafts);
    this.drafts.set(drafts);
  }

  /** Sets (or, with `null`, clears) a weapon's level. A cleared weapon without a lock is dropped. */
  protected setLevel(weaponKey: string, level: WeaponProficiency | null): void {
    this.patch(weaponKey, { proficiency: level });
  }

  protected toggleLock(weaponKey: string): void {
    const current = this.drafts().find((draft) => draft.weapon_key === weaponKey);
    this.patch(weaponKey, { locked: !(current?.locked ?? false) });
  }

  protected discard(): void {
    this.drafts.set(this.saved());
    this.announcement.set(this.t('weapons.discarded'));
  }

  private patch(weaponKey: string, change: Partial<WeaponDraft>): void {
    this.drafts.update((current) => {
      const existing = current.find((draft) => draft.weapon_key === weaponKey);
      const next: WeaponDraft = {
        weapon_key: weaponKey,
        weapon_name: existing?.weapon_name ?? this.optionNames().get(weaponKey) ?? weaponKey,
        proficiency: existing?.proficiency ?? null,
        locked: existing?.locked ?? false,
        certified: existing?.certified ?? false,
        certified_by_name: existing?.certified_by_name ?? null,
        ...change,
      };
      const rest = current.filter((draft) => draft.weapon_key !== weaponKey);
      return next.proficiency === null && !next.locked && !next.certified ? rest : [...rest, next];
    });
  }

  /**
   * Certifies a weapon, or withdraws its certification, at once. Only this weapon's certification
   * is taken from the answer, so unsaved level and lock edits stay in the draft.
   */
  protected async toggleCertified(entry: WeaponEntry): Promise<void> {
    const id = this.userId();
    if (!this.isManage() || !this.canCertify() || id === null || entry.locked) return;
    if (this.certifying().has(entry.key)) return;
    const certified = !entry.certified;
    this.certifying.update((current) => new Set(current).add(entry.key));
    try {
      const rows = await firstValueFrom(
        this.api.put<UserWeapon[]>(`api/users/${id}/weapons/certification`, {
          weapon_key: entry.key,
          certified,
        } satisfies CertifyWeaponRequest),
      );
      const row = (Array.isArray(rows) ? rows : []).find((item) => item.weapon_key === entry.key);
      this.saved.update((current) => withCertification(current, entry.key, row, 'server'));
      this.drafts.update((current) => withCertification(current, entry.key, row, 'draft'));
      const message = certified
        ? this.t('weapons.certifySaved', { name: entry.name })
        : this.t('weapons.uncertifySaved', { name: entry.name });
      this.announcement.set(message);
      this.toasts.success(message);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.certifying.update((current) => {
        const next = new Set(current);
        next.delete(entry.key);
        return next;
      });
    }
  }

  protected async save(): Promise<void> {
    const path = this.apiPath();
    if (!path || this.saving() || !this.dirty()) return;
    this.saving.set(true);
    try {
      const drafts = sortWeaponDrafts(this.drafts());
      const body = this.isManage() ? manageUserWeaponsRequest(drafts) : updateMyWeaponsRequest(drafts);
      const rows = await firstValueFrom(this.api.put<UserWeapon[]>(path, body));
      this.adopt(Array.isArray(rows) ? rows : []);
      this.announcement.set(this.t('weapons.saved'));
      this.toasts.success(this.t('weapons.saved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }
}
