import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  PaginatedData,
  SiphonedPlayerBalance,
  TransactionStatus,
  TransactionView,
  WithdrawRequest,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { fetchAllPages } from '../../shared/utils/fetch-all-pages';
import {
  formatCompactSilver,
  formatSilver,
  relativeDay,
  timeOfDay,
  toSilver,
  withinDays,
} from './money';

/** One member's open withdrawal requests, paid or rejected together. */
export interface WithdrawalRequestGroup {
  readonly key: string;
  readonly userId: number;
  readonly name: string;
  readonly guildTenantId: string | null;
  readonly guildName: string | null;
  readonly amount: number;
  readonly askedAt: string;
  readonly transactionIds: readonly number[];
}

/** What the guild owes one member: ready to withdraw plus already requested. */
export interface MemberBalance {
  readonly key: string;
  readonly userId: number;
  readonly name: string;
  readonly guildName: string | null;
  readonly ready: number;
  readonly owed: number;
  readonly lastPaid: string | null;
}

/** One payout: the credits an officer settled for one member at one moment. */
export interface Payout {
  readonly key: string;
  readonly name: string;
  readonly by: string | null;
  readonly amount: number;
  readonly at: string;
}

/**
 * Requests and payouts are read from the newest `withdrawn`/`requested` rows; this many is
 * plenty for "waiting for you", "recently sent", "this week" and each member's last payout.
 */
const RECENT_FETCH_LIMIT = 500;

/** Members listed before "Show all". */
const OWED_PREVIEW = 8;

/** Payouts listed in the side card. */
const RECENT_PAYOUTS = 5;

type PendingAction = { readonly kind: 'send' | 'reject'; readonly group: WithdrawalRequestGroup };

/**
 * Officer Guild Bank (`/guild-bank`).
 *
 * The officer's daily money view: how much the guild owes its members, the withdrawal requests
 * waiting to be sent in game (mark as sent or reject, each confirmed), who is owed the most and
 * what was sent recently. Every figure is derived from the global ledger
 * (`GET /api/bank/transactions?global=true`), which officers with `bank.withdraw.accept` may read.
 *
 * The full, filterable queue stays at `/admin/withdrawals`; the overflow menu links to it.
 */
