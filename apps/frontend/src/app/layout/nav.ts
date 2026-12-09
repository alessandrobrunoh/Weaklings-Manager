import type { TranslationKey } from '../i18n/en';
import type { IconName } from '../shared/components/icon/icon';

/** Single entry in the sidebar. */
export interface NavItem {
  readonly path: string;
  readonly icon: IconName;
  readonly labelKey: TranslationKey;
  /** Restrict visibility by permission keys (OR); undefined = everyone authenticated. */
  readonly permissions?: readonly string[];
  /** When true, only control-plane platform admins see the item. */
  readonly platformAdmin?: boolean;
  /** When true, the item is active only on that exact URL (not its children). */
  readonly exact?: boolean;
  /** Optional module key; hidden when the tenant Rank/flag does not enable it. */
  readonly featureKey?: string;
  /** Hidden when the session tenant is an alliance hub, not a guild. */
  readonly hiddenForAlliance?: boolean;
}

/** Group of nav entries with a small heading label. */
export interface NavSection {
  readonly headingKey: TranslationKey;
  readonly items: NavItem[];
}

/** Card on the admin hub: a panel plus the copy that explains it. */
export interface AdminPanel {
  readonly path: string;
  readonly icon: IconName;
  readonly labelKey: TranslationKey;
  readonly hintKey: TranslationKey;
  readonly permissions?: readonly string[];
  readonly exact?: boolean;
  readonly featureKey?: string;
  /** Hidden when the session tenant is an alliance hub, not a guild. */
  readonly hiddenForAlliance?: boolean;
}

/** Any of these is enough to enter the admin console. */
export const ADMIN_ACCESS_PERMISSIONS = [
  'roles.manage',
  'permissions.reload',
  'admin.settings.manage',
  'autorole.manage',
  'progression.settings.manage',
  'regear.settings.manage',
  'splits.islands.manage',
  'bank.view_others',
  'bank.withdraw.accept',
  'banklog.view',
  'giveaways.view',
  'achievements.grant',
  'achievements.manage',
  'buffs.view',
  'buffs.assign',
  'buffs.manage',
] as const;

/**
 * True for the admin console and its child panels.
 *
 * `/administrator` must not match: the prefix is `/admin/` (or exact `/admin`).
 */
export function isAdminUrl(url: string): boolean {
  const path = url.split('?')[0].split('#')[0];
  return (
    path === '/admin' ||
    path === '/admin/' ||
    path.startsWith('/admin/') ||
    path === '/users' ||
    path.startsWith('/users/')
  );
}

/**
 * True for the platform console and its child panels.
 *
 * `/platforms` must not match: the prefix is `/platform/` (or exact `/platform`).
 */
export function isPlatformUrl(url: string): boolean {
  const path = url.split('?')[0].split('#')[0];
  return path === '/platform' || path === '/platform/' || path.startsWith('/platform/');
}

/** Hide items the session cannot reach; drop sections that become empty. */
export function filterNavSections(
  sections: readonly NavSection[],
  hasPermission: (permission: string) => boolean,
  isPlatformAdmin = false,
  hasFeature: (key: string) => boolean = () => true,
  tenantKind: string | null | undefined = 'guild',
): NavSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => {
        if (item.platformAdmin && !isPlatformAdmin) {
          return false;
        }
        if (item.hiddenForAlliance && tenantKind === 'alliance') {
          return false;
        }
        if (
          item.featureKey &&
          !hasFeature(item.featureKey) &&
          !(
            tenantKind === 'alliance' &&
            (item.featureKey === 'bank' || item.featureKey === 'splits.paid')
          )
        ) {
          return false;
        }
        if (!item.permissions?.length) {
          return true;
        }
        return item.permissions.some((permission) => hasPermission(permission));
      }),
    }))
    .filter((section) => section.items.length > 0);
}

