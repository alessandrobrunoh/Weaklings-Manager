import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationSkipped, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';

import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { MemberOnboarding } from '../../features/onboarding/member-onboarding';
import { AlbionLinkGate } from '../../shared/components/albion-link-gate/albion-link-gate';
import { Icon } from '../../shared/components/icon/icon';
import { AdminSidebar } from '../admin-sidebar/admin-sidebar';
import { BottomNav } from '../bottom-nav/bottom-nav';
import { ChristmasDecorations, ChristmasGreetings } from '../christmas-decorations';
import { ChristmasSettings } from '../christmas-settings';
import { GuildTabs } from '../guild-tabs/guild-tabs';
import { ADMIN_NAV_SECTIONS, PLATFORM_NAV_SECTIONS, shellLayoutFor } from '../nav';
import { NavAccess } from '../nav-access.service';
import { ToastStack } from '../toasts/toast-stack';
import { TopNav } from '../top-nav/top-nav';

/**
 * Top-level authenticated application shell.
 *
 * Top nav on every page; the routed page renders in a centred 1440px column. Guild pages get
 * the guild tabs above the page; the admin console (`/admin/*`, plus `/users` and `/audit`
 * for console users) and the platform console (`/platform/*`) get the 260px grouped sidebar,
 * which becomes a drawer below 64rem. Below 64rem a fixed bottom nav carries the main links.
 *
 * The router outlet stays in one place across layouts, so switching chrome never rebuilds
 * the page. Navigation data lives in `layout/nav.ts`.
 */
