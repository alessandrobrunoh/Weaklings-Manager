import test from 'node:test';
import { LOCALES, translator } from '../copy/index.js';
import { fakeCapabilities } from '../testing/fake-caps.js';
import { assertGolden } from '../testing/golden.js';
import { createKit } from '../ui/kit.js';
import type { EventDetail } from './events/api.js';
import { EVENT_IDS } from './events/index.js';
import { announcement, calendarPages, eventCard, massCall, reminderPost, startedPost } from './events/posts.js';
import { buildSelectView, flashReadyView, joinedView, listView, manageView, roleSelectView } from './events/view.js';
import { helpDetailView, helpListing, helpOverview } from './help/view.js';
import { frameworkCommands } from './index.js';
import {
  ackedView,
  escalationsView,
  issuedView,
  memberWarnsView,
  revokedView,
  warnDmView,
  warnFormView,
} from './warn/view.js';

/**
 * Golden snapshots of every framework message, in both languages. A change shows up as a JSON
 * diff in review; `UPDATE_GOLDEN=1 npm test` accepts it.
 */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const WARN = { id: 57, user_id: 41, username: 'rek', reason: 'absent at the ZvZ', severity: 'warn', created_at: '2026-12-01T20:30:00Z' };

const SEAT = { secondary_build_id: null, secondary_build_name: null };
const EVENT: EventDetail = {
  id: 42,
  title: 'Castle Fight',
  description: 'Bring **sets** and food',
  call_to_arms: false,
  event_kind: 'organized',
  discord_role_ids: ['700000000000000001'],
  regear: false,
  comp_id: 7,
  comp_name: 'Main ZvZ',
  created_by: 1,
  created_by_username: 'Officer',
  event_date_utc: '2030-01-01T20:00:00Z',
  start_time_utc: '2030-01-01T20:00:00Z',
  mass_time_utc: '2030-01-01T19:30:00Z',
  created_at: '2029-12-01T10:00:00Z',
  updated_at: '2029-12-01T10:00:00Z',
  status: 'scheduled',
  started_at: null,
  stopped_at: null,
  auto_stop_deadline: null,
  link_status: 'pending',
  discord_voice_channel_id: null,
  active_comp_id: 7,
  active_comp_name: 'Main ZvZ',
  active_comp_capacity: 3,
  comp_builds: [
    { build_id: 10, name: 'Main Tank', quantity: 1 },
    { build_id: 11, name: 'Holy Healer', quantity: 2 },
  ],
  participants: [
    { user_id: 1, username: 'Officer', discord_id: '100000000000000001', primary_build_id: 10, primary_build_name: 'Main Tank', ...SEAT },
    { user_id: 2, username: 'rek', discord_id: '222222222222222222', primary_build_id: 10, primary_build_name: 'Main Tank', assigned_build_id: 11, assigned_build_name: 'Holy Healer', ...SEAT },
    { user_id: 3, username: 'nyx', discord_id: null, primary_build_id: null, primary_build_name: 'Fill', ...SEAT },
  ],
} as unknown as EventDetail;

