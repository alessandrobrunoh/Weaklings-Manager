import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../icon/icon';

let nextFilterBarId = 0;

/**
 * THE filter bar of the product: a labelled search box, an always-visible primary slot, and a
 * panel of facets that is inline on a wide screen and sits behind a "Filters (n)" button on a
 * phone, so the first result is not pushed below the fold.
 *
 * The bar holds no filter state. The page owns it and the bar reports changes: `queryChange` for
 * the search text, `clear` when the officer asks to drop every filter.
 *
 * Slots:
 * - `[filterPrimary]` - always visible, next to the search box: the Mine/Everyone switch, a status
 *   segmented control. Keep to one or two things.
 * - default content - the facets (`app-select`s, `app-checkbox`es). Wrap each select in
 *   `<div class="filter-field"><span class="filter-field__label" id="role-label">Role</span>`
 *   `<app-select size="sm" ariaLabelledBy="role-label" ...>` and use `app-checkbox` (or a
 *   `.switch`) for a toggle, never a native select or checkbox. They are laid out as a wrapping
 *   row and sit inside the collapsible panel on a phone.
 * - `[filterMore]` - optional advanced facets behind a "More filters" toggle, on their own full
 *   row. Set `hasMore` to show the toggle and `moreCount` to the facets in force there: the row
 *   starts open when that count is above zero, so a shared link never hides an active filter.
 *
 * @example
 * ```html
 * <app-filter-bar
 *   [searchLabel]="t('members.search')"
 *   [query]="query()"
 *   [activeCount]="activeFacets()"
 *   (queryChange)="query.set($event)"
 *   (clear)="reset()"
 * >
 *   <app-tabs filterPrimary variant="segmented" ... />
 *   <div class="filter-field">
 *     <span class="filter-field__label" id="role-label">Role</span>
 *     <app-select size="sm" ariaLabelledBy="role-label" [options]="roleOptions()" [value]="role()" (valueChange)="role.set($event)" />
 *   </div>
 * </app-filter-bar>
 * ```
 */
