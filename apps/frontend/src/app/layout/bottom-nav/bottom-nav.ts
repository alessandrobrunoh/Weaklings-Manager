import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { MOBILE_NAV_SECTIONS, isNavItemActive, type NavItem } from '../nav';
import { NavAccess } from '../nav-access.service';

/**
 * Fixed bottom tab bar below 64rem (Kit · Navigation · Mobile): Home, Events, Builds, Wallet, Me.
 * The active tab is red; the bar pads for the iOS home indicator.
 */
@Component({
  selector: 'app-bottom-nav',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink],
  styles: `
    .bottom-nav {
      position: fixed;
      inset-inline: 0;
      bottom: 0;
      z-index: 45;
      display: flex;
      justify-content: space-around;
      padding: 0.625rem 0.75rem calc(0.75rem + env(safe-area-inset-bottom, 0px));
      border-top: 1px solid var(--color-border);
      background: var(--color-surface);
    }
    /* Component styles sit outside Tailwind's utilities layer, so lg:hidden alone cannot win. */
    @media (min-width: 64rem) {
      .bottom-nav {
        display: none;
      }
    }
    .bottom-nav__item {
      display: flex;
      flex: 1;
      flex-direction: column;
      align-items: center;
      gap: 0.25rem;
      min-width: 0;
      padding: 0.25rem 0;
      color: var(--color-text-tertiary);
      font-size: var(--ui-text-2xs);
      font-weight: 600;
      text-decoration: none;
    }
    .bottom-nav__item:focus-visible {
      outline: var(--focus-ring-nav);
      border-radius: var(--radius-md);
    }
    .bottom-nav__item--active {
      color: var(--color-primary-text);
    }
  `,
  template: `
    <nav class="bottom-nav lg:hidden" [attr.aria-label]="t('nav.aria.primary')">
      @for (item of items(); track item.path) {
        <a
          class="bottom-nav__item"
          [class.bottom-nav__item--active]="isActive(item)"
          [routerLink]="item.path"
          [attr.aria-current]="isActive(item) ? 'page' : null"
        >
          <app-icon [name]="item.icon" size="1.375rem" />
          <span class="max-w-full truncate">{{ t(item.labelKey) }}</span>
        </a>
      }
    </nav>
  `,
})
export class BottomNav {
  private readonly translate = inject(TranslateService);
  private readonly access = inject(NavAccess);

  readonly url = input('');

  protected readonly items = computed(() =>
    this.access.visible(MOBILE_NAV_SECTIONS).flatMap((section) => section.items),
  );

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected isActive(item: NavItem): boolean {
    return isNavItemActive(item, this.url());
  }
}
