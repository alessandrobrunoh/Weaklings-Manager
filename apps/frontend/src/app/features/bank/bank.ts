import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  BalanceSummary,
  GuildBalanceBreakdown,
  PaginatedData,
  TransactionStatus,
  TransactionView,
  WithdrawRequest,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { downloadCsv, toCsv } from '../../shared/utils/csv';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import {
  capitalize,
  formatCompactSilver,
  formatSignedSilver,
  formatSilver,
  relativeDay,
  timeOfDay,
  toSilver,
} from './money';

export interface WithdrawalSelectableGroup {
  readonly key: string;
  readonly primaryId: number;
  readonly transactionIds: number[];
  readonly splitId: number | null;
  readonly status: TransactionStatus;
  readonly amount: number;
  readonly createdAt: string;
  readonly guildTenantId?: string | null;
  readonly guildName?: string | null;
}

/** Status filter of the activity list; `all` keeps every movement. */
type ActivityFilter = 'all' | 'pending' | 'requested' | 'withdrawn' | 'rejected';

const ACTIVITY_FILTERS: readonly ActivityFilter[] = ['all', 'pending', 'requested', 'withdrawn', 'rejected'];

/** Rows shown at first, and added by every "Show more". */
const ACTIVITY_PAGE = 10;

/** Visual tone of an activity entry: drives the icon tile and the amount colour. */
type EntryTone = 'success' | 'special' | 'neutral' | 'error';

interface EntryLook {
  readonly icon: IconName;
  readonly tone: EntryTone;
}

/**
 * Member wallet (`/bank`).
 *
 * What the member can withdraw, what is already on its way, and everything that happened in
 * their ledger. Paying requests out is the officer Guild Bank (`/guild-bank`); this page only
 * ever shows the caller's own money.
 *
 * The ledger of one member is small, so it is fetched whole: the activity list filters and pages
 * it in memory, the totals card sums it, and the CSV export writes it without another request.
 */
