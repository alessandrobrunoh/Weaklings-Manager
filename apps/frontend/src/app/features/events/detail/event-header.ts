import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import type { EventDetailView } from '../../../core/models/api.models';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../../shared/components/menu/menu';
import { StatusChip } from '../../../shared/components/status-chip/status-chip';
import { Tabs, type TabOption } from '../../../shared/components/tabs/tabs';
import { EventGlyph } from './event-glyph';

/** Lifecycle actions offered in the manager's overflow menu. */
type LifecycleAction = 'start' | 'cancel' | 'uncancel' | 'stop' | 'archive' | 'unarchive';

/**
 * Header of the event detail page: back link, tag pills, title and meta line, then either the
 * member's "N of M going" meter or the manager's actions (Edit event, Copy seats for Discord and
 * an overflow menu with the lifecycle actions), and the tab strip. Emits intents only; the page
 * owns the handlers, dialogs and state.
 */
@Component({
  selector: 'app-event-detail-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EventGlyph, Icon, Menu, StatusChip, Tabs],
  template: `
    @let detail = event();
    <header class="ev-head">
      <button type="button" class="ev-back" (click)="back.emit()">
        <app-event-glyph name="arrow-left" size="1rem" />
        {{ t('events.page.allEvents') }}
      </button>

      <div class="ev-head__row">
        <div class="ev-head__title">
          <ul class="ev-tags" [attr.aria-label]="t('events.page.tags')">
            @if (manage() && isOwner()) {
              <li class="ev-pill ev-pill--info">
                <app-event-glyph name="crown" size="0.875rem" />
                {{ t('events.page.yourEvent') }}
              </li>
            }
            @if (detail.call_to_arms) {
              <li class="ev-pill ev-pill--primary">
                <app-event-glyph name="megaphone" size="0.875rem" />
                {{ t('events.page.callToArms') }}
              </li>
            }
            <li class="ev-pill" [class.ev-pill--primary]="!manage()">
              <app-icon name="calendar" size="0.875rem" />
              <time [attr.datetime]="detail.start_time_utc ?? detail.event_date_utc">{{ dateLabel() }}</time>
            </li>
            @if (detail.status !== 'scheduled') {
              <li class="ev-pill ev-pill--bare"><app-status-chip [value]="detail.status" /></li>
            }
            @if (compName()) {
              <li class="ev-pill">{{ compName() }}</li>
            }
            @if (detail.regear) {
              <li class="ev-pill ev-pill--success">
                <app-icon name="shield" size="0.875rem" />
                {{ t('events.regear') }}
              </li>
            }
            @if (detail.min_sets) {
              <li class="ev-pill">
                <app-icon name="layers" size="0.875rem" />
                {{ t('events.create.minSetsPreview', { sets: detail.min_sets }) }}
              </li>
            }
            @if (linkBadge()) {
              <li class="ev-pill ev-pill--special">
                <app-icon name="link" size="0.875rem" />
                {{ linkBadge() }}
              </li>
            }
            @if (detail.archived_at) {
              <li class="ev-pill">{{ t('events.archived') }}</li>
            }
          </ul>
          <h1 class="ev-title">{{ detail.title }}</h1>
          @if (metaLine()) {
            <p class="ev-meta">{{ metaLine() }}</p>
          }
        </div>

        @if (manage()) {
          <div class="ev-head__actions">
            @if (canEdit() && !detail.archived_at) {
              <button type="button" class="btn btn--soft" (click)="edit.emit()">
                <app-icon name="edit" size="1.125rem" />
                {{ t('events.page.editEvent') }}
              </button>
            }
            <button type="button" class="btn btn--primary" (click)="copyDiscord.emit()">
              <app-event-glyph name="send" size="1.125rem" />
              {{ t('events.page.copySeats') }}
            </button>
            <app-menu
              appearance="outline"
              [items]="lifecycleItems()"
              [label]="t('events.page.moreActions')"
              (itemSelect)="onLifecycle($event)"
            />
          </div>
        } @else if (capacity() > 0) {
          <div class="ev-going">
            <p class="ev-going__label">{{ t('events.page.going', { going: going(), total: capacity() }) }}</p>
            <div
              class="ev-going__bar"
              role="meter"
              aria-valuemin="0"
              [attr.aria-valuemax]="capacity()"
              [attr.aria-valuenow]="going()"
              [attr.aria-label]="t('events.page.going', { going: going(), total: capacity() })"
            >
              <span [style.width.%]="goingPercent()"></span>
            </div>
          </div>
        }
      </div>

      <app-tabs
        [options]="tabOptions()"
        [active]="tab()"
        [ariaLabel]="t('events.page.sections')"
        (activeChange)="tabChange.emit($event)"
      />
    </header>
  `,
  styles: `
    :host {
      display: block;
    }
    .ev-head {
      display: grid;
      gap: 1.5rem;
      min-width: 0;
    }
    .ev-back {
      justify-self: start;
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      min-height: 2.75rem;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 600;
      cursor: pointer;
    }
    .ev-back:hover {
      color: var(--color-text);
    }
    .ev-back:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .ev-head__row {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 1.25rem 2rem;
    }
    .ev-head__title {
      display: grid;
      gap: 0.625rem;
      min-width: 0;
      flex: 1 1 28rem;
    }
    .ev-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 0.625rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .ev-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.375rem 0.75rem;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--color-text-secondary) 12%, transparent);
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 700;
      line-height: 1.2;
    }
    .ev-pill--primary {
      background: color-mix(in srgb, var(--color-primary) 12%, transparent);
      color: var(--color-primary);
    }
    .ev-pill--info {
      background: color-mix(in srgb, var(--color-info) 12%, transparent);
      color: var(--color-info);
    }
    .ev-pill--success {
      background: color-mix(in srgb, var(--color-success) 12%, transparent);
      color: var(--color-success);
    }
    .ev-pill--special {
      background: color-mix(in srgb, var(--color-special) 14%, transparent);
      color: var(--color-special);
    }
    .ev-pill--bare {
      padding: 0;
      background: transparent;
    }
    .ev-title {
      margin: 0;
      color: var(--color-text);
      font-size: clamp(1.75rem, 4vw, 2.5rem);
      font-weight: 800;
      line-height: 1.1;
      overflow-wrap: anywhere;
    }
    .ev-meta {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 1.0625rem;
      font-weight: 500;
    }
    .ev-head__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.625rem;
    }
    .ev-going {
      display: grid;
      justify-items: end;
      gap: 0.5rem;
    }
    .ev-going__label {
      margin: 0;
      color: var(--color-text);
      font-size: 1rem;
      font-weight: 700;
    }
    .ev-going__bar {
      width: 13.75rem;
      height: 0.5rem;
      overflow: hidden;
      border-radius: var(--radius-sm);
      background: var(--color-surface-2);
    }
    .ev-going__bar span {
      display: block;
      height: 100%;
      border-radius: inherit;
      background: var(--color-primary);
    }
    @media (max-width: 40rem) {
      .ev-head {
        gap: 1rem;
      }
      .ev-meta {
        font-size: 0.9375rem;
      }
      .ev-going {
        justify-items: start;
        width: 100%;
      }
      .ev-going__bar {
        width: 100%;
      }
      .ev-head__actions {
        width: 100%;
      }
      .ev-head__actions .btn {
        flex: 1 1 auto;
        justify-content: center;
      }
    }
  `,
})
export class EventHeader {
  private readonly translate = inject(TranslateService);