@Component({
  selector: 'app-guild-bank',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, EmptyState, ErrorState, Icon, Loading, NgTemplateOutlet, PageHeader, PageStack, RouterLink],
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .gb-stats {
      display: grid;
      gap: 1rem;
      grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
    }
    .gb-stat {
      display: grid;
      gap: 0.375rem;
      padding: 1.5rem;
      border-radius: var(--radius-panels, 1.25rem);
      background: var(--color-surface);
    }
    .gb-stat__line {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.25rem 0.625rem;
      margin: 0;
    }
    .gb-stat__value {
      font-size: 2rem;
      font-weight: 800;
      line-height: 1.1;
      color: var(--color-text);
    }
    .gb-stat__value[data-tone='warning'] {
      color: var(--color-warning);
    }
    .gb-stat__value[data-tone='success'] {
      color: var(--color-success);
    }
    .gb-stat__label {
      font-size: 1rem;
      font-weight: 600;
      color: var(--color-text-secondary);
    }
    .gb-stat__hint {
      margin: 0;
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text-muted);
    }
    .gb-section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-block-end: 1rem;
    }
    .gb-section-title {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .gb-requests {
      display: grid;
      gap: 1rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .gb-request {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1rem 1.5rem;
      padding: 1.5rem;
      border-radius: var(--radius-panels, 1.25rem);
      background: var(--color-surface);
      outline: 1px solid color-mix(in srgb, var(--color-warning) 33%, transparent);
      outline-offset: -1px;
    }
    .gb-request__text {
      display: grid;
      flex: 1 1 16rem;
      gap: 0.25rem;
      min-width: 0;
    }
    .gb-request__title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .gb-request__meta {
      margin: 0;
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .gb-request__actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.625rem;
      margin-inline-start: auto;
    }
    .gb-avatar {
      display: inline-grid;
      flex: none;
      place-items: center;
      width: 2.25rem;
      height: 2.25rem;
      border-radius: var(--radius-full);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
      font-weight: 700;
      text-transform: uppercase;
    }
    .gb-avatar--lg {
      width: 3.25rem;
      height: 3.25rem;
      font-size: 1.25rem;
      font-weight: 800;
      background: color-mix(in srgb, var(--color-primary) 18%, var(--color-surface));
      color: color-mix(in srgb, var(--color-primary) 55%, var(--color-text));
    }
    .gb-body {
      display: grid;
      gap: 2.5rem;
      min-width: 0;
    }
    @media (min-width: 64rem) {
      .gb-body {
        grid-template-columns: minmax(0, 1fr) 22.5rem;
        align-items: start;
      }
    }
    .gb-search {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      width: min(100%, 13.75rem);
      padding: 0.625rem 0.875rem;
      border-radius: var(--radius-md, 0.75rem);
      background: var(--color-surface);
      color: var(--color-text-muted);
    }
    .gb-search:focus-within {
      outline: var(--focus-ring);
      outline-offset: 2px;
    }
    .gb-search input {
      flex: 1;
      min-width: 0;
      border: 0;
      background: none;
      font: inherit;
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text);
      outline: none;
    }
    .gb-search input::placeholder {
      color: var(--color-text-muted);
    }
    .gb-owed {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .gb-owed__row {
      display: flex;
      align-items: center;
      gap: 1rem;
      padding: 0.875rem 0.25rem;
      border-bottom: 1px solid var(--color-border);
      color: inherit;
      text-decoration: none;
    }
    a.gb-owed__row:hover {
      background: var(--color-surface-hover, var(--color-surface));
    }
    a.gb-owed__row:focus-visible {
      outline: var(--focus-ring);
      outline-offset: -2px;
      border-radius: var(--radius-sm);
    }
    .gb-owed__text {
      display: grid;
      flex: 1;
      gap: 0.125rem;
      min-width: 0;
    }
    .gb-owed__name {
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .gb-owed__meta {
      font-size: 0.8125rem;
      font-weight: 500;
      color: var(--color-text-muted);
      overflow-wrap: anywhere;
    }
    .gb-owed__amount {
      font-size: 1rem;
      font-weight: 700;
      color: var(--color-text);
      white-space: nowrap;
    }
    .gb-owed__chevron {
      flex: none;
      color: var(--color-text-muted);
    }
    .gb-more {
      display: flex;
      justify-content: center;
      margin-block-start: 1rem;
    }
    .gb-side {
      display: grid;
      gap: 1.25rem;
    }
    .gb-card {
      display: grid;
      gap: 0.875rem;
      padding: 1.75rem;
      border-radius: var(--radius-panels, 1.25rem);
      background: var(--color-surface);
    }
    .gb-card__title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
      color: var(--color-text);
    }
    .gb-card__empty {
      margin: 0;
      font-size: var(--ui-text-sm);
      color: var(--color-text-secondary);
    }
    .gb-sent {
      display: grid;
      gap: 0.875rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .gb-sent__row {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }
    .gb-sent__icon {
      flex: none;
      color: var(--color-success);
      transform: rotate(-45deg);
    }
    .gb-sent__text {
      display: grid;
      flex: 1;
      gap: 0.125rem;
      min-width: 0;
    }
    .gb-sent__name {
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .gb-sent__by {
      font-size: 0.8125rem;
      font-weight: 500;
      color: var(--color-text-muted);
    }
    .gb-sent__amount {
      font-size: 0.9375rem;
      font-weight: 700;
      color: var(--color-text);
      white-space: nowrap;
    }
    .gb-energy__head {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--color-text-secondary);
    }
    .gb-energy__head app-icon {
      color: var(--color-tertiary);
    }
    .gb-energy__value {
      margin: 0;
      font-size: 1.875rem;
      font-weight: 800;
      color: var(--color-text);
    }
    .gb-energy__hint {
      margin: 0;
      font-size: var(--ui-text-sm);
      font-weight: 500;
      color: var(--color-text-secondary);
    }
  `,
  template: `
    <app-page-header
      [title]="t('bank.guildBank.title')"
      [subtitle]="t('bank.guildBank.subtitle')"
      [menuItems]="menuItems()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onMenu($event)"
    />

    <app-page-stack>
      @if (loadFailed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
      } @else if (!loaded()) {
        <app-loading variant="summary" [label]="t('common.loading')" />
      } @else {
        <section class="gb-stats" [attr.aria-label]="t('bank.guildBank.summary')">
          <article class="gb-stat">
            <p class="gb-stat__line">
              <span class="gb-stat__value num">{{ compact(owedTotal()) }}</span>
              <span class="gb-stat__label">{{ t('bank.guildBank.owed') }}</span>
            </p>
            <p class="gb-stat__hint">{{ t('bank.guildBank.owedHint', { count: owedMembers().length }) }}</p>
          </article>
          <article class="gb-stat">
            <p class="gb-stat__line">
              <span class="gb-stat__value num" [attr.data-tone]="requests().length > 0 ? 'warning' : null">
                {{ requests().length }}
              </span>
              <span class="gb-stat__label">{{ t('bank.guildBank.requests') }}</span>
            </p>
            <p class="gb-stat__hint">{{ requestsHint() }}</p>
          </article>
          <article class="gb-stat">
            <p class="gb-stat__line">
              <span class="gb-stat__value num" [attr.data-tone]="sentThisWeek().amount > 0 ? 'success' : null">
                {{ compact(sentThisWeek().amount) }}
              </span>
              <span class="gb-stat__label">{{ t('bank.guildBank.sentWeek') }}</span>
            </p>
            <p class="gb-stat__hint">{{ t('bank.guildBank.sentWeekHint', { count: sentThisWeek().count }) }}</p>
          </article>
        </section>

        <section aria-labelledby="gb-waiting-title">
          <div class="gb-section-head">
            <h2 id="gb-waiting-title" class="gb-section-title">{{ t('bank.guildBank.waiting') }}</h2>
          </div>
          @if (requests().length === 0) {
            <app-empty-state icon="check" compact [message]="t('bank.guildBank.waitingEmpty')" />
          } @else {
            <ul class="gb-requests">
              @for (group of requests(); track group.key; let first = $first) {
                <li class="gb-request">
                  <span class="gb-avatar gb-avatar--lg" aria-hidden="true">{{ initial(group.name) }}</span>
                  <div class="gb-request__text">
                    <h3 class="gb-request__title">
                      {{ t('bank.guildBank.wants', { name: group.name, amount: formatAmount(group.amount) }) }}
                    </h3>
                    <p class="gb-request__meta">{{ requestMeta(group) }}</p>
                  </div>
                  <div class="gb-request__actions">
                    <button
                      type="button"
                      class="btn btn--outline"
                      [disabled]="acting()"
                      (click)="ask('reject', group)"
                    >
                      {{ t('bank.actions.reject_single') }}
                    </button>
                    <button
                      type="button"
                      class="btn"
                      [class.btn--primary]="first"
                      [class.btn--soft]="!first"
                      [disabled]="acting()"
                      (click)="ask('send', group)"
                    >
                      <app-icon name="check" size="1.125rem" />
                      {{ t('bank.guildBank.markSent') }}
                    </button>
                  </div>
                </li>
              }
            </ul>
          }
        </section>

        <div class="gb-body">
          <section aria-labelledby="gb-owed-title">
            <div class="gb-section-head">
              <h2 id="gb-owed-title" class="gb-section-title">{{ t('bank.guildBank.owedMost') }}</h2>
              <label class="gb-search">
                <app-icon name="search" size="0.9375rem" />
                <span class="sr-only">{{ t('bank.guildBank.findMember') }}</span>
                <input
                  type="search"
                  [placeholder]="t('bank.guildBank.findMember')"
                  [value]="search()"
                  (input)="onSearch($event)"
                />
              </label>
            </div>

            @if (filteredOwed().length === 0) {
              <app-empty-state
                icon="users"
                compact
                [message]="search() ? t('bank.guildBank.noMatch') : t('bank.guildBank.noBalances')"
              />
            } @else {
              <ul class="gb-owed">
                @for (member of visibleOwed(); track member.key) {
                  <li>
                    @if (canOpenMembers()) {
                      <a
                        class="gb-owed__row"
                        [routerLink]="['/users', member.userId]"
                        [attr.aria-label]="t('bank.guildBank.openMember', { name: member.name })"
                      >
                        <ng-container [ngTemplateOutlet]="owedRow" [ngTemplateOutletContext]="{ $implicit: member }" />
                      </a>
                    } @else {
                      <div class="gb-owed__row">
                        <ng-container [ngTemplateOutlet]="owedRow" [ngTemplateOutletContext]="{ $implicit: member }" />
                      </div>
                    }
                  </li>
                }
              </ul>
              @if (filteredOwed().length > visibleOwed().length) {
                <div class="gb-more">
                  <button type="button" class="btn btn--ghost btn--sm" (click)="showAllOwed.set(true)">
                    {{ t('bank.guildBank.showAll', { count: filteredOwed().length }) }}
                  </button>
                </div>
              }
            }
          </section>

          <aside class="gb-side" [attr.aria-label]="t('bank.guildBank.recentlySent')">
            <section class="gb-card" aria-labelledby="gb-sent-title">
              <h2 id="gb-sent-title" class="gb-card__title">{{ t('bank.guildBank.recentlySent') }}</h2>
              @if (recentPayouts().length === 0) {
                <p class="gb-card__empty">{{ t('bank.guildBank.noneSent') }}</p>
              } @else {
                <ul class="gb-sent">
                  @for (payout of recentPayouts(); track payout.key) {
                    <li class="gb-sent__row">
                      <app-icon class="gb-sent__icon" name="arrow-right" size="1rem" />
                      <span class="gb-sent__text">
                        <span class="gb-sent__name">{{ payout.name }}</span>
                        <span class="gb-sent__by">
                          @if (payout.by) {
                            {{ t('bank.guildBank.sentBy', { name: payout.by, when: day(payout.at) }) }}
                          } @else {
                            {{ day(payout.at) }}
                          }
                        </span>
                      </span>
                      <span class="gb-sent__amount num">{{ formatAmount(payout.amount) }}</span>
                    </li>
                  }
                </ul>
              }
            </section>

            @if (energy() !== null) {
              <section class="gb-card" aria-labelledby="gb-energy-title">
                <h2 id="gb-energy-title" class="gb-energy__head">
                  <app-icon name="zap" size="1.125rem" />
                  {{ t('bank.guildBank.energy') }}
                </h2>
                <p class="gb-energy__value num">{{ formatAmount(energy()) }}</p>
                <p class="gb-energy__hint">{{ t('bank.guildBank.energyHint') }}</p>
              </section>
            }
          </aside>
        </div>
      }
    </app-page-stack>

    <ng-template #owedRow let-member>
      <span class="gb-avatar" aria-hidden="true">{{ initial(member.name) }}</span>
      <span class="gb-owed__text">
        <span class="gb-owed__name">{{ member.name }}</span>
        <span class="gb-owed__meta">{{ owedMeta(member) }}</span>
      </span>
      <span class="gb-owed__amount num">{{ formatAmount(member.owed) }}</span>
      @if (canOpenMembers()) {
        <app-icon class="gb-owed__chevron" name="chevron-right" size="1.125rem" />
      }
    </ng-template>

    @if (pending(); as action) {
      <app-dialog
        [title]="t(action.kind === 'send' ? 'bank.guildBank.confirmSentTitle' : 'bank.guildBank.confirmRejectTitle')"
        [icon]="action.kind === 'send' ? 'check' : 'alert'"
        size="sm"
        (closed)="pending.set(null)"
      >
        <p class="text-sm text-[var(--color-text)]">
          {{
            t(action.kind === 'send' ? 'bank.guildBank.confirmSentBody' : 'bank.guildBank.confirmRejectBody', {
              name: action.group.name,
              amount: formatAmount(action.group.amount),
              count: action.group.transactionIds.length,
            })
          }}
        </p>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost btn--sm" (click)="pending.set(null)">
            {{ t('common.cancel') }}
          </button>
          @if (action.kind === 'send') {
            <button type="button" class="btn btn--primary btn--sm" [disabled]="acting()" (click)="confirm()">
              <app-icon name="check" size="0.875rem" />
              {{ t('bank.guildBank.markSent') }}
            </button>
          } @else {
            <button type="button" class="btn btn--danger btn--sm" [disabled]="acting()" (click)="confirm()">
              {{ t('bank.actions.reject_single') }}
            </button>
          }
        </div>
      </app-dialog>
    }
  `,
})
export class GuildBank {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly loaded = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly acting = signal(false);

  /** Global `requested` rows (newest first). */
  private readonly requested = signal<TransactionView[]>([]);
  /** Every global `pending` and `rejected` row: money ready for members to request. */
  private readonly open = signal<TransactionView[]>([]);
  /** Newest global `withdrawn` rows. */
  private readonly withdrawn = signal<TransactionView[]>([]);
  /** Energy turned in by every member, or null when the caller cannot read it. */
  protected readonly energy = signal<number | null>(null);

  protected readonly search = signal('');
  protected readonly showAllOwed = signal(false);
  protected readonly pending = signal<PendingAction | null>(null);

  protected readonly isAlliance = computed(() => this.auth.profile()?.tenant_kind === 'alliance');
  /** Member pages are per guild; in an alliance the ids belong to different guild databases. */
  protected readonly canOpenMembers = computed(() => !this.isAlliance());

  protected readonly requests = computed<WithdrawalRequestGroup[]>(() => {
    const groups = new Map<string, WithdrawalRequestGroup>();
    for (const tx of this.requested()) {
      const key = memberKey(tx);
      const askedAt = tx.requested_at ?? tx.created_at;
      const existing = groups.get(key);
      if (existing) {
        groups.set(key, {
          ...existing,
          amount: existing.amount + toSilver(tx.amount),
          askedAt: askedAt > existing.askedAt ? askedAt : existing.askedAt,
          transactionIds: [...existing.transactionIds, tx.id],
        });
      } else {
        groups.set(key, {
          key,
          userId: tx.to_user_id,
          name: tx.to_username,
          guildTenantId: tx.guild_tenant_id ?? null,
          guildName: tx.guild_name ?? null,
          amount: toSilver(tx.amount),
          askedAt,
          transactionIds: [tx.id],
        });
      }
    }
    // Oldest request first: it has waited the longest.
    return [...groups.values()].sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  });

  private readonly lastPaidByMember = computed(() => {
    const last = new Map<string, string>();
    for (const tx of this.withdrawn()) {
      const at = tx.withdrawn_at;
      if (!at) continue;
      const key = memberKey(tx);
      const current = last.get(key);
      if (!current || at > current) {
        last.set(key, at);
      }
    }
    return last;
  });

  protected readonly owedMembers = computed<MemberBalance[]>(() => {
    const members = new Map<string, { userId: number; name: string; guildName: string | null; ready: number; requested: number }>();
    const add = (tx: TransactionView, field: 'ready' | 'requested') => {
      if (tx.to_guild_bank) {
        return;
      }
      const key = memberKey(tx);
      const entry =
        members.get(key) ??
        { userId: tx.to_user_id, name: tx.to_username, guildName: tx.guild_name ?? null, ready: 0, requested: 0 };
      entry[field] += toSilver(tx.amount);
      members.set(key, entry);
    };
    for (const tx of this.open()) add(tx, 'ready');
    for (const tx of this.requested()) add(tx, 'requested');
    const lastPaid = this.lastPaidByMember();
    return [...members.entries()]
      .map(([key, entry]) => ({
        key,
        userId: entry.userId,
        name: entry.name,
        guildName: entry.guildName,
        ready: entry.ready,
        owed: entry.ready + entry.requested,
        lastPaid: lastPaid.get(key) ?? null,
      }))
      .filter((member) => member.owed > 0)
      .sort((a, b) => b.owed - a.owed);
  });

  protected readonly owedTotal = computed(() =>
    this.owedMembers().reduce((sum, member) => sum + member.owed, 0),
  );

  protected readonly filteredOwed = computed(() => {
    const query = this.search().trim().toLowerCase();
    const members = this.owedMembers();
    return query ? members.filter((member) => member.name.toLowerCase().includes(query)) : members;
  });

  protected readonly visibleOwed = computed(() =>
    this.showAllOwed() || this.search().trim()
      ? this.filteredOwed()
      : this.filteredOwed().slice(0, OWED_PREVIEW),
  );

  private readonly payouts = computed<Payout[]>(() => {
    const payouts = new Map<string, Payout>();
    for (const tx of this.withdrawn()) {
      const at = tx.withdrawn_at;
      if (!at) continue;
      // Credits settled for one member by one officer in the same minute are one payout.
      const key = `${memberKey(tx)}:${tx.from_user_id ?? ''}:${at.slice(0, 16)}`;
      const existing = payouts.get(key);
      if (existing) {
        payouts.set(key, { ...existing, amount: existing.amount + toSilver(tx.amount) });
      } else {
        payouts.set(key, {
          key,
          name: tx.to_username,
          by: tx.from_user_id !== null && tx.from_label ? tx.from_label : null,
          amount: toSilver(tx.amount),
          at,
        });
      }
    }
    return [...payouts.values()].sort((a, b) => b.at.localeCompare(a.at));
  });

  protected readonly recentPayouts = computed(() => this.payouts().slice(0, RECENT_PAYOUTS));

  protected readonly sentThisWeek = computed(() => {
    const week = this.payouts().filter((payout) => withinDays(payout.at, 7));
    return { amount: week.reduce((sum, payout) => sum + payout.amount, 0), count: week.length };
  });

  protected readonly requestsHint = computed(() => {
    const groups = this.requests();
    if (groups.length === 0) {
      return this.t('bank.guildBank.requestsNone');
    }
    const total = groups.reduce((sum, group) => sum + group.amount, 0);
    const newest = groups.map((group) => group.askedAt).sort().at(-1) ?? null;
    return this.t('bank.guildBank.requestsHint', {
      amount: this.compact(total),
      when: relativeDay(newest, this.translate.locale()),
    });
  });

  protected readonly menuItems = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [{ id: 'refresh', label: this.t('common.refreshNow'), icon: 'refresh' }];
    if (this.auth.hasPermission('bank.withdraw.accept')) {
      items.push({ id: 'queue', label: this.t('bank.guildBank.fullQueue'), icon: 'list' });
    }
    if (this.auth.hasPermission('bank.view_others')) {
      items.push({ id: 'finance', label: this.t('bank.view.finance'), icon: 'chart' });
    }
    items.push({ id: 'wallet', label: this.t('bank.guildBank.myWallet'), icon: 'bank' });
    return items;
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected onMenu(id: string): void {
    if (id === 'refresh') {
      void this.load();
    } else if (id === 'queue') {
      void this.router.navigate(['/admin/withdrawals']);
    } else if (id === 'finance') {
      void this.router.navigate(['/admin/finance']);
    } else if (id === 'wallet') {
      void this.router.navigate(['/bank']);
    }
  }

  protected onSearch(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
  }

  protected ask(kind: PendingAction['kind'], group: WithdrawalRequestGroup): void {
    this.pending.set({ kind, group });
  }

  protected async confirm(): Promise<void> {
    const action = this.pending();
    if (!action || this.acting()) {
      return;
    }
    this.acting.set(true);
    this.pending.set(null);
    const body: WithdrawRequest = {
      transaction_ids: [...action.group.transactionIds],
      guild_tenant_id: action.group.guildTenantId ?? undefined,
    };
    const send = action.kind === 'send';
    try {
      await firstValueFrom(
        this.api.post<TransactionView[]>(
          send ? 'api/bank/transactions/withdraw/accept' : 'api/bank/transactions/withdraw/reject',
          body,
        ),
      );
      this.toasts.success(this.t(send ? 'bank.guildBank.sentToast' : 'bank.guildBank.rejectedToast'));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.acting.set(false);
    }
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const [requested, pending, rejected, withdrawn] = await Promise.all([
        this.fetchRecent('requested'),
        this.fetchAll('pending'),
        this.fetchAll('rejected'),
        this.fetchRecent('withdrawn'),
        this.loadEnergy(),
      ]);
      this.requested.set(requested);
      this.open.set([...pending, ...rejected]);
      this.withdrawn.set(withdrawn);
      this.loaded.set(true);
    } catch {
      this.loadFailed.set(true);
    }
  }

  private async fetchRecent(status: TransactionStatus): Promise<TransactionView[]> {
    const page = await firstValueFrom(
      this.api.get<PaginatedData<TransactionView>>('api/bank/transactions', {
        page: 1,
        limit: RECENT_FETCH_LIMIT,
        global: true,
        status,
        sort: 'created_at',
        order: 'desc',
      }),
    );
    return page.items;
  }

  private fetchAll(status: TransactionStatus): Promise<TransactionView[]> {
    return fetchAllPages((page, limit) =>
      firstValueFrom(
        this.api.get<PaginatedData<TransactionView>>('api/bank/transactions', {
          page,
          limit,
          global: true,
          status,
        }),
      ),
    );
  }

  /** Supplementary: a failure (or no `siphoned.view`) hides the energy card instead of the page. */
  private async loadEnergy(): Promise<void> {
    if (!this.auth.hasPermission('siphoned.view')) {
      this.energy.set(null);
      return;
    }
    try {
      const balances = await fetchAllPages((page, limit) =>
        firstValueFrom(
          this.api.get<PaginatedData<SiphonedPlayerBalance>>('api/siphoned/balances', { page, limit }),
        ),
      );
      this.energy.set(balances.reduce((sum, balance) => sum + (Number(balance.total_deposited) || 0), 0));
    } catch {
      this.energy.set(null);
    }
  }

  protected requestMeta(group: WithdrawalRequestGroup): string {
    const locale = this.translate.locale();
    const ready = this.owedMembers().find((member) => member.key === group.key)?.ready ?? 0;
    const parts = [
      this.t('bank.guildBank.has', { amount: this.formatAmount(ready) }),
      this.t('bank.guildBank.asked', {
        day: relativeDay(group.askedAt, locale),
        time: timeOfDay(group.askedAt, locale),
      }),
    ];
    if (group.guildName) {
      parts.push(group.guildName);
    }
    return parts.join(' · ');
  }

  protected owedMeta(member: MemberBalance): string {
    const parts: string[] = [];
    if (member.lastPaid) {
      parts.push(this.t('bank.guildBank.lastPaid', { date: relativeDay(member.lastPaid, this.translate.locale()) }));
    }
    if (member.owed > member.ready) {
      parts.push(this.t('bank.wallet.onTheWay', { amount: this.formatAmount(member.owed - member.ready) }));
    }
    if (member.guildName) {
      parts.push(member.guildName);
    }
    return parts.join(' · ');
  }

  protected initial(name: string): string {
    return name.trim().charAt(0) || '?';
  }

  protected day(iso: string): string {
    return relativeDay(iso, this.translate.locale());
  }

  protected formatAmount(value: number | string | null | undefined): string {
    return formatSilver(value, this.translate.locale());
  }

  protected compact(value: number): string {
    return formatCompactSilver(value, this.translate.locale());
  }
}

function memberKey(tx: TransactionView): string {
  return `${tx.guild_tenant_id ?? ''}:${tx.to_user_id}`;
}
