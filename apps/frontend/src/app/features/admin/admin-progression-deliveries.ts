import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { DiscordRoleView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DataTable } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import type { DataTableColumn } from '../../shared/components/data-table/data-table-column';
import { Dialog } from '../../shared/components/dialog/dialog';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import type { MenuItem } from '../../shared/components/menu/menu';
import { Menu } from '../../shared/components/menu/menu';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import type { PassDeliveryQueueItem, PassDeliveryRecord } from './progression-admin.models';

const KIND_LABELS: Record<string, TranslationKey> = {
  title: 'admin.progression.rewardKindTitle',
  discord_role: 'admin.progression.rewardKindDiscordRole',
  silver: 'admin.progression.rewardKindSilver',
  item: 'admin.progression.rewardKindItem',
  other: 'admin.progression.rewardKindOther',
};

const queueKey = (row: PassDeliveryQueueItem): string => `${row.reward_id}:${row.user_id}`;

/**
 * Unlocked manual Guild Pass rewards waiting for an officer, with "mark delivered" and "skip".
 * Requires `progression.rewards.deliver`; the parent only renders it for holders.
 */
@Component({
  selector: 'app-admin-progression-deliveries',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [COMPACT_FEATURE_STYLES, ADMIN_ACTIVITY_STYLES],
  imports: [DataTable, DataTableCell, Dialog, ErrorState, Loading, Menu],
  template: `
    <section class="act-panel" aria-labelledby="progression-deliveries-title">
      <div class="act-panel__head">
        <div>
          <h2 id="progression-deliveries-title" class="act-panel__title">
            {{ t('admin.progression.deliveriesTitle') }}
            @if (!loading() && !loadFailed()) {
              <span class="act-tag act-tone-neutral num">{{ queue().length }}</span>
            }
          </h2>
          <p class="act-panel__hint">{{ t('admin.progression.deliveriesHint') }}</p>
        </div>
        <button type="button" class="btn btn--ghost btn--sm" [disabled]="loading()" (click)="load()">
          {{ t('common.refresh') }}
        </button>
      </div>

      <div class="act-panel__body">
      @if (loading()) {
        <app-loading variant="table" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else {
        <app-data-table
          [columns]="columns"
          [rows]="queue()"
          [trackBy]="trackRow"
          [ariaLabel]="t('admin.progression.deliveriesTitle')"
          [hideSearch]="queue().length < 10"
          [hidePageSize]="true"
          [pageSize]="25"
          [syncUrl]="false"
          emptyLabel="admin.progression.deliveriesEmpty"
          mobileLayout="stack"
          emptyIcon="check"
        >
          <ng-template dataTableCell="reward" let-row>
            <span class="font-medium">{{ row.title }}</span>
            <span class="text-xs" style="color: var(--color-text-secondary)">
              · {{ t('admin.progression.deliveriesAtLevel', { level: row.level }) }} · {{ kindLabel(row.kind) }}
              @if (row.discord_role_id) {
                · {{ roleLabel(row.discord_role_id) }}
              }
            </span>
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            <div class="flex items-center justify-end gap-1">
              <button type="button" class="btn btn--soft btn--sm"
                [disabled]="busy().has(key(row))"
                [attr.aria-label]="t('admin.progression.deliveriesMarkNamed', { name: row.title, member: row.username })"
                (click)="record(row, 'delivered')">
                {{ t('admin.progression.deliveriesMark') }}
              </button>
              <app-menu
                [items]="rowMenu()"
                [label]="t('admin.progression.deliveriesMore', { name: row.title, member: row.username })"
                (itemSelect)="skipping.set(row)"
              />
            </div>
          </ng-template>
        </app-data-table>
      }
      </div>
    </section>

    @if (skipping(); as row) {
      <app-dialog [title]="t('admin.progression.deliveriesSkipTitle')" (closed)="closeSkip()">
        <form id="delivery-skip-form" class="grid gap-3" (submit)="confirmSkip($event, row)">
          <p>{{ t('admin.progression.deliveriesSkipBody', { name: row.title, member: row.username }) }}</p>
          <label class="grid gap-1.5">
            <span class="label">{{ t('admin.progression.deliveriesNote') }}</span>
            <input class="input" type="text" maxlength="280" [value]="skipNote()"
              (input)="setSkipNote($event)" />
          </label>
        </form>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="closeSkip()">{{ t('common.cancel') }}</button>
          <button type="submit" form="delivery-skip-form" class="btn btn--primary">
            {{ t('admin.progression.deliveriesSkip') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminProgressionDeliveries {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Season to read; `null` lets the backend pick the covering season. */
  readonly seasonId = input<number | null>(null);
  readonly discordRoles = input<readonly DiscordRoleView[]>([]);

  protected readonly queue = signal<PassDeliveryQueueItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal<ReadonlySet<string>>(new Set());
  protected readonly skipping = signal<PassDeliveryQueueItem | null>(null);
  protected readonly skipNote = signal('');
  private loadToken = 0;

  protected readonly columns: readonly DataTableColumn<PassDeliveryQueueItem>[] = [
    { key: 'username', label: 'admin.progression.deliveriesMember', accessor: (row) => row.username },
    { key: 'user_level', label: 'admin.progression.level', align: 'right', accessor: (row) => row.user_level },
    { key: 'reward', label: 'admin.progression.deliveriesReward', accessor: (row) => row.title },
    { key: 'actions', label: 'common.actions', align: 'right' },
  ];

  protected readonly rowMenu = computed<MenuItem[]>(() => [
    { id: 'skip', label: this.t('admin.progression.deliveriesSkip') },
  ]);

  protected readonly trackRow = queueKey;
  protected readonly key = queueKey;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    effect(() => {
      const seasonId = this.seasonId();
      untracked(() => void this.load(seasonId));
    });
  }

  async load(seasonId: number | null = this.seasonId()): Promise<void> {
    const token = ++this.loadToken;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const rows = await firstValueFrom(
        this.api.get<PassDeliveryQueueItem[]>('api/progression/rewards/queue', {
          season_id: seasonId ?? undefined,
        }),
      );
      if (token === this.loadToken) {
        this.queue.set(Array.isArray(rows) ? rows : []);
      }
    } catch {
      if (token === this.loadToken) {
        this.loadFailed.set(true);
      }
    } finally {
      if (token === this.loadToken) {
        this.loading.set(false);
      }
    }
  }

  protected kindLabel(kind: string): string {
    const key = KIND_LABELS[kind];
    return key ? this.t(key) : kind;
  }

  protected roleLabel(roleId: string): string {
    return this.discordRoles().find((role) => role.id === roleId)?.name ?? roleId;
  }

  protected setSkipNote(event: Event): void {
    this.skipNote.set((event.target as HTMLInputElement).value);
  }

  protected closeSkip(): void {
    this.skipping.set(null);
    this.skipNote.set('');
  }

  protected async confirmSkip(submit: SubmitEvent, row: PassDeliveryQueueItem): Promise<void> {
    submit.preventDefault();
    const note = this.skipNote().trim();
    this.closeSkip();
    await this.record(row, 'skipped', note || null);
  }

  protected async record(
    row: PassDeliveryQueueItem,
    status: 'delivered' | 'skipped',
    note: string | null = null,
  ): Promise<void> {
    const key = queueKey(row);
    this.busy.update((set) => new Set(set).add(key));
    try {
      const body: PassDeliveryRecord = { user_id: row.user_id, status, note };
      await firstValueFrom(this.api.post(`api/progression/rewards/${row.reward_id}/deliveries`, body));
      this.queue.update((rows) => rows.filter((item) => queueKey(item) !== key));
      this.toasts.success(this.t(
        status === 'delivered' ? 'admin.progression.deliveriesDelivered' : 'admin.progression.deliveriesSkipped',
        { name: row.title, member: row.username },
      ));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.busy.update((set) => {
        const next = new Set(set);
        next.delete(key);
        return next;
      });
    }
  }
}
