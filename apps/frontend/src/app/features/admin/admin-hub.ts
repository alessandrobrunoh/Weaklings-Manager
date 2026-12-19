import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { BankAnalyticsSummary, PaginatedData, SplitSummary } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { ADMIN_PANELS } from '../../layout/nav';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import type { AuditLog } from '../audit/audit';

/** One destination on the hub. Permission gating comes from `ADMIN_PANELS` in the nav, by path. */
interface HubEntry {
  readonly path: string;
  readonly icon: IconName;
  readonly labelKey: TranslationKey;
  readonly hintKey: TranslationKey;
}

interface HubSection {
  readonly id: string;
  readonly headingKey: TranslationKey;
  readonly entries: readonly HubEntry[];
}

/** One figure in the top row. `value` is `null` when the request failed. */
interface HubStat {
  readonly id: string;
  readonly label: string;
  readonly value: string | null;
  readonly hint: string | null;
  /** Something is waiting: the figure is drawn in the warning tone. */
  readonly pending: boolean;
}

/**
 * The hub's information architecture, in the order of the admin sidebar: where an admin goes to
 * configure something. A panel is shown only when `ADMIN_PANELS` grants it (permissions, alliance
 * tenants), so an entry here can never widen access.
 */
const HUB_SECTIONS: readonly HubSection[] = [
  {
    id: 'access',
    headingKey: 'admin.hub.section.access',
    entries: [
      { path: '/users', icon: 'users', labelKey: 'nav.admin.users', hintKey: 'admin.hub.usersHint' },
      { path: '/admin/roles', icon: 'shield', labelKey: 'nav.admin.roles', hintKey: 'admin.hub.rolesHint' },
      { path: '/admin/permissions', icon: 'lock', labelKey: 'nav.admin.permissions', hintKey: 'admin.hub.permissionsHint' },
      { path: '/admin/organigram', icon: 'building', labelKey: 'nav.admin.organigram', hintKey: 'admin.hub.organigramHint' },
      { path: '/admin/applications', icon: 'list', labelKey: 'nav.admin.applications', hintKey: 'admin.hub.applicationsHint' },
      { path: '/admin/trials', icon: 'hourglass', labelKey: 'nav.admin.trials', hintKey: 'admin.hub.trialsHint' },
    ],
  },
  {
    id: 'economy',
    headingKey: 'admin.hub.section.economy',
    entries: [
      { path: '/admin/finance', icon: 'chart', labelKey: 'nav.admin.finance', hintKey: 'admin.hub.financeHint' },
      { path: '/admin/transactions', icon: 'coins', labelKey: 'nav.admin.transactions', hintKey: 'admin.hub.transactionsHint' },
      { path: '/admin/withdrawals', icon: 'bank', labelKey: 'nav.admin.withdrawals', hintKey: 'admin.hub.withdrawalsHint' },
      { path: '/admin/regears', icon: 'shield-check', labelKey: 'admin.hub.regearSettings', hintKey: 'admin.hub.regearsHint' },
    ],
  },
  {
    id: 'activities',
    headingKey: 'admin.hub.section.activities',
    entries: [
      { path: '/admin/progression', icon: 'trophy', labelKey: 'nav.admin.progression', hintKey: 'admin.hub.progressionHint' },
      { path: '/admin/achievements', icon: 'sparkles', labelKey: 'nav.admin.achievements', hintKey: 'admin.hub.achievementsHint' },
      { path: '/admin/buffs', icon: 'zap', labelKey: 'nav.admin.buffs', hintKey: 'admin.hub.buffsHint' },
      { path: '/admin/giveaways', icon: 'package', labelKey: 'nav.admin.giveaways', hintKey: 'admin.hub.giveawaysHint' },
      { path: '/admin/islands', icon: 'swords', labelKey: 'nav.admin.islands', hintKey: 'admin.hub.islandsHint' },
    ],
  },
  {
    id: 'setup',
    headingKey: 'admin.hub.section.setup',
    entries: [
      { path: '/admin/general', icon: 'settings', labelKey: 'nav.admin.general', hintKey: 'admin.hub.generalHint' },
      { path: '/admin/features', icon: 'dashboard', labelKey: 'nav.admin.features', hintKey: 'admin.hub.featuresHint' },
      { path: '/admin/discord', icon: 'discord', labelKey: 'nav.admin.discord', hintKey: 'admin.hub.discordHint' },
      { path: '/admin/alliance', icon: 'link', labelKey: 'nav.admin.alliance', hintKey: 'admin.hub.allianceHint' },
    ],
  },
];

