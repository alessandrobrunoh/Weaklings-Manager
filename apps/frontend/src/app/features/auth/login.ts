import { AUTH_LAYOUT_STYLES } from './auth-layout.styles';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { map } from 'rxjs/operators';

import { AuthService } from '../../core/services/auth.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService, type Language } from '../../core/services/translate.service';
import { ToastService } from '../../core/services/toast.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { TooltipDirective } from '../../shared/directives/tooltip.directive';
import { AuthArt } from './auth-art';

/**
 * Public login landing page ("Member · Login", KWlZM).
 *
 * Split screen: the guild logo on the left, the welcome copy and the Discord button on the
 * right. After a successful Discord login the backend redirects to `next` (or `/dashboard`),
 * so this page only starts the OAuth flow via `AuthService.login()`. Theme and language stay
 * reachable from a small bar in the panel's top-right corner.
 *
 * If a logged-in user lands here, they are sent straight on.
 */
@Component({
  selector: 'app-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [AUTH_LAYOUT_STYLES],
  imports: [AuthArt, Icon, Select, TooltipDirective],
  template: `
    <div class="auth-page">
      <app-auth-art class="auth-art" />

      <main class="auth-panel">
        <div class="auth-bar">
          <app-select
            class="w-auto"
            [value]="translate.language()"
            [options]="languageOptions()"
            [ariaLabel]="t('language.label')"
            [appTooltip]="t('language.label')"
            tooltipPosition="bottom"
            (valueChange)="onLanguageChange($event)"
          />
          <button
            type="button"
            class="btn btn--ghost btn--icon"
            (click)="theme.toggle()"
            [appTooltip]="theme.isDark() ? t('theme.toggleLight') : t('theme.toggleDark')"
            tooltipPosition="bottom"
            [attr.aria-label]="t('theme.toggle')"
          >
            <app-icon [name]="theme.isDark() ? 'moon' : 'sun'" />
          </button>
        </div>

        <section class="auth-content" aria-labelledby="login-title">
          <h1 id="login-title" class="auth-title">{{ t('auth.login_title') }}</h1>
          <p class="auth-hint">{{ t('auth.login_subtitle') }}</p>

          @if (noTenant()) {
            <div class="auth-banner auth-banner--warning" role="alert">
              <app-icon name="alert" size="1.125rem" />
              <p class="auth-banner__body m-0">{{ t('auth.no_tenant') }}</p>
            </div>
          }
          @if (sessionUnreachable()) {
            <div class="auth-banner" role="alert">
              <app-icon name="alert" size="1.125rem" />
              <div class="auth-banner__body">
                <p class="m-0">{{ t('auth.session_unreachable') }}</p>
                <div>
                  <button type="button" class="btn btn--soft btn--sm" (click)="retrySession()">
                    <app-icon name="refresh" size="0.875rem" />
                    {{ t('common.retry') }}
                  </button>
                </div>
              </div>
            </div>
          }

          <button type="button" class="btn btn--discord auth-cta" (click)="login()">
            <app-icon name="discord" size="1.375rem" />
            {{ t('auth.login_discord') }}
          </button>

          <p class="auth-note">
            <app-icon name="shield-check" size="0.9375rem" />
            <span>{{ t('auth.login_note') }}</span>
          </p>

          <p class="auth-alt">
            <span>{{ t('auth.login_leader_prompt') }}</span>
            <button type="button" class="auth-link" (click)="addServer()">
              {{ t('auth.login_leader_cta') }}
            </button>
          </p>
        </section>
      </main>
    </div>
  `,
})
export class Login {
  protected readonly auth = inject(AuthService);
  protected readonly theme = inject(ThemeService);
  protected readonly translate = inject(TranslateService);
  private readonly toasts = inject(ToastService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly noTenant = toSignal(
    this.route.queryParamMap.pipe(map((params) => params.get('error') === 'no_tenant')),
    { initialValue: false },
  );
  protected readonly sessionUnreachable = toSignal(
    this.route.queryParamMap.pipe(map((params) => params.get('error') === 'session_unreachable')),
    { initialValue: false },
  );

  constructor() {
    const next = this.route.snapshot.queryParamMap.get('next');
    if (this.auth.isAuthenticated()) {
      const profile = this.auth.profile();
      const fallback = profile?.tenant_id ? '/dashboard' : '/needs-tenant';
      void this.router.navigateByUrl(next && next.startsWith('/') ? next : fallback);
    }
  }

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected login(): void {
    const next = this.route.snapshot.queryParamMap.get('next');
    this.auth.login(next && next.startsWith('/') ? next : undefined);
  }

  /**
   * Guild leaders sign in the same way and land on the "Add a server" guide. A visitor
   * without a registered server is sent on to the no-server list by the tenant guard.
   */
  protected addServer(): void {
    this.auth.login('/add-server');
  }

  protected async retrySession(): Promise<void> {
    const profile = await this.auth.load();
    if (!profile) {
      return;
    }
    const next = this.route.snapshot.queryParamMap.get('next');
    const fallback = profile.tenant_id ? '/dashboard' : '/needs-tenant';
    await this.router.navigateByUrl(next && next.startsWith('/') ? next : fallback);
  }

  protected languageOptions(): SelectOption[] {
    return this.translate.supportedLanguages.map((lang) => ({
      value: lang,
      label: this.translate.languageLabels[lang],
    }));
  }

  protected onLanguageChange(value: string): void {
    const language = value as Language;
    this.translate.use(language);
    this.toasts.info(this.translate.languageLabels[language]);
  }
}
