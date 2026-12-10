import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  GiveawayDetailView,
  GiveawayEntryView,
  GiveawayStatus,
} from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import {
  EntityHeader,
  type EntityMenuItem,
} from '../../shared/components/entity-header/entity-header';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { albionItemQualityLabel } from '../../shared/data/albion-item-quality';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { AdminActivityIcon } from './admin-activity-icon';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';

/**
 * Officer detail for one giveaway.
 *
 * The header carries the status, the meta line, the key numbers and the one action that matters
 * while the giveaway is open (drawing a winner). Cancelling sits in the overflow menu. Both state
 * changes confirm in a dialog first, because a draw awards silver to the winner.
 */
@Component({
  selector: 'app-admin-giveaway-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    COMPACT_FEATURE_STYLES,
    ADMIN_ACTIVITY_STYLES,
    `
      .back-to-list {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        margin-bottom: 1rem;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
        font-weight: 600;
        text-decoration: none;
      }
      .back-to-list:hover {
        color: var(--color-text);
      }
      .prize-art {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 2.75rem;
        height: 2.75rem;
        overflow: hidden;
        border-radius: var(--radius-lg);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
      }
      .prize-art img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }
      .giveaway-facts {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 1rem;
        margin: 0;
      }
      .giveaway-facts dt {
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .giveaway-facts dd {
        margin: 0;
        color: var(--color-text-heading);
        font-size: 1.5rem;
        font-weight: 800;
        line-height: 1.2;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `,
  ],
  imports: [
    AdminActivityIcon,
    DataTable,
    DataTableCell,
    Dialog,
    EmptyState,
    EntityHeader,
    ErrorState,
    Icon,
    Loading,
    RouterLink,
    StatusChip,
  ],
  template: `
    <a class="back-to-list" routerLink="/admin/giveaways">
      <app-icon name="chevron-left" size="0.875rem" />
      {{ t('giveaways.backToList') }}
    </a>

    @if (loading()) {
      <app-loading variant="detail" />
    } @else if (detail(); as giveaway) {
      <app-entity-header
        [title]="giveaway.title"
        [description]="giveaway.description"
        [menuItems]="menuItems()"
        [menuLabel]="t('entityHeader.moreActions')"
        (menuSelect)="onMenu($event)"
      >
        <span entityBadges class="flex flex-wrap gap-2">
          @if (giveaway.status === 'open') {
            <span class="act-tag act-tone-success">{{ t('giveaways.live') }}</span>
          } @else {
            <app-status-chip [value]="giveaway.status" [label]="statusLabel(giveaway.status)" />
          }
        </span>

        <div entityMeta class="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span>{{ t('giveaways.hostedBy') }} {{ giveaway.created_by_username }}</span>
          <span>{{ t('giveaways.ends') }} {{ formatWhen(giveaway.ends_at) }}</span>
          @if (giveaway.drawn_at) {
            <span>{{ t('giveaways.drawnAt') }} {{ formatWhen(giveaway.drawn_at) }}</span>
          }
        </div>

        @if (canAct()) {
          <button
            entityPrimary
            type="button"
            class="btn btn--primary"
            [disabled]="acting()"
            (click)="drawConfirmOpen.set(true)"
          >
            <app-icon name="sparkles" size="1.125rem" />
            {{ t('giveaways.drawNow') }}
          </button>
        }

        <div entitySummary>
          <dl class="giveaway-facts">
            <div>
              <dt>{{ t('giveaways.peopleJoined') }}</dt>
              <dd class="num" style="text-align: start">{{ giveaway.entries.length }}</dd>
            </div>
            <div>
              <dt>{{ t('giveaways.prizes') }}</dt>
              <dd class="num" style="text-align: start">{{ giveaway.prizes.length }}</dd>
            </div>
            <div>
              <dt>{{ t('giveaways.winner') }}</dt>
              <dd>{{ giveaway.winner_username ?? t('giveaways.none') }}</dd>
            </div>
          </dl>
        </div>
      </app-entity-header>

      <div class="act-stack mt-8">
      <section class="act-panel" aria-labelledby="giveaway-prizes-title">
        <div class="act-panel__head">
          <div>
            <h2 id="giveaway-prizes-title" class="act-panel__title">{{ t('giveaways.prizes') }}</h2>
            <p class="act-panel__hint">{{ t('giveaways.prizesHint') }}</p>
          </div>
        </div>
        @for (prize of giveaway.prizes; track prize.id) {
          <div class="act-row">
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <span class="prize-art">
                @if (prize.openalbion_item_icon && !failedIcons().has(prize.openalbion_item_icon)) {
                  <img [src]="prize.openalbion_item_icon" alt="" loading="lazy"
                    (error)="markIconFailed(prize.openalbion_item_icon)" />
                } @else {
                  <app-admin-activity-icon name="gift" size="1.25rem" />
                }
              </span>
              <div class="act-row__text">
                <p class="act-row__title">{{ prize.openalbion_item_name }}</p>
                <p class="act-row__hint">
                  @if (prize.openalbion_item_tier) {
                    {{ t('giveaways.tier') }} {{ prize.openalbion_item_tier }} ·
                  }
                  {{ t('giveaways.quality') }} {{ qualityLabel(prize.openalbion_item_quality) }}
                </p>
              </div>
            </div>
            <span class="act-row__control num font-semibold">
              <span class="sr-only">{{ t('giveaways.quantity') }}</span>×{{ prize.quantity }}
            </span>
          </div>
        }
        @if (hasSilver(giveaway)) {
          <div class="act-row">
            <div class="act-row__text">
              <p class="act-row__title">{{ t('giveaways.field.silver') }}</p>
              @if (giveaway.silver_transaction_id) {
                <p class="act-row__hint">{{ t('giveaways.silverTx') }} #{{ giveaway.silver_transaction_id }}</p>
              }
            </div>
            <span class="act-row__control num font-semibold">{{ giveaway.silver_amount }}</span>
          </div>
        }
        @if (hasRegear(giveaway)) {
          <div class="act-row">
            <div class="act-row__text">
              <p class="act-row__title">{{ t('giveaways.field.regearBonus') }}</p>
            </div>
            <span class="act-row__control num font-semibold">+{{ giveaway.regear_request_bonus }}</span>
          </div>
        }
        @if (giveaway.prizes.length === 0 && !hasSilver(giveaway) && !hasRegear(giveaway)) {
          <div class="act-panel__body">
            <app-empty-state compact icon="package" [message]="t('giveaways.prizesEmpty')" />
          </div>
        }
      </section>

      <section class="act-section" aria-labelledby="giveaway-entrants-title">
        <h2 id="giveaway-entrants-title" class="section-title">{{ t('giveaways.participants') }}</h2>
        <app-data-table
          [columns]="entryColumns"
          [rows]="giveaway.entries"
          [trackBy]="trackEntry"
          [syncUrl]="false"
          [mobileLayout]="'stack'"
          [ariaLabel]="t('giveaways.participants')"
          emptyLabel="giveaways.noEntrants"
        >
          <ng-template dataTableCell="entered_at" let-entry>
            {{ formatWhen(entry.entered_at) }}
          </ng-template>
        </app-data-table>
      </section>
      </div>

      <app-dialog
        [open]="drawConfirmOpen()"
        [title]="t('giveaways.drawConfirm.title')"
        size="sm"
        (closed)="drawConfirmOpen.set(false)"
      >
        <p class="text-sm">{{ t('giveaways.drawConfirm.body') }}</p>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="drawConfirmOpen.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--primary" [disabled]="acting()" (click)="draw()">
            {{ t('giveaways.drawNow') }}
          </button>
        </div>
      </app-dialog>

      <app-dialog
        [open]="cancelConfirmOpen()"
        [title]="t('giveaways.cancelConfirm.title')"
        size="sm"
        (closed)="cancelConfirmOpen.set(false)"
      >
        <p class="text-sm">{{ t('giveaways.cancelConfirm.body') }}</p>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="cancelConfirmOpen.set(false)">
            {{ t('giveaways.cancelConfirm.keep') }}
          </button>
          <button type="button" class="btn btn--danger" [disabled]="acting()" (click)="cancel()">
            {{ t('giveaways.cancelConfirm.confirm') }}
          </button>
        </div>
      </app-dialog>
    } @else if (notFound()) {
      <app-error-state variant="not-found">
        <a class="btn btn--soft btn--sm" routerLink="/admin/giveaways">{{ t('giveaways.backToList') }}</a>
      </app-error-state>
    } @else {
      <app-error-state
        [message]="t('common.error')"
        [retryLabel]="t('common.retry')"
        (retry)="load()"
      />
    }
  `,
})
export class AdminGiveawayDetail {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(TranslateService);

