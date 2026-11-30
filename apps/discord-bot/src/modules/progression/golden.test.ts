import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import { achievementAnnouncement, adjustedView, invalidView, leaderboardView, rankView } from './view.js';

/** Golden snapshots of the progression module's messages, in both languages. */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const SEASON = { id: 1, name: 'Winter' };
const NYX = { season: SEASON, level: 14, xp: 8420, xp_to_next: 1580, next_level_at: 10000, rank: 6, multiplier: '1.2' };
const BOARD = [
  { user_id: 1, username: 'Kaelthar', rank: 1, level: 18, xp: 14200 },
  { user_id: 2, username: 'Ombra', rank: 2, level: 17, xp: 13050 },
  { user_id: 3, username: 'Arden', rank: 3, level: 16, xp: 11900 },
  { user_id: 4, username: 'Liria', rank: 4, level: 15, xp: 10300 },
  { user_id: 5, username: 'Foxy', rank: 5, level: 15, xp: 10020 },
];
const pageId = (p: number) => `v1:progression:board-page:${p}`;

for (const locale of LOCALES) {
  const name = (n: string) => `progression-${n}.${locale}`;

  test(`golden: /rank (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, name('rank'), rankView(ui, { discordId: '100000000000000001', view: NYX, total: 84 }));
    assertGolden(import.meta.url, name('rank-top'), rankView(ui, {
      discordId: '100000000000000001', view: { ...NYX, level: 30, xp: 120000, next_level_at: 0, xp_to_next: 0, multiplier: '1.0', rank: 1 }, total: null,
    }));
    assertGolden(import.meta.url, name('rank-ahead'), rankView(ui, {
      discordId: '100000000000000001',
      view: {
        ...NYX,
        next_guild_rank: { name: 'Veteran', min_level: 16, min_xp: 12000 },
        next_reward: { level: 15, title: 'Wolf Rider title', kind: 'title' },
      },
      total: 84,
    }));
    assertGolden(import.meta.url, name('rank-no-season'),rankView(ui, { discordId: '100000000000000001', view: { ...NYX, season: null }, total: null }));
  });

  test(`golden: /leaderboard (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, name('board'), leaderboardView(ui, {
      entries: BOARD, page: 1, pages: 9, userId: 7, me: { rank: 6, level: 14, xp: 8420 }, season: 'Winter', pageId,
    }));
    assertGolden(import.meta.url, name('board-on-page'), leaderboardView(ui, {
      entries: BOARD, page: 1, pages: 1, userId: 4, me: { rank: 4, level: 15, xp: 10300 }, season: null, pageId,
    }));
    assertGolden(import.meta.url, name('board-empty'), leaderboardView(ui, { entries: [], page: 1, pages: 1, userId: 7, me: null, season: 'Winter', pageId }));
  });

  test(`golden: achievement announcement (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, name('achievement'), achievementAnnouncement(ui, {
      id: 31,
      user_id: 7,
      discord_id: '100000000000000001',
      username: 'Nyx',
      name: 'Champion',
      description: 'Finished a season first on the XP leaderboard.',
      icon: 'crown',
      tier: 3,
      scope: 'seasonal',
      rarity_percent: 1.25,
      xp_awarded: 0,
    }));
    assertGolden(import.meta.url, name('achievement-plain'), achievementAnnouncement(ui, {
      id: 32,
      user_id: 8,
      discord_id: null,
      username: 'Foxy',
      name: 'Officer of the Season',
      description: null,
      icon: null,
      tier: null,
      scope: 'seasonal',
      rarity_percent: 0,
      xp_awarded: 150,
    }));
  });

  test(`golden: /xp adjust (${locale})`, () => {
    const ui = kit(locale);
    const result = { ...NYX, level: 11, xp: 5200 };
    assertGolden(import.meta.url, name('adjusted-add'), adjustedView(ui, { discordId: '333333333333333333', mode: 'add', value: 500, until: null, reason: 'ZvZ organisation', result }));
    assertGolden(import.meta.url, name('adjusted-remove'), adjustedView(ui, { discordId: '333333333333333333', mode: 'add', value: -1200, until: null, reason: 'double count', result }));
    assertGolden(import.meta.url, name('adjusted-set'), adjustedView(ui, { discordId: '333333333333333333', mode: 'set', value: 5200, until: null, reason: 'fix', result }));
    assertGolden(import.meta.url, name('adjusted-level'), adjustedView(ui, { discordId: '333333333333333333', mode: 'level', value: 11, until: null, reason: 'fix', result }));
    assertGolden(import.meta.url, name('adjusted-multiplier'), adjustedView(ui, {
      discordId: '333333333333333333', mode: 'multiplier', value: 1.5, until: '2026-12-31T00:00:00Z', reason: 'event bonus', result,
    }));
    assertGolden(import.meta.url, name('invalid'), invalidView(ui, 'multiplier'));
  });
}
