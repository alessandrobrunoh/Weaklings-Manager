import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { BuildCategoryView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { BuildsList } from './builds-list';
import { CompCategories } from './comp-categories';

type View = 'builds' | 'categories';

/**
 * The Builds page (`/builds`): header, the card grid, and build category management.
 *
 * "New build" opens the `/builds/new` page. Categories are managed in place (a secondary view the
 * header's overflow menu opens), because they feed both the list's category filter and the New
 * build page.
 */
@Component({
  selector: 'app-builds',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, BuildsList, CompCategories, Icon, PageHeader],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .bp-cat-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-bottom: 1rem;
    }
    .bp-cat-head h2 {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 700;
    }
    .bp-cat-actions {
      display: flex;
      gap: 0.5rem;
    }
  `,
  template: `
    <app-page-header
      [title]="t('comps.builds')"
      [subtitle]="t('buildsList.subtitle')"
      [menuItems]="menuItems()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onMenu($event)"
    >
      @if (canCreate()) {
        <a class="btn btn--soft" routerLink="/builds/new">
          <app-icon name="plus" size="1rem" />
          {{ t('comps.createBuild') }}
        </a>
      }
    </app-page-header>

    <div [hidden]="view() !== 'builds'">
      <app-builds-list [categories]="categories()" (createRequested)="openCreate()" />
    </div>

    @if (view() === 'categories') {
      <section aria-labelledby="bp-cat-title">
        <div class="bp-cat-head">
          <h2 id="bp-cat-title">{{ t('comps.buildCategories') }}</h2>
          <div class="bp-cat-actions">
            @if (canCreateCategory()) {
              <button type="button" class="btn btn--soft btn--sm" (click)="categoriesView()?.openCreate()">
                <app-icon name="plus" size="0.875rem" />
                {{ t('comps.createCategory') }}
              </button>
            }
            <button type="button" class="btn btn--ghost btn--sm" (click)="view.set('builds')">
              {{ t('buildsList.categoriesDone') }}
            </button>
          </div>
        </div>
        <app-comp-categories
          kind="build"
          [categories]="categories()"
          [loading]="categoriesLoading()"
          [failed]="categoriesFailed()"
          (changed)="loadCategories()"
          (retry)="loadCategories()"
        />
      </section>
    }
  `,
})
export class Builds {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);

  private readonly list = viewChild(BuildsList);
  protected readonly categoriesView = viewChild(CompCategories);

  protected readonly view = signal<View>('builds');
  protected readonly categories = signal<readonly BuildCategoryView[]>([]);
  protected readonly categoriesLoading = signal(true);
  protected readonly categoriesFailed = signal(false);

  protected readonly canCreate = computed(() => this.auth.hasPermission('comps.builds.create'));
  protected readonly canCreateCategory = computed(() => this.auth.hasPermission('comps.build_categories.create'));
  private readonly canManageCategories = computed(
    () =>
      this.canCreateCategory() ||
      this.auth.hasPermission('comps.build_categories.edit') ||
      this.auth.hasPermission('comps.build_categories.delete'),
  );

  protected readonly menuItems = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [{ id: 'refresh', label: this.t('common.refreshNow') }];
    if (this.canManageCategories() && this.view() === 'builds') {
      items.push({ id: 'categories', label: this.t('buildsList.manageCategories') });
    }
    return items;
  });

  constructor() {
    void this.loadCategories();
  }

  protected onMenu(id: string): void {
    if (id === 'refresh') {
      void Promise.all([this.loadCategories(), this.list()?.reload()]);
    } else if (id === 'categories') {
      this.view.set('categories');
    }
  }

  protected openCreate(): void {
    void this.router.navigate(['/builds/new']);
  }

  protected async loadCategories(): Promise<void> {
    this.categoriesLoading.set(true);
    this.categoriesFailed.set(false);
    try {
      this.categories.set(await firstValueFrom(this.api.get<BuildCategoryView[]>('api/comps/build-categories')));
    } catch {
      this.categoriesFailed.set(true);
    } finally {
      this.categoriesLoading.set(false);
    }
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