  protected readonly loading = signal(true);
  protected readonly notFound = signal(false);
  protected readonly acting = signal(false);
  protected readonly drawConfirmOpen = signal(false);
  protected readonly cancelConfirmOpen = signal(false);
  protected readonly detail = signal<GiveawayDetailView | null>(null);
  /** Prize image URLs that failed to load; they fall back to the gift glyph. */
  protected readonly failedIcons = signal<ReadonlySet<string>>(new Set());
  protected readonly canManage = computed(() => this.auth.hasPermission('giveaways.manage'));
  /** Draw and cancel are only meaningful while the giveaway is still open. */
  protected readonly canAct = computed(
    () => this.canManage() && this.detail()?.status === 'open',
  );
  protected readonly menuItems = computed<EntityMenuItem[]>(() =>
    this.canAct() ? [{ id: 'cancel', label: this.t('giveaways.cancelGiveaway'), danger: true }] : [],
  );

  protected readonly entryColumns: DataTableColumn<GiveawayEntryView>[] = [
    {
      key: 'username',
      label: 'giveaways.entrant',
      sortable: true,
      searchable: true,
      accessor: (entry) => entry.username,
    },
    {
      key: 'entered_at',
      label: 'giveaways.enteredAt',
      sortable: true,
      accessor: (entry) => entry.entered_at,
    },
  ];

