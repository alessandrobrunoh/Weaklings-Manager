import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import { ambiguousView, linkedView, notFoundView, playerView, rosterView, takenView, unlinkedView } from './view.js';

/** Golden snapshots of the Albion module's messages, in both languages. */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const PLAYER = {
  id: 'Uo3eaSQOQeiS4akPWd5WCg', name: 'KillerFox', guildName: 'Nebbia', allianceName: 'FOG',
  killFame: 48_200_000, deathFame: 12_100_000, pveFame: 3_400_000, gatheringFame: 820_000, craftingFame: 0,
};
const SEARCH = { players: [{ id: PLAYER.id, name: 'KillerFox' }, { id: 'x'.repeat(22), name: 'KillerFox2' }], guilds: [] };

for (const locale of LOCALES) {
  const name = (n: string) => `albion-${n}.${locale}`;

  test(`golden: /albion (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, name('linked'), linkedView(ui, { name: 'RekAO', guild: 'Iron Wolves', alliance: 'IRON' }));
    assertGolden(import.meta.url, name('linked-for'), linkedView(ui, { name: 'RekAO', guild: null, forDiscordId: '222222222222222222' }));
    assertGolden(import.meta.url, name('linked-already'), linkedView(ui, { name: 'RekAO', guild: 'Iron Wolves', already: true }));
    assertGolden(import.meta.url, name('not-found'), notFoundView(ui, 'Rek'));
    assertGolden(import.meta.url, name('ambiguous'), ambiguousView(ui, 'Rek'));
    assertGolden(import.meta.url, name('taken'), takenView(ui));
    assertGolden(import.meta.url, name('unlinked'), unlinkedView(ui, null));
    assertGolden(import.meta.url, name('player'), playerView(ui, { search: SEARCH, player: PLAYER, intelPath: '/intel/players' }));
    assertGolden(import.meta.url, name('player-basic'), playerView(ui, { search: { ...SEARCH, partial: true }, player: null, intelPath: null }));
    assertGolden(import.meta.url, name('roster'), rosterView(ui, {
      members: [
        { id: 'a', name: 'Kaelthar', guild_name: 'Iron Wolves', kill_fame: 14_200_000 },
        { id: 'b', name: 'NyxAO', guild_name: 'Iron Wolves', kill_fame: 58_940 },
        { id: 'c', name: 'Vexa', guild_name: 'Iron Wolves', kill_fame: 0 },
      ],
      total: 84, page: 1, pages: 5, search: '', pageId: (p) => `v1:albion:roster-page:${p}:`,
    }));
    assertGolden(import.meta.url, name('roster-empty'), rosterView(ui, { members: [], total: 0, page: 1, pages: 1, search: 'zz', pageId: (p) => `v1:albion:roster-page:${p}:zz` }));
  });
}
