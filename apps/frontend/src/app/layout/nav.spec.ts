import { describe, expect, it } from 'vitest';

import {
  ADMIN_ACCESS_PERMISSIONS,
  ADMIN_NAV_SECTIONS,
  APP_NAV_SECTIONS,
  GUILD_NAV_SECTIONS,
  PLATFORM_NAV_SECTIONS,
  PRIMARY_NAV_SECTIONS,
  filterNavSections,
  isAdminUrl,
  isGuildUrl,
  isPlatformUrl,
  shellLayoutFor,
} from './nav';

describe('isAdminUrl', () => {
  it('matches the console root and its child panels', () => {
    expect(isAdminUrl('/admin')).toBe(true);
    expect(isAdminUrl('/admin/')).toBe(true);
    expect(isAdminUrl('/admin/roles')).toBe(true);
    expect(isAdminUrl('/admin/permissions?reload=1')).toBe(true);
    expect(isAdminUrl('/admin/discord#autorole')).toBe(true);
    expect(isAdminUrl('/users')).toBe(true);
    expect(isAdminUrl('/users/')).toBe(true);
    expect(isAdminUrl('/users/123')).toBe(true);
    expect(isAdminUrl('/users/abc-456?tab=xp#top')).toBe(true);
  });

  it('does not treat similarly prefixed app routes as the console', () => {
    expect(isAdminUrl('/dashboard')).toBe(false);
    expect(isAdminUrl('/administrator')).toBe(false);
    expect(isAdminUrl('/admins')).toBe(false);
    expect(isAdminUrl('/users-list')).toBe(false);
    expect(isAdminUrl('/profile')).toBe(false);
    expect(isAdminUrl('/')).toBe(false);
  });
});

describe('filterNavSections', () => {
  it('keeps ungated items and drops items the session cannot reach', () => {
    const visible = filterNavSections(ADMIN_NAV_SECTIONS, (permission) =>
      permission === 'progression.settings.manage',
    );
    const paths = visible.flatMap((section) => section.items.map((item) => item.path));
    expect(paths).toContain('/admin');
    expect(paths).toContain('/admin/progression');
    expect(paths).not.toContain('/admin/roles');
    expect(paths).not.toContain('/admin/permissions');
    expect(paths).not.toContain('/admin/discord');
  });

  it('hides optional modules when the tenant feature is off', () => {
    const visible = filterNavSections(
      APP_NAV_SECTIONS,
      () => true,
      false,
      (key) => key === 'splits',
    );
    const paths = visible.flatMap((section) => section.items.map((item) => item.path));
    expect(paths).toContain('/splits');
    expect(paths).not.toContain('/events');
    expect(paths).toContain('/dashboard');
  });

  it('hides the Admin entry on the app nav without any admin permission', () => {
    const visible = filterNavSections(APP_NAV_SECTIONS, () => false);
    const paths = visible.flatMap((section) => section.items.map((item) => item.path));
    expect(paths).not.toContain('/admin');
    expect(paths).toContain('/dashboard');
  });

  it('shows Admin when any console permission is present', () => {
    const visible = filterNavSections(APP_NAV_SECTIONS, (permission) =>
      permission === 'autorole.manage',
    );
    const paths = visible.flatMap((section) => section.items.map((item) => item.path));
    expect(paths).toContain('/admin');
    expect(ADMIN_ACCESS_PERMISSIONS).toContain('autorole.manage');
  });

  it('hides Platform without a platform role and shows it with one', () => {
    const hidden = filterNavSections(APP_NAV_SECTIONS, () => false, false);
    expect(hidden.flatMap((section) => section.items.map((item) => item.path))).not.toContain(
      '/platform',
    );
    const shown = filterNavSections(APP_NAV_SECTIONS, () => false, true);
    expect(shown.flatMap((section) => section.items.map((item) => item.path))).toContain(
      '/platform',
    );
  });

  it('hides guild-only items on an alliance tenant',
    () => {
      const visible = filterNavSections(
        APP_NAV_SECTIONS,
        () => true,
        false,
        () => true,
        'alliance',
      );
      const paths = visible.flatMap((section) => section.items.map((item) => item.path));
      expect(paths).toContain('/dashboard');
      // Members lives only in the admin console, not in the Guild menu.
      expect(paths).not.toContain('/users');
      expect(paths).toContain('/admin');
      expect(paths).toContain('/bank');
      expect(paths).not.toContain('/warns');
      expect(paths).not.toContain('/regears');
      expect(paths).not.toContain('/battles');
      expect(paths).not.toContain('/intel');
    },
  );

  it('keeps bank visible on an alliance tenant even without the bank feature',
    () => {
      const visible = filterNavSections(
        APP_NAV_SECTIONS,
        () => true,
        false,
        () => false,
        'alliance',
      );
      const paths = visible.flatMap((section) => section.items.map((item) => item.path));
      expect(paths).toContain('/bank');
      expect(paths).not.toContain('/warns');
    },
  );

  it('hides guild-only admin panels on an alliance tenant',
    () => {
      const visible = filterNavSections(
        ADMIN_NAV_SECTIONS,
        () => true,
        false,
        () => true,
        'alliance',
      );
      const paths = visible.flatMap((section) => section.items.map((item) => item.path));
      expect(paths).toContain('/admin/discord');
      expect(paths).toContain('/admin/roles');
      expect(paths).toContain('/users');
      expect(paths).toContain('/admin/islands');
      expect(paths).not.toContain('/admin/applications');
      expect(paths).not.toContain('/admin/regears');
      expect(paths).not.toContain('/admin/giveaways');
    },
  );

  it('keeps the island catalog visible on an alliance tenant even without splits.paid',
    () => {
      const visible = filterNavSections(
        ADMIN_NAV_SECTIONS,
        () => true,
        false,
        () => false,
        'alliance',
      );
      const paths = visible.flatMap((section) => section.items.map((item) => item.path));
      expect(paths).toContain('/admin/islands');
      expect(paths).not.toContain('/admin/giveaways');
    },
  );
});

