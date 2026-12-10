import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
  viewChild,
  type OnInit,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { BuildCategoryView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { BuildCreateDialog } from './build-create-dialog';
import { BuildsList } from './builds-list';
import { CompCategories } from './comp-categories';

type TabId = 'list' | 'categories';

/**
 * Builds workspace shell (`/builds`, through `Builds`).
 *
 * It owns the header (refresh, the create action of the current tab), the build categories (they
 * feed the filters and the create flow) and the open create dialog. The list lives in
 * `BuildsList`, the categories table in `CompCategories`, the create flow in `BuildCreateDialog`.
 * Compositions used to share this shell; they now have their own page, `Compositions`.
 *
 * The list stays mounted (only hidden) when the Categories tab is open, so filters and scroll
 * survive a visit to the other tab.
 */
@Component({
  selector: 'app-comps',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BuildCreateDialog, BuildsList, CompCategories, Icon, PageHeader, PageStack, Tabs],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
  `,
  template: `
    <app-page-header [title]="t('comps.builds')" [subtitle]="t('comps.subtitle')">
      <button
        type="button"
        class="btn btn--outline btn--sm"
        [disabled]="categoriesLoading()"
        (click)="refreshNow()"
      >
        <app-icon name="refresh" size="0.875rem" />
        {{ t('common.refreshNow') }}
      </button>

      @if (canCreateCurrent()) {
        <button type="button" class="btn btn--primary btn--sm" (click)="openCreate()">
          <app-icon name="plus" size="0.875rem" />
          {{ createButtonLabel() }}
        </button>
      }
      <app-tabs
        pageTabs
        [options]="tabOptions()"
        [active]="tab()"
        (activeChange)="switchTab($event)"
      />
    </app-page-header>

    <app-page-stack>
      <div [hidden]="tab() !== 'list'">
        <app-builds-list [categories]="buildCategories()" (createRequested)="openCreate()" />
      </div>
      <div [hidden]="tab() !== 'categories'">
        <app-comp-categories
          kind="build"
          [categories]="buildCategories()"
          [loading]="categoriesLoading()"
          [failed]="categoriesFailed()"
          (changed)="loadCategories()"
          (retry)="loadCategories()"
        />
      </div>
    </app-page-stack>

    @if (createOpen()) {
      <app-build-create-dialog
        [categories]="buildCategories()"
        (created)="onCreated()"
        (closed)="closeCreate()"
      />
    }
  `,
})
export class Comps implements OnInit {
  /** Kept for the `Builds` wrapper (`page="builds"`); builds is the only workspace left here. */
  readonly page = input<'builds'>('builds');

  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);

  private readonly buildsList = viewChild(BuildsList);
  private readonly categoriesTab = viewChild(CompCategories);

  protected readonly tab = signal<TabId>('list');
  protected readonly createOpen = signal(false);
  protected readonly categoriesLoading = signal(true);
  protected readonly categoriesFailed = signal(false);
  protected readonly buildCategories = signal<readonly BuildCategoryView[]>([]);

  protected readonly tabOptions = computed<TabOption[]>(() => [
    { id: 'list', label: this.t('comps.builds') },
    { id: 'categories', label: this.t('comps.buildCategories') },
  ]);

  protected readonly canCreateCurrent = computed(() =>
    this.auth.hasPermission(
      this.tab() === 'categories' ? 'comps.build_categories.create' : 'comps.builds.create',
    ),
  );

  ngOnInit(): void {
    void this.loadCategories();
  }

  protected createButtonLabel(): string {
    return this.t(this.tab() === 'categories' ? 'comps.createCategory' : 'comps.createBuild');
  }

  protected switchTab(next: string): void {
    if (next === 'list' || next === 'categories') {
      this.tab.set(next);
    }
  }

  protected openCreate(): void {
    if (this.tab() === 'categories') {
      this.categoriesTab()?.openCreate();
      return;
    }
    this.createOpen.set(true);
  }

  protected closeCreate(): void {
    this.createOpen.set(false);
  }

  protected onCreated(): void {
    this.closeCreate();
    void this.buildsList()?.reload();
  }

  protected async refreshNow(): Promise<void> {
    await Promise.all([this.loadCategories(), this.buildsList()?.reload()]);
  }

  protected async loadCategories(): Promise<void> {
    this.categoriesLoading.set(true);
    this.categoriesFailed.set(false);
    try {
      this.buildCategories.set(
        await firstValueFrom(this.api.get<BuildCategoryView[]>('api/comps/build-categories')),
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
