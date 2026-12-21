import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  ExpireBalanceRequest,
  TransactionView,
  UnclaimedAge,
  UnclaimedBalance,
  UnclaimedBalancesReport,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { Dialog } from '../../shared/components/dialog/dialog';
import { Icon } from '../../shared/components/icon/icon';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { ECONOMY_PAGE_STYLES } from './economy-page.styles';
import { unclaimedTone, unclaimedTotals } from './unclaimed-balances';

const AGE_LABEL: Readonly<Record<UnclaimedAge, TranslationKey>> = {
  two_weeks: 'admin.unclaimed.twoWeeks',
  four_weeks: 'admin.unclaimed.fourWeeks',
};

/**
 * "Unclaimed" tab of the withdrawal queue: members who have not withdrawn their silver for two
 * weeks or more, oldest first. Rows from two weeks are amber, from four weeks red (the chip says
 * which in words too). "Expire" moves the member's credits older than two weeks to the guild bank
 * after a confirmation. The parent owns the report (it also feeds the tab count) and reloads it
 * on `changed`.
 */
@Component({
  selector: 'app-admin-unclaimed-balances',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, DataTable, DataTableCell, Dialog, Icon, StatusChip],
  styles: [ECONOMY_PAGE_STYLES, `
    .uc-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .uc-member {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-inline-size: 0;
    }
    .uc-member__text {
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
    }
    .uc-member__name {
      overflow: hidden;
      color: var(--color-text);
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .uc-member__meta {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-xs, 0.75rem);
    }
    .uc-amount--warning {
      color: var(--color-warning);
    }
    .uc-amount--error {
      color: var(--color-error);
    }
    .uc-balance {
      color: var(--color-text-secondary);
    }
    /* The whole row takes the bracket's tint, so the two ages read apart at a glance. */
    :host ::ng-deep tr:has(.uc-row--warning) > td {
      background: color-mix(in oklab, var(--color-warning) 6%, transparent);
    }
    :host ::ng-deep tr:has(.uc-row--error) > td {
      background: color-mix(in oklab, var(--color-error) 8%, transparent);
    }
  `],
  template: `
    <section class="grid gap-4" aria-labelledby="uc-heading">
      <div class="eco-heading">
        <h2 class="eco-heading__title" id="uc-heading">
          {{ t('admin.unclaimed.title') }} · <span class="num">{{ members().length }}</span>
        </h2>
        <p class="eco-heading__hint">{{ t('admin.unclaimed.hint', { days: staleDays() }) }}</p>
      </div>

      @if (members().length > 0) {
        <div class="uc-legend" role="list" [attr.aria-label]="t('admin.unclaimed.legend')">
          @for (age of ages; track age) {
            <span role="listitem">
              <app-status-chip
                [value]="age"
                [toneOverride]="tone(age)"
                [icon]="age === 'four_weeks' ? 'alert' : 'clock'"
                [label]="
                  t(ageLabel(age)) +
                  ': ' +
                  t('admin.unclaimed.bracketTotal', {
                    members: totals()[age].members,
                    amount: formatAmount(totals()[age].amount),
                  })
                "
              />
            </span>
          }
        </div>
      }

      <app-data-table
        [columns]="columns()"
        [rows]="members()"
        [loading]="loading()"
        [error]="error()"
        (retry)="retry.emit()"
        [trackBy]="trackRow"
        [syncUrl]="false"
        [stickyFirstColumn]="true"
        [ariaLabel]="t('admin.unclaimed.title')"
        [searchPlaceholder]="t('admin.withdrawals.search')"
        [itemLabel]="t('admin.unclaimed.itemLabel')"
        emptyIcon="bank"
        [emptyTitle]="t('admin.unclaimed.empty')"
        [emptySubtitle]="t('admin.unclaimed.emptyHint', { days: staleDays() })"
        exportFileName="unclaimed-balances"
      >
        <ng-template dataTableCell="username" let-row>
          <div class="uc-member" [class]="'uc-row--' + tone(row.age)">
            <app-avatar [userId]="row.user_id" [username]="row.username" size="sm" />
            <div class="uc-member__text">
              <span class="uc-member__name">{{ row.username }}</span>
              @if (row.guild_name) {
                <span class="uc-member__meta">{{ row.guild_name }}</span>
              }
            </div>
          </div>
        </ng-template>

        <ng-template dataTableCell="age" let-row>
          <app-status-chip
            [value]="row.age"
            [toneOverride]="tone(row.age)"
            [icon]="row.age === 'four_weeks' ? 'alert' : 'clock'"
            [label]="ageText(row)"
          />
        </ng-template>

        <ng-template dataTableCell="unclaimed_total" let-row>
          <span class="num font-semibold" [class]="'uc-amount--' + tone(row.age)">
            {{ formatAmount(row.unclaimed_total) }}
          </span>
        </ng-template>

        <ng-template dataTableCell="balance" let-row>
          <span class="num uc-balance">{{ formatAmount(row.balance) }}</span>
        </ng-template>

        <ng-template dataTableCell="actions" let-row>
          <button
            type="button"
            class="btn btn--soft btn--sm"
            [disabled]="busy()"
            [attr.aria-label]="t('admin.unclaimed.expireFor', { player: row.username })"
            (click)="confirming.set(row)"
          >
            <app-icon name="clock" size="0.875rem" />
            {{ t('admin.unclaimed.expire') }}
          </button>
        </ng-template>
      </app-data-table>
    </section>

    @if (confirming(); as row) {
      <app-dialog
        [title]="t('admin.unclaimed.confirmTitle', { player: row.username })"
        [subtitle]="ageText(row)"
        icon="clock"
        tone="danger"
        size="sm"
        (closed)="confirming.set(null)"
      >
        <p class="text-sm">
          {{
            t('admin.unclaimed.confirmBody', {
              amount: formatAmount(row.unclaimed_total),
              player: row.username,
            })
          }}
        </p>
        @if (hasNewerCredits(row)) {
          <p class="mt-2 text-sm text-[var(--color-text-secondary)]">
            {{
              t('admin.unclaimed.confirmKeep', {
                amount: formatAmount(remaining(row)),
                days: staleDays(),
              })
            }}
          </p>
        }
        <div dialogFooter class="flex flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="confirming.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--danger" [disabled]="busy()" (click)="expire(row)">
            {{ t('admin.unclaimed.expire') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminUnclaimedBalances {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** The report, or `null` while it has not loaded. */
  readonly report = input<UnclaimedBalancesReport | null>(null);
  readonly loading = input(false);
  readonly error = input(false);
  readonly retry = output<void>();
  /** A member's balance was expired: the parent reloads the report and the queue. */
  readonly changed = output<void>();

  protected readonly ages: readonly UnclaimedAge[] = ['four_weeks', 'two_weeks'];
  protected readonly confirming = signal<UnclaimedBalance | null>(null);
  protected readonly busy = signal(false);

  protected readonly members = computed(() => this.report()?.members ?? []);
  protected readonly totals = computed(() => unclaimedTotals(this.members()));
  protected readonly staleDays = computed(() => this.report()?.stale_after_days ?? 14);

  protected readonly columns = computed<readonly DataTableColumn<UnclaimedBalance>[]>(() => [
    { key: 'username', label: 'common.player', sortable: true, searchable: true, accessor: (row) => row.username },
    {
      key: 'age',
      label: 'admin.unclaimed.col.age',
      sortable: true,
      accessor: (row) => row.days_unclaimed,
      exportValue: (row) => row.days_unclaimed,
    },
    {
      key: 'unclaimed_total',
      label: 'admin.unclaimed.col.unclaimed',
      sortable: true,
      align: 'right',
      accessor: (row) => Number(row.unclaimed_total) || 0,
    },
    {
      key: 'balance',
      label: 'admin.unclaimed.col.balance',
      sortable: true,
      align: 'right',
      accessor: (row) => Number(row.balance) || 0,
    },
    { key: 'actions', label: 'common.actions', align: 'right' },
  ]);

  protected readonly trackRow = (row: UnclaimedBalance): unknown => `${row.guild_tenant_id ?? ''}-${row.user_id}`;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  protected tone(age: UnclaimedAge): 'warning' | 'error' {
    return unclaimedTone(age);
  }

  protected ageLabel(age: UnclaimedAge): TranslationKey {
    return AGE_LABEL[age];
  }

  protected ageText(row: UnclaimedBalance): string {
    return this.t('admin.unclaimed.ageText', { bracket: this.t(AGE_LABEL[row.age]), days: row.days_unclaimed });
  }

  /** Silver the member keeps: credits newer than the stale threshold. */
  protected remaining(row: UnclaimedBalance): number {
    return Math.max(0, (Number(row.balance) || 0) - (Number(row.unclaimed_total) || 0));
  }

  protected hasNewerCredits(row: UnclaimedBalance): boolean {
    return this.remaining(row) > 0;
  }

  protected async expire(row: UnclaimedBalance): Promise<void> {
    this.busy.set(true);
    const body: ExpireBalanceRequest = {
      user_id: row.user_id,
      guild_tenant_id: row.guild_tenant_id ?? undefined,
    };
    try {
      const expired = await firstValueFrom(this.api.post<TransactionView[]>('api/bank/transactions/expire', body));
      const amount = expired.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
      this.toasts.success(this.t('admin.unclaimed.expiredToast', { amount: this.formatAmount(amount), player: row.username }));
      this.confirming.set(null);
      this.changed.emit();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.busy.set(false);
    }
  }

  protected formatAmount(value: number | string | null | undefined): string {
    const numeric = Number(value ?? 0);
    return new Intl.NumberFormat(this.translate.locale(), { maximumFractionDigits: 0 }).format(
      Number.isFinite(numeric) ? numeric : 0,
    );
  }
}
