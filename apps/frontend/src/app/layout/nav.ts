import type { TranslationKey } from '../i18n/en';
import type { IconName } from '../shared/components/icon/icon';

/** "Needs action" counters the shell can show next to a nav entry (see `NavCounts`). */
export type NavCountKey = 'splits' | 'withdrawals' | 'regears';

/** Single navigation entry (top-nav link, Guild menu item, admin sidebar row, bottom tab). */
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
  /** Pending-work counter shown as a badge next to the label. */
  readonly countKey?: NavCountKey;
  /** Query params carried by the link (profile menu tabs). */
  readonly queryParams?: Readonly<Record<string, string>>;
}

/** Group of nav entries with a small heading label. */
export interface NavSection {
  readonly headingKey: TranslationKey;
  /** The group renders without its heading (the first, ungrouped admin row). */
  readonly hideHeading?: boolean;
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

/** Which chrome the shell wraps the routed page in. */
export type ShellLayout = 'app' | 'guild' | 'admin' | 'platform';

/** Any of these is enough to enter the admin console. */
export const ADMIN_ACCESS_PERMISSIONS = [
  'roles.manage',
  'permissions.reload',
  'admin.settings.manage',
  'autorole.manage',
  'applications.manage',
  'progression.settings.manage',
  'progression.rewards.deliver',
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

function pathOf(url: string): string {
  return url.split('?')[0].split('#')[0];
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path === `${prefix}/` || path.startsWith(`${prefix}/`);
}

/**
 * True for the admin console and its child panels (and the member directory, which the
 * console owns for admins).
 *
 * `/administrator` must not match: the prefix is `/admin/` (or exact `/admin`).
 */
export function isAdminUrl(url: string): boolean {
  const path = pathOf(url);
  return matchesPrefix(path, '/admin') || matchesPrefix(path, '/users');
}

/**
 * True for the platform console and its child panels.
 *
 * `/platforms` must not match: the prefix is `/platform/` (or exact `/platform`).
 */
export function isPlatformUrl(url: string): boolean {
  return matchesPrefix(pathOf(url), '/platform');
}

/** Routes that belong to the "Guild" area and get the guild tabs above the page. */
export const GUILD_ROUTE_PREFIXES = [
  '/guild-bank',
  '/regears',
  '/splits',
  '/tabs',
  '/users',
] as const;

/** True for the Guild pages (splits, tabs, regears, members). */
export function isGuildUrl(url: string): boolean {
  const path = pathOf(url);
  return GUILD_ROUTE_PREFIXES.some((prefix) => matchesPrefix(path, prefix));
}

/**
 * Chrome for a URL.
 *
 * - `/platform/*` → the platform console (sidebar).
 * - `/admin/*`, and `/users` + `/audit` for sessions that can open the console → admin sidebar.
 * - Guild pages → top nav plus guild tabs.
 * - Everything else → top nav only.
 */
export function shellLayoutFor(url: string, canUseAdminNav: boolean): ShellLayout {
  const path = pathOf(url);
  if (isPlatformUrl(path)) {
    return 'platform';
  }
  if (matchesPrefix(path, '/users')) {
    return canUseAdminNav ? 'admin' : 'guild';
  }
  if (matchesPrefix(path, '/admin')) {
    return 'admin';
  }
  if (matchesPrefix(path, '/audit') && canUseAdminNav) {
    return 'admin';
  }
  if (isGuildUrl(path)) {
    return 'guild';
  }
  return 'app';
}

/** True when `url` is the item's page (exact items) or one of its children. */
export function isNavItemActive(item: Pick<NavItem, 'path' | 'exact'>, url: string): boolean {
  const path = pathOf(url);
  if (item.exact) {
    return path === item.path || path === `${item.path}/`;
  }
  return matchesPrefix(path, item.path);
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

/* ---------------------------------------------------------------- top nav */

/**
 * Top-nav links, the same bar for everyone:
 * Home · Events · Builds · Compositions · Guild Pass · Wallet.
 */
export const PRIMARY_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.main',
    items: [
      { path: '/dashboard', icon: 'house', labelKey: 'nav.home' },
      { path: '/events', icon: 'calendar', labelKey: 'nav.events', featureKey: 'events' },
      { path: '/builds', icon: 'sword', labelKey: 'nav.builds', featureKey: 'comps' },
      { path: '/comps', icon: 'layers', labelKey: 'nav.comps', featureKey: 'comps' },
      { path: '/pass', icon: 'trophy', labelKey: 'nav.guildPass', hiddenForAlliance: true },
      { path: '/bank', icon: 'wallet', labelKey: 'nav.wallet', featureKey: 'bank' },
    ],
  },
];

/**
 * The "Guild ▾" menu and the guild tabs. The first group is the design's officer menu; the
 * second holds the remaining guild tools (intel, battles, tests, siphoned, warns, audit),
 * each behind its own permission/feature key.
 */
export const GUILD_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.officer',
    items: [
      {
        path: '/guild-bank',
        icon: 'landmark',
        labelKey: 'nav.bank',
        permissions: ['bank.withdraw.accept', 'bank.view_others'],
        featureKey: 'bank',
        countKey: 'withdrawals',
      },
      {
        path: '/regears',
        icon: 'shield-plus',
        labelKey: 'nav.regears',
        featureKey: 'regears',
        hiddenForAlliance: true,
        countKey: 'regears',
      },
      {
        path: '/splits',
        icon: 'coins',
        labelKey: 'nav.splits',
        featureKey: 'splits',
        countKey: 'splits',
      },
      { path: '/tabs', icon: 'archive', labelKey: 'nav.tabs', featureKey: 'splits.paid' },
    ],
  },
  {
    headingKey: 'nav.section.tools',
    items: [
      { path: '/season', icon: 'chart', labelKey: 'nav.seasonStandings', hiddenForAlliance: true },
      {
        path: '/intel',
        icon: 'scan',
        labelKey: 'nav.intel',
        permissions: ['intel.view'],
        featureKey: 'intel',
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
        path: '/tests',
        icon: 'activity',
        labelKey: 'nav.tests',
        permissions: ['combat.tests.view'],
        featureKey: 'tests',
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
      {
        path: '/warns',
        icon: 'alert',
        labelKey: 'nav.warns',
        permissions: ['warns.view'],
        featureKey: 'warns',
        hiddenForAlliance: true,
      },
      {
        path: '/audit',
        icon: 'history',
        labelKey: 'nav.admin.audit',
        permissions: ['audit.view'],
      },
    ],
  },
  {
    headingKey: 'nav.section.guild',
    items: [{ path: '/organigram', icon: 'building', labelKey: 'nav.organigram' }],
  },
];

