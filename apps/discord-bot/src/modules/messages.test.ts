import test from 'node:test';
import { LOCALES, translator } from '../copy/index.js';
import { fakeCapabilities } from '../testing/fake-caps.js';
import { assertGolden } from '../testing/golden.js';
import { createKit } from '../ui/kit.js';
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

for (const locale of LOCALES) {
  test(`golden: warn messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `warn-${n}.${locale}`;
    assertGolden(import.meta.url, name('issued'), issuedView(ui, {
      warnId: 57, targetDiscordId: '222222222222222222', severity: 'warn', active: 2, threshold: 3,
      multiplier: 0.5, multiplierUntil: '2026-12-31T00:00:00Z', dmSent: true,
    }));
    assertGolden(import.meta.url, name('dm'), warnDmView(ui, { reason: 'absent at the **ZvZ**', severity: 'warn', active: 2, threshold: 3 }));
    assertGolden(import.meta.url, name('dm-reached'), warnDmView(ui, { reason: 'spam', severity: 'strike', active: 3, threshold: 3 }));
    assertGolden(import.meta.url, name('member'), memberWarnsView(ui, {
      discordId: '222222222222222222', userId: 41, active: 1, page: 1, pages: 2,
      warns: [WARN, { ...WARN, id: 41, severity: 'note', revoked_at: '2026-12-02T00:00:00Z' }],
      pageId: (p) => `v1:warn:page:41:222222222222222222:${p}`, revokeId: 'v1:warn:revoke-pick',
    }));
    assertGolden(import.meta.url, name('member-clean'), memberWarnsView(ui, {
      discordId: '222222222222222222', userId: 41, active: 0, page: 1, pages: 1, warns: [],
      pageId: (p) => `v1:warn:page:41:222222222222222222:${p}`, revokeId: null,
    }));
    assertGolden(import.meta.url, name('escalations'), escalationsView(ui, {
      escalations: [{ id: 9, user_id: 41, username: 'rek', threshold_at_time: 3, warn_count_at_time: 3, opened_at: '2026-12-01T00:00:00Z' }],
      recent: [WARN],
      ackId: (id) => `v1:warn:ack:${id}`,
    }));
    assertGolden(import.meta.url, name('escalations-none'), escalationsView(ui, { escalations: [], recent: [], ackId: null }));
    assertGolden(import.meta.url, name('revoked'), revokedView(ui, 57));
    assertGolden(import.meta.url, name('acked'), ackedView(ui, { username: 'rek', user_id: 41 }));
    assertGolden(import.meta.url, name('form'), warnFormView(ui, { customId: 'v1:warn:form:222222222222222222:rek', displayName: 'Rek' }));
  });

  test(`golden: /help (${locale})`, () => {
    const ui = kit(locale);
    // `/help` and `/warn` only, so a new module does not rewrite these snapshots.
    const commands = frameworkCommands().filter((c) => c.module === 'dashboard' || c.module === 'warns');
    const officer = fakeCapabilities({ permissions: ['warns.view', 'warns.issue'] });
    const listing = helpListing(commands, officer, ui);
    assertGolden(import.meta.url, `help-officer.${locale}`, helpOverview(ui, { listing, caps: officer, roleName: 'Officer', legacyNote: true, detailId: 'v1:help:detail' }));
    const member = fakeCapabilities();
    assertGolden(import.meta.url, `help-member.${locale}`, helpOverview(ui, { listing: helpListing(commands, member, ui), caps: member, roleName: null, legacyNote: true, detailId: 'v1:help:detail' }));
    assertGolden(import.meta.url, `help-detail.${locale}`, helpDetailView(ui, 'warn', listing.items));
  });
}
