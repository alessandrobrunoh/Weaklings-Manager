import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';

/**
 * Brand art panel of the auth pages ("Login Art" in the KWlZM design): the full guild logo
 * and a letter-spaced tagline on the darkest ground.
 *
 * The parent page positions it (`.auth-art` in `AUTH_LAYOUT_STYLES`: sticky left half on
 * desktop, a short band above the content on phones). `compact` shrinks the phone band for
 * pages whose content is long (wizards, lists); on desktop every page shows the full logo.
 */
@Component({
  selector: 'app-auth-art',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.auth-art--compact]': 'compact()',
  },
  template: `
    <img
      class="auth-art__logo"
      src="/brand/logo-hero.webp"
      width="640"
      height="585"
      decoding="async"
      fetchpriority="high"
      [alt]="t('app.title')"
    />
    <p class="auth-art__tagline">{{ t('auth.art_tagline') }}</p>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.75rem;
      box-sizing: border-box;
      min-width: 0;
      padding: 1.5rem 1rem 1.25rem;
      background: var(--color-void);
    }

    .auth-art__logo {
      display: block;
      width: min(13rem, 56vw);
      height: auto;
      object-fit: contain;
    }

    :host(.auth-art--compact) .auth-art__logo {
      width: min(8rem, 36vw);
    }

    .auth-art__tagline {
      margin: 0;
      font-size: var(--ui-text-sm);
      font-weight: 600;
      letter-spacing: 0.12em;
      color: var(--color-ash);
      text-align: center;
    }

    @media (min-width: 64rem) {
      :host {
        gap: 1.5rem;
        padding: 3rem;
      }

      .auth-art__logo,
      :host(.auth-art--compact) .auth-art__logo {
        width: min(40rem, 82%);
      }

      .auth-art__tagline {
        font-size: 1.125rem;
      }
    }
  `,
})
export class AuthArt {
  readonly compact = input(false);

  private readonly translate = inject(TranslateService);
  protected t = (key: TranslationKey) => this.translate.t(key);
}