/** Console entries of the top nav (Admin pill, platform console in the profile menu). */
export const SYSTEM_NAV_SECTIONS: NavSection[] = [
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
    ],
  },
];

/** Every destination of the app chrome, for searches and tests. */
export const APP_NAV_SECTIONS: NavSection[] = [
  ...PRIMARY_NAV_SECTIONS,
  ...GUILD_NAV_SECTIONS,
  ...SYSTEM_NAV_SECTIONS,
];

/** Mobile bottom nav: five fixed tabs. */
export const MOBILE_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.main',
    items: [
      { path: '/dashboard', icon: 'house', labelKey: 'nav.home' },
      { path: '/events', icon: 'calendar', labelKey: 'nav.events', featureKey: 'events' },
      { path: '/builds', icon: 'sword', labelKey: 'nav.builds', featureKey: 'comps' },
      { path: '/bank', icon: 'wallet', labelKey: 'nav.wallet', featureKey: 'bank' },
      { path: '/profile', icon: 'user', labelKey: 'nav.me' },
    ],
  },
];

/** Profile menu: the member's own pages. */
export const PROFILE_MENU_ITEMS: readonly NavItem[] = [
  { path: '/profile', icon: 'user', labelKey: 'nav.profile', exact: true },
  { path: '/profile/weapons', icon: 'swords', labelKey: 'nav.whatIPlay' },
  { path: '/settings', icon: 'settings', labelKey: 'nav.settings' },
];

/* ---------------------------------------------------------------- admin */

