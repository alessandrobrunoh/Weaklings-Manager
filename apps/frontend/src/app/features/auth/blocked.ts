import { AUTH_LAYOUT_STYLES } from './auth-layout.styles';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon } from '../../shared/components/icon/icon';
import { AuthArt } from './auth-art';

/**
 * "Your access has been blocked" screen.
 *
 * Public route: a blocked member has no usable session, so nothing here needs the API. It is
 * reached from the OAuth callback (login refused), from the route guards and from the
 * `accessBlockedInterceptor` (blocked while signed in). The text is deliberately generic: the
 * officer's reason is never shown to the member.
 */
@Component({
  selector: 'app-blocked',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [AUTH_LAYOUT_STYLES],
  imports: [AuthArt, Icon],
  template: `
    <div class="auth-page">
      <app-auth-art class="auth-art" [compact]="true" />

      <main class="auth-panel">
        <section class="auth-content" aria-labelledby="blocked-title">
          <span class="auth-badge" aria-hidden="true">
            <app-icon name="user-x" size="1.75rem" />
          </span>
          <header class="auth-head">
            <h1 id="blocked-title" class="auth-title">{{ t('blocked.title') }}</h1>
            <p class="auth-hint">{{ t('blocked.body') }}</p>
          </header>

          <p class="auth-note">
            <app-icon name="info" size="0.9375rem" />
            <span>{{ t('blocked.help') }}</span>
          </p>

          @if (stillBlocked()) {
            <div class="auth-banner auth-banner--warning" role="status">
              <app-icon name="lock" size="1.125rem" />
              <p class="auth-banner__body m-0">{{ t('blocked.stillBlocked') }}</p>
            </div>
          }
          @if (logoutError()) {
            <div class="auth-banner" role="alert">
              <app-icon name="alert" size="1.125rem" />
              <p class="auth-banner__body m-0">{{ logoutError() }}</p>
            </div>
          }

          <div class="auth-actions">
            <button type="button" class="btn btn--primary btn--lg" [disabled]="checking()" (click)="check()">
              <app-icon [name]="checking() ? 'loader' : 'refresh'" size="1rem" />
              {{ t('blocked.check') }}
            </button>
            <button type="button" class="btn btn--ghost btn--lg" (click)="logout()">
              <app-icon name="logout" size="1rem" />
              {{ t('blocked.logout') }}
            </button>
          </div>
        </section>
      </main>
    </div>
  `,
})
export class Blocked {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);

  protected readonly checking = signal(false);
  protected readonly stillBlocked = signal(false);
  protected readonly logoutError = signal<string | null>(null);

  protected t = (key: TranslationKey) => this.translate.t(key);

  /** Probes the session again: an officer may have lifted the block meanwhile. */
  protected async check(): Promise<void> {
    if (this.checking()) {
      return;
    }
    this.checking.set(true);
    this.stillBlocked.set(false);
    try {
      const profile = await this.auth.load();
      if (profile) {
        await this.router.navigate(['/dashboard']);
      } else if (this.auth.accessBlocked()) {
        this.stillBlocked.set(true);
      } else {
        // No session left (the block stopped login): sign in again to find out.
        await this.router.navigate(['/login']);
      }
    } finally {
      this.checking.set(false);
    }
  }

  protected async logout(): Promise<void> {
    this.logoutError.set(null);
    try {
      await this.auth.logout();
    } catch {
      this.logoutError.set(this.translate.t('auth.logout_failed'));
      return;
    }
    window.location.href = '/login';
  }
}