/**
 * Admin landing page: the figures an admin acts on, a card for every admin panel grouped by
 * area, and the latest audit entries. Day-to-day guild work lives in the Guild menu.
 *
 * Figures come from the endpoints that gate them and only for the permissions that gate them. A
 * figure the user may not see is left out rather than shown as a dash. The shell draws the admin
 * sidebar around this page.
 */
@Component({
  selector: 'app-admin-hub',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Loading, PageHeader, PageStack, RouterLink],
  styles: `
    :host {
      display: block;
    }

    .hub-stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
      gap: 0.875rem;
    }
    .hub-stat {
      display: grid;
      gap: 0.375rem;
      padding: 1.375rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .hub-stat__label {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
      font-weight: 600;
    }
    .hub-stat__value {
      color: var(--color-text);
      font-size: 1.75rem;
      font-weight: 800;
      line-height: 1.15;
      font-variant-numeric: tabular-nums;
    }
    .hub-stat__value--pending {
      color: var(--color-warning);
    }
    .hub-stat__hint {
      color: var(--color-text-tertiary, var(--color-text-secondary));
      font-size: 0.8125rem;
      font-weight: 500;
    }

    .hub-section {
      display: grid;
      gap: 0.875rem;
    }
    .hub-section__title {
      margin: 0;
      color: var(--color-text);
      font-size: var(--ui-text-lg, 18px);
      font-weight: 700;
    }
    .hub-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
      gap: 0.875rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .hub-card {
      display: flex;
      height: 100%;
      flex-direction: column;
      align-items: flex-start;
      gap: 0.75rem;
      padding: 1.375rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
      color: var(--color-text);
      text-decoration: none;
      transition: background-color 120ms ease;
    }
    .hub-card:hover {
      background: var(--color-surface-hover, var(--color-surface-2));
    }
    .hub-card:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .hub-card__icon {
      display: inline-flex;
      width: 2.5rem;
      height: 2.5rem;
      align-items: center;
      justify-content: center;
      border-radius: var(--radius-xl);
      background: var(--color-surface-2);
      color: var(--color-text);
    }
    .hub-card__title {
      display: block;
      font-size: var(--ui-text-md, 16px);
      font-weight: 700;
    }
    .hub-card__hint {
      display: block;
      margin-top: 0.375rem;
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 500;
    }

    .hub-activity__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    .hub-activity__title {
      margin: 0;
      color: var(--color-text);
      font-size: var(--ui-text-xl, 22px);
      font-weight: 700;
    }
    .hub-activity__link {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
      font-weight: 600;
      text-decoration: none;
    }
    .hub-activity__link:hover {
      color: var(--color-text);
    }
    .hub-activity__list {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .hub-activity__row {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto auto;
      align-items: center;
      gap: 0.875rem;
      padding: 0.875rem 0;
      border-bottom: 1px solid var(--color-border);
    }
    .hub-activity__icon {
      color: var(--color-text-tertiary, var(--color-text-secondary));
    }
    .hub-activity__text {
      overflow: hidden;
      color: var(--color-text);
      font-size: var(--ui-text-md, 15px);
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hub-activity__actor {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
      font-weight: 500;
      white-space: nowrap;
    }
    .hub-activity__time {
      min-width: 5rem;
      color: var(--color-text-tertiary, var(--color-text-secondary));
      font-size: 0.8125rem;
      text-align: end;
      white-space: nowrap;
    }
    @media (max-width: 40rem) {
      .hub-activity__row {
        grid-template-columns: auto minmax(0, 1fr);
        row-gap: 0.25rem;
      }
      .hub-activity__actor,
      .hub-activity__time {
        grid-column: 2;
        min-width: 0;
        text-align: start;
      }
    }
  `,
  template: `
    <app-page-header
      [title]="t('admin.title')"
      [subtitle]="t('admin.hub.subtitle')"
      [menuItems]="menuItems()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onMenu($event)"
    />

    <app-page-stack>
      @if (!ready()) {
        <app-loading variant="summary" />
      } @else if (stats().length > 0) {
        <section class="hub-stats" [attr.aria-label]="t('admin.hub.section.attention')">
          @for (stat of stats(); track stat.id) {
            <article class="hub-stat">
              <p class="hub-stat__label">{{ stat.label }}</p>
              <p class="hub-stat__value" [class.hub-stat__value--pending]="stat.pending">{{ stat.value ?? '—' }}</p>
              @if (stat.hint) {
                <p class="hub-stat__hint">{{ stat.hint }}</p>
              }
            </article>
          }
        </section>
      }

      @for (section of sections(); track section.id) {
        <section class="hub-section" [attr.aria-labelledby]="'admin-hub-' + section.id">
          <h2 class="hub-section__title" [id]="'admin-hub-' + section.id">{{ t(section.headingKey) }}</h2>
          <ul class="hub-grid">
            @for (entry of section.entries; track entry.path) {
              <li>
                <a class="hub-card" [routerLink]="entry.path">
                  <span class="hub-card__icon" aria-hidden="true">
                    <app-icon [name]="entry.icon" size="1.1875rem" />
                  </span>
                  <span>
                    <span class="hub-card__title">{{ t(entry.labelKey) }}</span>
                    <span class="hub-card__hint">{{ t(entry.hintKey) }}</span>
                  </span>
                </a>
              </li>
            }
          </ul>
        </section>
      }

      @if (auth.hasPermission('audit.view')) {
        <section class="grid gap-1" aria-labelledby="admin-hub-activity">
          <div class="hub-activity__head">
            <h2 id="admin-hub-activity" class="hub-activity__title">{{ t('admin.hub.recentActivity') }}</h2>
            <a routerLink="/audit" class="hub-activity__link">
              {{ t('admin.link.audit') }}
              <app-icon name="arrow-right" size="1rem" />
            </a>
          </div>

          @if (recentAudit().length === 0) {
            <p class="hint py-3">{{ t('admin.hub.noRecentActivity') }}</p>
          } @else {
            <ul class="hub-activity__list">
              @for (log of recentAudit(); track log.id) {
                <li class="hub-activity__row">
                  <app-icon class="hub-activity__icon" [name]="actionIcon(log.action)" size="1rem" />
                  <span class="hub-activity__text">
                    {{ formatActionName(log.action) }}@if (log.entity_type) { · {{ log.entity_type }} #{{ log.entity_id }} }
                  </span>
                  <span class="hub-activity__actor">
                    {{ log.user_id ? t('admin.hub.actorUser', { id: log.user_id }) : t('admin.hub.actorSystem') }}
                  </span>
                  <time class="hub-activity__time" [attr.datetime]="log.created_at">{{ formatRelative(log.created_at) }}</time>
                </li>
              }
            </ul>
          }
        </section>
      }
    </app-page-stack>
  `,
})
export class AdminHub {
  private readonly api = inject(ApiService);
  protected readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);

  protected readonly loading = signal(false);
  protected readonly ready = signal(false);
  protected readonly bankSummary = signal<BankAnalyticsSummary | null>(null);
  protected readonly pendingRegearsCount = signal<number | null>(null);
  protected readonly pendingSplitsCount = signal<number | null>(null);
  protected readonly pendingWithdrawalsCount = signal<number | null>(null);
  protected readonly recentAudit = signal<ReadonlyArray<AuditLog>>([]);

  /** Panels this user may open, after permission and tenant-kind gating from the nav. */
  private readonly visiblePaths = computed(() => {
    const paths = new Set<string>();
    for (const panel of ADMIN_PANELS) {
      if (panel.hiddenForAlliance && this.auth.profile()?.tenant_kind === 'alliance') {
        continue;
      }
      if (!panel.permissions?.length || panel.permissions.some((permission) => this.auth.hasPermission(permission))) {
        paths.add(panel.path);
      }
    }
    return paths;
  });

  protected readonly sections = computed(() =>
    HUB_SECTIONS.map((section) => ({
      ...section,
      entries: section.entries.filter((entry) => this.visiblePaths().has(entry.path)),
    })).filter((section) => section.entries.length > 0),
  );

  protected readonly stats = computed<readonly HubStat[]>(() => {
    const items: HubStat[] = [];
    if (this.auth.hasPermission('bank.withdraw.accept')) {
      items.push(this.queueStat('withdrawals', 'admin.stat.pendingWithdrawals', this.pendingWithdrawalsCount()));
    }
    if (this.auth.hasPermission('regear.adjudicate')) {
      items.push(this.queueStat('regears', 'admin.stat.pendingRegears', this.pendingRegearsCount()));
    }
    items.push(this.queueStat('splits', 'admin.stat.pendingSplits', this.pendingSplitsCount()));
    if (this.auth.hasPermission('bank.view_others')) {
      const summary = this.bankSummary();
      items.push({
        id: 'owed',
        label: this.t('admin.stat.openLiability'),
        value: summary ? this.formatCompact(summary.outstanding_total) : null,
        hint: summary
          ? this.t('admin.hub.attention.openRequests', { count: summary.outstanding_count ?? 0 })
          : null,
        pending: false,
      });
    }
    return items;
  });

  protected readonly menuItems = computed<readonly MenuItem[]>(() => [
    { id: 'refresh', label: this.t('common.refreshNow'), icon: 'refresh', disabled: this.loading() },
  ]);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.loadOverview();
  }

  protected onMenu(id: string): void {
    if (id === 'refresh') {
      void this.refreshNow();
    }
  }

  protected async refreshNow(): Promise<void> {
    this.loading.set(true);
    try {
      await this.loadOverview();
    } finally {
      this.loading.set(false);
    }
  }

  private async loadOverview(): Promise<void> {
    const requests: Promise<unknown>[] = [
      firstValueFrom(this.api.get<PaginatedData<SplitSummary>>('api/splits', { status: 'pending', page: 1, limit: 1 }))
        .then((res) => this.pendingSplitsCount.set(res.total_items))
        .catch(() => this.pendingSplitsCount.set(null)),
    ];

    if (this.auth.hasPermission('bank.view_others')) {
      requests.push(
        firstValueFrom(this.api.get<BankAnalyticsSummary>('api/bank/admin/summary'))
          .then((res) => this.bankSummary.set(res))
          .catch(() => this.bankSummary.set(null)),
      );
    }

    // Officers only hold `bank.withdraw.accept`, not the admin-only
    // `bank.view_others` the full ledger summary requires above — so the
    // withdrawal queue count is fetched separately with the permission that
    // actually gates it, or every Officer's queue card would read zero.
    if (this.auth.hasPermission('bank.withdraw.accept')) {
      requests.push(
        firstValueFrom(
          this.api.get<PaginatedData<unknown>>('api/bank/transactions', {
            global: true,
            status: 'requested',
            page: 1,
            limit: 1,
          }),
        )
          .then((res) => this.pendingWithdrawalsCount.set(res.total_items))
          .catch(() => this.pendingWithdrawalsCount.set(null)),
      );
    }

    if (this.auth.hasPermission('regear.adjudicate')) {
      requests.push(
        firstValueFrom(this.api.get<PaginatedData<unknown>>('api/regear/requests', { page: 1, limit: 1 }))
          .then((res) => this.pendingRegearsCount.set(res.total_items))
          .catch(() => this.pendingRegearsCount.set(null)),
      );
    }

    if (this.auth.hasPermission('audit.view')) {
      requests.push(
        firstValueFrom(this.api.get<PaginatedData<AuditLog>>('api/audit', { page: 1, limit: 5 }))
          .then((res) => this.recentAudit.set(res.items))
          .catch(() => this.recentAudit.set([])),
      );
    }

    await Promise.allSettled(requests);
    this.ready.set(true);
  }

  private queueStat(id: string, labelKey: TranslationKey, count: number | null): HubStat {
    return {
      id,
      label: this.t(labelKey),
      value: count === null ? null : String(count),
      pending: count !== null && count > 0,
      hint:
        count === null
          ? null
          : this.t(count > 0 ? 'admin.hub.attention.waiting' : 'admin.hub.attention.none'),
    };
  }

  private getLocale(): string {
    return this.translate.locale();
  }

  protected formatCompact(value: number | string | null | undefined): string {
    const num = Number(value ?? 0);
    if (!Number.isFinite(num) || num === 0) return '0';
    const abs = Math.abs(num);
    if (abs >= 1_000_000_000) {
      return `${(num / 1_000_000_000).toFixed(2)}b`;
    }
    if (abs >= 1_000_000) {
      return `${(num / 1_000_000).toFixed(1)}m`;
    }
    if (abs >= 1_000) {
      return `${(num / 1_000).toFixed(1)}k`;
    }
    return num.toLocaleString(this.getLocale());
  }

  /** `ROLE_ASSIGNED` reads as "Role assigned". */
  protected formatActionName(action: string): string {
    const spaced = action.replace(/_/g, ' ').toLowerCase();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
  }

  /** A glyph for the kind of change; the text says what happened, the icon only groups it. */
  protected actionIcon(action: string): IconName {
    if (action.includes('WITHDRAW') || action.includes('TRANSACTION') || action.includes('SPLIT')) {
      return 'coins';
    }
    if (action.includes('ROLE') || action.includes('PERMISSION') || action.includes('BLOCK')) {
      return 'shield';
    }
    if (action.includes('EVENT')) {
      return 'calendar';
    }
    if (action.includes('WARN')) {
      return 'alert';
    }
    return 'activity';
  }

  protected formatRelative(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    const diffMs = date.getTime() - Date.now();
    const diffDays = Math.round(diffMs / 86_400_000);
    const rtf = new Intl.RelativeTimeFormat(this.getLocale(), { numeric: 'auto' });
    if (Math.abs(diffDays) >= 1) return rtf.format(diffDays, 'day');
    const diffHours = Math.round(diffMs / 3_600_000);
    if (Math.abs(diffHours) >= 1) return rtf.format(diffHours, 'hour');
    const diffMinutes = Math.round(diffMs / 60_000);
    return rtf.format(diffMinutes, 'minute');
  }
}