  protected readonly trackEntry = (entry: GiveawayEntryView): number => entry.id;

  constructor() {
    void this.load();
  }

  protected t(key: TranslationKey): string {
    return this.i18n.t(key);
  }

  protected markIconFailed(icon: string): void {
    this.failedIcons.update((set) => new Set(set).add(icon));
  }

  protected qualityLabel(quality: number): string {
    return albionItemQualityLabel(quality);
  }

  protected statusLabel(status: GiveawayStatus): string {
    return this.t(`giveaways.status.${status}` as TranslationKey);
  }

  protected formatWhen(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(this.i18n.locale());
  }

  protected hasSilver(giveaway: GiveawayDetailView): boolean {
    return Number(giveaway.silver_amount ?? 0) > 0;
  }

  protected hasRegear(giveaway: GiveawayDetailView): boolean {
    return (giveaway.regear_request_bonus ?? 0) > 0;
  }

  protected onMenu(id: string): void {
    if (id === 'cancel') {
      this.cancelConfirmOpen.set(true);
    }
  }

  protected async draw(): Promise<void> {
    const id = this.detail()?.id;
    if (!id) return;
    this.acting.set(true);
    try {
      this.detail.set(await firstValueFrom(this.api.post<GiveawayDetailView>(`api/giveaways/${id}/draw`)));
      this.drawConfirmOpen.set(false);
      this.toasts.success(this.t('giveaways.drawn'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.acting.set(false);
    }
  }

  protected async cancel(): Promise<void> {
    const id = this.detail()?.id;
    if (!id) return;
    this.acting.set(true);
    try {
      this.detail.set(await firstValueFrom(this.api.post<GiveawayDetailView>(`api/giveaways/${id}/cancel`)));
      this.cancelConfirmOpen.set(false);
      this.toasts.success(this.t('giveaways.cancelled'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.acting.set(false);
    }
  }

  protected async load(): Promise<void> {
    const id = Number(this.route.snapshot.paramMap.get('giveawayId'));
    this.loading.set(true);
    this.notFound.set(false);
    try {
      this.detail.set(await firstValueFrom(this.api.get<GiveawayDetailView>(`api/giveaways/${id}`)));
    } catch (error) {
      this.detail.set(null);
      if (error instanceof ApiError && error.status === 404) {
        this.notFound.set(true);
      }
    } finally {
      this.loading.set(false);
    }
  }
}
