import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import { ambiguousView, linkedView, notFoundView, notLinkedView, playerView, rosterView, takenView, unlinkedView } from './view.js';

/** Golden snapshots of the Albion module's messages, in both languages. */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const PLAYER = {
  id: 'Uo3eaSQOQeiS4akPWd5WCg', name: 'KillerFox', guildName: 'Nebbia', allianceName: 'FOG',
  killFame: 48_200_000, deathFame: 12_100_000, pveFame: 3_400_000, gatheringFame: 820_000, craftingFame: 0,
};
const FIRST = { id: PLAYER.id, name: 'KillerFox' };
const OTHERS = [{ id: 'x'.repeat(22), name: 'KillerFox2' }];
const SELF = { changeId: 'v1:albion:link-start:0:0', unlinkId: 'v1:albion:unlink:0:0' };
const REKS = [
  { id: 'a'.repeat(22), name: 'Rek', guild_name: 'Iron Wolves' },
  { id: 'b'.repeat(22), name: 'Rek', guild_name: 'Nebbia' },
  { id: 'c'.repeat(22), name: 'Rek', guild_name: null },
];
const ROSTER_IDS = { openId: 'v1:albion:roster-open', searchId: 'v1:albion:roster-search' };

for (const locale of LOCALES) {
  const name = (n: string) => `albion-${n}.${locale}`;

  test(`golden: /albion (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, name('linked'), linkedView(ui, { name: 'RekAO', guild: 'Iron Wolves', alliance: 'IRON', state: 'new', ...SELF }));
    assertGolden(import.meta.url, name('linked-for'), linkedView(ui, {
      name: 'RekAO', guild: null, state: 'new', forDiscordId: '222222222222222222', forUserId: 41,
      changeId: 'v1:albion:link-start:41:222222222222222222', unlinkId: 'v1:albion:unlink:41:222222222222222222',
    }));
    assertGolden(import.meta.url, name('linked-already'), linkedView(ui, { name: 'RekAO', guild: 'Iron Wolves', state: 'already', ...SELF }));
    assertGolden(import.meta.url, name('linked-current'), linkedView(ui, { name: 'RekAO', guild: 'Iron Wolves', alliance: 'IRON', state: 'current', ...SELF }));
    assertGolden(import.meta.url, name('not-linked'), notLinkedView(ui, { forDiscordId: null, linkId: SELF.changeId }));
    assertGolden(import.meta.url, name('not-found'), notFoundView(ui, {
      name: 'Rek',
      suggestions: [{ id: 'd'.repeat(22), name: 'RekAO' }, { id: 'e'.repeat(22), name: 'Rekkr' }, { id: 'f'.repeat(22), name: 'Reki' }],
      pickId: 'v1:albion:pick:0:0', retryId: SELF.changeId,
    }));
    assertGolden(import.meta.url, name('ambiguous'), ambiguousView(ui, { name: 'Rek', players: REKS, pickId: 'v1:albion:pick:0:0' }));
    assertGolden(import.meta.url, name('taken'), takenView(ui));
    assertGolden(import.meta.url, name('unlinked'), unlinkedView(ui, { forDiscordId: null, linkId: SELF.changeId }));
    assertGolden(import.meta.url, name('player'), playerView(ui, {
      first: FIRST, others: OTHERS, player: PLAYER, intelPath: '/intel/players', pickId: 'v1:albion:player-pick:KillerFox',
    }));
    assertGolden(import.meta.url, name('player-basic'), playerView(ui, {
      first: FIRST, others: OTHERS, player: null, partial: true, intelPath: null, pickId: 'v1:albion:player-pick:KillerFox',
    }));
    assertGolden(import.meta.url, name('roster'), rosterView(ui, {
      members: [
        { id: 'a', name: 'Kaelthar', guild_name: 'Iron Wolves', kill_fame: 14_200_000 },
        { id: 'b', name: 'NyxAO', guild_name: 'Iron Wolves', kill_fame: 58_940 },
        { id: 'c', name: 'Vexa', guild_name: 'Iron Wolves', kill_fame: 0 },
      ],
      total: 84, page: 1, pages: 5, search: '', pageId: (p) => `v1:albion:roster-page:${p}:`, ...ROSTER_IDS,
    }));
    assertGolden(import.meta.url, name('roster-empty'), rosterView(ui, {
      members: [], total: 0, page: 1, pages: 1, search: 'zz', pageId: (p) => `v1:albion:roster-page:${p}:zz`, ...ROSTER_IDS,
    }));
  });
}