describe('isPlatformUrl', () => {
  it('matches the console root and its child panels', () => {
    expect(isPlatformUrl('/platform')).toBe(true);
    expect(isPlatformUrl('/platform/')).toBe(true);
    expect(isPlatformUrl('/platform/tenants')).toBe(true);
    expect(isPlatformUrl('/platform/tenants/1/features?x=1')).toBe(true);
    expect(isPlatformUrl('/platform/admins#top')).toBe(true);
  });

  it('does not treat similarly prefixed app routes as the console', () => {
    expect(isPlatformUrl('/dashboard')).toBe(false);
    expect(isPlatformUrl('/platforms')).toBe(false);
    expect(isPlatformUrl('/profile')).toBe(false);
    expect(isPlatformUrl('/admin')).toBe(false);
  });

  it('keeps the platform nav sections self-contained', () => {
    const paths = PLATFORM_NAV_SECTIONS.flatMap((section) => section.items.map((item) => item.path));
    expect(paths).toContain('/platform');
    expect(paths).toContain('/platform/tenants');
    expect(paths).toContain('/platform/admins');
    expect(paths).toContain('/platform/ranks');
    expect(paths).not.toContain('/dashboard');
  });
});

describe('shellLayoutFor', () => {
  it('puts the platform console first, then the admin console, then the guild pages', () => {
    expect(shellLayoutFor('/platform/tenants', true)).toBe('platform');
    expect(shellLayoutFor('/admin', false)).toBe('admin');
    expect(shellLayoutFor('/admin/withdrawals?x=1', false)).toBe('admin');
    expect(shellLayoutFor('/splits/12', false)).toBe('guild');
    // Compositions sit in the top bar now: no guild tabs above them.
    expect(shellLayoutFor('/comps/builds/3', false)).toBe('app');
    expect(shellLayoutFor('/organigram', false)).toBe('app');
    expect(shellLayoutFor('/tabs', false)).toBe('guild');
    expect(shellLayoutFor('/regears/new', false)).toBe('guild');
    expect(shellLayoutFor('/dashboard', true)).toBe('app');
    expect(shellLayoutFor('/builds', true)).toBe('app');
    expect(shellLayoutFor('/splitsville', true)).toBe('app');
  });

  it('gives /users and /audit the admin sidebar only to sessions that can open the console', () => {
    expect(shellLayoutFor('/users', true)).toBe('admin');
    expect(shellLayoutFor('/users/42', true)).toBe('admin');
    expect(shellLayoutFor('/users', false)).toBe('guild');
    expect(shellLayoutFor('/audit', true)).toBe('admin');
    expect(shellLayoutFor('/audit', false)).toBe('app');
  });

  it('recognises guild pages by prefix, never by a look-alike', () => {
    expect(isGuildUrl('/splits')).toBe(true);
    expect(isGuildUrl('/users/1#top')).toBe(true);
    expect(isGuildUrl('/splitsx')).toBe(false);
    expect(isGuildUrl('/comps')).toBe(false);
    expect(isGuildUrl('/bank')).toBe(false);
  });
});

describe('top nav data', () => {
  it('shows the same six links to everyone, each behind its module', () => {
    const all = filterNavSections(PRIMARY_NAV_SECTIONS, () => false);
    expect(all.flatMap((section) => section.items.map((item) => item.path))).toEqual([
      '/dashboard',
      '/events',
      '/builds',
      '/comps',
      '/pass',
      '/bank',
    ]);
  });

  it('keeps Compositions out of the Guild menu and offers the organigram to every member', () => {
    const member = filterNavSections(GUILD_NAV_SECTIONS, () => false);
    const memberPaths = member.flatMap((section) => section.items.map((item) => item.path));
    expect(memberPaths).not.toContain('/comps');
    expect(memberPaths).toContain('/organigram');
  });

  it('keeps the season standings one click away in the Guild menu', () => {
    const member = filterNavSections(GUILD_NAV_SECTIONS, () => false);
    expect(member.flatMap((section) => section.items.map((item) => item.path))).toContain('/season');
  });

  it('keeps permission-gated guild tools out of the Guild menu until granted', () => {
    const member = filterNavSections(GUILD_NAV_SECTIONS, () => false);
    const memberPaths = member.flatMap((section) => section.items.map((item) => item.path));
    expect(memberPaths).toContain('/splits');
    expect(memberPaths).not.toContain('/guild-bank');
    expect(memberPaths).not.toContain('/intel');
    expect(memberPaths).not.toContain('/warns');

    const officer = filterNavSections(GUILD_NAV_SECTIONS, () => true);
    const officerPaths = officer.flatMap((section) => section.items.map((item) => item.path));
    expect(officerPaths).toContain('/guild-bank');
    expect(officerPaths).toContain('/intel');
    expect(officerPaths).toContain('/audit');
  });

  it('groups the admin sidebar as the design does', () => {
    expect(ADMIN_NAV_SECTIONS.map((section) => section.headingKey)).toEqual([
      'nav.section.admin',
      'nav.section.membersAccess',
      'nav.section.economy',
      'nav.section.activities',
      'nav.section.guildSetup',
    ]);
  });
});
