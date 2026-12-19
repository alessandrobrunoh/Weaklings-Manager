import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';

import type { InventoryItemView, MyInventoryView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { type TabOption, Tabs } from '../../shared/components/tabs/tabs';
import { regearItemIconUrl } from '../regears/regear-items';
import { ProfileHeader } from '../settings/profile-header';
import { type InventoryStatus, inventoryAction, inventoryStatus, itemTier } from './pass-rules';
import { KIND_ICONS, KIND_LABELS } from './pass-track';

type InventoryTab = 'open' | 'delivered';

const STATUS_CHIPS: Readonly<
  Record<InventoryStatus, { tone: 'neutral' | 'info' | 'success'; icon: IconName; label: TranslationKey }>
> = {
  available: { tone: 'info', icon: 'package', label: 'inventory.status.available' },
  requested: { tone: 'neutral', icon: 'hourglass', label: 'inventory.status.requested' },
  delivered: { tone: 'success', icon: 'check', label: 'inventory.status.delivered' },
};

const SOURCE_LABELS: Readonly<Record<string, TranslationKey>> = {
  pass_level: 'inventory.source.pass',
  season_end: 'inventory.source.seasonEnd',
  admin: 'inventory.source.admin',
};

/**
 * `/inventory`: everything the member owns from the Guild Pass, season-end rewards and officers,
 * reached from the profile (its Inventory tab and the profile menu) and from the Guild Pass.
 * Open items (available or requested) first, delivered ones on their own tab. The member asks an
 * officer for an item, or takes the ask back; officers hand items over from the member's
 * Inventory tab under Members.
 */
@Component({
  selector: 'app-inventory',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, PageHeader, ProfileHeader, StatusChip, Tabs],
  template: `
    <app-profile-header active="inventory" [compact]="true" />

    <app-page-header
      [title]="t('inventory.title')"
      [subtitle]="t('inventory.subtitle')"
      backLink="/pass"
      [backLabel]="t('pass.title')"
    />

    @if (state() === 'loading') {
      <app-loading variant="table" [label]="t('common.loading')" />
    } @else if (state() === 'error') {
      <app-error-state [message]="t('inventory.loadError')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else {
      <app-tabs
        variant="pill"
        [options]="tabs()"
        [active]="tab()"
        [ariaLabel]="t('inventory.title')"
        (activeChange)="selectTab($event)"
      />

      @if (visible().length === 0) {
        <app-empty-state
          icon="backpack"
          [message]="t(tab() === 'open' ? 'inventory.emptyOpen' : 'inventory.emptyDelivered')"
          [hint]="t('inventory.emptyHint')"
        />
      } @else {
        <ul class="grid">
          @for (item of visible(); track item.id) {
            <li class="item">
              <div class="item__top">
                <span class="item__art" aria-hidden="true">
                  @if (item.item_identifier) {
                    <img [src]="iconUrl(item.item_identifier)" alt="" width="64" height="64" loading="lazy" />
                  } @else {
                    <app-icon [name]="kindIcon(item.kind)" size="1.75rem" />
                  }
                </span>
                <app-status-chip
                  [value]="statusOf(item)"
                  [toneOverride]="chip(item).tone"
                  [icon]="chip(item).icon"
                  [label]="t(chip(item).label)"
                />
              </div>
              <p class="item__kind">{{ kindLabel(item.kind) }}</p>
              <h2 class="item__title">{{ item.title }}</h2>
              @if (detail(item); as text) {
                <p class="item__detail">{{ text }}</p>
              }
              @if (item.description) {
                <p class="item__desc">{{ item.description }}</p>
              }
              <p class="item__meta">
                {{ t(sourceLabel(item.source)) }}<span aria-hidden="true"> · </span>{{ formatDate(item.created_at) }}
              </p>
              @if (item.status === 'delivered' && item.delivered_by_name) {
                <p class="item__meta">{{ t('inventory.deliveredBy', { name: item.delivered_by_name, date: formatDate(item.delivered_at ?? item.created_at) }) }}</p>
              }
              @if (item.note) {
                <p class="item__note">{{ item.note }}</p>
              }
              @switch (action(item)) {
                @case ('request') {
                  <button type="button" class="btn btn--soft btn--sm item__action" [disabled]="busy() === item.id"
                    [attr.aria-label]="t('inventory.requestNamed', { name: item.title })"
                    (click)="request(item)">
                    <app-icon name="send" size="0.875rem" />
                    {{ t('inventory.request') }}
                  </button>
                }
                @case ('cancel') {
                  <button type="button" class="btn btn--ghost btn--sm item__action" [disabled]="busy() === item.id"
                    [attr.aria-label]="t('inventory.cancelNamed', { name: item.title })"
                    (click)="cancel(item)">
                    {{ t('inventory.cancel') }}
                  </button>
                }
              }
            </li>
          }
        </ul>
      }
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
        min-width: 0;
      }

      p,
      h2,
      ul {
        margin: 0;
      }

      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
        gap: 1rem;
        padding: 0;
        list-style: none;
      }

      .item {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
        min-width: 0;
        padding: 1.25rem;
        border-radius: var(--radius-cards);
        background: var(--color-surface);
      }

      .item__top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 0.5rem;
        margin-bottom: 0.375rem;
      }

      .item__art {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 4rem;
        height: 4rem;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        color: var(--color-warning);
      }

      .item__art img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }

      .item__kind {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-2xs);
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }

      .item__title {
        font-size: var(--ui-text-lg);
        font-weight: 700;
        overflow-wrap: anywhere;
      }

      .item__detail,
      .item__desc,
      .item__meta {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
        overflow-wrap: anywhere;
      }

      .item__note {
        padding: 0.5rem 0.75rem;
        border-radius: var(--radius-md);
        background: var(--color-surface-2);
        font-size: var(--ui-text-sm);
      }

      .item__action {
        align-self: flex-start;
        margin-top: auto;
      }

      .item__meta + .item__action,
      .item__note + .item__action,
      .item__desc + .item__action {
        margin-top: 0.5rem;
      }
    `,
  ],
})
export class Inventory {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly items = signal<InventoryItemView[]>([]);
  protected readonly state = signal<'loading' | 'error' | 'ready'>('loading');
  protected readonly tab = signal<InventoryTab>('open');
  protected readonly busy = signal<number | null>(null);

