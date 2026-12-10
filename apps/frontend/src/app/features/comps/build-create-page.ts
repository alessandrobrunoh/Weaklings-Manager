import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  BuildCategoryView,
  BuildDetail,
  BuildItemSlot,
  BuildRole,
  BuildSummary,
  CreateBuildRequest,
  OpenAlbionItem,
  PaginatedData,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { BUILD_ROLES, roleGlyph, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import {
  albionBaseIdentifier,
  albionEquipmentIconUrl,
  isAlbionCatalogItemAvailable,
  isAlbionGatheringGear,
} from '../../shared/data/albion-equipment-catalog';
import {
  classifyWeaponFamily,
  weaponFamilyLabelKey,
  weaponFamilyOrder,
  type WeaponFamilyId,
} from '../../shared/data/albion-weapon-families';
import { weaponFamilyOfKey } from '../../shared/data/user-weapons';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { buildNeedsWeapon } from '../../shared/validation/build-validation';
import {
  MAX_BUILD_NAME_LENGTH,
  validateBuildCreate,
  type BuildCreateError,
} from './build-create-model';
import { itemFromCatalog } from './build-draft';
import { BuildItemIcon } from './build-item-icon';
import { DEFAULT_BUILD_ITEM_TIER } from './build-loadouts';
import { BUILD_ROLE_STYLES } from './build-role-styles';
import { ROLE_BLURB_KEYS, ROLE_ICONS } from './build-view-model';
import { LIST_FETCH_LIMIT } from './comps-list-model';
import { onRadioCardKeydown, radioTabIndex } from './radio-cards';

/** Weapons shown at once in the picker; searching narrows the list. */
const WEAPON_LIMIT = 48;

/**
 * Pure: the T8 main-hand weapons of the item catalog, one per identifier, sorted by name.
 *
 * Gathering tools and items the game cannot craft at T8 are left out.
 */
export function catalogWeapons(catalog: readonly OpenAlbionItem[], locale = 'en'): OpenAlbionItem[] {
  const seen = new Set<string>();
  const weapons: OpenAlbionItem[] = [];
  for (const item of catalog) {
    const identifier = item.identifier?.trim().toUpperCase() ?? '';
    if (!identifier.startsWith(`${DEFAULT_BUILD_ITEM_TIER}_`) || seen.has(identifier)) {
      continue;
    }
    const base = albionBaseIdentifier(identifier);
    if (!(base.startsWith('MAIN_') || base.startsWith('2H_'))) {
      continue;
    }
    if (isAlbionGatheringGear(identifier) || !isAlbionCatalogItemAvailable(identifier)) {
      continue;
    }
    seen.add(identifier);
    weapons.push(item);
  }
  return weapons.sort((left, right) => left.name.localeCompare(right.name, locale));
}

/**
 * Pure: weapon families the guild's builds of one role use, most used first.
 *
 * This is the honest "weapons for this role" the API allows: what the guild already plays in it.
 */
export function familiesForRole(builds: readonly BuildSummary[], role: BuildRole): WeaponFamilyId[] {
  const counts = new Map<WeaponFamilyId, number>();
  for (const build of builds) {
    if (build.role === role && build.weapon_key) {
      const family = weaponFamilyOfKey(build.weapon_key);
      if (family !== 'other') {
        counts.set(family, (counts.get(family) ?? 0) + 1);
      }
    }
  }
  const order = weaponFamilyOrder();
  return [...counts.entries()]
    .sort(([left, a], [right, b]) => b - a || order.indexOf(left) - order.indexOf(right))
    .map(([family]) => family);
}

/**
 * New build page (`/builds/new`).
 *
 * Three steps on one page: the role (cards), the main weapon (family chips suggested from the
 * guild's builds of that role, a search across every weapon, a grid of weapons) and the name with
 * its category and an optional build to start from. "Continue to items" creates the build with the
 * weapon (and the copied main loadout, if any) and opens the Build editor for armour, spells and
 * swaps.
 */
@Component({
  selector: 'app-build-create-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, BuildItemIcon, EmptyState, ErrorState, Icon, SearchableSelect, Select],
  styles: [
    BUILD_ROLE_STYLES,
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 2.5rem;
        color: var(--color-text);
      }
      .bn-form {
        display: flex;
        flex-direction: column;
        gap: 2.5rem;
      }
      .bn-h1 {
        margin: 0;
        font-size: 2.5rem;
        font-weight: 800;
        line-height: 1.15;
      }
      .bn-step {
        display: flex;
        flex-direction: column;
        gap: 1.125rem;
        margin: 0;
        padding: 0;
        border: 0;
        min-width: 0;
      }
      .bn-step-head {
        display: flex;
        align-items: center;
        gap: 0.875rem;
      }
      .bn-dot {
        display: grid;
        place-items: center;
        width: 2rem;
        height: 2rem;
        flex-shrink: 0;
        border-radius: 50%;
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font-size: 0.9375rem;
        font-weight: 800;
      }
      .bn-dot--done {
        background: var(--color-success);
        color: var(--color-bg);
      }
      .bn-dot--current {
        background: var(--color-primary);
        color: #ffffff;
      }
      .bn-step-title {
        margin: 0;
        font-size: 1.375rem;
        font-weight: 700;
        line-height: 1.75rem;
      }
      .bn-step-sub {
        margin: 0.125rem 0 0;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
        font-weight: 500;
      }
      .bn-roles {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr));
        gap: 0.875rem;
      }
      .bn-role {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 1.25rem;
        border: 0;
        border-radius: var(--radius-xl);
        background: var(--color-surface);
        color: var(--color-text);
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .bn-role:hover {
        background: var(--color-surface-2);
      }
      .bn-role[aria-checked='true'] {
        background: color-mix(in oklab, var(--br-role) 8%, var(--color-surface));
        box-shadow: inset 0 0 0 2px var(--br-role);
      }
      .bn-role:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .bn-role__top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
      }
      .bn-role__icon {
        display: grid;
        place-items: center;
        width: 2.75rem;
        height: 2.75rem;
        border-radius: var(--radius-lg);
        background: color-mix(in oklab, var(--br-role) 14%, transparent);
        color: var(--br-role);
      }
      .bn-role__check {
        color: var(--br-role);
      }
      .bn-role__name {
        font-size: 1.125rem;
        font-weight: 700;
      }
      .bn-role__blurb {
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .bn-filters {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.625rem;
      }
      .bn-search {
        flex: 1 1 14rem;
        max-width: 17.5rem;
      }
      .bn-chip {
        min-height: 2.375rem;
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
      .bn-chip:hover {
        color: var(--color-text);
      }
      .bn-chip[aria-pressed='true'] {
        background: var(--color-text);
        color: var(--color-bg);
      }
      .bn-chip:focus-visible,
      .bn-weapon:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .bn-weapons {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 9rem), 1fr));
        gap: 0.75rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .bn-weapon {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.625rem;
        width: 100%;
        height: 100%;
        padding: 1rem 0.5rem;
        border: 0;
        border-radius: var(--radius-xl);
        background: var(--color-surface);
        color: var(--color-text);
        font: inherit;
        font-size: 0.8125rem;
        font-weight: 600;
        text-align: center;
        cursor: pointer;
      }
      .bn-weapon:hover {
        background: var(--color-surface-2);
      }
      .bn-weapon[aria-pressed='true'] {
        background: color-mix(in oklab, var(--br-role, var(--color-primary)) 8%, var(--color-surface));
        box-shadow: inset 0 0 0 2px var(--br-role, var(--color-primary));
      }
      .bn-note {
        margin: 0;
        color: var(--color-text-muted);
        font-size: 0.8125rem;
      }
      .bn-name-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 0.875rem;
      }
      @media (min-width: 48rem) {
        .bn-name-row {
          grid-template-columns: minmax(0, 1fr) 16rem 20rem;
        }
      }
      .bn-field {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
        min-width: 0;
      }
      .bn-error {
        margin: 0;
        color: var(--color-error);
        font-size: 0.8125rem;
      }
      .bn-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 1.25rem;
        padding: 1.25rem 1.5rem;
        border-radius: var(--radius-stat);
        background: var(--color-surface-2);
      }
      .bn-bar__text {
        flex: 1 1 16rem;
        min-width: 0;
      }
      .bn-bar__title {
        margin: 0;
        font-size: 1.0625rem;
        font-weight: 700;
        overflow-wrap: anywhere;
      }
      .bn-bar__sub {
        margin: 0.125rem 0 0;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
      }
      .bn-summary {
        margin: 0;
        padding: 0.875rem 1rem;
        border-radius: var(--radius-lg);
        background: var(--color-error-container);
        color: var(--color-error);
        font-size: 0.875rem;
      }
      .bn-summary ul {
        margin: 0.25rem 0 0;
        padding-inline-start: 1.25rem;
      }
      @media (max-width: 40rem) {
        .bn-h1 {
          font-size: 2rem;
        }
        .bn-search {
          max-width: none;
        }
      }
    `,
  ],
  template: `
    <a class="br-back" routerLink="/builds">
      <app-icon name="chevron-left" size="1rem" />
      {{ t('comps.builds') }}
    </a>
    <h1 class="bn-h1">{{ t('buildCreate.title') }}</h1>

    @if (!canCreate()) {
      <app-empty-state icon="lock" [message]="t('buildCreate.page.noAccess')">
        <a class="btn btn--soft btn--sm" routerLink="/builds">{{ t('buildDetail.notFound.back') }}</a>
      </app-empty-state>
    } @else {
      <form class="bn-form" novalidate (submit)="submit($event)">
        <!-- ============ 1. ROLE ============ -->
        <section class="bn-step" aria-labelledby="bn-role-title">
          <h2 id="bn-role-title" class="sr-only">{{ t('buildCreate.page.roleTitle') }}</h2>
          <div class="bn-step-head" aria-hidden="true">
            <span class="bn-dot" [class.bn-dot--done]="!!role()" [class.bn-dot--current]="currentStep() === 1">
              @if (role()) {
                <app-icon name="check" size="1rem" />
              } @else {
                1
              }
            </span>
            <div>
              <p class="bn-step-title">{{ t('buildCreate.page.roleTitle') }}</p>
              <p class="bn-step-sub">{{ t('buildCreate.page.roleSub') }}</p>
            </div>
          </div>
          <div class="bn-roles" role="radiogroup" aria-labelledby="bn-role-title">
            @for (option of roles; track option; let first = $first) {
              <button
                type="button"
                role="radio"
                class="bn-role br-tone--{{ option }}"
                [attr.aria-checked]="role() === option"
                [attr.tabindex]="radioTabIndex(role() === option, !role() && first)"
                (click)="chooseRole(option)"
                (keydown)="onRadioKeydown($event)"
              >
                <span class="bn-role__top">
                  <span class="bn-role__icon"><app-icon [name]="roleIcon(option)" size="1.25rem" /></span>
                  @if (role() === option) {
                    <span class="bn-role__check"><app-icon name="circle-dot" size="1.125rem" /></span>
                  }
                </span>
                <span class="bn-role__name">{{ t(roleKey(option)) }}</span>
                <span class="bn-role__blurb">{{ t(blurbKey(option)) }}</span>
              </button>
            }
          </div>
          @if (errorFor('role')) {
            <p class="bn-error" role="alert">{{ t('buildCreate.page.err.role') }}</p>
          }
        </section>

        <!-- ============ 2. WEAPON ============ -->
        <section class="bn-step br-tone--{{ role() ?? 'none' }}" aria-labelledby="bn-weapon-title">
          <div class="bn-step-head">
            <span class="bn-dot" aria-hidden="true" [class.bn-dot--done]="weaponStepDone()" [class.bn-dot--current]="currentStep() === 2">
              @if (weaponStepDone()) {
                <app-icon name="check" size="1rem" />
              } @else {
                2
              }
            </span>
            <div>
              <h2 class="bn-step-title" id="bn-weapon-title">{{ t('buildCreate.page.weaponTitle') }}</h2>
              <p class="bn-step-sub">{{ weaponSubtitle() }}</p>
            </div>
          </div>

          <div class="bn-filters">
            <label class="input-icon bn-search">
              <app-icon name="search" size="1rem" />
              <span class="sr-only">{{ t('buildCreate.page.searchWeapons') }}</span>
              <input
                class="input"
                type="search"
                autocomplete="off"
                [placeholder]="t('buildCreate.page.searchWeapons')"
                [value]="weaponQuery()"
                (input)="weaponQuery.set($any($event.target).value)"
              />
            </label>
            <div class="bn-filters" role="group" [attr.aria-label]="t('buildsList.family.label')">
              @for (family of familyChips(); track family) {
                <button type="button" class="bn-chip" [attr.aria-pressed]="activeFamily() === family" (click)="chooseFamily(family)">
                  {{ t(familyKey(family)) }}
                </button>
              }
              @if (!showAllFamilies() && suggestedFamilies().length > 0) {
                <button type="button" class="bn-chip" (click)="showAllFamilies.set(true)">
                  {{ t('buildCreate.page.moreFamilies') }}
                </button>
              }
            </div>
          </div>

          @if (catalogFailed()) {
            <app-error-state [message]="t('loadoutEditor.inspector.searchFailed')" [retryLabel]="t('common.retry')" (retry)="loadCatalog()" />
          } @else if (catalogLoading()) {
            <p class="bn-note" role="status">{{ t('common.loading') }}</p>
          } @else if (shownWeapons().length === 0) {
            <p class="bn-note">{{ t('buildEditor.noResults') }}</p>
          } @else {
            <ul class="bn-weapons" [attr.aria-label]="t('buildCreate.page.weaponTitle')">
              @for (weapon of shownWeapons(); track weapon.id) {
                <li>
                  <button
                    type="button"
                    class="bn-weapon"
                    [attr.aria-pressed]="weaponItem()?.id === weapon.id"
                    (click)="chooseWeapon(weapon)"
                  >
                    <app-build-item-icon [src]="weaponIcon(weapon)" [size]="64" radius="10px" [fallback]="weapon.name.charAt(0)" />
                    {{ weapon.name }}
                  </button>
                </li>
              }
            </ul>
            @if (matchingWeapons().length > shownWeapons().length) {
              <p class="bn-note">{{ t('buildCreate.page.moreWeapons', { count: matchingWeapons().length - shownWeapons().length }) }}</p>
            }
          }
          @if (errorFor('weapon')) {
            <p class="bn-error" role="alert">{{ t('comps.weaponRequired') }}</p>
          }
        </section>

        <!-- ============ 3. NAME ============ -->
        <section class="bn-step" aria-labelledby="bn-name-title">
          <div class="bn-step-head">
            <span class="bn-dot" aria-hidden="true" [class.bn-dot--done]="nameStepDone()" [class.bn-dot--current]="currentStep() === 3">
              @if (nameStepDone()) {
                <app-icon name="check" size="1rem" />
              } @else {
                3
              }
            </span>
            <h2 class="bn-step-title" id="bn-name-title">{{ t('buildCreate.page.nameTitle') }}</h2>
          </div>
          <div class="bn-name-row">
            <label class="bn-field">
              <span class="sr-only">{{ t('common.name') }}</span>
              <input
                class="input"
                type="text"
                autocomplete="off"
                required
                [attr.maxlength]="maxName"
                [placeholder]="t('buildCreate.page.namePlaceholder')"
                [value]="name()"
                [attr.aria-invalid]="errorFor('name') ? 'true' : null"
                [attr.aria-describedby]="errorFor('name') ? 'bn-name-error' : null"
                (input)="name.set($any($event.target).value)"
              />
              @if (errorFor('name'); as error) {
                <p class="bn-error" id="bn-name-error">{{ message(error) }}</p>
              }
            </label>
            <div class="bn-field">
              <app-select
                [required]="true"
                [ariaLabel]="t('common.category')"
                [ariaDescribedBy]="errorFor('category') ? 'bn-category-error' : ''"
                [placeholder]="t('comps.selectCategory')"
                [options]="categoryOptions()"
                [value]="categoryId()"
                (valueChange)="categoryId.set($event)"
              />
              @if (errorFor('category'); as error) {
                <p class="bn-error" id="bn-category-error">{{ message(error) }}</p>
              }
            </div>
            <div class="bn-field">
              <app-searchable-select
                [options]="templateOptions()"
                [value]="templateId()"
                [allowEmpty]="true"
                [emptyLabel]="t('buildCreate.copy.empty')"
                [ariaLabel]="t('buildCreate.copy.title')"
                [searchPlaceholder]="t('common.search')"
                [noMatchesLabel]="t('picker.noMatches')"
                [emptyOptionsLabel]="t('picker.empty')"
                (valueChange)="templateId.set($event)"
              />
            </div>
          </div>
          <p class="bn-note" role="status">{{ templateNote() }}</p>
        </section>

        @if (submitted() && errors().length > 0) {
          <div class="bn-summary" role="alert">
            <strong>{{ t('buildCreate.summary.title') }}</strong>
            <ul>
              @if (errorFor('role')) {
                <li>{{ t('buildCreate.page.err.role') }}</li>
              }
              @for (error of errors(); track error.field) {
                <li>{{ message(error) }}</li>
              }
            </ul>
          </div>
        }

        <div class="bn-bar">
          <app-build-item-icon [src]="weaponItem() ? weaponIcon(weaponItem()!) : null" [size]="48" radius="10px" [fallback]="role() ? glyph(role()!) : '?'" />
          <div class="bn-bar__text">
            <p class="bn-bar__title">{{ summaryLine() }}</p>
            <p class="bn-bar__sub">{{ t('buildCreate.page.nextHint') }}</p>
          </div>
          <button type="submit" class="btn btn--primary" [disabled]="saving()">
            <app-icon name="arrow-right" size="1rem" />
            {{ t('buildCreate.page.continue') }}
          </button>
        </div>
      </form>
    }
  `,
})
export class BuildCreatePage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly router = inject(Router);
  private readonly catalogService = inject(AlbionCatalogService);

  protected readonly roles = BUILD_ROLES;
  protected readonly roleKey = roleLabelKey;
  protected readonly glyph = roleGlyph;
  protected readonly roleIcon = (role: BuildRole) => ROLE_ICONS[role];
  protected readonly blurbKey = (role: BuildRole) => ROLE_BLURB_KEYS[role];
  protected readonly familyKey = (family: WeaponFamilyId) => weaponFamilyLabelKey(family) as TranslationKey;
  protected readonly maxName = MAX_BUILD_NAME_LENGTH;

  protected readonly canCreate = computed(() => this.auth.hasPermission('comps.builds.create'));

  protected readonly role = signal<BuildRole | null>(null);
  protected readonly weaponItem = signal<OpenAlbionItem | null>(null);
  protected readonly weaponQuery = signal('');
  protected readonly family = signal<WeaponFamilyId | null>(null);
  protected readonly showAllFamilies = signal(false);
  protected readonly name = signal('');
  protected readonly categoryId = signal('');
  protected readonly templateId = signal('');
  protected readonly submitted = signal(false);
  protected readonly saving = signal(false);

  protected readonly categories = signal<readonly BuildCategoryView[]>([]);
  protected readonly builds = signal<readonly BuildSummary[]>([]);
  protected readonly weapons = signal<readonly OpenAlbionItem[]>([]);
  protected readonly catalogLoading = signal(true);
  protected readonly catalogFailed = signal(false);

  protected readonly needsWeapon = computed(() => {
    const role = this.role();
    return role === null || buildNeedsWeapon(role);
  });
  protected readonly weaponStepDone = computed(() => !!this.weaponItem() || (this.role() !== null && !this.needsWeapon()));
  protected readonly nameStepDone = computed(() => !!this.name().trim() && !!this.categoryId());
  protected readonly currentStep = computed(() => (!this.role() ? 1 : !this.weaponStepDone() ? 2 : 3));

  protected readonly suggestedFamilies = computed(() => {
    const role = this.role();
    return role ? familiesForRole(this.builds(), role) : [];
  });

  /** Families present in the catalog, in display order. */
  private readonly allFamilies = computed(() => {
    const present = new Set(this.weapons().map((weapon) => classifyWeaponFamily(weapon.identifier ?? '')));
    return weaponFamilyOrder().filter((family) => present.has(family));
  });

  protected readonly familyChips = computed(() => {
    const suggested = this.suggestedFamilies();
    if (suggested.length === 0 || this.showAllFamilies()) {
      return [...suggested, ...this.allFamilies().filter((family) => !suggested.includes(family))];
    }
    return suggested;
  });

  /** The selected family chip; defaults to the role's most used family. */
  protected readonly activeFamily = computed(() => this.family() ?? this.suggestedFamilies()[0] ?? null);

  protected readonly matchingWeapons = computed(() => {
    const query = this.weaponQuery().trim().toLowerCase();
    if (query) {
      return this.weapons().filter((weapon) => weapon.name.toLowerCase().includes(query));
    }
    const family = this.activeFamily();
    return family
      ? this.weapons().filter((weapon) => classifyWeaponFamily(weapon.identifier ?? '') === family)
      : this.weapons();
  });

  protected readonly shownWeapons = computed(() => {
    const shown = this.matchingWeapons().slice(0, WEAPON_LIMIT);
    const chosen = this.weaponItem();
    return chosen && !shown.some((weapon) => weapon.id === chosen.id) ? [chosen, ...shown] : shown;
  });

  protected readonly weaponSubtitle = computed(() => {
    const role = this.role();
    if (role && !buildNeedsWeapon(role)) {
      return this.t('buildCreate.loadout.weaponOptional');
    }
    if (role && this.suggestedFamilies().length > 0) {
      return this.t('buildCreate.page.weaponSuggested', { role: this.t(roleLabelKey(role)).toLowerCase() });
    }
    return this.t('buildCreate.page.weaponAny');
  });

  /** Builds to start from: the chosen role's builds first, then the rest, by name. */
  protected readonly templates = computed(() => {
    const role = this.role();
    const locale = this.translate.locale();
    return [...this.builds()].sort(
      (left, right) =>
        Number(right.role === role) - Number(left.role === role) ||
        left.name.localeCompare(right.name, locale) ||
        right.version - left.version,
    );
  });

  protected readonly templateOptions = computed<SearchableSelectOption[]>(() =>
    this.templates().map((entry) => ({
      id: String(entry.id),
      label: `${entry.name} · v${entry.version}`,
      hint: this.t(roleLabelKey(entry.role)),
    })),
  );

  protected readonly categoryOptions = computed<SelectOption[]>(() =>
    this.categories().map((category) => ({ value: String(category.id), label: category.name })),
  );

  protected readonly onRadioKeydown = onRadioCardKeydown;
  protected readonly radioTabIndex = radioTabIndex;

  private readonly template = computed(
    () => this.builds().find((build) => String(build.id) === this.templateId()) ?? null,
  );

  protected readonly templateNote = computed(() => {
    const chosen = this.template();
    if (!chosen) {
      return this.t('buildCreate.copy.nothing');
    }
    const swap = Math.max(chosen.item_count - chosen.main_item_count, 0);
    return [
      this.t('buildCreate.copy.copies', { count: chosen.main_item_count, name: chosen.name }),
      this.weaponItem() ? this.t('buildCreate.page.weaponReplaces') : '',
      swap > 0 ? this.t('buildCreate.page.swapSkipped', { count: swap }) : '',
    ]
      .filter(Boolean)
      .join(' ');
  });

  protected readonly summaryLine = computed(() => {
    const role = this.role();
    const parts = [
      role ? this.t(roleLabelKey(role)) : this.t('buildCreate.page.noRole'),
      this.weaponItem()?.name ?? this.t('buildCreate.page.noWeapon'),
    ];
    const name = this.name().trim();
    if (name) {
      parts.push(`“${name}”`);
    }
    return parts.join(' · ');
  });

  protected readonly errors = computed<BuildCreateError[]>(() => {
    const categoryId = Number(this.categoryId());
    const creator = this.auth.profile()?.user_id ?? null;
    return validateBuildCreate(
      {
        name: this.name(),
        categoryId: categoryId > 0 ? categoryId : null,
        role: this.role() ?? 'dps',
        hasWeapon: !!this.weaponItem(),
      },
      creator === null ? [] : this.builds().filter((build) => build.created_by_id === creator),
      creator,
    );
  });

  constructor() {
    void this.loadCatalog();
    void this.loadData();
  }

  protected errorFor(field: BuildCreateError['field'] | 'role'): BuildCreateError | true | null {
    if (!this.submitted()) {
      return null;
    }
    if (field === 'role') {
      return this.role() === null ? true : null;
    }
    return this.errors().find((error) => error.field === field) ?? null;
  }

  protected message(error: BuildCreateError | true): string {
    if (error === true) {
      return this.t('buildCreate.page.err.role');
    }
    switch (error.field) {
      case 'name':
        return error.code === 'tooLong'
          ? this.t('buildCreate.err.nameLong', { max: MAX_BUILD_NAME_LENGTH })
          : error.code === 'taken'
            ? this.t('buildCreate.err.nameTaken')
            : this.t('buildCreate.err.name');
      case 'category':
        return this.t('buildCreate.err.category');
      case 'weapon':
        return this.t('comps.weaponRequired');
    }
  }

  protected chooseRole(role: BuildRole): void {
    this.role.set(role);
    this.family.set(null);
    this.showAllFamilies.set(false);
  }

  protected chooseFamily(family: WeaponFamilyId): void {
    this.family.set(family);
    this.weaponQuery.set('');
  }

  protected chooseWeapon(weapon: OpenAlbionItem): void {
    this.weaponItem.set(this.weaponItem()?.id === weapon.id ? null : weapon);
  }

  protected weaponIcon(weapon: OpenAlbionItem): string {
    return weapon.icon || (weapon.identifier ? albionEquipmentIconUrl(weapon.identifier) : '');
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    this.submitted.set(true);
    const role = this.role();
    if (role === null || this.errors().length > 0 || this.saving()) {
      return;
    }
    this.saving.set(true);
    try {
      const request: CreateBuildRequest = {
        name: this.name().trim(),
        category_id: Number(this.categoryId()),
        role,
      };
      const items = await this.startingItems();
      if (items.length > 0) {
        request.items = items;
      }
      const created = await firstValueFrom(this.api.post<BuildDetail>('api/comps/builds', request));
      this.toasts.success(this.t('buildCreate.created'));
      await this.router.navigate(['/builds', created.id, 'edit'], { replaceUrl: true });
    } catch {
      this.toasts.error(this.t('compDetail.error.save'));
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * The main loadout the new build starts with: the copied build's main set (never its swap), with
   * the chosen weapon in the weapon slot. Spells carry over when the weapon is the same family.
   */
  private async startingItems(): Promise<BuildItemSlot[]> {
    const chosen = this.template();
    let copied: BuildItemSlot[] = [];
    if (chosen) {
      const detail = await firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${chosen.id}`));
      copied = (detail.items ?? [])
        .filter((item) => (item.loadout ?? 'main') === 'main')
        .map((item) => ({ ...item, loadout: 'main' as const }));
    }
    const weapon = this.weaponItem();
    if (!weapon) {
      return copied;
    }
    const previous = copied.find((item) => item.slot === 'weapon') ?? null;
    const weaponSlot = itemFromCatalog({ loadout: 'main', slot: 'weapon' }, weapon, previous);
    return [weaponSlot, ...copied.filter((item) => item.slot !== 'weapon')];
  }

  protected async loadCatalog(): Promise<void> {
    this.catalogLoading.set(true);
    this.catalogFailed.set(false);
    try {
      this.weapons.set(catalogWeapons(await this.catalogService.load(), this.translate.locale()));
    } catch {
      this.catalogFailed.set(true);
    } finally {
      this.catalogLoading.set(false);
    }
  }

  private async loadData(): Promise<void> {
    const [categories, builds] = await Promise.all([
      firstValueFrom(this.api.get<BuildCategoryView[]>('api/comps/build-categories')).catch(() => []),
      firstValueFrom(
        this.api.get<PaginatedData<BuildSummary>>('api/comps/builds', {
          page: 1,
          limit: LIST_FETCH_LIMIT,
          sort: 'name',
          order: 'asc',
        }),
      )
        .then((page) => page.items)
        .catch(() => [] as BuildSummary[]),
    ]);
    this.categories.set(categories);
    this.builds.set(builds);
    if (categories.length === 1 && !this.categoryId()) {
      this.categoryId.set(String(categories[0].id));
    }
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
