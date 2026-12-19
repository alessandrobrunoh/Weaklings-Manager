import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { OpenAlbionItem, UserWeapon, WeaponProficiency } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { albionCombatIconUrl } from '../../shared/data/albion-equipment-catalog';
import {
  weaponFamilyLabelKey,
  weaponFamilyOrder,
  type WeaponFamilyId,
} from '../../shared/data/albion-weapon-families';
import {
  buildWeaponEntries,
  draftsFromWeapons,
  filterWeaponEntries,
  groupWeaponEntries,
  sortWeaponDrafts,
  summarizeWeaponDrafts,
  updateMyWeaponsRequest,
  weaponOptionsFromCatalog,
  type WeaponDraft,
  type WeaponEntry,
} from '../../shared/data/user-weapons';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { ProfileHeader } from './profile-header';

/** Quiet time after the last tap before the list is saved, so a double tap is one request. */
const SAVE_DELAY_MS = 600;

/** One tap marks "can play", a second "main", a third clears it. */
export function nextProficiency(current: WeaponProficiency | null): WeaponProficiency | null {
  if (current === null) return 'basic';
  if (current === 'basic') return 'main';
  return null;
}

/** Filter chips above the grid: everything, the member's own weapons, or one family. */
type PlayFilter = 'all' | 'mine' | WeaponFamilyId;

type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

/**
 * What I play (`/profile/weapons`): every catalog weapon as a tile, grouped by family. A tap
 * cycles a weapon through can play, main and not played, and the list saves itself shortly
 * after. Officer-locked weapons cannot be changed; officer-approved ones say so.
 */
