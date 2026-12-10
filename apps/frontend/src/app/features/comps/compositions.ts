import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { CompCategoryView, CompSummary } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { CompCategories } from './comp-categories';
import { CompsList } from './comps-list';

type View = 'list' | 'categories';

/**
 * The compositions page (`/comps`): the page header with its one primary action (New
 * composition, which opens the `/comps/new` page) and the card grid ({@link CompsList}); a card's
 * "New variant" opens the same page with `?parent=<id>`. Managing categories (the "styles" the
 * pills filter by) and a manual refresh live in the header's overflow menu; categories open in
 * place of the grid with a way back.
 */
@Component({
  selector: 'app-compositions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, CompCategories, CompsList, Icon, PageHeader],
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
        <a class="btn btn--primary" routerLink="/comps/new">
          <app-icon name="plus" size="1rem" />
          {{ t('compCards.new') }}
        </a>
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

  /** New composition is a page of its own (`/comps/new`). */
  protected openCreate(): void {
    void this.router.navigate(['/comps/new']);
  }

  /** "New variant of X" opens the same page with the parent chosen. */
  protected openVariant(parent: CompSummary): void {
    void this.router.navigate(['/comps/new'], { queryParams: { parent: parent.id } });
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
