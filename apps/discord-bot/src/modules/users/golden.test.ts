import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import { balanceView } from '../bank/view.js';
import {
  blockedView,
  meEventsView,
  meProfileView,
  meVodsView,
  memberCardView,
  rolesView,
  unblockedView,
  vodFormView,
  weaponsView,
} from './view.js';

/** Golden snapshots of the users module's messages, in both languages (`UPDATE_GOLDEN=1 npm test`). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const REK = '222222222222222222';
const NYX = '100000000000000001';
const ROLES = {
  discord_id: REK,
  highest_role: 'Member',
  roles: [
    { role_id: 'member', role_name: 'Member', priority: 1, discord_role_id: '91', is_staff: false, held: true, assignable: true },
    { role_id: 'officer', role_name: 'Officer', priority: 50, discord_role_id: '92', is_staff: false, held: false, assignable: true },
    { role_id: 'bank', role_name: 'Bank', priority: 20, discord_role_id: null, is_staff: false, held: false, assignable: true },
    { role_id: 'staff', role_name: 'Staff', priority: 99, discord_role_id: '93', is_staff: true, held: true, assignable: false },
  ],
};
const WEAPONS = [
  { weapon_key: 'weapon:2H_HOLYSTAFF_HELL', weapon_name: 'Hallowfall', proficiency: 'basic' as const, locked: false, certified: true, certified_by_name: 'Kaelthar' },
  { weapon_key: 'weapon:2H_POLEHAMMER', weapon_name: 'Polehammer', proficiency: 'main' as const, locked: false, certified: false },
  { weapon_key: 'weapon:MAIN_CURSEDSTAFF', weapon_name: 'Cursed Staff', proficiency: null, locked: true, certified: false },
];
const ME_BUTTONS = { bank: 'v1:bank:open', xp: 'v1:me:xp', events: 'v1:me:events', vod: 'v1:me:vod' };

for (const locale of LOCALES) {
  const name = (n: string) => `users-${n}.${locale}`;

  test(`golden: /me (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, name('me-profile'), meProfileView(ui, {
      displayName: 'Nyx',
      profile: { id: 7, username: 'nyx', role: 'Officer' },
      link: { linked: true, albion_player_name: 'NyxAO' },
      balance: { user_id: 7, pending_total: 12_450_000, pending_count: 3, requested_total: 500_000, requested_count: 1 },
      season: { season: { name: 'Winter' }, level: 14, rank: 6 },
      metrics: { next_event_title: 'ZvZ Wednesday', next_event_at: '2026-12-02T20:00:00Z' },
      warns: 0,
      buttons: ME_BUTTONS,
    }));
    assertGolden(import.meta.url, name('me-profile-bare'), meProfileView(ui, {
      displayName: 'Nyx', profile: null, link: { linked: false }, balance: null,
      season: { season: null, level: 1, rank: null }, metrics: { next_event_title: null }, warns: null,
      buttons: { bank: null, xp: null, events: 'v1:me:events', vod: null },
    }));
    // `/me` → Bank is the `/bank` panel itself; this is its empty state.
    assertGolden(import.meta.url, name('me-balance-empty'), balanceView(ui, {
      balance: { user_id: 7, pending_total: '0', pending_count: 0, requested_total: '0', requested_count: 0 } as never,
      lastMovementAt: null,
      otherDiscordId: null,
      withdrawId: 'v1:bank:withdraw:0',
      historyId: `v1:bank:moves:0:${NYX}:all:1`,
      queue: null,
      addId: null,
    }));
    assertGolden(import.meta.url, name('me-events'), meEventsView(ui, {
      metrics: { next_event_title: 'ZvZ Wednesday', next_event_at: '2026-12-02T20:00:00Z', attendance_rate: 72.4, attendance_streak: 4 },
      upcoming: [{ id: 3, title: 'ZvZ Wednesday', start_time_utc: '2026-12-02T20:00:00Z' }, { id: 4, title: 'Faction **raid**', start_time_utc: '2026-12-04T19:00:00Z' }],
    }));
    assertGolden(import.meta.url, name('me-events-none'), meEventsView(ui, {
      metrics: { next_event_title: null, attendance_rate: 0, attendance_streak: 0 },
      upcoming: [{ id: 5, title: 'Castle Fight', start_time_utc: '2026-12-04T20:00:00Z' }],
    }));
    assertGolden(import.meta.url, name('me-vod'), meVodsView(ui, [
      { id: 2, url: 'https://youtu.be/abc', created_at: '2026-11-20T10:00:00Z' },
      { id: 3, url: 'https://twitch.tv/videos/1', created_at: '2026-11-25T10:00:00Z' },
    ], 'v1:me:vod-submit'));
    assertGolden(import.meta.url, name('me-vod-empty'), meVodsView(ui, [], 'v1:me:vod-submit'));
    assertGolden(import.meta.url, name('vod-form'), vodFormView(ui, 'v1:me:vod-form'));
  });

  test(`golden: /member (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, name('card'), memberCardView(ui, {
      discordId: REK, userId: 41,
      profile: { id: 41, username: 'rek', role: 'Member', blocked: false },
      link: { linked: true, albion_player_name: 'RekAO' },
      season: { season: { name: 'Winter' }, level: 9, rank: 20 },
      warns: { active: 2, threshold: 3 },
      balance: { user_id: 41, pending_total: 340_000, pending_count: 1, requested_total: 0, requested_count: 0 },
      rolesId: 'v1:member:roles:41:222222222222222222', weaponsId: 'v1:member:weapons:41:222222222222222222',
      blockId: 'v1:member:block:41:222222222222222222', unblockId: 'v1:member:unblock:41:222222222222222222',
    }));
    assertGolden(import.meta.url, name('card-blocked'), memberCardView(ui, {
      discordId: REK, userId: 41,
      profile: { id: 41, username: 'rek', role: 'Member', blocked: true, blocked_by: 'Kaelthar', blocked_at: '2026-11-01T00:00:00Z', blocked_reason: 'spam in #loot' },
      link: { linked: false }, season: null, warns: null, balance: null,
      rolesId: 'v1:member:roles:41:222222222222222222', weaponsId: null,
      blockId: 'v1:member:block:41:222222222222222222', unblockId: 'v1:member:unblock:41:222222222222222222',
    }));
    const rolesId = `v1:member:roles-pick:41:${REK}:set`;
    assertGolden(import.meta.url, name('roles-set'), rolesView(ui, { discordId: REK, roles: ROLES, customId: rolesId }));
    assertGolden(import.meta.url, name('roles-changed'), rolesView(ui, {
      discordId: REK,
      roles: { ...ROLES, roles: ROLES.roles.map((r) => (r.role_id === 'officer' ? { ...r, held: true } : r)) },
      customId: rolesId,
      changed: { added: ['Officer'], removed: ['Bank'] },
    }));
    assertGolden(import.meta.url, name('blocked'), blockedView(ui, REK, `v1:member:unblock:41:${REK}`));
    assertGolden(import.meta.url, name('unblocked'), unblockedView(ui, REK, `v1:member:card:41:${REK}`));
    const ids = {
      pickId: `v1:member:weapon-pick:41:${REK}`,
      certId: (weapon: string, certified: boolean) => `v1:member:weapon-set:41:${REK}:${certified ? 1 : 0}:${weapon.replace(/:/g, '%3A')}`,
    };
    assertGolden(import.meta.url, name('weapons'), weaponsView(ui, { discordId: REK, userId: 41, weapons: WEAPONS, picked: null, ...ids }));
    assertGolden(import.meta.url, name('weapons-picked'), weaponsView(ui, {
      discordId: REK, userId: 41, weapons: WEAPONS, picked: 'weapon:2H_HOLYSTAFF_HELL', ...ids, done: { weapon: 'Hallowfall', certified: true },
    }));
    assertGolden(import.meta.url, name('weapons-locked'), weaponsView(ui, { discordId: REK, userId: 41, weapons: WEAPONS, picked: 'weapon:MAIN_CURSEDSTAFF', ...ids }));
  });
}
