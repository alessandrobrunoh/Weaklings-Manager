import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { PlatformAdminView, PlatformTenant } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PlatformChristmas } from './platform-christmas';
import { PLATFORM_STYLES } from './platform.styles';

/** One place an operator can go from the hub. */
interface HubEntry {
  readonly path: string;
  readonly icon: IconName;
  readonly labelKey: TranslationKey;
  /** One line: what the operator does on that page. */
  readonly hintKey: TranslationKey;
}

/** A named group of hub entries, ordered by how often operators reach for them. */
interface HubGroup {
  readonly id: string;
  readonly titleKey: TranslationKey;
  readonly hintKey: TranslationKey;
  readonly entries: readonly HubEntry[];
}

/** One stat card; `value` is null when the count could not be loaded. */
interface HubStat {
  readonly id: string;
  readonly label: string;
  readonly value: number | null;
  readonly hint: string;
  readonly tone: 'default' | 'warning';
}

/**
 * Control-plane landing page, laid out like the admin overview (nsGmS): stat cards, then groups of
 * link tiles, then the platform-wide seasonal settings.
 *
 * The stat cards only show counts derived from the two lists this page already fetches. Routes and
 * guards are unchanged: the whole `/platform` tree sits behind `platformGuard`.
 */
@Component({
  selector: 'app-platform-hub',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Loading, PageHeader, RouterLink, PlatformChristmas],
  styles: [PLATFORM_STYLES],
  template: `
    <app-page-header [title]="t('platform.title')" [subtitle]="t('platform.hub.subtitle')" />

    <div class="pf-stack">
      @if (loaded()) {
        <div class="pf-stats" role="group" [attr.aria-label]="t('platform.hub.summary')">
          @for (stat of stats(); track stat.id) {
            <div class="pf-stat" [attr.data-stat]="stat.id">
              <span class="pf-stat__label">{{ stat.label }}</span>
              <span
                class="pf-stat__value"
                [class.pf-stat__value--warning]="stat.tone === 'warning'"
              >{{ stat.value ?? '—' }}</span>
              @if (stat.hint) {
                <span class="pf-stat__hint">{{ stat.hint }}</span>
              }
            </div>
          }
        </div>
      } @else {
        <app-loading variant="summary" [label]="t('common.loading')" />
      }

      @for (group of groups; track group.id) {
        <section class="pf-group" data-hub-group [attr.aria-labelledby]="'platform-hub-' + group.id">
          <div>
            <h2 class="pf-group__title" [id]="'platform-hub-' + group.id">{{ t(group.titleKey) }}</h2>
            <p class="pf-group__hint">{{ t(group.hintKey) }}</p>
          </div>

          <ul class="pf-tiles">
            @for (entry of group.entries; track entry.path + entry.labelKey) {
              <li>
                <a class="pf-tile" [routerLink]="entry.path">
                  <span class="pf-icon-box" aria-hidden="true">
                    <app-icon [name]="entry.icon" size="1.1875rem" />
                  </span>
                  <span class="pf-tile__title">{{ t(entry.labelKey) }}</span>
                  <span class="pf-tile__hint">{{ t(entry.hintKey) }}</span>
                </a>
              </li>
            }
          </ul>
        </section>
      }

      <app-platform-christmas />
    </div>
  `,
})
export class PlatformHub {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  /** Groups are fixed; every entry points at a route that already exists. */
  protected readonly groups: readonly HubGroup[] = [
    {
      id: 'tenants',
      titleKey: 'platform.hub.groupTenants',
      hintKey: 'platform.hub.groupTenantsHint',
      entries: [
        {
          path: '/platform/tenants',
          icon: 'dashboard',
          labelKey: 'nav.platform.tenants',
          hintKey: 'platform.hub.tenantsHint',
        },
      ],
    },
    {
      id: 'access',
      titleKey: 'platform.hub.groupAccess',
      hintKey: 'platform.hub.groupAccessHint',
      entries: [
        {
          path: '/platform/admins',
          icon: 'shield',
          labelKey: 'nav.platform.admins',
          hintKey: 'platform.hub.adminsHint',
        },
      ],
    },
    {
      id: 'config',
      titleKey: 'platform.hub.groupConfig',
      hintKey: 'platform.hub.groupConfigHint',
      entries: [
        {
          path: '/platform/ranks',
          icon: 'trophy',
          labelKey: 'nav.platform.ranks',
          hintKey: 'platform.hub.ranksHint',
        },
        {
          // Flags are stored per tenant, so this entry opens the tenant list to pick one.
          path: '/platform/tenants',
          icon: 'settings',
          labelKey: 'nav.platform.features',
          hintKey: 'platform.hub.flagsHint',
        },
      ],
    },
  ];

  /** Null until loaded, or when the request failed. */
  protected readonly tenants = signal<readonly PlatformTenant[] | null>(null);
  protected readonly adminCount = signal<number | null>(null);
  /** False until both lists have settled, so the cards show a skeleton rather than dashes. */
  protected readonly loaded = signal(false);

  protected readonly stats = computed<readonly HubStat[]>(() => {
    const tenants = this.tenants();
    const count = (predicate: (row: PlatformTenant) => boolean): number | null =>
      tenants ? tenants.filter(predicate).length : null;
    const guilds = count((row) => row.kind !== 'alliance');
    const alliances = count((row) => row.kind === 'alliance');
    const suspended = count((row) => row.status === 'suspended');
    return [
      {
        id: 'tenants',
        label: this.t('nav.platform.tenants'),
        value: tenants?.length ?? null,
        hint:
          guilds === null || alliances === null
            ? ''
            : this.t('platform.hub.statTenantsHint', { guilds, alliances }),
        tone: 'default',
      },
      {
        id: 'active',
        label: this.t('platform.tenants.status.active'),
        value: count((row) => row.status === 'active'),
        hint: this.t('platform.hub.statActiveHint'),
        tone: 'default',
      },
      {
        id: 'suspended',
        label: this.t('platform.tenants.status.suspended'),
        value: suspended,
        hint: this.t('platform.tenants.summary.suspendedHint'),
        tone: suspended ? 'warning' : 'default',
      },
      {
        id: 'admins',
        label: this.t('nav.platform.admins'),
        value: this.adminCount(),
        hint: this.t('platform.hub.statAdminsHint'),
        tone: 'default',
      },
    ];
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    await Promise.allSettled([
      firstValueFrom(this.api.get<PlatformTenant[]>('api/platform/tenants'))
        .then((rows) => this.tenants.set(rows))
        .catch(() => this.tenants.set(null)),
      firstValueFrom(this.api.get<PlatformAdminView[]>('api/platform/admins'))
        .then((rows) => this.adminCount.set(rows.length))
        .catch(() => this.adminCount.set(null)),
    ]);
    this.loaded.set(true);
  }
}