@Component({
  selector: 'app-bank',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Checkbox, Dialog, EmptyState, ErrorState, Icon, Loading, PageHeader, PageStack, RouterLink, Select, Tabs],
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .wallet-hero {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1.5rem 2.5rem;
      padding: clamp(1.25rem, 3vw, 2.5rem);
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .wallet-hero__balance {
      display: grid;
      gap: 0.625rem;
      min-width: 0;
    }
    .wallet-hero__label {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      color: var(--color-text-secondary);
    }
    .wallet-hero__value {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.25rem 0.75rem;
      margin: 0;
    }
    .wallet-hero__amount {
      font-size: clamp(2.25rem, 7vw, 3.5rem);
      font-weight: 800;
      line-height: 1.05;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .wallet-hero__unit {
      font-size: 1.25rem;
      font-weight: 600;
      color: var(--color-text-secondary);
    }
    .wallet-hero__hint {
      margin: 0;
      font-size: 1rem;
      font-weight: 500;
      color: var(--color-text-secondary);
    }
    .wallet-hero__actions {
      display: grid;
      gap: 0.75rem;
      width: 100%;
    }
    @media (min-width: 48rem) {
      .wallet-hero__actions {
        width: 16.25rem;
      }
    }
    .wallet-pending {
      display: flex;
      align-items: center;
      gap: 1rem;
      padding: 1.125rem 1.5rem;
      border-radius: var(--radius-cards);
      background: color-mix(in srgb, var(--color-warning) 7%, transparent);
      outline: 1px solid color-mix(in srgb, var(--color-warning) 27%, transparent);
      outline-offset: -1px;
    }
    .wallet-pending__icon {
      flex: none;
      color: var(--color-warning);
    }
    .wallet-pending__title {
      margin: 0;
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .wallet-pending__hint {
      margin: 0.125rem 0 0;
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text-secondary);
    }
    .wallet-lower {
      display: grid;
      gap: 2.5rem;
      min-width: 0;
    }
    @media (min-width: 64rem) {
      .wallet-lower {
        grid-template-columns: minmax(0, 1fr) 21.25rem;
        align-items: start;
      }
    }
    .wallet-section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-block-end: 0.75rem;
    }
    .wallet-section-title {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .wallet-link {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      font-size: var(--ui-text-sm);
      font-weight: 600;
      color: var(--color-text-secondary);
      cursor: pointer;
    }
    .wallet-link:hover:not(:disabled) {
      color: var(--color-text);
    }
    .wallet-link:focus-visible {
      outline: var(--focus-ring);
      outline-offset: 2px;
      border-radius: var(--radius-sm);
    }
    .wallet-link:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .wallet-filter {
      margin-block-end: 0.5rem;
      max-width: 100%;
      overflow-x: auto;
    }
    .wallet-entries {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .wallet-entry {
      display: flex;
      align-items: center;
      gap: clamp(0.75rem, 2vw, 1.125rem);
      padding-block: 1rem;
      border-bottom: 1px solid var(--color-border);
    }
    .wallet-entry__icon {
      display: inline-grid;
      flex: none;
      place-items: center;
      width: 2.75rem;
      height: 2.75rem;
      border-radius: var(--radius-md);
      background: var(--color-surface);
      color: var(--color-text-secondary);
    }
    .wallet-entry__icon[data-tone='success'] {
      color: var(--color-success);
    }
    .wallet-entry__icon[data-tone='special'] {
      color: var(--color-tertiary);
    }
    .wallet-entry__icon[data-tone='error'] {
      color: var(--color-error);
    }
    .wallet-entry__text {
      display: grid;
      flex: 1;
      gap: 0.25rem;
      min-width: 0;
    }
    .wallet-entry__title {
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
      text-decoration: none;
      overflow-wrap: anywhere;
    }
    a.wallet-entry__title:hover {
      text-decoration: underline;
    }
    .wallet-entry__meta {
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .wallet-entry__value {
      display: grid;
      flex: none;
      gap: 0.25rem;
      justify-items: end;
      text-align: right;
    }
    .wallet-entry__amount {
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
      white-space: nowrap;
    }
    .wallet-entry__amount[data-tone='success'] {
      color: var(--color-success);
    }
    .wallet-entry__amount[data-tone='special'] {
      color: var(--color-tertiary);
    }
    .wallet-entry__amount[data-tone='error'] {
      color: var(--color-error);
    }
    .wallet-entry__date {
      font-size: 0.8125rem;
      font-weight: 500;
      color: var(--color-text-muted);
      white-space: nowrap;
    }
    .wallet-more {
      display: flex;
      justify-content: center;
      margin-block-start: 1rem;
    }
    .wallet-side {
      display: grid;
      gap: 1.25rem;
    }
    .wallet-card {
      display: grid;
      gap: 1.125rem;
      padding: 1.75rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .wallet-card__title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .wallet-lines {
      display: grid;
      gap: 1.125rem;
      margin: 0;
    }
    .wallet-line {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 1rem;
    }
    .wallet-line dt {
      font-size: 0.9375rem;
      font-weight: 500;
      color: var(--color-text-secondary);
    }
    .wallet-line dd {
      margin: 0;
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .wallet-guilds {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
    }
    .wallet-guild {
      display: grid;
      gap: 0.375rem;
      padding: 1.25rem 1.5rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .wallet-guild__name {
      margin: 0;
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .wallet-guild__value {
      margin: 0;
      font-size: 1.5rem;
      font-weight: 800;
      color: var(--color-text);
    }
    .wallet-guild__hint {
      margin: 0;
      font-size: var(--ui-text-sm);
      color: var(--color-text-secondary);
    }
    .wallet-steps {
      display: grid;
      gap: 0.875rem;
      margin: 0;
      padding-inline-start: 1.25rem;
      font-size: var(--ui-text-md);
      color: var(--color-text);
    }
    .wallet-steps li::marker {
      font-weight: 700;
      color: var(--color-text-secondary);
    }
  `,
  template: `
    <app-page-header
      [title]="t('bank.wallet.title')"
      [menuItems]="menuItems()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onMenu($event)"
    />

    <app-page-stack>
      @if (balanceFailed()) {
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="loadBalance()"
        />
      } @else if (balance(); as current) {
        <section class="wallet-hero" aria-labelledby="wallet-ready-label">
          <div class="wallet-hero__balance">
            <h2 id="wallet-ready-label" class="wallet-hero__label">{{ t('bank.wallet.ready') }}</h2>
            <p class="wallet-hero__value">
              <span class="wallet-hero__amount num">{{ formatAmount(current.pending_total) }}</span>
              <span class="wallet-hero__unit">{{ t('bank.unit.silver') }}</span>
            </p>
            <p class="wallet-hero__hint">{{ t('bank.wallet.readyHint') }}</p>
          </div>
          <div class="wallet-hero__actions">
            <button
              type="button"
              class="btn btn--primary"
              [disabled]="current.pending_total <= 0"
              (click)="openWithdrawal()"
            >
              <app-icon name="bank" size="1.125rem" />
              {{ t('bank.wallet.withdraw') }}
            </button>
            <button type="button" class="btn btn--outline" (click)="howOpen.set(true)">
              {{ t('bank.wallet.how') }}
            </button>
          </div>
        </section>

        @if (current.requested_total > 0) {
          <div class="wallet-pending" role="status">
            <app-icon class="wallet-pending__icon" name="loader" size="1.25rem" />
            <div class="min-w-0">
              <p class="wallet-pending__title">
                {{ t('bank.wallet.onTheWay', { amount: formatAmount(current.requested_total) }) }}
              </p>
              <p class="wallet-pending__hint">{{ pendingHint() }}</p>
            </div>
          </div>
        }

        @if (isAlliance() && guildRows().length > 0) {
          <section aria-labelledby="wallet-guilds-title">
            <div class="wallet-section-head">
              <h2 id="wallet-guilds-title" class="wallet-section-title">{{ t('bank.alliance.breakdown') }}</h2>
            </div>
            <div class="wallet-guilds">
              @for (guild of guildRows(); track guild.guild_tenant_id) {
                <article class="wallet-guild">
                  <h3 class="wallet-guild__name">{{ guild.guild_name }}</h3>
                  <p class="wallet-guild__value num">
                    {{ formatAmount(guild.pending_total) }}
                    <span class="wallet-hero__unit">{{ t('bank.unit.silver') }}</span>
                  </p>
                  <p class="wallet-guild__hint">{{ t('bank.creditsAvailable', { count: guild.pending_count }) }}</p>
                  @if (guild.requested_count > 0) {
                    <p class="wallet-guild__hint">
                      {{ t('bank.wallet.onTheWay', { amount: formatAmount(guild.requested_total) }) }}
                    </p>
                  }
                </article>
              }
            </div>
          </section>
        }
      } @else {
        <app-loading variant="summary" [label]="t('common.loading')" />
      }

      <div class="wallet-lower">
        <section aria-labelledby="wallet-activity-title">
          <div class="wallet-section-head">
            <h2 id="wallet-activity-title" class="wallet-section-title">{{ t('bank.wallet.activity') }}</h2>
            <button
              type="button"
              class="wallet-link"
              [disabled]="ledger().length === 0"
              (click)="exportCsv()"
            >
              {{ t('bank.wallet.downloadCsv') }}
              <app-icon name="arrow-right" size="1rem" />
            </button>
          </div>

          <div class="wallet-filter">
            <app-tabs
              variant="segmented"
              [ariaLabel]="t('bank.wallet.filterLabel')"
              [options]="filterOptions()"
              [active]="filter()"
              (activeChange)="onFilterChange($event)"
            />
          </div>

          @if (ledgerLoading() && ledger().length === 0) {
            <app-loading variant="lines" [rows]="4" [label]="t('common.loading')" />
          } @else if (ledgerFailed()) {
            <app-error-state
              [message]="t('common.error')"
              [retryLabel]="t('common.retry')"
              (retry)="loadLedger()"
            />
          } @else if (filteredLedger().length === 0) {
            <app-empty-state icon="bank" compact [message]="t('bank.wallet.empty')" />
          } @else {
            <ul class="wallet-entries" [attr.aria-label]="t('bank.transactions.title')">
              @for (row of visibleLedger(); track trackRow(row)) {
                <li class="wallet-entry">
                  <span class="wallet-entry__icon" [attr.data-tone]="entryLook(row).tone">
                    <app-icon [name]="entryLook(row).icon" size="1.25rem" />
                  </span>
                  <span class="wallet-entry__text">
                    @if (row.split_id) {
                      <a class="wallet-entry__title" [routerLink]="['/splits', row.split_id]">
                        {{ t('bank.withdraw.split', { id: row.split_id }) }}
                      </a>
                    } @else {
                      <span class="wallet-entry__title">{{ transactionTypeLabel(row) }}</span>
                    }
                    <span class="wallet-entry__meta">{{ entryMeta(row) }}</span>
                  </span>
                  <span class="wallet-entry__value">
                    <span class="wallet-entry__amount num" [attr.data-tone]="amountTone(row)">
                      {{ formatSigned(row.amount) }}
                    </span>
                    <time class="wallet-entry__date" [attr.datetime]="entryDate(row)">
                      {{ dayLabel(entryDate(row)) }}
                    </time>
                  </span>
                </li>
              }
            </ul>
            @if (filteredLedger().length > visibleCount()) {
              <div class="wallet-more">
                <button type="button" class="btn btn--ghost btn--sm" (click)="showMore()">
                  {{ t('bank.wallet.showMore', { count: filteredLedger().length - visibleCount() }) }}
                </button>
              </div>
            }
          }
        </section>

        <aside class="wallet-side" [attr.aria-label]="t('bank.wallet.totals')">
          <section class="wallet-card" aria-labelledby="wallet-totals-title">
            <h2 id="wallet-totals-title" class="wallet-card__title">{{ t('bank.wallet.totals') }}</h2>
            <dl class="wallet-lines">
              <div class="wallet-line">
                <dt>{{ t('bank.wallet.earnedSplits') }}</dt>
                <dd class="num">{{ compact(totals().splits) }}</dd>
              </div>
              <div class="wallet-line">
                <dt>{{ t('bank.wallet.regearsPaid') }}</dt>
                <dd class="num">{{ compact(totals().regears) }}</dd>
              </div>
              <div class="wallet-line">
                <dt>{{ t('bank.wallet.withdrawn') }}</dt>
                <dd class="num">{{ compact(totals().withdrawn) }}</dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>
    </app-page-stack>

    @if (howOpen()) {
      <app-dialog [title]="t('bank.wallet.how')" icon="info" size="sm" (closed)="howOpen.set(false)">
        <ol class="wallet-steps">
          <li>{{ t('bank.wallet.howStep1') }}</li>
          <li>{{ t('bank.wallet.howStep2') }}</li>
          <li>{{ t('bank.wallet.howStep3') }}</li>
          <li>{{ t('bank.wallet.howStep4') }}</li>
        </ol>
        <div dialogFooter class="flex justify-end">
          <button type="button" class="btn btn--ghost btn--sm" (click)="howOpen.set(false)">
            {{ t('common.close') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (confirmWithdrawalOpen()) {
      <app-dialog
        [title]="t('bank.withdraw.request')"
        [subtitle]="t('bank.withdraw.requestConfirmSubtitle')"
        icon="bank"
        size="md"
        (closed)="confirmWithdrawalOpen.set(false)"
      >
        <div class="space-y-4">
          @if (isAlliance() && pendingGuilds().length > 1) {
            <div class="space-y-1.5">
              <span id="withdrawal-guild-label" class="label">{{ t('bank.withdraw.chooseGuild') }}</span>
              <app-select
                ariaLabelledBy="withdrawal-guild-label"
                [value]="withdrawGuildId()"
                [options]="guildOptions()"
                (valueChange)="onWithdrawGuildChange($event)"
              />
            </div>
          }

          <div class="flex items-center justify-between gap-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-1)] p-3">
            <div>
              <span class="label">{{ t('bank.withdraw.netAvailable') }}</span>
              <p class="hint">
                {{ t('bank.creditsAvailable', { count: groupedRequestableCredits().length || withdrawalAvailableCount() }) }}
              </p>
            </div>
            <div class="text-right">
              <span class="num text-2xl font-bold text-success">
                {{ formatAmount(withdrawalAvailableBalance()) }}
              </span>
              <span class="hint block">{{ t('bank.unit.silver') }}</span>
            </div>
          </div>

          <fieldset class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <legend class="label">{{ t('bank.withdraw.selectCredits') }}</legend>
              @if (groupedRequestableCredits().length > 0) {
                <button
                  type="button"
                  class="btn btn--outline btn--sm"
                  [disabled]="withdrawing() || loadingRequestableCredits()"
                  (click)="toggleSelectAllWithdrawalCredits()"
                >
                  <app-icon [name]="allSelectableCreditsSelected() ? 'close' : 'check'" size="0.75rem" />
                  {{ allSelectableCreditsSelected() ? t('bank.withdraw.deselectAll') : t('bank.withdraw.selectAll') }}
                </button>
              }
            </div>
            <p id="withdrawal-selection-hint" class="hint">
              {{ t('bank.withdraw.selectionHint') }}
            </p>

            @if (loadingRequestableCredits()) {
              <app-loading variant="lines" [rows]="3" [label]="t('common.loading')" />
            } @else if (requestableCreditsLoadFailed()) {
              <app-error-state
                [message]="t('bank.withdraw.creditsLoadFailed')"
                [retryLabel]="t('common.retry')"
                (retry)="retryRequestableCredits()"
              />
            } @else if (groupedRequestableCredits().length === 0) {
              <p class="py-3 text-sm text-[var(--color-text-secondary)]">
                {{ t('bank.withdraw.noCredits') }}
              </p>
            } @else {
              <div class="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
                @for (group of groupedRequestableCredits(); track group.key) {
                  <!-- The whole card is a pointer target; the checkbox is the keyboard target. -->
                  <div
                    class="flex min-h-12 cursor-pointer select-none items-center gap-2.5 rounded-lg border p-2.5 transition-colors"
                    [class.border-[var(--color-primary)]]="isWithdrawalGroupSelected(group)"
                    [class.bg-[var(--color-surface-2)]]="isWithdrawalGroupSelected(group)"
                    [class.border-[var(--color-border)]]="!isWithdrawalGroupSelected(group)"
                    [class.bg-[var(--color-surface-1)]]="!isWithdrawalGroupSelected(group)"
                    [class.opacity-50]="!canSelectWithdrawalGroup(group)"
                    [class.cursor-not-allowed]="!canSelectWithdrawalGroup(group)"
                    (click)="onWithdrawalCardClick($event, group)"
                  >
                    <app-checkbox
                      class="shrink-0"
                      name="transaction_ids"
                      [inputId]="'withdrawal-credit-' + group.primaryId"
                      [label]="group.splitId ? t('bank.withdraw.split', { id: group.splitId }) : t('bank.withdraw.credit', { id: group.primaryId })"
                      [labelHidden]="true"
                      [checked]="isWithdrawalGroupSelected(group)"
                      [disabled]="withdrawing() || !canSelectWithdrawalGroup(group)"
                      ariaDescribedBy="withdrawal-selection-hint"
                      (checkedChange)="toggleWithdrawalGroup(group)"
                    />
                    <span class="min-w-0 flex-1">
                      <span class="flex items-center gap-2 text-sm font-semibold text-[var(--color-text)]">
                        @if (group.splitId) {
                          <app-icon name="swords" size="0.875rem" class="text-[var(--color-primary)] shrink-0" />
                          <span>{{ t('bank.withdraw.split', { id: group.splitId }) }}</span>
                        } @else {
                          <app-icon name="coins" size="0.875rem" class="text-[var(--color-text-secondary)] shrink-0" />
                          <span>{{ t('bank.withdraw.credit', { id: group.primaryId }) }}</span>
                        }
                        @if (group.transactionIds.length > 1) {
                          <span class="chip chip--neutral">
                            {{ t('bank.withdraw.consolidatedHint', { count: group.transactionIds.length }) }}
                          </span>
                        }
                      </span>
                      <span class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-text-secondary)]">
                        <span>{{ statusLabel(group.status) }}</span>
                        <span>&middot;</span>
                        <span>{{ formatDateDay(group.createdAt) }}</span>
                        @if (!group.splitId) {
                          <span>&middot;</span>
                          <span>#{{ group.primaryId }}</span>
                        }
                      </span>
                    </span>
                    <span class="whitespace-nowrap text-right">
                      <span class="num block text-sm font-bold text-success">
                        +{{ formatAmount(group.amount) }}
                      </span>
                      <span class="hint block">{{ t('bank.unit.silver') }}</span>
                    </span>
                  </div>
                }
              </div>
            }
          </fieldset>

          <div
            class="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3.5"
            aria-live="polite"
            aria-atomic="true"
          >
            <span class="text-sm font-medium text-[var(--color-text)]">
              {{ t('bank.withdraw.selectedTotal') }}
              <span class="ml-1 text-xs text-[var(--color-text-secondary)]">
                ({{ t('bank.withdraw.selectedCount', { count: selectedGroupCount() }) }})
              </span>
            </span>
            <span class="num whitespace-nowrap text-base font-bold text-success">
              {{ formatAmount(withdrawalSelectionTotal()) }} {{ t('bank.unit.silver') }}
            </span>
          </div>

          <div class="flex items-start gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3.5">
            <app-icon name="info" size="1.125rem" class="mt-0.5 shrink-0 text-warning" />
            <div class="space-y-1 text-xs text-[var(--color-text-secondary)]">
              <p class="font-medium text-[var(--color-text)]">
                {{ t('bank.withdraw.requestConfirmBody') }}
              </p>
              <p>
                {{ t('bank.withdraw.requestConfirmHint') }}
              </p>
            </div>
          </div>
        </div>

        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost btn--sm" (click)="confirmWithdrawalOpen.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--primary btn--sm"
            [disabled]="
              withdrawing() ||
              loadingRequestableCredits() ||
              requestableCreditsLoadFailed() ||
              selectedWithdrawalIds().length === 0
            "
            (click)="executeWithdrawal()"
          >
            <app-icon name="check" size="0.875rem" />
            {{ withdrawing() ? t('common.loading') : t('bank.withdraw.request') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Bank {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  protected readonly translate = inject(TranslateService);

  protected readonly balance = signal<BalanceSummary | null>(null);
  protected readonly balanceFailed = signal(false);

  /** The caller's whole ledger, newest first. */
  protected readonly ledger = signal<TransactionView[]>([]);
  protected readonly ledgerLoading = signal(false);
  protected readonly ledgerFailed = signal(false);

  protected readonly filter = signal<ActivityFilter>('all');
  protected readonly visibleCount = signal(ACTIVITY_PAGE);

  protected readonly howOpen = signal(false);
  protected readonly confirmWithdrawalOpen = signal(false);
  protected readonly withdrawing = signal(false);

  protected readonly isAlliance = computed(() => this.auth.profile()?.tenant_kind === 'alliance');
  protected readonly pendingGuilds = computed<GuildBalanceBreakdown[]>(() =>
    (this.balance()?.guilds ?? []).filter((guild) => Number(guild.pending_total) > 0),
  );
  protected readonly guildRows = computed<readonly GuildBalanceBreakdown[]>(
    () => this.balance()?.guilds ?? [],
  );

  /** Rejected credits are requestable again, so the "ready" filter shows them with pending ones. */
  protected readonly filteredLedger = computed<TransactionView[]>(() => {
    const filter = this.filter();
    const rows = this.ledger();
    return filter === 'all' ? rows : rows.filter((row) => row.status === filter);
  });

  protected readonly visibleLedger = computed(() =>
    this.filteredLedger().slice(0, this.visibleCount()),
  );

  protected readonly filterOptions = computed<TabOption[]>(() => {
    const rows = this.ledger();
    const count = (status: TransactionStatus) => rows.filter((row) => row.status === status).length;
    const labels: Record<ActivityFilter, TranslationKey> = {
      all: 'common.all',
      pending: 'bank.wallet.ready',
      requested: 'bank.status.requested',
      withdrawn: 'bank.status.withdrawn',
      rejected: 'bank.status.rejected',
    };
    return ACTIVITY_FILTERS.filter((id) => id === 'all' || count(id) > 0 || this.filter() === id).map(
      (id) => ({
        id,
        label: this.t(labels[id]),
        count: id === 'all' ? rows.length : count(id),
      }),
    );
  });

  /** All-time sums of the ledger for the side card. */
  protected readonly totals = computed(() => {
    let splits = 0;
    let regears = 0;
    let withdrawn = 0;
    for (const row of this.ledger()) {
      const amount = toSilver(row.amount);
      if (row.type === 'split_credit' || row.type === 'split') {
        splits += amount;
      } else if (row.type === 'regear_credit') {
        regears += amount;
      }
      if (row.status === 'withdrawn') {
        withdrawn += amount;
      }
    }
    return { splits, regears, withdrawn };
  });

  /** When the newest open request was made, for the "on the way" banner. */
  protected readonly pendingHint = computed(() => {
    const latest = this.ledger()
      .filter((row) => row.status === 'requested')
      .map((row) => row.requested_at ?? row.created_at)
      .sort()
      .at(-1);
    if (!latest) {
      return this.t('bank.wallet.waiting');
    }
    return this.t('bank.wallet.onTheWayHint', { when: this.dayAt(latest) });
  });

  protected readonly menuItems = computed<MenuItem[]>(() => [
    { id: 'refresh', label: this.t('common.refreshNow'), icon: 'refresh' },
    ...(this.canReviewRequests()
      ? [{ id: 'review', label: this.t('bank.reviewRequests'), icon: 'bank' as IconName }]
      : []),
  ]);

  protected readonly withdrawGuildId = signal('');
  protected readonly guildOptions = computed<SelectOption[]>(() =>
    this.pendingGuilds().map((guild) => ({
      value: guild.guild_tenant_id,
      label: `${guild.guild_name} — ${this.formatAmount(guild.pending_total)}`,
    })),
  );
  protected readonly requestableCredits = signal<TransactionView[]>([]);
  protected readonly selectedWithdrawalIds = signal<number[]>([]);
  protected readonly loadingRequestableCredits = signal(false);
  protected readonly requestableCreditsLoadFailed = signal(false);
  private readonly selectedGuildBalance = computed(() => {
    const guilds = this.balance()?.guilds ?? [];
    const guildTenantId = this.withdrawGuildId() || guilds[0]?.guild_tenant_id;
    return guilds.find((guild) => guild.guild_tenant_id === guildTenantId) ?? null;
  });

  /**
   * Consolidates requestable transactions by split_id so that even if legacy rows exist
   * for the same split (including negative adjustments), the user sees a single row per
   * Split with the updated net positive amount.
   */
  protected readonly groupedRequestableCredits = computed<WithdrawalSelectableGroup[]>(() => {
    const groups = new Map<string, WithdrawalSelectableGroup>();
    for (const credit of this.requestableCredits()) {
      const amount = Number(credit.amount) || 0;
      const key =
        credit.split_id != null
          ? `split:${credit.guild_tenant_id ?? ''}:${credit.split_id}`
          : `tx:${credit.guild_tenant_id ?? ''}:${credit.id}`;
      const existing = groups.get(key);
      if (existing) {
        if (amount > 0) {
          existing.transactionIds.push(credit.id);
          if (existing.transactionIds.length === 1) {
            (existing as { primaryId: number }).primaryId = credit.id;
          }
        }
        (existing as { amount: number }).amount =
          Math.round((existing.amount + amount) * 100) / 100;
        if (credit.status === 'pending') {
          (existing as { status: TransactionStatus }).status = 'pending';
        }
      } else {
        groups.set(key, {
          key,
          primaryId: credit.id,
          transactionIds: amount > 0 ? [credit.id] : [],
          splitId: credit.split_id ?? null,
          status: credit.status,
          amount,
          createdAt: credit.created_at,
          guildTenantId: credit.guild_tenant_id,
          guildName: credit.guild_name,
        });
      }
    }
    return [...groups.values()].filter((group) => group.amount > 0);
  });

  protected readonly withdrawalSelectionTotal = computed(() => {
    const selectedIds = new Set(this.selectedWithdrawalIds());
    return this.groupedRequestableCredits().reduce(
      (total, group) =>
        group.transactionIds.every((id) => selectedIds.has(id)) ? total + group.amount : total,
      0,
    );
  });
  protected readonly selectedGroupCount = computed(() => {
    const selectedIds = new Set(this.selectedWithdrawalIds());
    return this.groupedRequestableCredits().filter((group) =>
      group.transactionIds.every((id) => selectedIds.has(id)),
    ).length;
  });
  protected readonly allSelectableCreditsSelected = computed(() => {
    const groups = this.groupedRequestableCredits();
    if (groups.length === 0) {
      return false;
    }
    const selectedCount = this.selectedGroupCount();
    if (selectedCount === groups.length) {
      return true;
    }
    return (
      selectedCount > 0 &&
      groups.every(
        (group) => this.isWithdrawalGroupSelected(group) || !this.canSelectWithdrawalGroup(group),
      )
    );
  });
  protected readonly withdrawalAvailableBalance = computed(() =>
    this.isAlliance()
      ? Number(this.selectedGuildBalance()?.pending_total ?? 0)
      : Number(this.balance()?.pending_total ?? 0),
  );
  protected readonly withdrawalAvailableCount = computed(() =>
    this.isAlliance()
      ? (this.selectedGuildBalance()?.pending_count ?? 0)
      : (this.balance()?.pending_count ?? 0),
  );
  protected readonly trackRow = (row: TransactionView): string =>
    `${row.guild_tenant_id ?? ''}:${row.id}`;
  private requestableCreditsLoadSequence = 0;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected canReviewRequests(): boolean {
    return this.auth.hasPermission('bank.withdraw.accept');
  }

  protected onMenu(id: string): void {
    if (id === 'refresh') {
      void this.refreshNow();
    } else if (id === 'review') {
      void this.router.navigate(['/guild-bank']);
    }
  }

  protected async refreshNow(): Promise<void> {
    await this.load();
  }

  protected onFilterChange(id: string): void {
    if ((ACTIVITY_FILTERS as readonly string[]).includes(id)) {
      this.filter.set(id as ActivityFilter);
      this.visibleCount.set(ACTIVITY_PAGE);
    }
  }

  protected showMore(): void {
    this.visibleCount.update((count) => count + ACTIVITY_PAGE * 2);
  }

  protected onWithdrawGuildChange(guildTenantId: string): void {
    this.withdrawGuildId.set(guildTenantId);
    this.selectedWithdrawalIds.set([]);
    void this.loadRequestableCredits(guildTenantId);
  }

  protected openWithdrawal(): void {
    const pending = this.pendingGuilds();
    if (!pending.some((guild) => guild.guild_tenant_id === this.withdrawGuildId()) && pending[0]) {
      this.withdrawGuildId.set(pending[0].guild_tenant_id);
    }
    const guildTenantId = this.isAlliance()
      ? this.withdrawGuildId() || pending[0]?.guild_tenant_id
      : undefined;
    this.selectedWithdrawalIds.set([]);
    this.confirmWithdrawalOpen.set(true);
    void this.loadRequestableCredits(guildTenantId);
  }

  protected isWithdrawalGroupSelected(group: WithdrawalSelectableGroup): boolean {
    const selectedIds = new Set(this.selectedWithdrawalIds());
    return group.transactionIds.length > 0 && group.transactionIds.every((id) => selectedIds.has(id));
  }

  protected canSelectWithdrawalGroup(group: WithdrawalSelectableGroup): boolean {
    if (this.isWithdrawalGroupSelected(group)) {
      return true;
    }
    return (
      this.toSilverCents(this.withdrawalSelectionTotal()) + this.toSilverCents(group.amount) <=
      this.toSilverCents(this.withdrawalAvailableBalance())
    );
  }

  /** A click anywhere on a credit card toggles it, except on the checkbox, which toggles itself. */
  protected onWithdrawalCardClick(event: MouseEvent, group: WithdrawalSelectableGroup): void {
    if ((event.target as Element | null)?.closest('app-checkbox')) {
      return;
    }
    if (this.withdrawing() || (!this.isWithdrawalGroupSelected(group) && !this.canSelectWithdrawalGroup(group))) {
      return;
    }
    this.toggleWithdrawalGroup(group);
  }

  protected toggleWithdrawalGroup(group: WithdrawalSelectableGroup): void {
    const groupIds = new Set(group.transactionIds);
    if (this.isWithdrawalGroupSelected(group)) {
      this.selectedWithdrawalIds.update((ids) => ids.filter((id) => !groupIds.has(id)));
      return;
    }
    if (!this.canSelectWithdrawalGroup(group)) {
      return;
    }
    this.selectedWithdrawalIds.update((ids) => {
      const next = new Set(ids);
      for (const id of group.transactionIds) {
        next.add(id);
      }
      return [...next];
    });
  }

  protected toggleSelectAllWithdrawalCredits(): void {
    if (this.allSelectableCreditsSelected()) {
      this.selectedWithdrawalIds.set([]);
      return;
    }

    const availableCents = this.toSilverCents(this.withdrawalAvailableBalance());
    let runningCents = 0;
    const nextIds: number[] = [];

    for (const group of this.groupedRequestableCredits()) {
      const groupCents = this.toSilverCents(group.amount);
      if (groupCents > 0 && runningCents + groupCents <= availableCents) {
        runningCents += groupCents;
        nextIds.push(...group.transactionIds);
      }
    }
    this.selectedWithdrawalIds.set(nextIds);
  }

  protected transactionTypeLabel(row: TransactionView | string): string {
    const type = typeof row === 'string' ? row : row.type;
    if (type === 'siphoned_settlement') {
      return this.t('bank.type.siphonedSettlement');
    }
    if (typeof row !== 'string' && toSilver(row.amount) < 0) {
      return this.t('bank.type.clawback');
    }
    switch (type) {
      case 'split_credit':
      case 'split':
        return this.t('bank.type.splitCredit');
      case 'split_donation':
        return this.t('bank.type.splitDonation');
      case 'manual_adjustment':
        return this.t('bank.type.manualAdjustment');
      case 'regear_credit':
        return this.t('bank.type.regearCredit');
      case 'giveaway_credit':
        return this.t('bank.type.giveawayCredit');
      default:
        return type.replace(/_/g, ' ');
    }
  }

  /** Icon and colour of an activity entry, from its type and sign. */
  protected entryLook(row: TransactionView): EntryLook {
    if (row.type === 'siphoned_settlement') {
      return { icon: 'zap', tone: 'special' };
    }
    if (toSilver(row.amount) < 0) {
      return { icon: 'coins', tone: 'error' };
    }
    switch (row.type) {
      case 'regear_credit':
        return { icon: 'shield', tone: 'success' };
      case 'giveaway_credit':
        return { icon: 'sparkles', tone: 'success' };
      case 'split_donation':
        return { icon: 'bank', tone: 'neutral' };
      case 'manual_adjustment':
        return { icon: 'edit', tone: 'neutral' };
      default:
        return { icon: 'coins', tone: 'success' };
    }
  }

  /**
   * Amount colour: money still in the wallet is green, money that already left it (paid out or
   * donated or expired) is plain text, a negative adjustment is red.
   */
  protected amountTone(row: TransactionView): EntryTone {
    const amount = toSilver(row.amount);
    if (amount < 0) {
      return 'error';
    }
    if (row.type === 'siphoned_settlement') {
      return 'special';
    }
    return row.status === 'withdrawn' || row.status === 'donated' || row.status === 'expired'
      ? 'neutral'
      : 'success';
  }

  /** Second line of an entry: what kind of credit (when the title is a split), its state, its guild. */
  protected entryMeta(row: TransactionView): string {
    const parts: string[] = [];
    if (row.split_id) {
      parts.push(this.transactionTypeLabel(row));
    }
    switch (row.status) {
      case 'pending':
        parts.push(this.t('bank.wallet.ready'));
        break;
      case 'requested':
        parts.push(
          this.t('bank.wallet.entry.requested', {
            when: relativeDay(row.requested_at ?? row.created_at, this.translate.locale()),
          }),
        );
        break;
      case 'withdrawn':
        parts.push(
          row.from_user_id !== null && row.from_label
            ? this.t('bank.wallet.entry.sentBy', { name: row.from_label })
            : this.t('bank.status.withdrawn'),
        );
        break;
      case 'rejected':
        parts.push(this.t('bank.wallet.entry.rejected'));
        break;
      case 'donated':
        parts.push(this.t('bank.status.donated'));
        break;
      case 'expired':
        parts.push(this.t('bank.wallet.entry.expired'));
        break;
    }
    if (this.isAlliance() && row.guild_name) {
      parts.push(row.guild_name);
    }
    return parts.join(' · ');
  }

  /** A payout is dated when it was sent; every other entry when it was credited. */
  protected entryDate(row: TransactionView): string {
    return row.status === 'withdrawn' && row.withdrawn_at ? row.withdrawn_at : row.created_at;
  }

  protected dayLabel(iso: string | null | undefined): string {
    return capitalize(relativeDay(iso, this.translate.locale()));
  }

  private dayAt(iso: string): string {
    const locale = this.translate.locale();
    return this.t('bank.wallet.dayAt', { day: relativeDay(iso, locale), time: timeOfDay(iso, locale) });
  }

  protected exportCsv(): void {
    const rows = this.filteredLedger().map((row) => [
      row.id,
      this.transactionTypeLabel(row),
      row.split_id ?? '',
      this.statusLabel(row.status),
      toSilver(row.amount),
      row.created_at,
      row.withdrawn_at ?? '',
      ...(this.isAlliance() ? [row.guild_name ?? ''] : []),
    ]);
    const headers = [
      '#',
      this.t('bank.col.movement'),
      'Split',
      this.t('common.status'),
      this.t('common.amount'),
      this.t('common.date'),
      this.t('bank.status.withdrawn'),
      ...(this.isAlliance() ? [this.t('bank.guild')] : []),
    ];
    downloadCsv('wallet.csv', toCsv(headers, rows));
  }

  protected retryRequestableCredits(): void {
    const pending = this.pendingGuilds();
    const guildTenantId = this.isAlliance()
      ? this.withdrawGuildId() || pending[0]?.guild_tenant_id
      : undefined;
    void this.loadRequestableCredits(guildTenantId);
  }

  protected async executeWithdrawal(): Promise<void> {
    if (this.withdrawing()) {
      return;
    }
    const pending = this.pendingGuilds();
    const guildTenantId =
      this.withdrawGuildId() || (pending.length === 1 ? pending[0]?.guild_tenant_id : '');
    if (this.isAlliance() && pending.length > 1 && !guildTenantId) {
      this.toasts.error(this.t('bank.withdraw.chooseGuild'));
      return;
    }
    const transactionIds = this.selectedWithdrawalIds();
    if (transactionIds.length === 0) {
      return;
    }
    this.withdrawing.set(true);
    this.confirmWithdrawalOpen.set(false);
    try {
      const body: WithdrawRequest = { transaction_ids: transactionIds };
      if (this.isAlliance() && guildTenantId) {
        body.guild_tenant_id = guildTenantId;
      }
      await this.mutate('api/bank/transactions/withdraw', 'bank.withdraw.request', body);
    } finally {
      this.withdrawing.set(false);
    }
  }

  private async loadRequestableCredits(guildTenantId?: string): Promise<void> {
    const sequence = ++this.requestableCreditsLoadSequence;
    this.requestableCredits.set([]);
    this.selectedWithdrawalIds.set([]);
    this.loadingRequestableCredits.set(true);
    this.requestableCreditsLoadFailed.set(false);
    try {
      const [pending, rejected] = await Promise.all([
        this.loadTransactionsByStatus('pending'),
        this.loadTransactionsByStatus('rejected'),
      ]);
      if (sequence !== this.requestableCreditsLoadSequence) {
        return;
      }
      this.requestableCredits.set(
        [...pending, ...rejected].filter(
          (transaction) =>
            (Number(transaction.amount) > 0 || transaction.split_id != null) &&
            (!this.isAlliance() || transaction.guild_tenant_id === guildTenantId),
        ),
      );
    } catch {
      if (sequence === this.requestableCreditsLoadSequence) {
        this.requestableCreditsLoadFailed.set(true);
      }
    } finally {
      if (sequence === this.requestableCreditsLoadSequence) {
        this.loadingRequestableCredits.set(false);
      }
    }
  }

  private loadTransactionsByStatus(status: TransactionStatus): Promise<TransactionView[]> {
    return fetchAllPages((page, limit) =>
      firstValueFrom(
        this.api.get<PaginatedData<TransactionView>>('api/bank/transactions', { page, limit, status }),
      ),
    );
  }

  private toSilverCents(amount: number | string | null | undefined): number {
    return Math.round(toSilver(amount) * 100);
  }

  private async load(): Promise<void> {
    await Promise.all([this.loadBalance(), this.loadLedger()]);
  }

  protected async loadBalance(): Promise<void> {
    this.balanceFailed.set(false);
    try {
      const data = await firstValueFrom(this.api.get<BalanceSummary>('api/bank/balance'));
      this.balance.set(data);
    } catch {
      this.balanceFailed.set(true);
    }
  }

  /** The caller's whole ledger, newest first (the API's default order). */
  protected async loadLedger(): Promise<void> {
    this.ledgerLoading.set(true);
    this.ledgerFailed.set(false);
    try {
      const rows = await fetchAllPages((page, limit) =>
        firstValueFrom(
          this.api.get<PaginatedData<TransactionView>>('api/bank/transactions', {
            page,
            limit,
            sort: 'created_at',
            order: 'desc',
          }),
        ),
      );
      this.ledger.set(rows);
    } catch {
      this.ledgerFailed.set(true);
    } finally {
      this.ledgerLoading.set(false);
    }
  }

  private async mutate(
    path: string,
    successKey: TranslationKey,
    body: WithdrawRequest,
  ): Promise<void> {
    try {
      await firstValueFrom(this.api.post<TransactionView[]>(path, body));
      this.toasts.success(this.translate.t(successKey));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  protected formatAmount(value: number | string | null | undefined): string {
    return formatSilver(value, this.translate.locale());
  }

  protected formatSigned(value: number | string | null | undefined): string {
    return formatSignedSilver(value, this.translate.locale());
  }

  protected compact(value: number): string {
    return formatCompactSilver(value, this.translate.locale());
  }

  protected formatDateDay(dateStr: string | null | undefined): string {
    if (!dateStr) return '—';
    return new Date(dateStr).toLocaleDateString(this.translate.locale(), {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }

  protected statusLabel(status: TransactionStatus): string {
    const keyMap: Record<TransactionStatus, TranslationKey> = {
      pending: 'bank.status.pending',
      requested: 'bank.status.requested',
      rejected: 'bank.status.rejected',
      withdrawn: 'bank.status.withdrawn',
      donated: 'bank.status.donated',
      expired: 'bank.status.expired',
    };
    return this.t(keyMap[status]);
  }
}
