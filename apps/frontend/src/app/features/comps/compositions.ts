import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { CompCategoryView, CompDetail, CompSummary } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { CompCategories } from './comp-categories';
import { CompCreateDialog } from './comp-create-dialog';
import { CompsList } from './comps-list';

type View = 'list' | 'categories';

/**
 * The compositions page (`/comps`): the page header with its one primary action (New
 * composition), the card grid ({@link CompsList}) and the New composition dialog. Managing
 * categories (the "styles" the pills filter by) and a manual refresh live in the header's overflow
 * menu; categories open in place of the grid with a way back.
 *
 * A created composition opens straight in the editor (`/comps/:id?edit=1`) so its seats can be
 * filled.
 */
@Component({
  selector: 'app-compositions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CompCategories, CompCreateDialog, CompsList, Icon, PageHeader],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
      color: var(--color-text);
    }
    .cp-back {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      align-self: flex-start;
      padding: 0;
      border: 0;
      background: none;
      color: var(--color-text-secondary);
      font: inherit;
      font-size: 0.9375rem;
      font-weight: 500;
      cursor: pointer;
    }
    .cp-back:hover {
      color: var(--color-text);
    }
    .cp-back:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 3px;
      border-radius: var(--radius-sm);
    }
  `,
  template: `
    <app-page-header
      [title]="view() === 'categories' ? t('comps.compCategories') : t('comps.title')"
      [subtitle]="t('compCards.subtitle')"
      [menuItems]="menuItems()"
      [menuLabel]="t('entityHeader.moreActions')"
      (menuSelect)="onMenu($event)"
    >
      @if (view() === 'list' && canCreate()) {
        <button type="button" class="btn btn--primary" (click)="openCreate()">
          <app-icon name="plus" size="1rem" />
          {{ t('compCards.new') }}
        </button>
      }
      @if (view() === 'categories' && canCreateCategory()) {
        <button type="button" class="btn btn--primary" (click)="categoriesView()?.openCreate()">
          <app-icon name="plus" size="1rem" />
          {{ t('comps.createCategory') }}
        </button>
      }
    </app-page-header>

    @if (view() === 'categories') {
      <button type="button" class="cp-back" (click)="view.set('list')">
        <app-icon name="chevron-left" size="1rem" />
        {{ t('comps.title') }}
      </button>
    }

    <div [hidden]="view() !== 'list'">
      <app-comps-list
        [categories]="categories()"
        (createRequested)="openCreate()"
        (variantRequested)="openVariant($event)"
      />
    </div>
    <div [hidden]="view() !== 'categories'">
      <app-comp-categories
        kind="comp"
        [categories]="categories()"
        [loading]="categoriesLoading()"
        [failed]="categoriesFailed()"
        (changed)="loadCategories()"
        (retry)="loadCategories()"
      />
    </div>

    @if (createOpen()) {
      <app-comp-create-dialog
        [categories]="categories()"
        [parent]="variantParent()"
        (created)="onCreated($event)"
        (closed)="closeCreate()"
      />
    }
  `,
})
export class Compositions {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);

  private readonly list = viewChild(CompsList);
  protected readonly categoriesView = viewChild(CompCategories);

  protected readonly view = signal<View>('list');
  protected readonly createOpen = signal(false);
  /** Set when the create dialog opens as "New variant of this composition". */
  protected readonly variantParent = signal<CompSummary | null>(null);
  protected readonly categoriesLoading = signal(true);
  protected readonly categoriesFailed = signal(false);
  protected readonly categories = signal<readonly CompCategoryView[]>([]);

  protected readonly canCreate = computed(() => this.auth.hasPermission('comps.comps.create'));
  protected readonly canCreateCategory = computed(() =>
    this.auth.hasPermission('comps.comp_categories.create'),
  );

  protected readonly menuItems = computed<MenuItem[]>(() => [
    this.view() === 'list'
      ? { id: 'categories', label: this.t('compCards.manageCategories') }
      : { id: 'list', label: this.t('comps.title') },
    { id: 'refresh', label: this.t('common.refreshNow'), disabled: this.categoriesLoading() },
  ]);

  constructor() {
    void this.loadCategories();
  }

  protected onMenu(id: string): void {
    switch (id) {
      case 'categories':
        this.view.set('categories');
        break;
      case 'list':
        this.view.set('list');
        break;
      case 'refresh':
        void this.refreshNow();
        break;
    }
  }

  protected openCreate(): void {
    this.variantParent.set(null);
    this.createOpen.set(true);
  }

  protected openVariant(parent: CompSummary): void {
    this.variantParent.set(parent);
    this.createOpen.set(true);
  }

  protected closeCreate(): void {
    this.createOpen.set(false);
    this.variantParent.set(null);
  }

  /** Opens the new composition in the editor; the list reloads for when the officer comes back. */
  protected async onCreated(created: CompDetail): Promise<void> {
    this.closeCreate();
    void this.list()?.reload();
    await this.router.navigate(['/comps', created.id], { queryParams: { edit: 1 } });
  }

  protected async refreshNow(): Promise<void> {
    await Promise.all([this.loadCategories(), this.list()?.reload()]);
  }

  protected async loadCategories(): Promise<void> {
    this.categoriesLoading.set(true);
    this.categoriesFailed.set(false);
    try {
      this.categories.set(
        await firstValueFrom(this.api.get<CompCategoryView[]>('api/comps/comp-categories')),
      );
    } catch {
      this.categoriesFailed.set(true);
    } finally {
      this.categoriesLoading.set(false);
    }
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
