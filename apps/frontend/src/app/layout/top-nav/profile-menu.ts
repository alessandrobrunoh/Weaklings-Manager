import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import type { TenantChoice } from '../../core/models/api.models';
import { discordGuildIconUrl } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { NotificationService } from '../../core/services/notification.service';
import { ThemeService } from '../../core/services/theme.service';
import { ToastService } from '../../core/services/toast.service';
import { type Language, TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Icon } from '../../shared/components/icon/icon';
import { PROFILE_MENU_ITEMS, type NavSection } from '../nav';
import { NavAccess } from '../nav-access.service';

/**
 * Profile pill and its menu (Kit · Navigation · Profile menu).
 *
 * Holds everything personal: profile links, server switching (the old tenant rail),
 * add-a-server, the platform console for platform admins, theme and language, and sign out.
 * On mobile the shell also passes the Guild / Admin sections, which have no room in the bar.
 */
@Component({
  selector: 'app-profile-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, RouterLink],
  host: {
    class: 'relative inline-flex',
    '(document:pointerdown)': 'onDocumentPointer($event)',
    '(document:keydown.escape)': 'close()',
  },
  styles: `
    .profile-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.25rem 0.625rem 0.25rem 0.25rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-pills);
      background: transparent;
      color: var(--color-text);
      font: inherit;
      font-size: var(--ui-text-md);
      font-weight: 600;
      cursor: pointer;
    }
    .profile-pill:hover,
    .profile-pill[aria-expanded='true'] {
      background: var(--color-surface-2);
      border-color: transparent;
    }
    .profile-pill:focus-visible {
      outline: var(--focus-ring-nav);
      outline-offset: 2px;
    }
    /* Below 64rem the pill is just the avatar (mobile top bar). */
    @media (max-width: 63.999rem) {
      .profile-pill {
        padding: 0.125rem;
        border-color: transparent;
      }
      .profile-pill__chevron {
        display: none;
      }
    }
    .profile-panel {
      position: absolute;
      top: calc(100% + 10px);
      right: 0;
      z-index: 60;
      width: min(18.5rem, calc(100vw - 1.5rem));
      max-height: calc(100dvh - 6rem);
      overflow-y: auto;
    }
    .profile-head {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.625rem 0.75rem 0.75rem;
    }
    .tenant-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 1.5rem;
      height: 1.5rem;
      flex-shrink: 0;
      overflow: hidden;
      border-radius: var(--radius-8);
      background: var(--color-surface-3);
      color: var(--color-text-secondary);
      font-size: var(--ui-text-2xs);
      font-weight: 700;
    }
    .tenant-icon img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .lang-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
      padding: 0.25rem 0.5rem 0.5rem;
    }
    .lang-row .segmented__option {
      padding: 0.375rem 0.625rem;
      font-size: var(--ui-text-xs);
    }
  `,
  template: `
    <button
      type="button"
      class="profile-pill"
      (click)="toggle()"
      [attr.aria-label]="t('nav.accountMenu')"
      aria-haspopup="menu"
      [attr.aria-expanded]="open()"
    >
      <app-avatar
        [userId]="profile()?.id"
        [avatar]="profile()?.avatar"
        [username]="username()"
        size="h-8 w-8 text-xs"
      />
      <span class="hidden max-w-[9rem] truncate xl:inline">{{ username() }}</span>
      <app-icon name="chevron-down" size="0.875rem" class="profile-pill__chevron text-[var(--color-text-tertiary)]" />
    </button>

    @if (open()) {
      <div class="menu-panel profile-panel scrollbar-thin" role="menu" [attr.aria-label]="t('nav.accountMenu')">
        <div class="profile-head">
          <app-avatar [userId]="profile()?.id" [avatar]="profile()?.avatar" [username]="username()" size="h-10 w-10 text-sm" />
          <div class="min-w-0">
            <p class="m-0 truncate text-sm font-bold text-[var(--color-text)]">{{ username() }}</p>
            @if (profile()?.tenant_name) {
              <p class="m-0 truncate text-xs text-[var(--color-text-tertiary)]">{{ profile()?.tenant_name }}</p>
            }
          </div>
        </div>

        @for (item of profileItems(); track item.labelKey) {
          <a
            class="menu-item"
            role="menuitem"
            [routerLink]="item.path"
            [queryParams]="item.queryParams"
            (click)="close()"
          >
            <app-icon [name]="item.icon" size="1rem" />
            {{ t(item.labelKey) }}
          </a>
        }

        <!-- Guild / Admin groups: only below 64rem, where the top bar has no room for them. -->
        <div class="flex flex-col gap-[2px] lg:hidden">
          @for (section of extraSections(); track $index) {
            <div class="menu-sep" role="separator"></div>
            @if (!section.hideHeading) {
              <div class="menu-label">{{ t(section.headingKey) }}</div>
            }
            @for (item of section.items; track item.path) {
              <a class="menu-item" role="menuitem" [routerLink]="item.path" (click)="close()">
                <app-icon [name]="item.icon" size="1rem" />
                {{ t(item.labelKey) }}
              </a>
            }
          }
        </div>

        <div class="menu-sep" role="separator"></div>
        <div class="menu-label">{{ t('nav.aria.tenants') }}</div>
        @for (tenant of tenants(); track tenant.id) {
          <button
            type="button"
            class="menu-item tenant-option"
            role="menuitemradio"
            [attr.aria-checked]="tenant.id === activeId()"
            [disabled]="busy()"
            (click)="select(tenant)"
          >
            <span class="tenant-icon" aria-hidden="true">
              @if (iconUrl(tenant); as src) {
                <img [src]="src" alt="" (error)="markIconBroken(tenant.id)" />
              } @else {
                {{ initial(tenant.name) }}
              }
            </span>
            <span class="min-w-0 flex-1 truncate">{{ tenant.name }}</span>
            @if (tenant.id === activeId()) {
              <app-icon name="check" size="1rem" class="menu-item__check" />
            }
          </button>
        }
        <a class="menu-item profile-menu__add" role="menuitem" routerLink="/add-server" (click)="close()">
          <app-icon name="plus" size="1rem" />
          {{ t('addServer.title') }}
        </a>
        @if (profile()?.is_platform_admin) {
          <a class="menu-item" role="menuitem" routerLink="/platform" (click)="close()">
            <app-icon name="layout-dashboard" size="1rem" />
            {{ t('nav.platformConsole') }}
          </a>
        }

        <div class="menu-sep" role="separator"></div>
        <button type="button" class="menu-item" role="menuitem" (click)="theme.toggle()">
          <app-icon [name]="theme.isDark() ? 'sun' : 'moon'" size="1rem" />
          {{ theme.isDark() ? t('theme.toggleLight') : t('theme.toggleDark') }}
        </button>
        <div class="menu-label">{{ t('language.label') }}</div>
        <div class="lang-row" role="group" [attr.aria-label]="t('language.label')">
          @for (lang of translate.supportedLanguages; track lang) {
            <button
              type="button"
              class="segmented__option"
              [attr.aria-pressed]="translate.language() === lang"
              [attr.title]="translate.languageLabels[lang]"
              (click)="setLanguage(lang)"
            >
              {{ lang.toUpperCase() }}
            </button>
          }
        </div>

        <div class="menu-sep" role="separator"></div>
        <button type="button" class="menu-item menu-item--danger" role="menuitem" (click)="onLogout()">
          <app-icon name="logout" size="1rem" />
          {{ t('nav.logout') }}
        </button>
      </div>
    }
  `,
})
export class ProfileMenu {
  private readonly auth = inject(AuthService);
  private readonly notifications = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly theme = inject(ThemeService);
  protected readonly translate = inject(TranslateService);