@Component({
  selector: 'app-what-i-play',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, ProfileHeader],
  template: `
    @if (!embedded()) {
      <app-profile-header active="weapons" [compact]="true" />
    }

    <header class="play-head">
      @if (!embedded()) {
        <div class="play-head__text">
          <h1 class="play-title">{{ t('profile.play.title') }}</h1>
          <p class="play-lead">{{ t('profile.play.lead') }}</p>
        </div>
      }
      <div class="play-head__side">
        <ul class="play-counts" [attr.aria-label]="t('profile.play.countsLabel')">
          <li class="count count--main">
            <app-icon name="sparkles" size="0.875rem" />
            {{ t('profile.play.mains', { count: summary().main }) }}
          </li>
          <li class="count">
            <app-icon name="check" size="0.875rem" />
            {{ t('profile.play.canPlayCount', { count: summary().basic }) }}
          </li>
        </ul>
        <p class="save-state" [class.save-state--error]="saveState() === 'error'" aria-live="polite">
          @switch (saveState()) {
            @case ('pending') {
              <app-icon name="loader" size="0.875rem" />
              {{ t('profile.play.saving') }}
            }
            @case ('saving') {
              <app-icon name="loader" size="0.875rem" />
              {{ t('profile.play.saving') }}
            }
            @case ('saved') {
              <app-icon name="check" size="0.875rem" />
              {{ t('profile.play.saved') }}
            }
            @case ('error') {
              <app-icon name="alert" size="0.875rem" />
              {{ t('profile.play.saveFailed') }}
              <button type="button" class="btn btn--ghost btn--sm" (click)="saveNow()">
                {{ t('common.retry') }}
              </button>
            }
          }
        </p>
      </div>
    </header>

    @if (loading()) {
      <app-loading variant="detail" [label]="t('common.loading')" />
    } @else if (loadFailed()) {
      <app-error-state [message]="t('weapons.loadError')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else if (entries().length === 0) {
      <app-empty-state icon="swords" [message]="t('weapons.catalogEmpty')" />
    } @else {
      <div class="play-filters">
        <label class="search">
          <app-icon name="search" size="1rem" />
          <span class="sr-only">{{ t('profile.play.search') }}</span>
          <input
            type="search"
            [value]="query()"
            [placeholder]="t('profile.play.search')"
            (input)="onQuery($event)"
          />
        </label>
        <div class="chips" role="group" [attr.aria-label]="t('profile.play.filterLabel')">
          @for (chip of filterChips(); track chip.id) {
            <button
              type="button"
              class="filter-chip"
              [class.filter-chip--on]="filter() === chip.id"
              [attr.aria-pressed]="filter() === chip.id"
              (click)="filter.set(chip.id)"
            >
              {{ chip.label }}
            </button>
          }
        </div>
      </div>

      @if (groups().length === 0) {
        <app-empty-state
          icon="search"
          [message]="filter() === 'mine' && !query() ? t('profile.play.noneYet') : t('weapons.filter.noMatch')"
          [hint]="filter() === 'mine' && !query() ? t('profile.play.lead') : t('weapons.filter.noMatchHint')"
        />
      }

      @for (group of groups(); track group.family) {
        <section class="family" [attr.aria-labelledby]="'family-' + group.family">
          <h2 class="family__title" [id]="'family-' + group.family">{{ t(familyLabel(group.family)) }}</h2>
          <ul class="tiles">
            @for (entry of group.entries; track entry.key) {
              <li>
                <button
                  type="button"
                  class="tile"
                  [class.tile--main]="entry.proficiency === 'main'"
                  [class.tile--basic]="entry.proficiency === 'basic'"
                  [class.tile--locked]="entry.locked"
                  [attr.aria-disabled]="entry.locked ? 'true' : null"
                  [attr.aria-label]="tileLabel(entry)"
                  (click)="cycle(entry)"
                >
                  <span class="tile__icon" aria-hidden="true">
                    @if (isIconBroken(entry.key)) {
                      <app-icon name="swords" size="1.5rem" />
                    } @else {
                      <img [src]="iconFor(entry.key)" alt="" loading="lazy" decoding="async" (error)="markIconBroken(entry.key)" />
                    }
                  </span>
                  <span class="tile__name">{{ entry.name }}</span>
                  @if (entry.locked) {
                    <span class="state state--locked">
                      <app-icon name="lock" size="0.75rem" />
                      {{ t('weapons.lockedByOfficer') }}
                    </span>
                  } @else if (entry.proficiency === 'main') {
                    <span class="state state--main">
                      <app-icon name="sparkles" size="0.75rem" />
                      {{ t('profile.play.main') }}
                    </span>
                  } @else if (entry.proficiency === 'basic') {
                    <span class="state state--basic">
                      <app-icon name="check" size="0.75rem" />
                      {{ t('profile.play.canPlay') }}
                    </span>
                  } @else {
                    <span class="state state--add">
                      <app-icon name="plus" size="0.75rem" />
                      {{ t('profile.play.add') }}
                    </span>
                  }
                  @if (entry.certified) {
                    <span class="approved">
                      <app-icon name="shield-check" size="0.75rem" />
                      {{ t('profile.play.approved') }}
                    </span>
                  }
                </button>
              </li>
            }
          </ul>
        </section>
      }

      <p class="saved-note">
        <app-icon name="check" size="0.875rem" />
        {{ t('profile.play.autoSave') }}
      </p>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 2rem;
        min-width: 0;
        color: var(--color-text);
      }

      p,
      h1,
      h2,
      ul {
        margin: 0;
      }

      ul {
        padding: 0;
        list-style: none;
      }

      .play-head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: 1rem 2rem;
      }

      .play-head__text {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        max-width: 43rem;
      }

      .play-title {
        font-size: var(--ui-text-2xl);
        font-weight: 800;
        line-height: 1.1;
        letter-spacing: -0.01em;
      }

      .play-lead {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-lg);
        font-weight: 500;
        line-height: 1.6;
      }

      .play-head__side {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 0.5rem;
      }

      .play-counts {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }

      .count {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.375rem 0.75rem;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
        font-weight: 700;
      }

      .count--main {
        background: var(--color-warning-container);
        color: var(--color-warning);
      }

      .save-state {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        min-height: 1.5rem;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
        font-weight: 500;
      }

      .save-state--error {
        color: var(--color-error);
      }

      .play-filters {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
      }

      .search {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        width: 17.5rem;
        max-width: 100%;
        padding: 0 1rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface);
        color: var(--color-text-tertiary);
      }

      .search:focus-within {
        outline: var(--focus-ring, 2px solid var(--color-primary));
      }

      .search input {
        flex: 1;
        min-width: 0;
        height: 2.75rem;
        border: 0;
        background: transparent;
        color: var(--color-text);
        font: inherit;
        font-size: var(--ui-text-md);
        outline: none;
      }

      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }

      .filter-chip {
        min-height: 2.5rem;
        padding: 0.5rem 1rem;
        border: 0;
        border-radius: var(--radius-pills);
        background: var(--color-surface);
        color: var(--color-text-secondary);
        font: inherit;
        font-size: var(--ui-text-md);
        font-weight: 600;
        cursor: pointer;
      }

      .filter-chip:hover {
        background: var(--color-surface-2);
        color: var(--color-text);
      }

      .filter-chip--on,
      .filter-chip--on:hover {
        background: var(--color-text);
        color: var(--color-bg);
      }

      .filter-chip:focus-visible,
      .tile:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        outline-offset: 2px;
      }

      .family {
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
      }

      .family__title {
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
      }

      .tiles {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 9.25rem), 1fr));
        gap: 0.875rem;
      }

      @media (min-width: 64rem) {
        .tiles {
          grid-template-columns: repeat(auto-fill, minmax(12.5rem, 1fr));
        }
      }

      .tile {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.75rem;
        width: 100%;
        height: 100%;
        padding: 1.125rem 0.75rem;
        border: 0;
        border-radius: var(--radius-2xl);
        background: var(--color-surface);
        color: var(--color-text-tertiary);
        font: inherit;
        text-align: center;
        cursor: pointer;
        transition: background var(--motion-fast, 150ms ease);
      }

      .tile:hover {
        background: var(--color-surface-2);
      }

      .tile--basic {
        box-shadow: inset 0 0 0 1px var(--color-text-tertiary);
        color: var(--color-text);
      }

      .tile--main {
        background: color-mix(in oklab, var(--color-warning) 7%, var(--color-surface));
        box-shadow: inset 0 0 0 2px var(--color-warning);
        color: var(--color-text);
      }

      .tile--locked {
        border: 1px dashed var(--color-border-strong);
        cursor: not-allowed;
      }

      .tile__icon {
        display: grid;
        place-items: center;
        width: 4.5rem;
        height: 4.5rem;
        border-radius: var(--radius-lg);
        color: var(--color-text-tertiary);
      }

      .tile__icon img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }

      .tile:not(.tile--main):not(.tile--basic) .tile__icon img {
        opacity: 0.55;
        filter: grayscale(0.4);
      }

      .tile__name {
        font-size: var(--ui-text-md);
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .state {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        padding: 0.25rem 0.625rem;
        border-radius: var(--radius-pills);
        font-size: var(--ui-text-xs);
        font-weight: 700;
      }

      .state--main {
        background: var(--color-warning-container);
        color: var(--color-warning);
      }

      .state--basic {
        background: var(--color-surface-2);
        color: var(--color-text);
      }

      .state--add,
      .state--locked {
        color: var(--color-text-tertiary);
      }

      .approved {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        color: var(--color-special, var(--color-secondary));
        font-size: var(--ui-text-xs);
        font-weight: 600;
      }

      .saved-note {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 500;
      }

      .saved-note app-icon {
        color: var(--color-success);
      }

      @media (max-width: 40rem) {
        .play-title {
          font-size: var(--ui-text-xl);
        }

        .play-head__side {
          align-items: flex-start;
        }

        .search {
          width: 100%;
        }

        .chips {
          flex-wrap: nowrap;
          overflow-x: auto;
          width: 100%;
          padding-bottom: 0.25rem;
          scrollbar-width: thin;
        }

        .filter-chip {
          flex-shrink: 0;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .tile {
          transition: none;
        }
      }
    `,
  ],
})
export class WhatIPlay {
  private readonly api = inject(ApiService);
  private readonly albionCatalog = inject(AlbionCatalogService);
  private readonly translate = inject(TranslateService);

