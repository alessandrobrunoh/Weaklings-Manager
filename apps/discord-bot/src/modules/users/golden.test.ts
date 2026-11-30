import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import {
  blockedView,
  meBalanceView,
  meEventsView,
  meProfileView,
  meVodsView,
  memberCardView,
  rolesView,
  unblockedView,
  weaponsView,
} from './view.js';

/** Golden snapshots of the users module's messages, in both languages (`UPDATE_GOLDEN=1 npm test`). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const REK = '222222222222222222';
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
      quick: ['/bank withdraw', '/event list', '/me rank'],
      links: { bank: true, events: true },
    }));
    assertGolden(import.meta.url, name('me-profile-bare'), meProfileView(ui, {
      displayName: 'Nyx', profile: null, link: { linked: false }, balance: null,
      season: { season: null, level: 1, rank: null }, metrics: { next_event_title: null }, warns: null, quick: [], links: { bank: false, events: false },
    }));
    assertGolden(import.meta.url, name('me-balance'), meBalanceView(ui, { user_id: 7, pending_total: 12_450_000, pending_count: 3, requested_total: 500_000, requested_count: 1 }));
    assertGolden(import.meta.url, name('me-balance-empty'), meBalanceView(ui, { user_id: 7, pending_total: 0, pending_count: 0, requested_total: 0, requested_count: 0 }));
    assertGolden(import.meta.url, name('me-events'), meEventsView(ui, {
      metrics: { next_event_title: 'ZvZ Wednesday', next_event_at: '2026-12-02T20:00:00Z', attendance_rate: 72.4, attendance_streak: 4 },
      upcoming: [{ id: 3, title: 'ZvZ Wednesday', start_time_utc: '2026-12-02T20:00:00Z' }, { id: 4, title: 'Faction **raid**', start_time_utc: '2026-12-04T19:00:00Z' }],
    }));
    assertGolden(import.meta.url, name('me-events-none'), meEventsView(ui, { metrics: { next_event_title: null, attendance_rate: 0, attendance_streak: 0 }, upcoming: [] }));
    assertGolden(import.meta.url, name('me-vod'), meVodsView(ui, [
      { id: 2, url: 'https://youtu.be/abc', created_at: '2026-11-20T10:00:00Z' },
      { id: 3, url: 'https://twitch.tv/videos/1', created_at: '2026-11-25T10:00:00Z' },
    ]));
    assertGolden(import.meta.url, name('me-vod-empty'), meVodsView(ui, []));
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
      warnHint: true,
    }));
    assertGolden(import.meta.url, name('card-blocked'), memberCardView(ui, {
      discordId: REK, userId: 41,
      profile: { id: 41, username: 'rek', role: 'Member', blocked: true, blocked_by: 'Kaelthar', blocked_at: '2026-11-01T00:00:00Z', blocked_reason: 'spam in #loot' },
      link: { linked: false }, season: null, warns: null, balance: null,
      rolesId: 'v1:member:roles:41:222222222222222222', weaponsId: null,
      blockId: 'v1:member:block:41:222222222222222222', unblockId: 'v1:member:unblock:41:222222222222222222',
      warnHint: false,
    }));
    for (const mode of ['set', 'add', 'remove'] as const) {
      assertGolden(import.meta.url, name(`roles-${mode}`), rolesView(ui, { discordId: REK, roles: ROLES, mode, customId: `v1:member:roles-pick:41:${REK}:${mode}` }));
    }
    assertGolden(import.meta.url, name('roles-changed'), rolesView(ui, {
      discordId: REK, roles: ROLES, mode: 'set', customId: `v1:member:roles-pick:41:${REK}:set`, changed: { added: ['Officer'], removed: ['Bank'] },
    }));
    assertGolden(import.meta.url, name('roles-nothing-to-add'), rolesView(ui, {
      discordId: REK, roles: { ...ROLES, roles: ROLES.roles.map((r) => ({ ...r, held: true })) }, mode: 'add', customId: `v1:member:roles-pick:41:${REK}:add`,
    }));
    assertGolden(import.meta.url, name('blocked'), blockedView(ui, REK));
    assertGolden(import.meta.url, name('unblocked'), unblockedView(ui, REK));
    const ids = { pickId: `v1:member:weapon-pick:41:${REK}`, certId: `v1:member:weapon-cert:41:${REK}` };
    assertGolden(import.meta.url, name('weapons'), weaponsView(ui, { discordId: REK, userId: 41, weapons: WEAPONS, picked: null, ...ids }));
    assertGolden(import.meta.url, name('weapons-picked'), weaponsView(ui, {
      discordId: REK, userId: 41, weapons: WEAPONS, picked: 'weapon:2H_HOLYSTAFF_HELL', ...ids, done: { weapon: 'Hallowfall', certified: true },
    }));
    assertGolden(import.meta.url, name('weapons-locked'), weaponsView(ui, { discordId: REK, userId: 41, weapons: WEAPONS, picked: 'weapon:MAIN_CURSEDSTAFF', ...ids }));
  });
}
