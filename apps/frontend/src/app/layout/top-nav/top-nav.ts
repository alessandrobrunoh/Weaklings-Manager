import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';

import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import {
  GUILD_NAV_SECTIONS,
  PRIMARY_NAV_SECTIONS,
  SYSTEM_NAV_SECTIONS,
  isNavItemActive,
  type NavItem,
  type NavSection,
  type ShellLayout,
} from '../nav';
import { NavAccess } from '../nav-access.service';
import { NavCounts } from '../nav-counts.service';
import { NotificationsPanel } from './notifications-panel';
import { ProfileMenu } from './profile-menu';

/**
 * Persistent top navigation (Kit · Navigation · Top nav).
 *
 * Desktop (≥ 64rem): brand, the primary links with an active pill and red count badges, the
 * Guild ▾ pill menu, the Admin pill, the notifications bell and the profile pill.
 * Below 64rem it collapses to logo + bell + avatar; the bottom nav carries the primary links
 * and the Guild / Admin groups move into the profile menu.
 *
 * Every target comes from `layout/nav.ts`.
 */
@Component({
  selector: 'app-top-nav',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NotificationsPanel, ProfileMenu, RouterLink],
  host: {
    class: 'block',
    '(document:pointerdown)': 'onDocumentPointer($event)',
    '(document:keydown.escape)': 'closeGuildMenu()',
  },
  styles: `
    .top-nav {
      display: flex;
      align-items: center;
      gap: 1rem;
      height: 4rem;
      padding: 0 1rem;
      border-bottom: 1px solid var(--color-border);
      background: var(--color-chrome);
    }
    @media (min-width: 64rem) {
      .top-nav {
        gap: 1.5rem;
        height: var(--topnav-height);
        padding: 0 1.5rem;
      }
    }
    @media (min-width: 90rem) {
      .top-nav {
        gap: 2.25rem;
        padding: 0 3rem;
      }
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
      color: var(--color-text);
      text-decoration: none;
    }
    .brand:focus-visible {
      outline: var(--focus-ring-nav);
      outline-offset: 4px;
      border-radius: var(--radius-md);
    }
    .brand__mark {
      width: 2.5rem;
      height: auto;
      flex-shrink: 0;
    }
    @media (min-width: 64rem) {
      .brand__mark {
        width: 2.75rem;
      }
    }
    .brand__name {
      max-width: 12rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: var(--ui-text-card);
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    /* Desktop only; component styles sit outside Tailwind's utilities layer, so set display here. */
    .links {
      display: none;
      align-items: center;
      gap: 0.25rem;
      min-width: 0;
    }
    @media (min-width: 64rem) {
      .links {
        display: flex;
      }
    }
    .guild-panel {
      position: absolute;
      top: calc(100% + 10px);
      left: 0;
      z-index: 60;
      width: 16.5rem;
      max-height: calc(100dvh - 6rem);
      overflow-y: auto;
    }
  `,
  template: `
    <header class="top-nav">
      <a class="brand" routerLink="/dashboard" [attr.aria-label]="tenantName()">
        <img class="brand__mark" src="brand/logo-mark.png" alt="" width="44" height="40" />
        <span class="brand__name hidden sm:inline lg:hidden xl:inline">{{ tenantName() }}</span>
      </a>

      <nav class="links hidden lg:flex" [attr.aria-label]="t('nav.aria.primary')">
        @for (item of primaryItems(); track item.path) {
          <a
            class="nav-link"
            [class.nav-link--active]="isActive(item)"
            [routerLink]="item.path"
            [attr.aria-current]="isActive(item) ? 'page' : null"
          >
            {{ t(item.labelKey) }}
            @if (counts.count(item.countKey); as count) {
              <span class="count-badge">{{ count }}</span>
            }
          </a>
        }
      </nav>

      <div class="hidden items-center gap-2 lg:flex">
        @if (guildSections().length > 0) {
          <div class="relative" #guildMenu>
            <button
              type="button"
              class="nav-pill"
              [class.nav-pill--active]="guildActive()"
              aria-haspopup="menu"
              [attr.aria-expanded]="guildOpen()"
              (click)="guildOpen.set(!guildOpen())"
            >
              <app-icon name="shield" size="1rem" />
              {{ t('nav.guild') }}
              @if (guildCount(); as count) {
                <span class="count-badge">{{ count }}</span>
              }
              <app-icon name="chevron-down" size="0.875rem" />
            </button>
            @if (guildOpen()) {
              <div class="menu-panel guild-panel scrollbar-thin" role="menu" [attr.aria-label]="t('nav.guild')">
                @for (section of guildSections(); track section.headingKey; let first = $first) {
                  @if (!first) {
                    <div class="menu-sep" role="separator"></div>
                  }
                  <div class="menu-label">{{ t(section.headingKey) }}</div>
                  @for (item of section.items; track item.path) {
                    <a
                      class="menu-item"
                      role="menuitem"
                      [class.menu-item--active]="isActive(item)"
                      [routerLink]="item.path"
                      (click)="closeGuildMenu()"
                    >
                      <app-icon [name]="item.icon" size="1rem" />
                      {{ t(item.labelKey) }}
                      @if (counts.count(item.countKey); as count) {
                        <span class="menu-item__count">{{ count }}</span>
                      }
                    </a>
                  }
                }
              </div>
            }
          </div>
        }
        @if (adminItem(); as admin) {
          <a
            class="nav-pill"
            [class.nav-pill--active]="layout() === 'admin'"
            [routerLink]="admin.path"
            [attr.aria-current]="layout() === 'admin' ? 'page' : null"
          >
            <app-icon name="settings" size="1rem" />
            {{ t(admin.labelKey) }}
          </a>
        }
      </div>

      <div class="ms-auto flex items-center gap-1 lg:gap-2">
        <app-notifications-panel />
        <app-profile-menu [extraSections]="mobileExtraSections()" />
      </div>
    </header>
  `,
})
export class TopNav {
  private readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);
  private readonly access = inject(NavAccess);
  protected readonly counts = inject(NavCounts);

  /** Current router URL (the shell owns router events). */
  readonly url = input('');
  /** Chrome the shell is rendering, used for the Admin pill state. */
  readonly layout = input<ShellLayout>('app');

  private readonly guildMenu = viewChild<ElementRef<HTMLElement>>('guildMenu');
  protected readonly guildOpen = signal(false);

  protected readonly tenantName = computed(
    () => this.auth.profile()?.tenant_name?.trim() || 'Weaklings',
  );
  protected readonly primaryItems = computed(() =>
    this.access.visible(PRIMARY_NAV_SECTIONS).flatMap((section) => section.items),
  );
  protected readonly guildSections = computed(() => this.access.visible(GUILD_NAV_SECTIONS));
  private readonly systemItems = computed(() =>
    this.access.visible(SYSTEM_NAV_SECTIONS).flatMap((section) => section.items),
  );
  protected readonly adminItem = computed(
    () => this.systemItems().find((item) => item.path === '/admin') ?? null,
  );
  protected readonly guildActive = computed(
    () =>
      this.layout() === 'guild' ||
      this.guildSections().some((section) => section.items.some((item) => this.isActive(item))),
  );
  protected readonly guildCount = computed(() => {
    const total = this.guildSections()
      .flatMap((section) => section.items)
      .reduce((sum, item) => sum + (this.counts.count(item.countKey) ?? 0), 0);
    return total > 0 ? total : null;
  });
  /** Mobile: Guild and Admin groups live in the profile menu. */
  protected readonly mobileExtraSections = computed<NavSection[]>(() => {
    const admin = this.adminItem();
    const sections = [...this.guildSections()];
    if (admin) {
      sections.push({ headingKey: 'nav.admin', hideHeading: true, items: [admin] });
    }
    return sections;
  });

  protected t = (key: TranslationKey) => this.translate.t(key);

  constructor() {
    // Refresh the "needs action" badges on navigation (throttled inside NavCounts).
    effect(() => {
      this.url();
      untracked(() => void this.counts.refresh());
      untracked(() => this.guildOpen.set(false));
    });
  }

  protected isActive(item: NavItem): boolean {
    return isNavItemActive(item, this.url());
  }

  protected closeGuildMenu(): void {
    this.guildOpen.set(false);
  }

  protected onDocumentPointer(event: PointerEvent): void {
    const menu = this.guildMenu()?.nativeElement;
    if (this.guildOpen() && menu && !menu.contains(event.target as Node)) {
      this.guildOpen.set(false);
    }
  }
}