  /** Inside another flow (the first-login tutorial): no profile header and no page title. */
  readonly embedded = input(false);

  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly saveState = signal<SaveState>('idle');
  private readonly catalog = signal<readonly OpenAlbionItem[]>([]);
  /** Declared, certified or locked weapons; a weapon with none of those is absent. */
  private readonly drafts = signal<readonly WeaponDraft[]>([]);
  private readonly brokenIcons = signal<ReadonlySet<string>>(new Set());

  protected readonly query = signal('');
  protected readonly filter = signal<PlayFilter>('all');

  private readonly options = computed(() => weaponOptionsFromCatalog(this.catalog()));
  protected readonly entries = computed(() => buildWeaponEntries(this.options(), this.drafts()));
  protected readonly summary = computed(() => summarizeWeaponDrafts(this.drafts()));

  protected readonly filterChips = computed<readonly { id: PlayFilter; label: string }[]>(() => {
    const present = new Set(this.entries().map((entry) => entry.family));
    return [
      { id: 'all', label: this.t('profile.play.filterAll') },
      { id: 'mine', label: this.t('profile.play.filterMine') },
      ...weaponFamilyOrder()
        .filter((family) => present.has(family))
        .map((family) => ({ id: family, label: this.t(this.familyLabel(family)) })),
    ];
  });