export const ADMIN_PANELS: readonly AdminPanel[] = [
  {
    path: '/admin/general',
    icon: 'settings',
    labelKey: 'nav.admin.general',
    hintKey: 'admin.hub.generalHint',
    permissions: ['admin.settings.manage'],
  },
  {
    path: '/admin/withdrawals',
    icon: 'landmark',
    labelKey: 'nav.admin.withdrawals',
    hintKey: 'admin.hub.withdrawalsHint',
    permissions: ['bank.withdraw.accept'],
  },
  {
    path: '/admin/finance',
    icon: 'chart-line',
    labelKey: 'nav.admin.finance',
    hintKey: 'admin.hub.financeHint',
    permissions: ['bank.view_others'],
  },
  {
    path: '/admin/transactions',
    icon: 'arrow-left-right',
    labelKey: 'nav.admin.transactions',
    hintKey: 'admin.hub.transactionsHint',
    permissions: ['bank.view_others'],
  },
  {
    path: '/admin/bank-log',
    icon: 'scroll-text',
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
    icon: 'circle',
    labelKey: 'nav.admin.roles',
    hintKey: 'admin.hub.rolesHint',
    permissions: ['roles.manage'],
  },
  {
    path: '/admin/permissions',
    icon: 'key-round',
    labelKey: 'nav.admin.permissions',
    hintKey: 'admin.hub.permissionsHint',
    permissions: ['roles.manage', 'permissions.reload'],
  },
  {
    path: '/admin/organigram',
    icon: 'building',
    labelKey: 'nav.admin.organigram',
    hintKey: 'admin.hub.organigramHint',
    permissions: ['roles.manage'],
  },
  {
    path: '/admin/discord',
    icon: 'message-circle',
    labelKey: 'nav.admin.discord',
    hintKey: 'admin.hub.discordHint',
    permissions: ['admin.settings.manage', 'autorole.manage'],
  },
  {
    path: '/admin/alliance',
    icon: 'handshake',
    labelKey: 'nav.admin.alliance',
    hintKey: 'admin.hub.allianceHint',
    permissions: ['admin.settings.manage', 'autorole.manage'],
  },
  {
    path: '/admin/features',
    icon: 'blocks',
    labelKey: 'nav.admin.features',
    hintKey: 'admin.hub.featuresHint',
    permissions: ['admin.settings.manage'],
  },
  {
    path: '/admin/applications',
    icon: 'inbox',
    labelKey: 'nav.admin.applications',
    hintKey: 'admin.hub.applicationsHint',
    permissions: ['admin.settings.manage'],
    featureKey: 'applications',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/trials',
    icon: 'hourglass',
    labelKey: 'nav.admin.trials',
    hintKey: 'admin.hub.trialsHint',
    permissions: ['applications.manage'],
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
    path: '/admin/inventory',
    icon: 'backpack',
    labelKey: 'nav.admin.inventory',
    hintKey: 'admin.hub.inventoryHint',
    permissions: ['progression.rewards.deliver'],
    featureKey: 'progression',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/achievements',
    icon: 'award',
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
    icon: 'shield-plus',
    labelKey: 'nav.admin.regears',
    hintKey: 'admin.hub.regearsHint',
    permissions: ['regear.settings.manage'],
    featureKey: 'regears',
    hiddenForAlliance: true,
  },
  {
    path: '/admin/islands',
    icon: 'map',
    labelKey: 'nav.admin.islands',
    hintKey: 'admin.hub.islandsHint',
    permissions: ['splits.islands.manage'],
    featureKey: 'splits.paid',
  },
  {
    path: '/admin/giveaways',
    icon: 'gift',
    labelKey: 'nav.admin.giveaways',
    hintKey: 'admin.hub.giveawaysHint',
    permissions: ['giveaways.view'],
    featureKey: 'giveaways',
    hiddenForAlliance: true,
  },
];

/** Sidebar row built from an admin panel, so permissions/feature keys live in one place. */
function panelItem(
  path: string,
  overrides: Partial<Pick<NavItem, 'labelKey' | 'icon' | 'countKey'>> = {},
): NavItem {
  const panel = ADMIN_PANELS.find((candidate) => candidate.path === path);
  if (!panel) {
    throw new Error(`Unknown admin panel ${path}`);
  }
  return {
    path: panel.path,
    icon: overrides.icon ?? panel.icon,
    labelKey: overrides.labelKey ?? panel.labelKey,
    permissions: panel.permissions,
    exact: panel.exact,
    featureKey: panel.featureKey,
    hiddenForAlliance: panel.hiddenForAlliance,
    countKey: overrides.countKey,
  };
}

/** Admin sidebar (260px, grouped): Overview; Members & access; Economy; Activities; Guild setup. */
export const ADMIN_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.admin',
    hideHeading: true,
    items: [{ path: '/admin', icon: 'layout-dashboard', labelKey: 'nav.admin.overview', exact: true }],
  },
  {
    headingKey: 'nav.section.membersAccess',
    items: [
      panelItem('/users'),
      panelItem('/admin/roles'),
      panelItem('/admin/permissions'),
      panelItem('/admin/organigram'),
      panelItem('/admin/applications'),
      panelItem('/admin/trials'),
    ],
  },
  {
    headingKey: 'nav.section.economy',
    items: [
      panelItem('/admin/finance'),
      panelItem('/admin/transactions'),
      panelItem('/admin/bank-log'),
      panelItem('/admin/withdrawals', { countKey: 'withdrawals' }),
      panelItem('/admin/regears', { labelKey: 'nav.admin.regearSettings' }),
    ],
  },
  {
    headingKey: 'nav.section.activities',
    items: [
      panelItem('/admin/progression'),
      panelItem('/admin/inventory'),
      panelItem('/admin/achievements'),
      panelItem('/admin/buffs'),
      panelItem('/admin/giveaways'),
      panelItem('/admin/islands'),
    ],
  },
  {
    headingKey: 'nav.section.guildSetup',
    items: [
      panelItem('/admin/general'),
      panelItem('/admin/features'),
      panelItem('/admin/discord'),
      panelItem('/admin/alliance'),
      { path: '/audit', icon: 'history', labelKey: 'nav.admin.audit', permissions: ['audit.view'] },
    ],
  },
];

/* ---------------------------------------------------------------- platform */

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

/** Platform console sidebar: the same grouped-sidebar layout as the admin console. */
export const PLATFORM_NAV_SECTIONS: NavSection[] = [
  {
    headingKey: 'nav.section.platform',
    hideHeading: true,
    items: [{ path: '/platform', icon: 'layout-dashboard', labelKey: 'nav.platform.overview', exact: true }],
  },
  {
    headingKey: 'nav.section.platform',
    items: PLATFORM_PANELS.map((panel) => ({
      path: panel.path,
      icon: panel.icon,
      labelKey: panel.labelKey,
      permissions: panel.permissions,
      exact: panel.exact,
    })),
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