export const APP_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.main',
    items: [
      { path: '/dashboard', icon: 'dashboard', labelKey: 'nav.dashboard' },
      { path: '/season', icon: 'chart', labelKey: 'nav.season', hiddenForAlliance: true },
    ],
  },
  {
    headingKey: 'nav.section.operations',
    items: [
      { path: '/events', icon: 'calendar', labelKey: 'nav.events', featureKey: 'events' },
      { path: '/comps', icon: 'package', labelKey: 'nav.comps', featureKey: 'comps' },
      { path: '/builds', icon: 'package', labelKey: 'nav.builds', featureKey: 'comps' },
      {
        path: '/tests',
        icon: 'activity',
        labelKey: 'nav.tests',
        permissions: ['combat.tests.view'],
        featureKey: 'tests',
        hiddenForAlliance: true,
      },
      {
        path: '/battles',
        icon: 'swords',
        labelKey: 'nav.battles',
        featureKey: 'battles',
        hiddenForAlliance: true,
      },
      {
        path: '/intel',
        icon: 'scan',
        labelKey: 'nav.intel',
        permissions: ['intel.view'],
        featureKey: 'intel',
        hiddenForAlliance: true,
      },
    ],
  },
  {
    headingKey: 'nav.section.economy',
    items: [
      { path: '/bank', icon: 'bank', labelKey: 'nav.bank', featureKey: 'bank' },
      { path: '/splits', icon: 'percent', labelKey: 'nav.splits', featureKey: 'splits' },
      { path: '/tabs', icon: 'package', labelKey: 'nav.tabs', featureKey: 'splits.paid' },
      {
        path: '/regears',
        icon: 'shield',
        labelKey: 'nav.regears',
        featureKey: 'regears',
        hiddenForAlliance: true,
      },
      {
        path: '/siphoned',
        icon: 'zap',
        labelKey: 'nav.siphoned',
        permissions: ['siphoned.view'],
        featureKey: 'siphoned',
        hiddenForAlliance: true,
      },
    ],
  },
  {
    headingKey: 'nav.section.guild',
    items: [
      { path: '/users', icon: 'users', labelKey: 'nav.users' },
      {
        path: '/warns',
        icon: 'alert',
        labelKey: 'nav.warns',
        permissions: ['warns.view'],
        featureKey: 'warns',
        hiddenForAlliance: true,
      },
    ],
  },
  {
    headingKey: 'nav.section.system',
    items: [
      {
        path: '/admin',
        icon: 'settings',
        labelKey: 'nav.admin',
        permissions: [...ADMIN_ACCESS_PERMISSIONS],
      },
      {
        path: '/platform',
        icon: 'hammer',
        labelKey: 'nav.platform',
        platformAdmin: true,
      },
      {
        path: '/audit',
        icon: 'list',
        labelKey: 'nav.audit',
        permissions: ['audit.view'],
      },
    ],
  },
];

export const ADMIN_PANELS: readonly AdminPanel[] = [
  {
    path: '/admin/general',
    icon: 'sparkles',
    labelKey: 'nav.admin.general',
    hintKey: 'admin.hub.generalHint',
    permissions: ['admin.settings.manage'],
  },
  {
    path: '/admin/withdrawals',
    icon: 'bank',
    labelKey: 'nav.admin.withdrawals',
    hintKey: 'admin.hub.withdrawalsHint',
    permissions: ['bank.withdraw.accept'],
  },
  {
    path: '/admin/finance',
    icon: 'chart',
    labelKey: 'nav.admin.finance',
    hintKey: 'admin.hub.financeHint',
    permissions: ['bank.view_others'],
  },
  {
    path: '/admin/transactions',
    icon: 'bank',
    labelKey: 'nav.admin.transactions',
    hintKey: 'admin.hub.transactionsHint',
    permissions: ['bank.view_others'],
  },
  {
    path: '/admin/bank-log',
    icon: 'list',
    labelKey: 'nav.bankLog',
    hintKey: 'admin.hub.bankLogHint',
    permissions: ['banklog.view'],
    featureKey: 'bank',
    hiddenForAlliance: true,
  },
  {
    path: '/users',
    icon: 'users',
    labelKey: 'nav.admin.users',
    hintKey: 'admin.hub.usersHint',
    permissions: ['roles.manage', 'admin.settings.manage'],
  },
  {
    path: '/admin/roles',
    icon: 'users',
    labelKey: 'nav.admin.roles',
    hintKey: 'admin.hub.rolesHint',
    permissions: ['roles.manage'],
  },
  {
    path: '/admin/permissions',
    icon: 'shield',
    labelKey: 'nav.admin.permissions',
    hintKey: 'admin.hub.permissionsHint',
    permissions: ['roles.manage', 'permissions.reload'],
  },
  {
    path: '/admin/discord',
    icon: 'discord',
    labelKey: 'nav.admin.discord',
    hintKey: 'admin.hub.discordHint',
    permissions: ['admin.settings.manage', 'autorole.manage'],
  },
  {
    path: '/admin/alliance',
    icon: 'users',
    labelKey: 'nav.admin.alliance',
    hintKey: 'admin.hub.allianceHint',
    permissions: ['admin.settings.manage', 'autorole.manage'],
  },
  {
    path: '/admin/features',
    icon: 'sparkles',
    labelKey: 'nav.admin.features',
    hintKey: 'admin.hub.featuresHint',
    permissions: ['admin.settings.manage'],
  },
  {
    path: '/admin/applications',
    icon: 'users',
    labelKey: 'nav.admin.applications',
    hintKey: 'admin.hub.applicationsHint',
    permissions: ['admin.settings.manage'],
    featureKey: 'applications',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/progression',
    icon: 'trophy',
    labelKey: 'nav.admin.progression',
    hintKey: 'admin.hub.progressionHint',
    permissions: ['progression.settings.manage'],
    featureKey: 'progression',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/achievements',
    icon: 'sparkles',
    labelKey: 'nav.admin.achievements',
    hintKey: 'admin.hub.achievementsHint',
    permissions: ['achievements.grant', 'achievements.manage'],
    featureKey: 'progression',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/buffs',
    icon: 'zap',
    labelKey: 'nav.admin.buffs',
    hintKey: 'admin.hub.buffsHint',
    permissions: ['buffs.view', 'buffs.assign', 'buffs.manage'],
    featureKey: 'progression',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/regears',
    icon: 'shield',
    labelKey: 'nav.admin.regears',
    hintKey: 'admin.hub.regearsHint',
    permissions: ['regear.settings.manage'],
    featureKey: 'regears',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/islands',
    icon: 'swords',
    labelKey: 'nav.admin.islands',
    hintKey: 'admin.hub.islandsHint',
    permissions: ['splits.islands.manage'],
    featureKey: 'splits.paid',
  },
  {
    path: '/admin/giveaways',
    icon: 'sparkles',
    labelKey: 'nav.admin.giveaways',
    hintKey: 'admin.hub.giveawaysHint',
    permissions: ['giveaways.view'],
    featureKey: 'giveaways',
    hiddenForAlliance: true,
  },
];

