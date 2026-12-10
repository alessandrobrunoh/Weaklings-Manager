import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';

import type { NotificationView } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { NotificationService } from '../../core/services/notification.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { Icon } from '../../shared/components/icon/icon';
import { TooltipDirective } from '../../shared/directives/tooltip.directive';

const TITLE_MAX = 120;
const BODY_MAX = 2000;

/**
 * Topbar inbox: bell, unread badge, dropdown list, optional broadcast compose.
 *
 * Light-dismiss uses document pointerdown on the host rather than the Popover
 * API so the panel stays testable in jsdom and does not need a polyfill.
 */
@Component({
  selector: 'app-notifications-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, Dialog, Icon, TooltipDirective],
  host: {
    class: 'relative',
    '(document:pointerdown)': 'onDocumentPointer($event)',
    '(document:keydown.escape)': 'onEscape()',
  },
  styles: `
    :host {
      display: inline-flex;
    }
    .bell {
      position: relative;
      color: var(--color-text-secondary);
    }
    .bell:hover,
    .bell[aria-expanded='true'] {
      color: var(--color-text);
    }
    /* Red dot = unread (Kit · Feedback · Notification center). */
    .bell__dot {
      position: absolute;
      top: 9px;
      right: 10px;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--color-primary);
      box-shadow: 0 0 0 2px var(--color-bg);
    }
    .inbox-panel {
      position: absolute;
      top: calc(100% + 10px);
      right: 0;
      z-index: 60;
      width: min(27.5rem, calc(100vw - 1.5rem));
      max-height: min(32rem, calc(100vh - 6rem));
      overflow: hidden;
      display: flex;
      flex-direction: column;
      padding: 0.5rem;
      border-radius: var(--radius-stat);
      background: var(--color-popover);
      border: 1px solid var(--color-border-popover);
      box-shadow: var(--shadow-menu);
    }
    .inbox-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.625rem 0.625rem 0.75rem;
    }
    .inbox-title {
      margin: 0;
      font-size: var(--ui-text-lg);
      font-weight: 700;
      color: var(--color-text);
    }
    .inbox-list {
      overflow-y: auto;
      flex: 1;
    }
    .inbox-row {
      display: flex;
      align-items: flex-start;
      gap: 0.75rem;
      width: 100%;
      padding: 0.75rem;
      border: 0;
      border-radius: var(--radius-lg);
      background: transparent;
      color: var(--color-text);
      text-align: start;
      cursor: pointer;
    }
    .inbox-row:hover,
    .inbox-row:focus-visible {
      background: var(--color-popover-hover);
      outline: none;
    }
    .inbox-row__icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 2.125rem;
      height: 2.125rem;
      flex-shrink: 0;
      border-radius: var(--radius-md);
      background: var(--color-info-container);
      color: var(--color-info);
    }
    .inbox-row__unread {
      width: 7px;
      height: 7px;
      margin-top: 0.4rem;
      flex-shrink: 0;
      border-radius: 50%;
      background: var(--color-primary);
    }
    .inbox-empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.5rem;
      padding: 2rem 1rem;
      text-align: center;
    }
  `,
  template: `
    <button
      type="button"
      class="btn btn--quiet btn--icon btn--lg bell"
      (click)="togglePanel()"
      [appTooltip]="t('notifications.open')"
      tooltipPosition="bottom"
      [attr.aria-label]="t('notifications.open')"
      [attr.aria-expanded]="panelOpen()"
      [attr.aria-controls]="panelOpen() ? panelId : null"
    >
      <app-icon name="bell" size="1.25rem" />
      @if (unreadCount() > 0) {
        <span class="bell__dot" aria-hidden="true"></span>
        <span class="sr-only">{{ unreadLabel() }}</span>
      }
    </button>

    @if (panelOpen()) {
      <div
        [id]="panelId"
        class="inbox-panel"
        role="dialog"
        [attr.aria-labelledby]="titleId"
      >
        <header class="inbox-head">
          <h2 [id]="titleId" class="inbox-title">{{ t('notifications.title') }}</h2>
          @if (unreadCount() > 0) {
            <button type="button" class="btn btn--quiet btn--sm" (click)="onMarkAllRead()">
              {{ t('notifications.markAllRead') }}
            </button>
          }
        </header>

        <div class="inbox-list scrollbar-thin">
          @if (notifications.loading()) {
            <p class="hint px-3 py-6 text-center">{{ t('common.loading') }}</p>
          } @else if (notifications.error()) {
            <p class="hint px-3 py-6 text-center">{{ t('notifications.loadError') }}</p>
          } @else if (notifications.items().length === 0) {
            <div class="inbox-empty">
              <app-icon name="bell-off" size="1.5rem" class="text-[var(--color-text-tertiary)]" />
              <p class="m-0 text-base font-bold text-[var(--color-text)]">{{ t('notifications.empty') }}</p>
              <p class="hint">{{ t('notifications.emptyHint') }}</p>
            </div>
          } @else {
            <ul class="m-0 grid list-none gap-0.5 p-0">
              @for (row of notifications.items(); track row.id) {
                <li>
                  <button type="button" class="inbox-row" (click)="onOpenRow(row)">
                    <span class="inbox-row__icon" aria-hidden="true">
                      <app-icon name="bell" size="1rem" />
                    </span>
                    <span class="min-w-0 flex-1">
                      <span
                        class="block truncate text-sm"
                        [style.font-weight]="row.read_at ? '500' : '700'"
                        [style.color]="row.read_at ? 'var(--color-text-secondary)' : 'var(--color-text)'"
                      >
                        {{ row.title }}
                      </span>
                      <span class="mt-0.5 block text-xs line-clamp-2 text-[var(--color-text-secondary)]">
                        {{ row.body }}
                      </span>
                      <span class="mt-1 block text-xs text-[var(--color-text-tertiary)]">
                        {{ row.created_at | date: 'MMM d, HH:mm' }}
                      </span>
                    </span>
                    @if (!row.read_at) {
                      <span class="inbox-row__unread" aria-hidden="true"></span>
                    }
                  </button>
                </li>
              }
            </ul>
          }
        </div>

        @if (canBroadcast()) {
          <footer class="px-2 pt-2" style="border-top: 1px solid var(--color-border-popover)">
            <button type="button" class="btn btn--quiet w-full" (click)="openCompose()">
              {{ t('notifications.broadcast') }}
            </button>
          </footer>
        }
      </div>
    }

    @if (composeOpen()) {
      <app-dialog
        [title]="t('notifications.broadcast')"
        size="sm"
        (closed)="composeOpen.set(false)"
      >
        <form class="grid gap-3" (submit)="onBroadcastSubmit($event)">
          <p class="text-xs" style="color: var(--color-text-secondary)">
            {{ t('notifications.broadcastHint') }}
          </p>
          <label class="block">
            <span class="label font-medium">{{ t('notifications.broadcastTitle') }}</span>
            <input
              class="input"
              type="text"
              required
              maxlength="120"
              [value]="composeTitle()"
              (input)="onTitleInput($event)"
            />
          </label>
          <label class="block">
            <span class="label font-medium">{{ t('notifications.broadcastBody') }}</span>
            <textarea
              class="input"
              rows="4"
              required
              maxlength="2000"
              [value]="composeBody()"
              (input)="onBodyInput($event)"
            ></textarea>
          </label>
          <div dialogFooter>
            <button type="button" class="btn btn--ghost" (click)="composeOpen.set(false)">
              {{ t('common.cancel') }}
            </button>
            <button
              type="submit"
              class="btn btn--primary"
              [disabled]="composeBusy() || !composeValid()"
            >
              {{ t('notifications.broadcastSend') }}
            </button>
          </div>
        </form>
      </app-dialog>
    }
  `,
})
export class NotificationsPanel {
  protected readonly notifications = inject(NotificationService);
  private readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);
  private readonly toasts = inject(ToastService);
  private readonly router = inject(Router);
  private readonly host = inject(ElementRef<HTMLElement>);

  protected readonly panelOpen = signal(false);
  protected readonly composeOpen = signal(false);
  protected readonly composeTitle = signal('');
  protected readonly composeBody = signal('');
  protected readonly composeBusy = signal(false);

  protected readonly panelId = 'topbar-notifications-panel';
  protected readonly titleId = 'topbar-notifications-title';

  protected readonly unreadCount = this.notifications.unreadCount;
  protected readonly canBroadcast = computed(() =>
    this.auth.hasPermission('notifications.broadcast'),
  );
  protected readonly composeValid = computed(() => {
    const title = this.composeTitle().trim();
    const body = this.composeBody().trim();
    return (
      title.length > 0 &&
      title.length <= TITLE_MAX &&
      body.length > 0 &&
      body.length <= BODY_MAX
    );
  });

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected onTitleInput(event: Event): void {
    this.composeTitle.set((event.target as HTMLInputElement).value);
  }

  protected onBodyInput(event: Event): void {
    this.composeBody.set((event.target as HTMLTextAreaElement).value);
  }

  protected unreadLabel(): string {
    const count = this.unreadCount();
    return count > 99 ? '99+' : String(count);
  }

  protected async togglePanel(): Promise<void> {
    const next = !this.panelOpen();
    this.panelOpen.set(next);
    if (next) {
      await this.notifications.loadInbox();
    }
  }

  protected closePanel(): void {
    this.panelOpen.set(false);
  }

  protected openCompose(): void {
    this.closePanel();
    this.composeTitle.set('');
    this.composeBody.set('');
    this.composeOpen.set(true);
  }

  protected async onMarkAllRead(): Promise<void> {
    await this.notifications.markAllRead();
  }

  protected async onOpenRow(row: NotificationView): Promise<void> {
    if (!row.read_at) {
      await this.notifications.markRead(row.id);
    }
    this.closePanel();
    if (row.link_path) {
      await this.router.navigateByUrl(row.link_path);
    }
  }

  protected async onBroadcastSubmit(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.composeValid() || this.composeBusy()) {
      return;
    }
    this.composeBusy.set(true);
    try {
      await this.notifications.broadcast({
        title: this.composeTitle().trim(),
        body: this.composeBody().trim(),
      });
      this.toasts.success(this.t('notifications.broadcastSent'));
      this.composeOpen.set(false);
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.composeBusy.set(false);
    }
  }

  protected onDocumentPointer(event: Event): void {
    if (!this.panelOpen()) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Node)) {
      return;
    }
    if (!this.host.nativeElement.contains(target)) {
      this.closePanel();
    }
  }

  protected onEscape(): void {
    if (this.composeOpen()) {
      return;
    }
    this.closePanel();
  }
}