@Component({
  selector: 'app-filter-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  styles: `
    :host {
      display: block;
    }
    .fb {
      display: grid;
      gap: 0.625rem;
    }
    .fb__top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.75rem;
    }
    .fb__search {
      position: relative;
      flex: 1 1 14rem;
      max-width: 26rem;
      min-width: 0;
    }
    .fb__search-icon {
      position: absolute;
      inset-block: 0;
      inset-inline-start: 0.625rem;
      display: flex;
      align-items: center;
      color: var(--color-text-secondary);
      pointer-events: none;
    }
    .fb__input {
      width: 100%;
      padding-inline: 2rem;
    }
    .fb__clear {
      position: absolute;
      inset-block: 0;
      inset-inline-end: 0;
      display: grid;
      place-items: center;
      width: var(--control-h);
      border: 0;
      background: transparent;
      color: var(--color-text-secondary);
      cursor: pointer;
    }
    .fb__clear:hover {
      color: var(--color-text);
    }
    .fb__clear:focus-visible {
      outline: var(--focus-ring);
      outline-offset: -2px;
      border-radius: var(--radius-sm);
    }
    .fb__toggle {
      display: none;
    }
    .fb__panel {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.625rem 1rem;
    }
    .fb__more {
      display: none;
      flex-basis: 100%;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.625rem 1rem;
      padding-top: 0.625rem;
      border-top: 1px solid var(--color-border);
    }
    .fb__more--open {
      display: flex;
    }
    @media (min-width: 40.0625rem) {
      .fb {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 0.625rem 1rem;
      }
      .fb__top,
      .fb__panel {
        display: contents;
      }
      .fb__search {
        flex: 1 1 16rem;
        max-width: 22rem;
      }
    }
    @media (max-width: 40rem) {
      .fb__toggle {
        display: inline-flex;
      }
      .fb__panel {
        display: none;
        padding: 0.75rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface);
      }
      .fb__panel--open {
        display: grid;
        grid-template-columns: 1fr;
      }
      .fb__search {
        flex-basis: 100%;
        max-width: none;
      }
    }
  `,
  template: `
    <div class="fb" role="search" [attr.aria-label]="searchLabel()">
      <div class="fb__top">
        <label class="fb__search">
          <span class="sr-only">{{ searchLabel() }}</span>
          <span class="fb__search-icon"><app-icon name="search" size="0.875rem" /></span>
          <input
            type="text"
            inputmode="search"
            autocomplete="off"
            class="input fb__input"
            [placeholder]="searchPlaceholder()"
            [value]="query()"
            (input)="queryChange.emit($any($event.target).value)"
          />
          @if (query()) {
            <button
              type="button"
              class="fb__clear"
              [attr.aria-label]="t('ui.filters.clearSearch')"
              (click)="queryChange.emit('')"
            >
              <app-icon name="close" size="0.75rem" />
            </button>
          }
        </label>

        <ng-content select="[filterPrimary]" />

        <button
          type="button"
          class="btn btn--outline btn--sm fb__toggle"
          [attr.aria-expanded]="open()"
          [attr.aria-controls]="panelId"
          (click)="open.set(!open())"
        >
          <app-icon name="filter" size="0.875rem" />
          {{ toggleLabel() }}
        </button>
      </div>

      <div class="fb__panel" [class.fb__panel--open]="open()" [id]="panelId">
        <ng-content />

        @if (hasMore()) {
          <button
            type="button"
            class="btn btn--outline btn--sm fb__more-toggle"
            [attr.aria-expanded]="moreShown()"
            [attr.aria-controls]="moreId"
            (click)="moreOpen.set(!moreShown())"
          >
            <app-icon name="filter" size="0.875rem" />
            {{ moreLabel() }}
          </button>
        }

        @if (activeCount() > 0) {
          <button type="button" class="btn btn--ghost btn--sm" (click)="clear.emit()">
            {{ t('ui.filters.clear') }}
          </button>
        }

        <div class="fb__more" [class.fb__more--open]="hasMore() && moreShown()" [id]="moreId">
          <ng-content select="[filterMore]" />
        </div>
      </div>
    </div>
  `,
})
export class FilterBar {
  private readonly translate = inject(TranslateService);

  /** Accessible name of the search box (and of the whole search region). */
  readonly searchLabel = input.required<string>();
  readonly searchPlaceholder = input('');
  readonly query = input('');
  /** Facets in force inside the panel (including projected ones), for the phone badge and the clear button. */
  readonly activeCount = input(0);
  /** Shows the "More filters" toggle for the `[filterMore]` slot. */
  readonly hasMore = input(false);
  /** Facets in force inside `[filterMore]`; above zero, the row starts open and the toggle counts them. */
  readonly moreCount = input(0);

  /** The search text changed (also emits `''` from the clear-search button). */
  readonly queryChange = output<string>();
  /** The officer asked to drop every filter. The page resets its own state. */
  readonly clear = output<void>();

  protected readonly open = signal(false);
  /** The officer's own choice for the advanced row; `null` follows `moreCount`. */
  protected readonly moreOpen = signal<boolean | null>(null);
  protected readonly moreShown = computed(() => this.moreOpen() ?? this.moreCount() > 0);
  protected readonly panelId = `filter-bar-${++nextFilterBarId}`;
  protected readonly moreId = `${this.panelId}-more`;
  protected readonly moreLabel = computed(() => {
    if (this.moreShown()) {
      return this.t('ui.filters.less');
    }
    return this.moreCount() > 0
      ? this.t('ui.filters.moreCount', { count: this.moreCount() })
      : this.t('ui.filters.more');
  });
  protected readonly toggleLabel = computed(() =>
    this.activeCount() > 0
      ? this.t('ui.filters.buttonCount', { count: this.activeCount() })
      : this.t('ui.filters.button'),
  );

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
