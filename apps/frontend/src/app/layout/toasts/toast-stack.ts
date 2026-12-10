import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { Icon, type IconName } from '../../shared/components/icon/icon';

type ToastKind = 'success' | 'error' | 'info';

/** At most this many toasts are on screen; older ones wait for their timeout. */
const MAX_VISIBLE = 3;

/**
 * Toast stack (Kit · Feedback · Toasts): bottom-right on desktop, above the bottom nav on
 * mobile, newest at the bottom, at most three at a time. Errors are announced as alerts.
 */
@Component({
  selector: 'app-toast-stack',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  styles: `
    .toast-stack {
      position: fixed;
      right: 1rem;
      bottom: calc(5.5rem + env(safe-area-inset-bottom, 0px));
      z-index: 80;
      display: flex;
      flex-direction: column;
      gap: 0.625rem;
      width: min(24rem, calc(100vw - 2rem));
      pointer-events: none;
    }
    @media (min-width: 64rem) {
      .toast-stack {
        right: 1.5rem;
        bottom: 1.5rem;
      }
    }
    .toast {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.875rem 1rem;
      border: 1px solid var(--color-border-popover);
      border-radius: var(--radius-menu);
      background: var(--color-popover);
      box-shadow: var(--shadow-menu);
      pointer-events: auto;
      animation: toastIn 180ms ease-out;
    }
    .toast__icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 2.125rem;
      height: 2.125rem;
      flex-shrink: 0;
      border-radius: var(--radius-md);
    }
    .toast__icon--success {
      background: var(--color-success-container);
      color: var(--color-success);
    }
    .toast__icon--error {
      background: var(--color-error-container);
      color: var(--color-error);
    }
    .toast__icon--info {
      background: var(--color-info-container);
      color: var(--color-info);
    }
    .toast__message {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
      color: var(--color-text);
      font-size: var(--ui-text-md);
      font-weight: 600;
    }
    @keyframes toastIn {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .toast {
        animation: none;
      }
    }
  `,
  template: `
    <div class="toast-stack" aria-live="polite">
      @for (toast of visible(); track toast.id) {
        <div class="toast" [attr.role]="toast.kind === 'error' ? 'alert' : 'status'">
          <span class="toast__icon toast__icon--{{ toast.kind }}" aria-hidden="true">
            <app-icon [name]="iconFor(toast.kind)" size="1rem" />
          </span>
          <span class="toast__message">{{ toast.message }}</span>
          <button
            type="button"
            class="btn btn--quiet btn--icon btn--sm"
            [attr.aria-label]="translate.t('common.close')"
            (click)="toasts.dismiss(toast.id)"
          >
            <app-icon name="close" size="0.875rem" />
          </button>
        </div>
      }
    </div>
  `,
})
export class ToastStack {
  protected readonly toasts = inject(ToastService);
  protected readonly translate = inject(TranslateService);

  protected readonly visible = computed(() => this.toasts.toasts().slice(-MAX_VISIBLE));

  protected iconFor(kind: ToastKind): IconName {
    if (kind === 'success') {
      return 'check';
    }
    return kind === 'error' ? 'alert' : 'info';
  }
}
