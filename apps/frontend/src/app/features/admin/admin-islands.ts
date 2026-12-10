import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  CreateIslandRequest,
  SplitIsland,
  SplitIslandCity,
  SplitKpiSummary,
  SplitLocationKind,
  UpdateIslandRequest,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { AdminActivityIcon } from './admin-activity-icon';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import {
  groupIslandsBySourceGuild,
  type SourceGuildIslandGroup,
} from './group-islands-by-source-guild';
import { ISLAND_CITIES, locationFee, locationKind, locationPlace } from '../splits/split-location';

/**
 * Location catalog: city islands and hideouts, with the loot tabs used when locating splits.
 * The kind picks the guild fee of the splits stored there.
 *
 * Members pick a location on the splits page; admins maintain the catalog here
 * (guild tenants). Alliance tenants see the islands synced from each member guild,
 * grouped by source guild, read-only. Create uses the shared native `<dialog>`
 * shell so focus, Esc, and light-dismiss stay with the browser.
 */
@Component({
  selector: 'app-admin-islands',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AdminActivityIcon, Dialog, EmptyState, ErrorState, Icon, Loading, Menu, PageHeader, RouterLink, Select],
  styles: [
    COMPACT_FEATURE_STYLES,
    ADMIN_ACTIVITY_STYLES,
    `
      .location-list {
        display: grid;
        gap: 1rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .location {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        grid-template-areas:
          'badge name menu'
          'extra extra extra';
        align-items: center;
        gap: 1rem 1.25rem;
        padding: 1.25rem 1.5rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }
      .location > .act-badge {
        grid-area: badge;
      }
      .location > .act-tile__body {
        grid-area: name;
      }
      .location__name {
        color: var(--color-text);
        font-size: 1.0625rem;
        font-weight: 700;
        text-decoration: none;
        overflow-wrap: anywhere;
      }
      .location__name:hover {
        text-decoration: underline;
      }
      .location__name:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
        border-radius: var(--radius-sm);
      }
      .location__extra {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem 2.5rem;
        grid-area: extra;
        min-width: 0;
      }
      .location__fee {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
      }
      .location__fee-value {
        min-width: 5rem;
        padding: 0.5rem 0.875rem;
        border-radius: var(--radius-md);
        background: var(--color-surface-2);
        color: var(--color-text);
        font-size: 0.875rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      .location__tabs {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .location__add-tab {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        color: var(--color-text-tertiary);
        font-size: 0.75rem;
        font-weight: 600;
        text-decoration: none;
      }
      .location__add-tab:hover {
        color: var(--color-text);
      }
      .location__menu {
        grid-area: menu;
      }
      @media (min-width: 64rem) {
        .location {
          grid-template-columns: auto minmax(12rem, 1fr) minmax(0, 1.4fr) auto;
          grid-template-areas: 'badge name extra menu';
        }
      }
      @media (max-width: 640px) {
        .location {
          padding: 1rem;
        }
      }
    `,
  ],
  template: `
    <app-page-header [title]="t('admin.islands.title')" [subtitle]="pageSubtitle()">
      @if (canMutateCatalog()) {
        <button type="button" class="btn btn--primary" (click)="openCreate()">
          <app-icon name="plus" size="1.125rem" />
          {{ t('admin.islands.create') }}
        </button>
      }
    </app-page-header>

    <div class="act-stack">
      @if (!canMutateCatalog()) {
        <p class="hint">{{ t('admin.islands.readonlyHint') }}</p>
      }

      @if (loading()) {
        <app-loading variant="table" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else if (islands().length === 0) {
        <app-empty-state icon="swords" [message]="t(emptyLabel())" />
      } @else {
        @for (group of displayGroups(); track group.sourceGuildTenantId ?? 'unknown') {
          <section class="act-section" [attr.aria-label]="group.sourceGuildName ?? t('admin.islands.title')">
            @if (!canMutateCatalog()) {
              <h2 class="section-title">
                {{ group.sourceGuildName ?? t('admin.islands.unknownGuild') }}
              </h2>
            }
            <ul class="location-list">
              @for (island of group.items; track island.id) {
                <li class="location">
                  <span
                    [class]="isHideout(island) ? 'act-badge act-badge--square act-tone-special' : 'act-badge act-badge--square act-tone-info'">
                    <app-admin-activity-icon [name]="isHideout(island) ? 'castle' : 'building'" size="1.25rem" />
                  </span>
                  <div class="act-tile__body">
                    <a class="location__name" [routerLink]="['/admin/islands', island.id]">
                      {{ titleLabel(island) }}
                    </a>
                    <p class="act-tile__sub">{{ kindLabel(island) }}</p>
                  </div>
                  <div class="location__extra">
                    @if (feeFor(island); as fee) {
                      <span class="location__fee">
                        <span class="act-unit">{{ t('admin.islands.fee') }}</span>
                        <span class="location__fee-value">{{ fee }}%</span>
                      </span>
                    }
                    <ul class="location__tabs" [attr.aria-label]="t('admin.islands.tabs')">
                      @for (tab of island.tabs; track tab.id) {
                        <li class="act-tag act-tone-neutral">{{ tab.name }}</li>
                      }
                      @if (canMutateCatalog()) {
                        <li>
                          <a class="location__add-tab" [routerLink]="['/admin/islands', island.id]"
                            [attr.aria-label]="t('admin.islands.addTab') + ' · ' + island.name">
                            <app-icon name="plus" size="0.75rem" />
                            {{ t('admin.islands.addTab') }}
                          </a>
                        </li>
                      }
                    </ul>
                  </div>
                  @if (canMutateCatalog()) {
                    <div class="location__menu">
                      <app-menu
                        [items]="rowMenuItems()"
                        [label]="t('common.actions') + ' · ' + island.name"
                        align="end"
                        (itemSelect)="onRowMenu(island, $event)"
                      />
                    </div>
                  }
                </li>
              }
            </ul>
          </section>
        }
      }
    </div>

    @if (createOpen()) {
      <app-dialog [title]="t('admin.islands.create')" (closed)="closeCreate()">
        <form id="create-island-form" class="grid gap-4" (submit)="onCreateIsland($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <div>
            <label class="label" for="create-island-kind">{{ t('admin.islands.kind') }}</label>
            <app-select
              inputId="create-island-kind"
              ariaDescribedBy="create-island-kind-hint"
              [options]="kindOptions()"
              [value]="newIslandKind()"
              (valueChange)="onNewIslandKind($event)"
            />
            <span id="create-island-kind-hint" class="hint mt-1 block">{{ t('admin.islands.kindHint') }}</span>
          </div>
          @if (newIslandKind() === 'city') {
            <div>
              <label class="label" for="create-island-city">{{ t('admin.islands.location') }}</label>
              <app-select
                inputId="create-island-city"
                [options]="cityOptions()"
                [value]="newIslandCity()"
                (valueChange)="onNewIslandCity($event)"
              />
            </div>
          } @else {
            <label>
              <span class="label">{{ t('admin.islands.zone') }}</span>
              <input
                class="input"
                type="text"
                maxlength="80"
                [value]="newIslandZone()"
                (input)="onNewIslandZone($event)"
              />
            </label>
          }
          <label>
            <span class="label">{{ t('admin.islands.island') }} <span style="color: var(--color-error)" aria-hidden="true">*</span></span>
            <input
              class="input"
              type="text"
              required
              autofocus
              [value]="newIslandName()"
              (input)="onNewIslandName($event)"
            />
          </label>
          <label>
            <span class="label">{{ t('admin.islands.tabs') }} <span style="color: var(--color-error)" aria-hidden="true">*</span></span>
            <input
              class="input"
              type="text"
              required
              [value]="newIslandTabs()"
              (input)="onNewIslandTabs($event)"
              [attr.placeholder]="t('admin.islands.tabsPlaceholder')"
            />
            <span class="hint mt-1 block">{{ t('admin.islands.tabsHint') }}</span>
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeCreate()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="create-island-form"
            [disabled]="catalogSaving()"
          >
            {{ t('admin.islands.create') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (editTarget(); as island) {
      <app-dialog [title]="t('admin.islands.editTitle')" size="sm" (closed)="closeEdit()">
        <form id="edit-island-form" class="grid gap-4" (submit)="onEditIsland($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <div class="block">
            <label class="label" for="edit-island-kind">{{ t('admin.islands.kind') }}</label>
            <app-select
              inputId="edit-island-kind"
              [options]="kindOptions()"
              [value]="editIslandKind()"
              (valueChange)="onEditIslandKind($event)"
            />
          </div>
          @if (editIslandKind() === 'city') {
            <div class="block">
              <label class="label" for="edit-island-city">{{ t('admin.islands.location') }}</label>
              <app-select
                inputId="edit-island-city"
                [options]="cityOptions()"
                [value]="editIslandCity()"
                (valueChange)="onEditIslandCity($event)"
              />
            </div>
          } @else {
            <label class="block">
              <span class="label">{{ t('admin.islands.zone') }}</span>
              <input
                class="input"
                type="text"
                maxlength="80"
                [value]="editIslandZone()"
                (input)="onEditIslandZone($event)"
              />
            </label>
          }
          <label class="block">
            <span class="label">{{ t('admin.islands.island') }} <span style="color: var(--color-error)" aria-hidden="true">*</span></span>
            <input
              class="input"
              type="text"
              required
              autofocus
              [value]="editIslandName()"
              (input)="onEditIslandName($event)"
            />
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeEdit()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="edit-island-form"
            [disabled]="editSaving()"
          >
            {{ editSaving() ? t('common.loading') : t('admin.islands.save') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (deleteTarget(); as island) {
      <app-dialog [title]="t('common.delete')" size="sm" (closed)="deleteTarget.set(null)">
        <p>{{ t('common.confirm') }}</p>
        <p class="mt-2 font-medium">{{ placeLabel(island) }} · {{ island.name }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="deleteTarget.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--danger" (click)="confirmDelete()">
            {{ t('common.delete') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminIslands {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly islandCities = ISLAND_CITIES;
  protected readonly kindOptions = computed<SelectOption[]>(() => [
    { value: 'city', label: this.t('splits.kind.city') },
    { value: 'hideout', label: this.t('splits.kind.hideout') },
  ]);
  protected readonly cityOptions = computed<SelectOption[]>(() =>
    this.islandCities.map((city) => ({ value: city, label: this.cityLabel(city) })),
  );
  protected readonly islands = signal<SplitIsland[]>([]);
  protected readonly canMutateCatalog = computed(
    () => this.auth.profile()?.tenant_kind !== 'alliance',
  );
  protected readonly pageSubtitle = computed(() =>
    this.canMutateCatalog() ? this.t('admin.islands.hint') : this.t('admin.islands.allianceHint'),
  );
  protected readonly emptyLabel = computed<TranslationKey>(() =>
    this.canMutateCatalog() ? 'admin.islands.empty' : 'admin.islands.allianceEmpty',
  );
  protected readonly displayGroups = computed<readonly SourceGuildIslandGroup<SplitIsland>[]>(() => {
    const islands = this.islands();
    if (this.canMutateCatalog() || islands.length === 0) {
      return [{ sourceGuildTenantId: null, sourceGuildName: null, items: islands }];
    }
    return groupIslandsBySourceGuild(islands);
  });
  /** Guild fees per location kind (`api/splits/summary`); null until loaded or when unavailable. */
  protected readonly feeSummary = signal<SplitKpiSummary | null>(null);
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly catalogSaving = signal(false);
  protected readonly deletingId = signal<number | null>(null);
  protected readonly createOpen = signal(false);
  protected readonly deleteTarget = signal<SplitIsland | null>(null);
  protected readonly editTarget = signal<SplitIsland | null>(null);
  protected readonly editIslandKind = signal<SplitLocationKind>('city');
  protected readonly editIslandCity = signal<SplitIslandCity>('lymhurst');
  protected readonly editIslandZone = signal('');
  protected readonly editIslandName = signal('');
  protected readonly editSaving = signal(false);
  protected readonly newIslandKind = signal<SplitLocationKind>('city');
  protected readonly newIslandZone = signal('');
  protected readonly newIslandCity = signal<SplitIslandCity>('lymhurst');
  protected readonly newIslandName = signal('');
  protected readonly newIslandTabs = signal('');

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected readonly rowMenuItems = computed<readonly MenuItem[]>(() => [
    { id: 'edit', label: this.t('common.edit') },
    { id: 'open', label: this.t('admin.islands.detail.viewDetails') },
    {
      id: 'delete',
      label: this.t('common.delete'),
      danger: true,
      separatorBefore: true,
      disabled: this.deletingId() !== null,
    },
  ]);

  constructor() {
    void this.load();
    void this.loadFees();
  }

  protected isHideout(island: SplitIsland): boolean {
    return locationKind(island) === 'hideout';
  }

  /** `Fort Sterling · Guild Island` for a city, `Weaklings HO · Mists` for a hideout. */
  protected titleLabel(island: SplitIsland): string {
    if (this.isHideout(island)) {
      const zone = island.zone?.trim();
      return zone ? `${island.name} · ${zone}` : island.name;
    }
    return island.city ? `${this.cityLabel(island.city)} · ${island.name}` : island.name;
  }

  protected kindLabel(island: SplitIsland): string {
    return this.t(this.isHideout(island) ? 'splits.kind.hideout' : 'splits.kind.city');
  }

  /** The guild fee splits stored at this kind of location take; set in the guild's settings. */
  protected feeFor(island: SplitIsland): string | null {
    return locationFee(this.feeSummary(), locationKind(island));
  }

  private async loadFees(): Promise<void> {
    try {
      const summary = await firstValueFrom(this.api.get<SplitKpiSummary>('api/splits/summary'));
      this.feeSummary.set(summary && !Array.isArray(summary) ? summary : null);
    } catch {
      // The fee is informative; locations still render without it.
    }
  }

  protected cityLabel(city: SplitIslandCity): string {
    return this.t(`splits.city.${city}` as TranslationKey);
  }

  protected placeLabel(island: SplitIsland): string {
    return locationPlace(this.t, island);
  }

  protected onNewIslandKind(value: string): void {
    this.newIslandKind.set(value as SplitLocationKind);
  }

  protected onNewIslandZone(event: Event): void {
    this.newIslandZone.set((event.target as HTMLInputElement).value);
  }

  protected onEditIslandKind(value: string): void {
    this.editIslandKind.set(value as SplitLocationKind);
  }

  protected onEditIslandZone(event: Event): void {
    this.editIslandZone.set((event.target as HTMLInputElement).value);
  }

  protected openIsland(row: SplitIsland): void {
    void this.router.navigate(['/admin/islands', row.id]);
  }

  protected openCreate(): void {
    if (!this.canMutateCatalog()) {
      return;
    }
    this.newIslandKind.set('city');
    this.newIslandZone.set('');
    this.newIslandCity.set('lymhurst');
    this.newIslandName.set('');
    this.newIslandTabs.set('');
    this.createOpen.set(true);
  }

  protected closeCreate(): void {
    this.createOpen.set(false);
  }

  protected openEdit(island: SplitIsland): void {
    if (!this.canMutateCatalog()) {
      return;
    }
    this.editTarget.set(island);
    this.editIslandKind.set(locationKind(island));
    this.editIslandCity.set(island.city ?? 'lymhurst');
    this.editIslandZone.set(island.zone ?? '');
    this.editIslandName.set(island.name);
  }

  protected closeEdit(): void {
    this.editTarget.set(null);
  }

  protected onRowMenu(island: SplitIsland, id: string): void {
    if (id === 'edit') {
      this.openEdit(island);
    } else if (id === 'open') {
      this.openIsland(island);
    } else if (id === 'delete') {
      this.askDelete(island);
    }
  }

  protected onEditIslandCity(value: string): void {
    this.editIslandCity.set(value as SplitIslandCity);
  }

  protected onEditIslandName(event: Event): void {
    this.editIslandName.set((event.target as HTMLInputElement).value);
  }

  protected async onEditIsland(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!this.canMutateCatalog()) {
      return;
    }
    const island = this.editTarget();
    if (!island) {
      return;
    }
    const name = this.editIslandName().trim();
    const kind = this.editIslandKind();
    if (!name) {
      this.toasts.error(this.t('validation.required'));
      return;
    }
    this.editSaving.set(true);
    try {
      const payload: UpdateIslandRequest =
        kind === 'city'
          ? { name, kind, city: this.editIslandCity() }
          : { name, kind, zone: this.editIslandZone().trim() };
      await firstValueFrom(
        this.api.patch<SplitIsland>(`api/splits/islands/${island.id}`, payload),
      );
      this.closeEdit();
      await this.refresh();
      this.toasts.success(this.t('admin.islands.updated'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.editSaving.set(false);
    }
  }

  protected onNewIslandCity(value: string): void {
    this.newIslandCity.set(value as SplitIslandCity);
  }

  protected onNewIslandName(event: Event): void {
    this.newIslandName.set((event.target as HTMLInputElement).value);
  }

  protected onNewIslandTabs(event: Event): void {
    this.newIslandTabs.set((event.target as HTMLInputElement).value);
  }

  protected async onCreateIsland(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!this.canMutateCatalog()) {
      return;
    }
    const name = this.newIslandName().trim();
    const tabs = this.newIslandTabs()
      .split(',')
      .map((tab) => tab.trim())
      .filter((tab) => tab.length > 0);
    if (!name || tabs.length === 0) {
      this.toasts.error(this.t('validation.required'));
      return;
    }
    this.catalogSaving.set(true);
    try {
      const kind = this.newIslandKind();
      const payload: CreateIslandRequest =
        kind === 'city'
          ? { name, kind, city: this.newIslandCity(), tabs }
          : { name, kind, zone: this.newIslandZone().trim(), tabs };
      await firstValueFrom(this.api.post<SplitIsland>('api/splits/islands', payload));
      this.closeCreate();
      await this.refresh();
      this.toasts.success(this.t('admin.islands.created'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.catalogSaving.set(false);
    }
  }

  protected askDelete(island: SplitIsland): void {
    if (!this.canMutateCatalog()) {
      return;
    }
    this.deleteTarget.set(island);
  }

  protected async confirmDelete(): Promise<void> {
    if (!this.canMutateCatalog()) {
      return;
    }
    const island = this.deleteTarget();
    this.deleteTarget.set(null);
    if (!island) {
      return;
    }
    const islandId = island.id;
    this.deletingId.set(islandId);
    try {
      await firstValueFrom(this.api.delete(`api/splits/islands/${islandId}`));
      await this.refresh();
      this.toasts.success(this.t('admin.islands.deleted'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.deletingId.set(null);
    }
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const islands = await firstValueFrom(this.api.get<SplitIsland[]>('api/splits/islands'));
      this.islands.set(islands);
    } catch (error) {
      this.loadFailed.set(true);
      this.islands.set([]);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.loading.set(false);
    }
  }
}