@Component({
  selector: 'app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AdminSidebar,
    AlbionLinkGate,
    BottomNav,
    ChristmasDecorations,
    ChristmasGreetings,
    GuildTabs,
    Icon,
    MemberOnboarding,
    RouterOutlet,
    ToastStack,
    TopNav,
  ],
  host: {
    '(document:keydown.escape)': 'closeDrawer()',
  },
  styles: `
    .shell {
      display: flex;
      flex-direction: column;
      height: 100dvh;
      overflow: hidden;
      background: var(--color-bg);
    }
    .shell__body {
      display: flex;
      flex: 1;
      min-height: 0;
    }
    .shell__sidebar {
      width: var(--admin-sidebar-width);
      flex-shrink: 0;
      overflow-y: auto;
      border-inline-end: 1px solid var(--color-border);
      background: var(--color-chrome);
    }
    .workspace-main {
      flex: 1;
      min-width: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      /* Room for the fixed bottom nav on mobile. */
      padding: 1.5rem 1rem calc(6.5rem + env(safe-area-inset-bottom, 0px));
    }
    @media (min-width: 40rem) {
      .workspace-main {
        padding-inline: 1.5rem;
      }
    }
    @media (min-width: 64rem) {
      .workspace-main {
        padding: 2.75rem 2rem 4.5rem;
      }
      .shell--console .workspace-main {
        padding: 2.25rem 3rem 4rem;
      }
    }
    .workspace-main__inner {
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
      width: 100%;
      min-width: 0;
      max-width: var(--page-max-width);
      margin-inline: auto;
    }
    .console-drawer {
      position: fixed;
      inset: 0;
      z-index: 70;
    }
    .console-drawer__panel {
      position: absolute;
      inset-block: 0;
      inset-inline-start: 0;
      width: min(var(--admin-sidebar-width), 85vw);
      overflow-y: auto;
      border-inline-end: 1px solid var(--color-border);
      background: var(--color-chrome);
      box-shadow: var(--shadow-dialog);
    }
  `,
  template: `
    <div class="shell" [class.shell--console]="hasSidebar()">
      <app-top-nav [url]="url()" [layout]="layout()" />

      <div class="shell__body">
        @if (hasSidebar()) {
          <aside class="shell__sidebar scrollbar-thin hidden lg:block">
            <app-admin-sidebar
              [sections]="sidebarSections()"
              [url]="url()"
              [ariaLabelKey]="sidebarAriaKey()"
              [titleKey]="sidebarTitleKey()"
            />
          </aside>
        }

        <main #main class="workspace-main scrollbar-thin">
          <div class="workspace-main__inner">
            @if (hasSidebar()) {
              <button type="button" class="btn btn--soft btn--sm self-start lg:hidden" (click)="openDrawer()">
                <app-icon name="menu" size="1rem" />
                {{ t(sidebarTitleKey()) }}
              </button>
            }
            @if (layout() === 'guild') {
              <app-guild-tabs [url]="url()" />
            }
            @if (christmas.active().includes('theme') && !christmas.greetingsDismissed()) {
              <app-christmas-greetings />
            }
            <!-- Keyed on the tenant epoch: when the tenant changes but the URL does not
                 (switching while on /dashboard), the routed page is destroyed and recreated,
                 so pages that load once in their constructor never keep the old tenant's data. -->
            <div class="min-w-0">
              @for (pageKey of pageKeys(); track pageKey) {
                <router-outlet />
              }
            </div>
          </div>
        </main>
      </div>

      @if (hasSidebar() && isDrawerOpen()) {
        <div class="console-drawer lg:hidden" role="dialog" aria-modal="true" [attr.aria-label]="t(sidebarTitleKey())">
          <button
            type="button"
            class="absolute inset-0 bg-[var(--color-overlay)]"
            [attr.aria-label]="t('common.close')"
            (click)="closeDrawer()"
          ></button>
          <div class="console-drawer__panel scrollbar-thin">
            <app-admin-sidebar
              [sections]="sidebarSections()"
              [url]="url()"
              [ariaLabelKey]="sidebarAriaKey()"
              [titleKey]="sidebarTitleKey()"
              (navigate)="closeDrawer()"
            />
          </div>
        </div>
      }

      <app-bottom-nav [url]="url()" />
      <app-toast-stack />

      @if (auth.profile()?.tenant_id) {
        <!-- The tutorial asks for the Albion link on its first step, so the gate waits for it. -->
        @if (auth.profile()?.onboarding_pending) {
          <app-member-onboarding />
        } @else {
          <app-albion-link-gate />
        }
      }
      <app-christmas-decorations />
    </div>
  `,
})
export class Shell {
  protected readonly christmas = inject(ChristmasSettings);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);
  private readonly access = inject(NavAccess);
  private readonly translate = inject(TranslateService);
  private readonly main = viewChild<ElementRef<HTMLElement>>('main');

  protected readonly isDrawerOpen = signal(false);
  /** Current URL after redirects; drives every piece of chrome. */
  protected readonly url = signal(this.router.url);
  protected readonly layout = computed(() =>
    shellLayoutFor(this.url(), this.access.canUseAdminNav()),
  );
  protected readonly hasSidebar = computed(
    () => this.layout() === 'admin' || this.layout() === 'platform',
  );
  protected readonly sidebarSections = computed(() =>
    this.access.visible(this.layout() === 'platform' ? PLATFORM_NAV_SECTIONS : ADMIN_NAV_SECTIONS),
  );
  protected readonly sidebarAriaKey = computed<TranslationKey>(() =>
    this.layout() === 'platform' ? 'nav.aria.platform' : 'nav.aria.admin',
  );
  protected readonly sidebarTitleKey = computed<TranslationKey>(() =>
    this.layout() === 'platform' ? 'nav.platformConsole' : 'nav.adminConsole',
  );

  private readonly pageEpoch = signal(0);
  private pageTenantId = this.auth.profile()?.tenant_id ?? '';
  /** One-element list; `@for` re-renders the outlet whenever the epoch changes. */
  protected readonly pageKeys = computed(() => [this.pageEpoch()]);

  protected t = (key: TranslationKey) => this.translate.t(key);

  constructor() {
    // The router's own scroll restoration targets `window.scrollTo`, which is a no-op here:
    // the shell is `100dvh` with hidden overflow, so every page scrolls inside `<main>`.
    // Reset it by hand on each navigation, or a long scrolled page leaves its offset behind.
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe((event) => {
        this.syncPageWithTenant(false);
        this.url.set(event.urlAfterRedirects);
        this.isDrawerOpen.set(false);
        const element = this.main()?.nativeElement;
        if (element) {
          element.scrollTop = 0;
        }
      });
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationSkipped),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.syncPageWithTenant(true));
  }

  /**
   * Recreate the routed page when the tenant changed without a route change.
   *
   * The profile menu switches the tenant and then navigates to `/dashboard`. A navigation to
   * another URL already destroys the old page. Only when the user is already on `/dashboard`
   * does the router skip the navigation and keep the page (and its once-loaded data) alive,
   * so just that case bumps the epoch. Keying on the profile directly would instead recreate
   * the old route's page under the new tenant before the navigation lands.
   */
  private syncPageWithTenant(skipped: boolean): void {
    const tenantId = this.auth.profile()?.tenant_id ?? '';
    if (skipped && tenantId !== this.pageTenantId) {
      this.pageEpoch.update((epoch) => epoch + 1);
    }
    this.pageTenantId = tenantId;
  }

  protected openDrawer(): void {
    this.isDrawerOpen.set(true);
  }

  protected closeDrawer(): void {
    this.isDrawerOpen.set(false);
  }
}