  protected readonly groups = computed(() => {
    const filter = this.filter();
    const visible = filterWeaponEntries(this.entries(), {
      query: this.query(),
      family: filter === 'all' || filter === 'mine' ? 'all' : filter,
      level: filter === 'mine' ? 'declared' : 'all',
    });
    return groupWeaponEntries(visible);
  });

  /** Bumped on every tap, so a save answer only replaces the list when nothing changed since. */
  private editVersion = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private inFlight = false;
  private queued = false;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      // Leaving the page flushes a pending change instead of dropping it.
      if (this.saveTimer !== undefined) {
        clearTimeout(this.saveTimer);
        void this.save();
      }
    });
    void this.load();
  }

  protected familyLabel(family: WeaponFamilyId): TranslationKey {
    return weaponFamilyLabelKey(family) as TranslationKey;
  }

  protected iconFor(weaponKey: string): string {
    return albionCombatIconUrl(weaponKey.replace(/^weapon:/, ''));
  }

  protected isIconBroken(weaponKey: string): boolean {
    return this.brokenIcons().has(weaponKey);
  }

  protected markIconBroken(weaponKey: string): void {
    this.brokenIcons.update((current) => new Set(current).add(weaponKey));
  }

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  /** Accessible name: the weapon, its state, and what a tap does next. */
  protected tileLabel(entry: WeaponEntry): string {
    if (entry.locked) {
      return `${entry.name}: ${this.t('weapons.lockedByOfficer')}`;
    }
    const state =
      entry.proficiency === 'main'
        ? this.t('profile.play.main')
        : entry.proficiency === 'basic'
          ? this.t('profile.play.canPlay')
          : this.t('profile.play.notPlayed');
    const next = nextProficiency(entry.proficiency);
    const action =
      next === 'main'
        ? this.t('profile.play.tapMain')
        : next === 'basic'
          ? this.t('profile.play.tapCanPlay')
          : this.t('profile.play.tapClear');
    const approved = entry.certified ? `, ${this.t('profile.play.approved')}` : '';
    return `${entry.name}: ${state}${approved}. ${action}`;
  }

  /** One tap moves a weapon to its next state and schedules a save. */
  protected cycle(entry: WeaponEntry): void {
    if (entry.locked) return;
    const next = nextProficiency(entry.proficiency);
    this.drafts.update((current) => {
      const existing = current.find((draft) => draft.weapon_key === entry.key);
      const updated: WeaponDraft = {
        weapon_key: entry.key,
        weapon_name: existing?.weapon_name ?? entry.name,
        proficiency: next,
        locked: false,
        certified: existing?.certified ?? false,
        certified_by_name: existing?.certified_by_name ?? null,
      };
      const rest = current.filter((draft) => draft.weapon_key !== entry.key);
      return next === null && !updated.certified ? rest : [...rest, updated];
    });
    this.editVersion += 1;
    this.saveState.set('pending');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), SAVE_DELAY_MS);
  }

  protected saveNow(): void {
    clearTimeout(this.saveTimer);
    void this.save();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const [rows, catalog] = await Promise.all([
        firstValueFrom(this.api.get<UserWeapon[]>('api/users/me/weapons')),
        this.albionCatalog.load(),
      ]);
      this.catalog.set(catalog);
      this.drafts.set(draftsFromWeapons(Array.isArray(rows) ? rows : []));
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  /** Saves the whole list (the API only replaces it); a tap during a save queues one more. */
  private async save(): Promise<void> {
    this.saveTimer = undefined;
    if (this.inFlight) {
      this.queued = true;
      return;
    }
    this.inFlight = true;
    this.saveState.set('saving');
    const version = this.editVersion;
    try {
      const body = updateMyWeaponsRequest(sortWeaponDrafts(this.drafts()));
      const rows = await firstValueFrom(this.api.put<UserWeapon[]>('api/users/me/weapons', body));
      if (version === this.editVersion && Array.isArray(rows)) {
        this.drafts.set(draftsFromWeapons(rows));
      }
      this.saveState.set(version === this.editVersion ? 'saved' : 'pending');
    } catch {
      this.saveState.set('error');
      this.queued = false;
    } finally {
      this.inFlight = false;
    }
    if (this.queued || (this.saveState() === 'pending' && this.saveTimer === undefined)) {
      this.queued = false;
      void this.save();
    }
  }
}
