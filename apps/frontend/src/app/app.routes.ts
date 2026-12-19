import { Routes } from '@angular/router';

import {
  authGuard,
  guildOnlyGuard,
  permissionGuard,
  permissionGuardTo,
  platformGuard,
  redirectIfAuthenticatedGuard,
  tenantGuard,
} from './core/guards/auth.guard';
import { ADMIN_ACCESS_PERMISSIONS } from './layout/nav';
import { profileTabRedirect } from './features/settings/profile-routes';

/**
 * Top-level routes.
 *
 * The authenticated experience lives under the `Shell` layout component, so
 * every protected route is a child of `''` with `appShell` as its component.
 * Public routes (login, error pages) are siblings of the shell group.
 */
export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./layout/shell/shell').then((m) => m.Shell),
    canActivate: [authGuard, tenantGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      {
        path: 'dashboard',
        loadComponent: () => import('./features/dashboard/dashboard').then((m) => m.Dashboard),
      },
      {
        path: 'organigram',
        loadComponent: () => import('./features/organigram/organigram').then((m) => m.Organigram),
      },
      {
        path: 'season',
        canActivate: [guildOnlyGuard],
        loadComponent: () =>
          import('./features/leaderboards/leaderboards').then((m) => m.SeasonOverview),
      },
      {
        path: 'leaderboards',
        redirectTo: 'season',
      },
      {
        path: 'pass',
        canActivate: [guildOnlyGuard],
        loadComponent: () => import('./features/pass/guild-pass').then((m) => m.GuildPass),
      },
      {
        path: 'inventory',
        canActivate: [guildOnlyGuard],
        loadComponent: () => import('./features/pass/inventory').then((m) => m.Inventory),
      },
      // The guild report's sections live in Intel now (overview, members, comps, opponents).
      {
        path: 'guild',
        redirectTo: '/intel',
      },
      {
        path: 'bank',
        loadComponent: () => import('./features/bank/bank').then((m) => m.Bank),
      },
      {
        path: 'guild-bank',
        canActivate: [permissionGuard('bank.withdraw.accept', 'bank.view_others')],
        loadComponent: () => import('./features/bank/guild-bank').then((m) => m.GuildBank),
      },
      {
        path: 'splits',
        loadComponent: () => import('./features/splits/splits').then((m) => m.Splits),
      },
      {
        path: 'tabs',
        loadComponent: () => import('./features/splits/split-tabs').then((m) => m.SplitTabs),
      },
      {
        path: 'splits/new',
        canActivate: [guildOnlyGuard, permissionGuardTo('/splits', 'splits.create')],
        loadComponent: () =>
          import('./features/splits/split-create').then((m) => m.SplitCreatePage),
      },
      {
        path: 'splits/:splitId',
        loadComponent: () =>
          import('./features/splits/split-detail').then((m) => m.SplitDetailPage),
      },
      {
        path: 'islands/:islandId',
        redirectTo: (route) => `/admin/islands/${route.params['islandId'] ?? ''}`,
      },
      {
        path: 'islands',
        redirectTo: '/admin/islands',
      },
      {
        path: 'manage-islands',
        redirectTo: '/admin/islands',
      },
      {
        path: 'events',
        loadComponent: () => import('./features/events/events').then((m) => m.Events),
      },
      {
        path: 'events/new',
        canActivate: [permissionGuardTo('/events', 'events.create')],
        loadComponent: () =>
          import('./features/events/event-create').then((m) => m.EventCreatePage),
      },
      {
        path: 'events/:eventId',
        loadComponent: () =>
          import('./features/events/event-detail').then((m) => m.EventDetailPage),
      },
      // The period-over-period trends are the Intel overview's comparison band.
      {
        path: 'fights/trends',
        redirectTo: '/intel',
      },
      {
        path: 'fights/:fightId',
        loadComponent: () =>
          import('./features/fights/fight-detail').then((m) => m.FightDetailPage),
      },
      {
        path: 'battles/group',
        loadComponent: () =>
          import('./features/battles/battle-group').then((m) => m.BattleGroupPage),
      },
      {
        path: 'battles/:battleId',
        loadComponent: () =>
          import('./features/battles/battle-detail').then((m) => m.BattleDetailPage),
      },
      {
        path: 'battles',
        canActivate: [guildOnlyGuard],
        loadComponent: () => import('./features/battles/battles').then((m) => m.Battles),
      },
      // Detail routes first: they are deeper than the Intel shell's tab routes and must win.
      {
        path: 'intel/players/:userId',
        canActivate: [guildOnlyGuard, permissionGuard('intel.view')],
        loadComponent: () =>
          import('./features/intel/intel-player-detail').then((m) => m.IntelPlayerDetailPage),
      },
      {
        path: 'intel/opponents/guilds/:id',
        canActivate: [permissionGuard('intel.opponents.view')],
        loadComponent: () =>
          import('./features/intel/enemy-guild-detail').then((m) => m.EnemyGuildDetailPage),
      },
      {
        path: 'intel/opponents/players/:id',
        canActivate: [permissionGuard('intel.opponents.view')],
        loadComponent: () =>
          import('./features/intel/enemy-player-detail').then((m) => m.EnemyPlayerDetailPage),
      },
      {
        path: 'intel/opponents/scouts/:scoutId',
        canActivate: [guildOnlyGuard, permissionGuard('intel.view')],
        loadComponent: () =>
          import('./features/intel/intel-detail').then((m) => m.IntelDetailPage),
      },
      {
        path: 'intel',
        canActivate: [guildOnlyGuard, permissionGuard('intel.view')],
        loadComponent: () => import('./features/intel/intel-shell').then((m) => m.IntelShell),
        children: [
          {
            path: '',
            pathMatch: 'full',
            loadComponent: () =>
              import('./features/intel/intel-overview').then((m) => m.IntelOverviewPage),
          },
          {
            path: 'players',
            loadComponent: () =>
              import('./features/intel/intel-players').then((m) => m.IntelPlayersPage),
          },
          {
            path: 'fights',
            loadComponent: () =>
              import('./features/intel/intel-fights').then((m) => m.IntelFightsPage),
          },
          {
            path: 'mass',
            loadComponent: () =>
              import('./features/intel/intel-mass').then((m) => m.IntelMassPage),
          },
          {
            path: 'killboard',
            loadComponent: () =>
              import('./features/intel/intel-killboard').then((m) => m.IntelKillboardPage),
          },
          {
            path: 'comps',
            loadComponent: () =>
              import('./features/intel/intel-comps').then((m) => m.IntelCompsPage),
          },
          {
            path: 'opponents',
            loadComponent: () => import('./features/intel/opponents').then((m) => m.Opponents),
          },
          {
            path: 'alliance',
            loadComponent: () =>
              import('./features/intel/intel-alliance').then((m) => m.IntelAlliancePage),
          },
        ],
      },
      {
        path: 'comps',
        loadComponent: () =>
          import('./features/comps/compositions').then((m) => m.Compositions),
      },
      {
        path: 'comps/new',
        canActivate: [permissionGuardTo('/comps', 'comps.comps.create')],
        loadComponent: () => import('./features/comps/comp-create').then((m) => m.CompCreatePage),
      },
      {
        path: 'comps/:compId/edit',
        loadComponent: () => import('./features/comps/comp-create').then((m) => m.CompCreatePage),
      },
      {
        path: 'builds/new',
        canActivate: [permissionGuard('comps.builds.create')],
        loadComponent: () =>
          import('./features/comps/build-create-page').then((m) => m.BuildCreatePage),
      },
      {
        path: 'builds/:buildId/edit',
        loadComponent: () =>
          import('./features/comps/build-editor').then((m) => m.BuildEditorPage),
        canDeactivate: [
          (component: import('./features/comps/build-editor').BuildEditorPage) => component.canLeave(),
        ],
      },
      {
        path: 'builds/:buildId',
        loadComponent: () =>
          import('./features/comps/comp-build-detail').then((m) => m.CompBuildDetailPage),
        pathMatch: 'full',
      },
      {
        path: 'builds',
        loadComponent: () =>
          import('./features/comps/builds').then((m) => m.Builds),
      },
      {
        path: 'comps/builds/:buildId',
        redirectTo: 'builds/:buildId',
        pathMatch: 'full',
      },
      {
        path: 'comps/:compId',
        loadComponent: () => import('./features/comps/comp-detail').then((m) => m.CompDetailPage),
      },
      {
        path: 'tests',
        canActivate: [guildOnlyGuard, permissionGuard('combat.tests.view')],
        loadComponent: () => import('./features/tests/tests').then((m) => m.Tests),
      },
      {
        path: 'tests/:testId',
        canActivate: [permissionGuard('combat.tests.view')],
        loadComponent: () => import('./features/tests/test-detail').then((m) => m.TestDetailPage),
      },
      {
        path: 'siphoned',
        canActivate: [guildOnlyGuard, permissionGuard('siphoned.view')],
        loadComponent: () => import('./features/siphoned/siphoned').then((m) => m.Siphoned),
      },
      {
        path: 'regears',
        canActivate: [guildOnlyGuard],
        loadComponent: () => import('./features/regears/regears').then((m) => m.Regears),
      },
      {
        path: 'regears/new',
        canActivate: [permissionGuard('regear.request')],
        loadComponent: () =>
          import('./features/regears/regear-new-request').then((m) => m.RegearNewRequest),
      },
      {
        path: 'regears/:deathId',
        loadComponent: () =>
          import('./features/regears/regear-detail').then((m) => m.RegearDetailPage),
      },
      {
        path: 'users',
        loadComponent: () => import('./features/users/users').then((m) => m.Users),
      },
      {
        path: 'users/:userId',
        loadComponent: () => import('./features/users/user-detail').then((m) => m.UserDetailPage),
      },
      {
        path: 'warns',
        canActivate: [guildOnlyGuard, permissionGuard('warns.view')],
        loadComponent: () => import('./features/warns/warns').then((m) => m.Warns),
      },
      {
        path: 'admin',
        canActivate: [permissionGuard(...ADMIN_ACCESS_PERMISSIONS)],
        children: [
          {
            path: '',
            pathMatch: 'full',
            loadComponent: () => import('./features/admin/admin-hub').then((m) => m.AdminHub),
          },
          {
            path: 'finance',
            canActivate: [permissionGuardTo('/admin', 'bank.view_others')],
            loadComponent: () =>
              import('./features/admin/admin-finance').then((m) => m.AdminFinance),
          },
          {
            path: 'withdrawals',
            canActivate: [permissionGuardTo('/admin', 'bank.withdraw.accept')],
            loadComponent: () =>
              import('./features/admin/admin-withdrawals').then((m) => m.AdminWithdrawals),
          },
          {
            path: 'transactions',
            canActivate: [permissionGuardTo('/admin', 'bank.view_others')],
            loadComponent: () =>
              import('./features/admin/admin-transactions').then((m) => m.AdminTransactions),
          },
          {
            path: 'bank-log',
            canActivate: [guildOnlyGuard, permissionGuardTo('/admin', 'banklog.view')],
            loadComponent: () => import('./features/bank-log/bank-log').then((m) => m.BankLog),
          },
          {
            path: 'roles',
            canActivate: [permissionGuardTo('/admin', 'roles.manage')],
            loadComponent: () => import('./features/admin/admin-roles').then((m) => m.AdminRoles),
          },
          {
            path: 'permissions',
            canActivate: [permissionGuardTo('/admin', 'roles.manage', 'permissions.reload')],
            loadComponent: () =>
              import('./features/admin/admin-permissions').then((m) => m.AdminPermissions),
          },
          {
            path: 'organigram',
            canActivate: [permissionGuardTo('/admin', 'roles.manage')],
            loadComponent: () =>
              import('./features/admin/admin-organigram').then((m) => m.AdminOrganigram),
          },
          {
            path: 'general',
            canActivate: [permissionGuardTo('/admin', 'admin.settings.manage')],
            loadComponent: () =>
              import('./features/admin/admin-general').then((m) => m.AdminGeneral),
          },
          {
            path: 'features',
            canActivate: [permissionGuardTo('/admin', 'admin.settings.manage')],
            loadComponent: () =>
              import('./features/admin/admin-features').then((m) => m.AdminFeatures),
          },
          {
            path: 'discord',
            canActivate: [permissionGuardTo('/admin', 'admin.settings.manage', 'autorole.manage')],
            loadComponent: () => import('./features/admin/admin-discord').then((m) => m.AdminDiscord),
          },
          {
            path: 'alliance',
            canActivate: [permissionGuardTo('/admin', 'admin.settings.manage', 'autorole.manage')],
            loadComponent: () =>
              import('./features/admin/admin-alliance').then((m) => m.AdminAlliance),
          },
          {
            path: 'applications',
            canActivate: [guildOnlyGuard, permissionGuardTo('/admin', 'admin.settings.manage')],
            loadComponent: () =>
              import('./features/admin/admin-applications').then((m) => m.AdminApplications),
          },
          {
            path: 'trials',
            canActivate: [guildOnlyGuard, permissionGuardTo('/admin', 'applications.manage')],
            loadComponent: () => import('./features/admin/admin-trials').then((m) => m.AdminTrials),
          },
          {
            path: 'progression',
            canActivate: [guildOnlyGuard, permissionGuardTo('/admin', 'progression.settings.manage')],
            loadComponent: () =>
              import('./features/admin/admin-progression').then((m) => m.AdminProgression),
          },
          {
            path: 'inventory',
            canActivate: [guildOnlyGuard, permissionGuardTo('/admin', 'progression.rewards.deliver')],
            loadComponent: () =>
              import('./features/admin/admin-inventory').then((m) => m.AdminInventory),
          },
          {
            path: 'achievements',
            canActivate: [
              guildOnlyGuard,
              permissionGuardTo('/admin', 'achievements.grant', 'achievements.manage'),
            ],
            loadComponent: () =>
              import('./features/admin/admin-achievements').then((m) => m.AdminAchievements),
          },
          {
            path: 'buffs',
            canActivate: [
              guildOnlyGuard,
              permissionGuardTo('/admin', 'buffs.view', 'buffs.assign', 'buffs.manage'),
            ],
            loadComponent: () => import('./features/admin/admin-buffs').then((m) => m.AdminBuffs),
          },
          {
            path: 'regears',
            canActivate: [guildOnlyGuard, permissionGuardTo('/admin', 'regear.settings.manage')],
            loadComponent: () =>
              import('./features/admin/admin-regears').then((m) => m.AdminRegears),
          },
          {
            path: 'islands',
            canActivate: [permissionGuardTo('/admin', 'splits.islands.manage')],
            loadComponent: () =>
              import('./features/admin/admin-islands').then((m) => m.AdminIslands),
          },
          {
            path: 'giveaways',
            canActivate: [guildOnlyGuard, permissionGuardTo('/admin', 'giveaways.view')],
            loadComponent: () =>
              import('./features/admin/admin-giveaways').then((m) => m.AdminGiveaways),
          },
          {
            path: 'giveaways/:giveawayId',
            canActivate: [permissionGuardTo('/admin', 'giveaways.view')],
            loadComponent: () =>
              import('./features/admin/admin-giveaway-detail').then((m) => m.AdminGiveawayDetail),
          },
          {
            path: 'islands/:islandId',
            canActivate: [permissionGuardTo('/admin', 'splits.islands.manage')],
            loadComponent: () =>
              import('./features/admin/admin-island-detail').then((m) => m.AdminIslandDetail),
          },
          {
            path: 'users',
            redirectTo: '/users',
          },
        ],
      },
      {
        path: 'platform',
        canActivate: [platformGuard],
        children: [
          {
            path: '',
            pathMatch: 'full',
            loadComponent: () =>
              import('./features/platform/platform-hub').then((m) => m.PlatformHub),
          },
          {
            path: 'tenants',
            loadComponent: () =>
              import('./features/platform/platform-tenants').then((m) => m.PlatformTenants),
          },
          {
            path: 'tenants/:tenantId',
            loadComponent: () =>
              import('./features/platform/platform-tenant-detail').then(
                (m) => m.PlatformTenantDetail,
              ),
          },
          {
            path: 'tenants/:tenantId/features',
            loadComponent: () =>
              import('./features/platform/platform-feature-flags').then(
                (m) => m.PlatformFeatureFlags,
              ),
          },
          {
            path: 'ranks',
            loadComponent: () =>
              import('./features/platform/platform-ranks').then((m) => m.PlatformRanks),
          },
          {
            path: 'admins',
            loadComponent: () =>
              import('./features/platform/platform-admins').then((m) => m.PlatformAdmins),
          },
        ],
      },
      {
        path: 'audit',
        canActivate: [permissionGuard('audit.view')],
        loadComponent: () => import('./features/audit/audit').then((m) => m.Audit),
      },
      {
        path: 'add-server',
        loadComponent: () =>
          import('./features/onboarding/add-server').then((m) => m.AddServer),
      },
      // The member's own area: Profile, What I play and Settings (old `?tab=` links redirect).
      {
        path: 'profile',
        pathMatch: 'full',
        canActivate: [profileTabRedirect],
        loadComponent: () => import('./features/settings/profile').then((m) => m.Profile),
      },
      {
        path: 'profile/weapons',
        loadComponent: () => import('./features/settings/what-i-play').then((m) => m.WhatIPlay),
      },
      {
        path: 'settings',
        loadComponent: () => import('./features/settings/settings').then((m) => m.Settings),
      },
    ],
  },
  {
    path: 'login',
    canActivate: [redirectIfAuthenticatedGuard],
    loadComponent: () => import('./features/auth/login').then((m) => m.Login),
  },
  {
    path: 'blocked',
    loadComponent: () => import('./features/auth/blocked').then((m) => m.Blocked),
  },
  {
    path: 'choose-server',
    loadComponent: () =>
      import('./features/auth/choose-server').then((m) => m.ChooseServer),
  },
  {
    path: 'needs-tenant',
    loadComponent: () =>
      import('./features/auth/needs-tenant').then((m) => m.NeedsTenant),
  },
  {
    path: 'register-tenant',
    loadComponent: () =>
      import('./features/auth/register-tenant').then((m) => m.RegisterTenant),
  },
  { path: '**', redirectTo: '' },
];
