import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { isNavItemActive, type NavItem, type NavSection } from '../nav';
import { NavCounts } from '../nav-counts.service';

/**
 * Grouped console sidebar (Kit · Navigation · Admin sidebar), 260px wide.
 *
 * Used by the tenant admin console and the platform console, and inside the mobile drawer.
 * The active row is filled with a red bar on its leading edge; queues that need action show
 * a red count. `sections` must already be filtered for the session (see `NavAccess`).
 */
@Component({
  selector: 'app-admin-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink],
  host: { class: 'block' },
  styles: `
    .admin-nav {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 0.75rem;
    }
    .admin-nav__title {
      padding: 0.5rem 0.75rem 0.25rem;
      color: var(--color-text);
      font-size: var(--ui-text-lg);
      font-weight: 700;
    }
    .admin-nav__label {
      padding: 1.125rem 0.75rem 0.375rem;
      color: var(--color-text-tertiary);
      font-size: var(--ui-text-2xs);
      font-weight: 700;
      letter-spacing: 0.09em;
      text-transform: uppercase;
    }
    .admin-nav__item {
      position: relative;
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.5625rem 0.75rem;
      border-radius: var(--radius-item);
      color: var(--color-text-secondary);
      font-size: var(--ui-text-md);
      font-weight: 500;
      line-height: 1.125rem;
      text-decoration: none;
      transition:
        background-color 120ms ease,
        color 120ms ease;
    }
    .admin-nav__item:hover {
      background: color-mix(in oklab, var(--color-surface-2) 60%, var(--color-bg));
      color: var(--color-text);
    }
    .admin-nav__item:focus-visible {
      outline: var(--focus-ring-nav);
      outline-offset: 0;
    }
    .admin-nav__item--active,
    .admin-nav__item--active:hover {
      background: var(--color-surface-2);
      color: var(--color-text);
      font-weight: 700;
    }
    .admin-nav__item--active::before {
      content: '';
      position: absolute;
      inset-inline-start: 0;
      top: 50%;
      width: 3px;
      height: 1.25rem;
      border-radius: var(--radius-full);
      background: var(--color-primary);
      transform: translateY(-50%);
    }
    .admin-nav__item .count-badge {
      margin-inline-start: auto;
    }
  `,
  template: `
    <nav class="admin-nav" [attr.aria-label]="t(ariaLabelKey())">
      @if (titleKey(); as title) {
        <div class="admin-nav__title">{{ t(title) }}</div>
      }
      @for (section of sections(); track $index) {
        @if (!section.hideHeading) {
          <div class="admin-nav__label">{{ t(section.headingKey) }}</div>
        }
        @for (item of section.items; track item.path) {
          <a
            class="admin-nav__item"
            [class.admin-nav__item--active]="isActive(item)"
            [routerLink]="item.path"
            [attr.aria-current]="isActive(item) ? 'page' : null"
            (click)="navigate.emit()"
          >
            <app-icon [name]="item.icon" size="1.125rem" />
            <span class="min-w-0 flex-1 truncate">{{ t(item.labelKey) }}</span>
            @if (counts.count(item.countKey); as count) {
              <span class="count-badge">{{ count }}</span>
            }
          </a>
        }
      }
    </nav>
  `,
})
export class AdminSidebar {
  private readonly translate = inject(TranslateService);
  protected readonly counts = inject(NavCounts);

  readonly sections = input<readonly NavSection[]>([]);
  readonly url = input('');
  readonly ariaLabelKey = input<TranslationKey>('nav.aria.admin');
  /** Optional heading above the groups (the console's name). */
  readonly titleKey = input<TranslationKey | null>(null);
  /** Emits when a row is followed, so the mobile drawer can close. */
  readonly navigate = output<void>();

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected isActive(item: NavItem): boolean {
    return isNavItemActive(item, this.url());
  }
}
