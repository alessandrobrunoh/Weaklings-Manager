import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import { battleAnnouncement } from './index.js';
import { battleListView, battleReportView, scoutMissingView, scoutResultView } from './view.js';

/** Golden snapshots of the battle messages in both languages (`UPDATE_GOLDEN=1 npm test`). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const GUILDS = [
  { name: 'Iron Wolves', players: 30, kills: 42, deaths: 6, kill_fame: 12_400_000, is_own: true, is_friendly: true },
  { name: 'Silver `Pact`', players: 10, kills: 9, deaths: 1, kill_fame: 2_000_000, is_friendly: true },
  { name: 'Nebbia', players: 14, kills: 17, deaths: 30, kill_fame: 4_000_000 },
  { name: 'Iron Pact of the Very Long Name', players: 10, kills: 9, deaths: 20, kill_fame: 900_000 },
];

const BATTLE = {
  battle_id: 1_234_567,
  start_time: '2026-12-02T20:40:00Z',
  end_time: '2026-12-02T20:58:00Z',
  total_players: 64,
  total_kills: 77,
  total_fame: 19_300_000,
  outcome: 'victory' as const,
  guilds: GUILDS,
};

for (const locale of LOCALES) {
  test(`golden: battle messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `battle-${n}.${locale}`;
    assertGolden(import.meta.url, name('announcement'), battleAnnouncement(ui, BATTLE));
    assertGolden(import.meta.url, name('report-detail'), battleReportView(ui, {
      battle: { ...BATTLE, outcome: 'defeat', end_time: '2026-12-02T22:22:00Z' },
      players: [{ name: 'Kaelthar', kill_fame: 3_000_000, is_friendly: true }, { name: 'Brume', kill_fame: 9_000_000, is_friendly: false }],
      event: { title: 'ZvZ Wednesday' },
      scoutId: null,
    }));
    assertGolden(import.meta.url, name('report-alliance'), battleReportView(ui, {
      battle: { ...BATTLE, outcome: null, end_time: BATTLE.start_time, guilds: GUILDS.slice(2) },
      scoutId: 'v1:battle:scout:1234567',
    }));
    const list = {
      page: 1,
      pages: 6,
      filter: 'all' as const,
      pageId: (p: number) => `v1:battle:list:all:${p}`,
      filterId: 'v1:battle:filter',
      openId: (id: number) => `v1:battle:open:${id}`,
    };
    assertGolden(import.meta.url, name('list'), battleListView(ui, {
      ...list,
      battles: [BATTLE, { ...BATTLE, battle_id: 1_234_500, outcome: 'draw', guilds: GUILDS.slice(2) }],
    }));
    assertGolden(import.meta.url, name('list-empty'), battleListView(ui, { ...list, battles: [], pages: 1 }));
    assertGolden(import.meta.url, name('list-empty-filtered'), battleListView(ui, { ...list, battles: [], pages: 1, filter: 'defeat' }));
    assertGolden(import.meta.url, name('scouted'), scoutResultView(ui, 1_234_567, [
      { name: 'Nebbia ZvZ', opponent_guild_name: 'Nebbia', category: 'zvz', player_count: 20, weapon_sample_size: 18, merged: false, already_linked: false, scouted_comp_id: 77 },
      { name: 'Pact Clap', opponent_guild_name: 'Iron Pact', category: 'small', player_count: 1, weapon_sample_size: 1, merged: true, already_linked: false, scouted_comp_id: 78 },
      { name: 'Pact Clap', opponent_guild_name: 'Iron Pact', category: 'small', player_count: 1, weapon_sample_size: 1, merged: true, already_linked: true, scouted_comp_id: 78 },
    ], { openId: 'v1:intel:scout' }));
    assertGolden(import.meta.url, name('scout-none'), scoutResultView(ui, 9, []));
    assertGolden(import.meta.url, name('scout-missing'), scoutMissingView(ui, 9, 'v1:battle:scout:9'));
  });
}