export const ADMIN_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.admin',
    items: [
      { path: '/dashboard', icon: 'chevron-left', labelKey: 'nav.admin.back' },
      { path: '/admin', icon: 'hammer', labelKey: 'nav.admin.overview', exact: true },
      ...ADMIN_PANELS.map((panel) => ({
        path: panel.path,
        icon: panel.icon,
        labelKey: panel.labelKey,
        permissions: panel.permissions,
        exact: panel.exact,
        featureKey: panel.featureKey,
        hiddenForAlliance: panel.hiddenForAlliance,
      })),
    ],
  },
];

export const PLATFORM_PANELS: readonly AdminPanel[] = [
  {
    path: '/platform/tenants',
    icon: 'users',
    labelKey: 'nav.platform.tenants',
    hintKey: 'platform.hub.tenantsHint',
  },
  {
    path: '/platform/ranks',
    icon: 'sparkles',
    labelKey: 'nav.platform.ranks',
    hintKey: 'platform.hub.ranksHint',
  },
  {
    path: '/platform/admins',
    icon: 'shield',
    labelKey: 'nav.platform.admins',
    hintKey: 'platform.hub.adminsHint',
  },
];

export const PLATFORM_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.platform',
    items: [
      { path: '/dashboard', icon: 'chevron-left', labelKey: 'nav.platform.back' },
      { path: '/platform', icon: 'hammer', labelKey: 'nav.platform.overview', exact: true },
      ...PLATFORM_PANELS.map((panel) => ({
        path: panel.path,
        icon: panel.icon,
        labelKey: panel.labelKey,
        permissions: panel.permissions,
        exact: panel.exact,
      })),
    ],
  },
];

export const ADMIN_ELSEWHERE_LINKS: readonly {
  readonly path: string;
  readonly labelKey: TranslationKey;
  readonly hintKey: TranslationKey;
}[] = [
  { path: '/regears', labelKey: 'admin.link.regear', hintKey: 'admin.link.regearHint' },
  { path: '/comps', labelKey: 'admin.link.comps', hintKey: 'admin.link.compsHint' },
  { path: '/audit', labelKey: 'admin.link.audit', hintKey: 'admin.link.auditHint' },
  { path: '/splits', labelKey: 'admin.link.splits', hintKey: 'admin.link.splitsHint' },
];