  readonly event = input.required<EventDetailView>();
  /** Show the manager header (actions) instead of the member's "going" meter. */
  readonly manage = input(false);
  /** The viewer created the event: shows the "Your event" pill. */
  readonly isOwner = input(false);
  readonly canEdit = input(false);
  readonly canDelete = input(false);
  readonly saving = input(false);
  /** Short date and start time, e.g. "Sat 12 · 20:00". */
  readonly dateLabel = input('');
  /** Mass, start and caller in one line. */
  readonly metaLine = input('');
  /** Signed-up members and the seats the roster offers, for the member's meter. */
  readonly going = input(0);
  readonly capacity = input(0);
  readonly tab = input.required<string>();
  readonly tabOptions = input.required<readonly TabOption[]>();

  readonly back = output<void>();
  readonly edit = output<void>();
  readonly copyDiscord = output<void>();
  readonly start = output<number>();
  readonly cancel = output<number>();
  readonly uncancel = output<number>();
  readonly stop = output<number>();
  readonly archive = output<void>();
  readonly unarchive = output<void>();
  readonly tabChange = output<string>();

  protected readonly compName = computed(() => {
    const detail = this.event();
    return detail.active_comp_name || detail.comp_name || '';
  });

  protected readonly linkBadge = computed(() => {
    const detail = this.event();
    if (!detail.is_link) return '';
    return detail.source_tenant_name
      ? this.t('events.linkFrom', { name: detail.source_tenant_name })
      : this.t('events.linkShared');
  });

  protected readonly goingPercent = computed(() => {
    const total = this.capacity();
    return total > 0 ? Math.min(100, Math.round((this.going() / total) * 100)) : 0;
  });

  /** Start / cancel / reopen / stop for the status, then archive or restore. */
  protected readonly lifecycleItems = computed<MenuItem[]>(() => {
    const detail = this.event();
    const items: MenuItem[] = [];
    if (this.canEdit() && !detail.archived_at) {
      if (detail.status === 'scheduled') {
        items.push({ id: 'start', label: this.t('events.start'), icon: 'sparkles' });
        items.push({ id: 'cancel', label: this.t('events.cancel'), icon: 'close', danger: true });
      } else if (detail.status === 'cancelled') {
        items.push({ id: 'uncancel', label: this.t('events.uncancel'), icon: 'refresh' });
      } else if (detail.status === 'live') {
        items.push({ id: 'stop', label: this.t('events.stop'), icon: 'close', danger: true });
      }
    }
    if (this.canDelete()) {
      items.push(
        detail.archived_at
          ? {
              id: 'unarchive',
              label: this.t('events.unarchive'),
              icon: 'package',
              disabled: this.saving(),
              separatorBefore: items.length > 0,
            }
          : {
              id: 'archive',
              label: this.t('events.archive'),
              icon: 'package',
              disabled: this.saving(),
              separatorBefore: items.length > 0,
            },
      );
    }
    return items;
  });

  protected onLifecycle(id: string): void {
    const eventId = this.event().id;
    switch (id as LifecycleAction) {
      case 'start':
        this.start.emit(eventId);
        break;
      case 'cancel':
        this.cancel.emit(eventId);
        break;
      case 'uncancel':
        this.uncancel.emit(eventId);
        break;
      case 'stop':
        this.stop.emit(eventId);
        break;
      case 'archive':
        this.archive.emit();
        break;
      case 'unarchive':
        this.unarchive.emit();
        break;
    }
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