  private readonly open = computed(() => this.items().filter((item) => inventoryStatus(item.status) !== 'delivered'));
  private readonly delivered = computed(() => this.items().filter((item) => inventoryStatus(item.status) === 'delivered'));

  protected readonly visible = computed(() => (this.tab() === 'open' ? this.open() : this.delivered()));

  protected readonly tabs = computed<TabOption[]>(() => [
    { id: 'open', label: this.t('inventory.tabOpen'), count: this.open().length },
    { id: 'delivered', label: this.t('inventory.tabDelivered'), count: this.delivered().length },
  ]);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.state.set('loading');
    try {
      const inventory = await firstValueFrom(this.api.get<MyInventoryView>('api/progression/inventory/me'));
      this.items.set(inventory.items ?? []);
      this.state.set('ready');
    } catch {
      this.state.set('error');
    }
  }

  protected selectTab(id: string): void {
    this.tab.set(id === 'delivered' ? 'delivered' : 'open');
  }

  protected async request(item: InventoryItemView): Promise<void> {
    await this.act(
      item,
      this.api.post<InventoryItemView>(`api/progression/inventory/items/${item.id}/request`, {}),
      'inventory.requested',
    );
  }

  protected async cancel(item: InventoryItemView): Promise<void> {
    await this.act(
      item,
      this.api.post<InventoryItemView>(`api/progression/inventory/items/${item.id}/cancel-request`, {}),
      'inventory.cancelled',
    );
  }

  protected statusOf(item: InventoryItemView): InventoryStatus {
    return inventoryStatus(item.status);
  }

  protected chip(item: InventoryItemView) {
    return STATUS_CHIPS[this.statusOf(item)];
  }

  protected action(item: InventoryItemView): 'request' | 'cancel' | null {
    return inventoryAction(item);
  }

  protected kindLabel(kind: string): string {
    return this.t(KIND_LABELS[kind] ?? 'season.pass.kind.other');
  }

  protected kindIcon(kind: string): IconName {
    return KIND_ICONS[kind] ?? 'gift';
  }

  protected sourceLabel(source: string): TranslationKey {
    return SOURCE_LABELS[source] ?? 'inventory.source.admin';
  }

  protected iconUrl(identifier: string): string {
    return regearItemIconUrl(identifier, 1, 128);
  }

  protected detail(item: InventoryItemView): string | null {
    const parts: string[] = [];
    const tier = itemTier(item.item_identifier);
    if (tier) {
      parts.push(this.t('pass.pop.tier', { tier }));
    }
    if (item.kind === 'silver' && item.silver_amount) {
      parts.push(this.t('pass.pop.silver', { amount: item.silver_amount.toLocaleString(this.translate.locale()) }));
    }
    if (item.quantity > 1) {
      parts.push(`×${item.quantity}`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  protected formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? iso
      : new Intl.DateTimeFormat(this.translate.locale(), { dateStyle: 'medium' }).format(date);
  }

  private async act(
    item: InventoryItemView,
    call: Observable<InventoryItemView>,
    successKey: TranslationKey,
  ): Promise<void> {
    this.busy.set(item.id);
    try {
      const updated = await firstValueFrom(call);
      this.items.update((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
      this.toasts.success(this.t(successKey, { name: item.title }));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.busy.set(null);
    }
  }
}
