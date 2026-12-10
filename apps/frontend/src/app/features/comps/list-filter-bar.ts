import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import type { BuildRole } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { OwnershipScopeToggle } from '../../shared/components/ownership-scope-toggle/ownership-scope-toggle';
import { BUILD_ROLES, roleLabelKey } from '../../shared/components/role-tag/role-tag';
import { Select, type SelectOption } from '../../shared/components/select/select';
import type { OwnershipScope } from '../../shared/data/ownership-scope';

let nextBarId = 0;

/** A category the bar can filter by. */
export interface FilterCategory {
  readonly id: number;
  readonly name: string;
}

/**
 * The comps / builds flavour of the shared {@link FilterBar}: the Mine / Everyone switch is the
 * primary slot; role, category, the archived switch and anything the list projects (composition
 * type, weapon family, grouping) are the facets. The component holds no filter state; the list
 * owns it and the bar reports changes.
 *
 * @example
 * ```html
 * <app-list-filter-bar
 *   [searchLabel]="t('buildsList.searchLabel')"
 *   [query]="query()"
 *   [categories]="categories()"
 *   [showRole]="true"
 *   (queryChange)="query.set($event)"
 * >
 *   <div class="filter-field">...an extra facet (an app-select)...</div>
 * </app-list-filter-bar>
 * ```
 */
@Component({
  selector: 'app-list-filter-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Checkbox, FilterBar, OwnershipScopeToggle, Select],
  styles: `
    :host {
      display: block;
    }
  `,
  template: `
    <app-filter-bar
      [searchLabel]="searchLabel()"
      [searchPlaceholder]="searchPlaceholder()"
      [query]="query()"
      [activeCount]="activeCount()"
      (queryChange)="queryChange.emit($event)"
      (clear)="clear.emit()"
    >
      <app-ownership-scope-toggle filterPrimary [scope]="scope()" (scopeChange)="scopeChange.emit($event)" />

      @if (showRole()) {
        <div class="filter-field">
          <span class="filter-field__label" [id]="ids.role">{{ t('common.role') }}</span>
          <app-select
            size="sm"
            [options]="roleOptions()"
            [value]="role() ?? ''"
            [ariaLabelledBy]="ids.role"
            (valueChange)="onRole($event)"
          />
        </div>
      }
      @if (showCategory()) {
        <div class="filter-field">
          <span class="filter-field__label" [id]="ids.category">{{ t('common.category') }}</span>
          <app-select
            size="sm"
            [options]="categoryOptions()"
            [value]="categoryId() === null ? '' : '' + categoryId()"
            [ariaLabelledBy]="ids.category"
            (valueChange)="onCategory($event)"
          />
        </div>
      }

      <ng-content />

      @if (canShowArchived()) {
        <app-checkbox
          class="filter-check"
          [inputId]="ids.archived"
          [label]="t('comps.showArchived')"
          [checked]="showArchived()"
          (checkedChange)="showArchivedChange.emit($event)"
        />
      }
    </app-filter-bar>
  `,
})
export class ListFilterBar {
  private readonly translate = inject(TranslateService);

  /** Accessible name of the search box (and of the whole search region). */
  readonly searchLabel = input.required<string>();
  readonly searchPlaceholder = input('');
  readonly query = input('');
  readonly scope = input<OwnershipScope>('mine');
  readonly categories = input<readonly FilterCategory[]>([]);
  readonly categoryId = input<number | null>(null);
  /** Whether the category facet is offered; off when the page shows category pills instead. */
  readonly showCategory = input(true);
  /** Whether the role facet is offered (builds yes, compositions no). */
  readonly showRole = input(false);
  readonly role = input<BuildRole | null>(null);
  /** Whether the caller may see the archive at all; hides the switch otherwise. */
  readonly canShowArchived = input(false);
  readonly showArchived = input(false);
  /** Filters in force inside the panel (including projected ones), for the badge and the clear button. */
  readonly activeCount = input(0);

  readonly queryChange = output<string>();
  readonly scopeChange = output<OwnershipScope>();
  readonly categoryIdChange = output<number | null>();
  readonly roleChange = output<BuildRole | null>();
  readonly showArchivedChange = output<boolean>();
  /** The officer asked to drop every filter. */
  readonly clear = output<void>();

  /** Ids for the facet labels, unique per bar instance. */
  protected readonly ids = (() => {
    const n = ++nextBarId;
    return { role: `lfb-${n}-role`, category: `lfb-${n}-category`, archived: `lfb-${n}-archived` };
  })();

  protected readonly roleOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return [
      { value: '', label: this.t('compsList.filters.allRoles') },
      ...BUILD_ROLES.map((role) => ({ value: role, label: this.t(roleLabelKey(role)) })),
    ];
  });

  protected readonly categoryOptions = computed<SelectOption[]>(() => {
    this.translate.dict();
    return [
      { value: '', label: this.t('comps.allCategories') },
      ...this.categories().map((category) => ({ value: String(category.id), label: category.name })),
    ];
  });

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected onRole(value: string): void {
    this.roleChange.emit(value ? (value as BuildRole) : null);
  }

  protected onCategory(value: string): void {
    this.categoryIdChange.emit(value ? Number(value) : null);
  }
}
