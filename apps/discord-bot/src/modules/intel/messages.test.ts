import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import type { GuildReport, PlayerReport } from './api.js';
import { guildReportView, notMemberView, playerReportView } from './view.js';

/** Golden snapshots of the intel messages in both languages (`UPDATE_GOLDEN=1 npm test`). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

const FIGHT = { battle_id: 1_234_567, started_at: '2026-12-02T20:40:00Z', is_win: true, kills: 42, deaths: 6, kill_fame: 12_400_000, score: 50, opponent: 'Nebbia' };

const OVERVIEW = {
  fights: 4, wins: 3, losses: 1, win_rate: 75, kills: 120, deaths: 60, kill_death_ratio: 2, kill_fame: 45_200_000,
  silver_lost: 12_000_000, avg_item_power: 1320.4, enemy_avg_item_power: 1290.8, item_power_delta: 29.6, win_streak: 2,
  attributed_fights: 3, best_fight: FIGHT, worst_fight: null,
};

const ENEMY = { scouted_comp_id: 77, name: 'Nebbia ZvZ', opponent_guild_name: 'Nebbia', category: 'zvz', player_count: 20, wins: 3, losses: 1, threat_score: 80, last_seen: '2026-12-02T20:40:00Z' };

/** Only the parts the view reads; the rest of the aggregate stays on the website. */
function fakeGuildReport(overrides: Partial<{ overview: typeof OVERVIEW; enemies: typeof ENEMY[] }> = {}): GuildReport {
  return {
    from: '2026-11-02T00:00:00Z',
    to: '2026-12-02T00:00:00Z',
    overview: OVERVIEW,
    enemies: [{ ...ENEMY, scouted_comp_id: 78, name: 'Ash', threat_score: 10 }, ENEMY],
    ...overrides,
  } as unknown as GuildReport;
}

const MEMBER = {
  user_id: 41, username: 'kael', role: 'Officer', is_officer: true, linked: true, events_signed: 6, fill_rate: 85.7,
  fights: 4, kills: 30, deaths: 4, kill_death_ratio: 7.5, kill_fame: 9_100_000, death_fame: 0, silver_lost: 1_500_000,
  regears_claimed: 0, regears_used_this_month: 0, regear_silver: 0, split_earnings: 0, bank_pending: 0, siphoned: 0, albion_name: 'Kaelthar',
};

function fakePlayerReport(overrides: Record<string, unknown> = {}): PlayerReport {
  return {
    user_id: 41, username: 'kael', albion_name: 'Kaelthar', role: 'Officer', is_officer: true, linked: true,
    from: '2026-11-02T00:00:00Z', to: '2026-12-02T00:00:00Z', member: MEMBER, win_streak: 2,
    weekly: [
      { week_start: '2026-11-16', fights: 1, wins: 0, losses: 1, win_rate: 0, kills: 2, deaths: 3, kill_fame: 100_000, silver_lost: 900_000 },
      { week_start: '2026-11-23', fights: 3, wins: 3, losses: 0, win_rate: 100, kills: 28, deaths: 1, kill_fame: 9_000_000, silver_lost: 600_000 },
    ],
    recent_fights: [FIGHT, { ...FIGHT, is_win: false, opponent: null }],
    ...overrides,
  } as unknown as PlayerReport;
}

for (const locale of LOCALES) {
  test(`golden: intel messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `intel-${n}.${locale}`;
    assertGolden(import.meta.url, name('report'), guildReportView(ui, fakeGuildReport()));
    assertGolden(import.meta.url, name('report-empty'), guildReportView(ui, fakeGuildReport({ overview: { ...OVERVIEW, fights: 0 }, enemies: [] })));
    assertGolden(import.meta.url, name('player'), playerReportView(ui, fakePlayerReport()));
    assertGolden(import.meta.url, name('player-unlinked'), playerReportView(ui, fakePlayerReport({ albion_name: null, linked: false, recent_fights: [] })));
    assertGolden(import.meta.url, name('not-member'), notMemberView(ui, '222222222222222222'));
  });
}
