import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { GUILD_NAV_SECTIONS, isNavItemActive, type NavItem } from '../nav';
import { NavAccess } from '../nav-access.service';
import { NavCounts } from '../nav-counts.service';

/**
 * Pill tabs above the Guild pages (Kit · Navigation · Guild tabs).
 *
 * Shows the officer group of the Guild menu (compositions, splits, tabs, bank, regears,
 * members) filtered by the session's access; pending work shows as an amber count.
 */
@Component({
  selector: 'app-guild-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  host: { class: 'block' },
  styles: `
    .guild-tabs {
      display: inline-flex;
      max-width: 100%;
      gap: 0.375rem;
      padding: 0.25rem;
      overflow-x: auto;
      border-radius: var(--radius-pills);
      background: var(--color-surface);
      scrollbar-width: none;
    }
    .guild-tabs::-webkit-scrollbar {
      display: none;
    }
    .guild-tab {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.5625rem 1rem;
      border-radius: var(--radius-pills);
      color: var(--color-text-secondary);
      font-size: var(--ui-text-md);
      font-weight: 600;
      line-height: 1.125rem;
      white-space: nowrap;
      text-decoration: none;
      transition:
        background-color 120ms ease,
        color 120ms ease;
    }
    .guild-tab:hover {
      color: var(--color-text);
    }
    .guild-tab:focus-visible {
      outline: var(--focus-ring-nav);
      outline-offset: 0;
    }
    .guild-tab--active,
    .guild-tab--active:hover {
      background: var(--color-surface-2);
      color: var(--color-text);
    }
  `,
  template: `
    @if (items().length > 1) {
      <nav class="guild-tabs" [attr.aria-label]="t('nav.guild')">
        @for (item of items(); track item.path) {
          <a
            class="guild-tab"
            [class.guild-tab--active]="isActive(item)"
            [routerLink]="item.path"
            [attr.aria-current]="isActive(item) ? 'page' : null"
          >
            {{ t(item.labelKey) }}
            @if (counts.count(item.countKey); as count) {
              <span class="count-badge count-badge--warning">{{ count }}</span>
            }
          </a>
        }
      </nav>
    }
  `,
})
export class GuildTabs {
  private readonly translate = inject(TranslateService);
  private readonly access = inject(NavAccess);
  protected readonly counts = inject(NavCounts);

  readonly url = input('');

  protected readonly items = computed(
    () => this.access.visible(GUILD_NAV_SECTIONS.slice(0, 1))[0]?.items ?? [],
  );

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected isActive(item: NavItem): boolean {
    return isNavItemActive(item, this.url());
  }
}