  /** Link groups shown under the profile links below 64rem (Guild / Admin on mobile). */
  readonly extraSections = input<readonly NavSection[]>([]);

  private readonly access = inject(NavAccess);
  /** The member's own pages; Inventory needs a guild with the progression module. */
  protected readonly profileItems = computed(() =>
    this.access
      .visible([{ headingKey: 'nav.profile', items: [...PROFILE_MENU_ITEMS] }])
      .flatMap((section) => section.items),
  );
  protected readonly open = signal(false);
  protected readonly tenants = signal<TenantChoice[]>([]);
  protected readonly busy = signal(false);
  private readonly brokenIcons = signal<ReadonlySet<string>>(new Set());

  protected readonly profile = computed(() => this.auth.profile());
  protected readonly username = computed(() => this.profile()?.username ?? '');
  protected readonly activeId = computed(() => this.profile()?.tenant_id ?? '');

  protected t = (key: TranslationKey) => this.translate.t(key);

  constructor() {
    void this.load();
  }

  protected toggle(): void {
    this.open.update((open) => !open);
  }

  close(): void {
    this.open.set(false);
  }

  protected onDocumentPointer(event: PointerEvent): void {
    if (this.open() && !this.host.nativeElement.contains(event.target as Node)) {
      this.close();
    }
  }

  protected iconUrl(tenant: TenantChoice): string | null {
    if (this.brokenIcons().has(tenant.id)) {
      return null;
    }
    return discordGuildIconUrl(tenant.id, tenant.icon_hash);
  }

  protected markIconBroken(tenantId: string): void {
    this.brokenIcons.update((current) => new Set(current).add(tenantId));
  }

  protected initial(name: string): string {
    const trimmed = name.trim();
    return trimmed ? trimmed.charAt(0).toUpperCase() : '?';
  }

  protected setLanguage(lang: Language): void {
    this.translate.use(lang);
  }

  /**
   * Switch the session tenant. Root singletons keep the previous tenant's data, so the inbox is
   * dropped, and the shell recreates the routed page (keyed on the tenant epoch) even when the
   * user is already on /dashboard.
   */
  protected async select(tenant: TenantChoice): Promise<void> {
    if (tenant.id === this.activeId() || this.busy()) {
      return;
    }
    this.busy.set(true);
    try {
      await this.auth.switchTenant(tenant.id);
      this.notifications.reset();
      await this.router.navigateByUrl('/dashboard');
      this.close();
    } finally {
      this.busy.set(false);
    }
  }

  protected async onLogout(): Promise<void> {
    this.close();
    try {
      await this.auth.logout();
    } catch {
      this.toasts.error(this.t('auth.logout_failed'));
      return;
    }
    await this.router.navigateByUrl('/login');
  }

  private async load(): Promise<void> {
    try {
      this.tenants.set(await this.auth.myTenants());
    } catch {
      this.tenants.set([]);
    }
  }
}