for (const locale of LOCALES) {
  test(`golden: warn messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `warn-${n}.${locale}`;
    assertGolden(import.meta.url, name('issued'), issuedView(ui, {
      warnId: 57, targetDiscordId: '222222222222222222', userId: 41, severity: 'warn', active: 2, threshold: 3,
      multiplier: 0.5, multiplierUntil: '2026-12-31T00:00:00Z', dmSent: true, revokeId: 'v1:warn:revoke:57',
    }));
    const ticketUrl = 'https://discord.com/channels/300000000000000001/500000000000000009';
    assertGolden(import.meta.url, name('dm'), warnDmView(ui, { reason: 'absent at the **ZvZ**', severity: 'warn', active: 2, threshold: 3, ticketUrl }));
    assertGolden(import.meta.url, name('dm-reached'), warnDmView(ui, { reason: 'spam', severity: 'strike', active: 3, threshold: 3, ticketUrl }));
    assertGolden(import.meta.url, name('member'), memberWarnsView(ui, {
      discordId: '222222222222222222', userId: 41, active: 1, threshold: 3, page: 1, pages: 2,
      warns: [WARN, { ...WARN, id: 41, severity: 'note', revoked_at: '2026-12-02T00:00:00Z' }],
      pageId: (p) => `v1:warn:page:41:222222222222222222:${p}`, revokeId: 'v1:warn:revoke-pick',
      newId: 'v1:warn:new:222222222222222222:rek',
    }));
    assertGolden(import.meta.url, name('member-clean'), memberWarnsView(ui, {
      discordId: '222222222222222222', userId: 41, active: 0, threshold: 3, page: 1, pages: 1, warns: [],
      pageId: (p) => `v1:warn:page:41:222222222222222222:${p}`, revokeId: null, newId: 'v1:warn:new:222222222222222222:rek',
    }));
    assertGolden(import.meta.url, name('escalations'), escalationsView(ui, {
      escalations: [{ id: 9, user_id: 41, username: 'rek', threshold_at_time: 3, warn_count_at_time: 3, opened_at: '2026-12-01T00:00:00Z' }],
      total: 1, threshold: 3, recent: [WARN], page: 1, pages: 1, pageId: (p) => `v1:warn:esc-page:${p}`,
      ackId: (id) => `v1:warn:ack:${id}`, revokeId: 'v1:warn:revoke-pick', pickId: 'v1:warn:open',
    }));
    assertGolden(import.meta.url, name('escalations-none'), escalationsView(ui, {
      escalations: [], total: 0, threshold: 3, recent: [], page: 1, pages: 1, pageId: (p) => `v1:warn:esc-page:${p}`,
      ackId: null, revokeId: null, pickId: 'v1:warn:open',
    }));
    assertGolden(import.meta.url, name('revoked'), revokedView(ui, 57, 41));
    assertGolden(import.meta.url, name('acked'), ackedView(ui, { username: 'rek', user_id: 41 }));
    assertGolden(import.meta.url, name('form'), warnFormView(ui, { customId: 'v1:warn:form:222222222222222222:rek', displayName: 'Rek' }));
  });

  test(`golden: /help (${locale})`, () => {
    const ui = kit(locale);
    // `/help` and `/warn` only, so a new module does not rewrite these snapshots.
    const commands = frameworkCommands().filter((c) => c.module === 'dashboard' || c.module === 'warns');
    const officer = fakeCapabilities({ permissions: ['warns.view', 'warns.issue'] });
    const listing = helpListing(commands, officer, ui);
    assertGolden(import.meta.url, `help-officer.${locale}`, helpOverview(ui, { listing, roleName: 'Officer', detailId: 'v1:help:detail' }));
    const member = fakeCapabilities();
    assertGolden(import.meta.url, `help-member.${locale}`, helpOverview(ui, { listing: helpListing(commands, member, ui), roleName: null, detailId: 'v1:help:detail' }));
    assertGolden(import.meta.url, `help-detail.${locale}`, helpDetailView(ui, 'warn', listing));
  });

  test(`golden: event messages (${locale})`, () => {
    const ui = kit(locale);
    const posts = { kit: ui, timezone: 'Europe/Rome', ids: EVENT_IDS, guildId: '300000000000000001', now: new Date('2029-12-31T18:00:00Z') };
    const name = (n: string) => `events-${n}.${locale}`;
    const voiced = { ...EVENT, discord_voice_channel_id: '900000000000000001' };
    const flash = { ...EVENT, id: 43, title: 'Castle dive', event_kind: 'flash' as const, comp_builds: [], participants: EVENT.participants.slice(0, 1) };
    const stopped = { ...EVENT, status: 'stopped' as const, started_at: '2030-01-01T20:00:00Z', stopped_at: '2030-01-01T21:42:00Z', battles: [{ albionbb_battle_id: '123456' }] };
    const builds = [
      { build_id: 10, name: 'Main Tank', role: 'tank' as const, quantity: 1, weapon_key: null, weapon_name: null, availability: 'allowed' as const },
      { build_id: 11, name: 'Holy Healer', role: 'healer' as const, quantity: 2, weapon_key: null, weapon_name: null, availability: 'allowed' as const },
      { build_id: 12, name: 'Blight', role: 'healer' as const, quantity: 2, weapon_key: null, weapon_name: null, availability: 'allowed' as const },
    ];
    assertGolden(import.meta.url, name('card'), eventCard(posts, voiced));
    assertGolden(import.meta.url, name('card-flash'), eventCard(posts, flash, { ping: true }));
    assertGolden(import.meta.url, name('card-final'), eventCard(posts, stopped));
    assertGolden(import.meta.url, name('announcement'), announcement(posts, voiced, 'https://discord.com/channels/1/2', { banner: 'event-42-0123456789.png' }));
    assertGolden(import.meta.url, name('announcement-cta-unthreaded'), announcement(posts, { ...EVENT, call_to_arms: true, active_comp_capacity: null, participants: EVENT.participants.slice(0, 1) }));
    assertGolden(import.meta.url, name('calendar'), calendarPages(posts, [EVENT, { ...flash, status: 'live' as const }], { 42: '800000000000000001' }));
    assertGolden(import.meta.url, name('reminder'), reminderPost(posts, EVENT, true));
    assertGolden(import.meta.url, name('mass'), massCall(posts, EVENT, '900000000000000001'));
    assertGolden(import.meta.url, name('started'), startedPost(posts, EVENT, '900000000000000001'));
    assertGolden(import.meta.url, name('list'), listView(ui, {
      entries: [{ event: EVENT, filled: 3, capacity: 3 }, { event: flash, filled: 1, capacity: null }],
      page: 1,
      pages: 2,
      ids: EVENT_IDS,
      timezone: 'Europe/Rome',
      pageId: (p) => `v1:ev:page:${p}`,
      calendarId: null,
    }));
    assertGolden(import.meta.url, name('manage'), manageView(ui, EVENT, {
      action: 'v1:ev:action:42', add: 'v1:ev:add:42', remove: 'v1:ev:remove:42', battles: 'v1:ev:battles:42',
      cancel: 'v1:ev:cancel:42', archive: 'v1:ev:archive:42', calendar: null,
    }));
    assertGolden(import.meta.url, name('role-select'), roleSelectView(ui, { event: EVENT, builds, again: false, customId: 'v1:ev:role:42:' }));
    assertGolden(import.meta.url, name('build-select'), buildSelectView(ui, {
      event: EVENT,
      role: 'healer',
      builds: builds.filter((b) => b.role === 'healer'),
      customId: 'v1:ev:build:42:',
      backId: 'v1:ev:role-back:42:',
    }));
    assertGolden(import.meta.url, name('joined'), joinedView(ui, {
      event: EVENT,
      build: { name: 'Holy Healer', role: 'healer' },
      ids: EVENT_IDS,
      threadUrl: 'https://discord.com/channels/300000000000000001/800000000000000001',
    }));
    assertGolden(import.meta.url, name('flash-ready'), flashReadyView(ui, { until: new Date('2029-12-31T18:00:30Z'), undoId: 'v1:flash:undo:43' }));
  });
}
