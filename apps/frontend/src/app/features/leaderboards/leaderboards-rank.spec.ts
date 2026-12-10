import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { SeasonOverview } from './leaderboards';

const season = {
  id: 1,
  name: 'Season 35',
  starts_at: '2026-01-01T00:00:00Z',
  ends_at: '2026-12-31T23:59:59Z',
  is_active: true,
};

const rank = (name: string, min_level: number, min_xp: number) => ({
  name,
  min_level,
  min_xp,
  discord_role_id: null,
});

const reward = (id: number, level: number, state: string, automatic = false) => ({
  id,
  season_id: 1,
  level,
  title: `Reward ${id}`,
  kind: 'title',
  automatic,
  state,
});

/** A pass at level 10 with ranks at 1/7/12 and rewards spread along a 50-level track. */
function passFixture(overrides: { me?: Record<string, unknown>; rest?: Record<string, unknown> } = {}) {
  return {
    season,
    days_left: 30,
    season_progress: 0.9,
    max_level: 50,
    levels: [
      { level: 1, xp: 0 },
      { level: 10, xp: 2_700 },
      { level: 11, xp: 3_162 },
      { level: 12, xp: 3_648 },
    ],
    ranks: [rank('Recruit', 1, 0), rank('Veteran', 7, 1_470), rank('Core', 12, 3_648)],
    rates: {
      message: 1,
      message_cooldown_secs: 60,
      message_min_chars: 10,
      event_create: 25,
      fight_attendance: 20,
      event_complete: 15,
      vod: 0,
    },
    rewards: [
      reward(1, 2, 'delivered'),
      reward(2, 4, 'unlocked'),
      reward(3, 6, 'skipped'),
      reward(4, 8, 'delivered', true),
      reward(5, 14, 'locked'),
      reward(6, 20, 'locked'),
      reward(7, 30, 'locked'),
    ],
    me: {
      level: 10,
      xp: 2_900,
      level_floor_xp: 2_700,
      next_level_at: 3_162,
      xp_to_next: 262,
      rank: 12,
      guild_rank: rank('Veteran', 7, 1_470),
      next_guild_rank: rank('Core', 12, 3_648),
      multiplier: '1.00',
      pace_xp_per_day: 50,
      pace_window_days: 14,
      albion_linked: true,
      lifetime_xp: 9_000,
      ...overrides.me,
    },
    ...overrides.rest,
  };
}

/** Mounts the page with empty Intel boards and records the window each Intel call receives. */
async function mount(
  options: { leaderboardItems?: unknown[]; pass?: unknown; passFails?: boolean } = {},
) {
  const intelWindows: Array<[string | undefined, string | undefined]> = [];
  const api = {
    get: (url: string) => {
      if (url === 'api/progression/pass') {
        return options.passFails
          ? throwError(() => new Error('boom'))
          : of(options.pass ?? passFixture());
      }
      return of(url === 'api/progression/seasons'
        ? [season]
        : { items: options.leaderboardItems ?? [], total_items: (options.leaderboardItems ?? []).length });
    },
  };
  const intel = {
    leaderboards: (from?: string, to?: string) => {
      intelWindows.push([from, to]);
      return of({
        split_earnings: [],
        silver_lost: [],
        kills: [],
        attendance: [],
        kill_fame: [],
        death_fame: [],
        siphoned: [],
        regear_silver: [],
      });
    },
    report: (from?: string, to?: string) => {
      intelWindows.push([from, to]);
      return of({ overview: null, operations: null });
    },
  };
  await TestBed.configureTestingModule({
    imports: [SeasonOverview],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: ApiService, useValue: api },
      { provide: AuthService, useValue: { hasPermission: () => true } },
      { provide: IntelService, useValue: intel },
      {
        provide: TranslateService,
        useValue: {
          t: (key: string, params?: Record<string, string | number>) =>
            params ? `${key}|${Object.values(params).join('|')}` : key,
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(SeasonOverview);
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, intelWindows };
}

describe('SeasonOverview', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows the guild rank, guild position and next rank with a pace-based ETA', async () => {
    const { fixture } = await mount();

    const hero = fixture.nativeElement.querySelector('app-season-hero') as HTMLElement;
    expect(hero.querySelector('.rank-badge')?.textContent).toContain('Veteran');
    expect(hero.textContent).toContain('season.me.position|12');
    expect(hero.textContent).toContain('season.me.nextRank|Core|12');
    // 3,648 - 2,900 = 748 XP at 50 XP/day is 15 days, inside the 30 days left.
    expect(hero.textContent).toContain('season.me.eta|15');
    expect(hero.textContent).toContain('season.hero.pace|50|14');
    // 262 XP to level 11 at 50 XP/day is 6 days.
    expect(hero.textContent).toContain('season.hero.nextLevelDays|11|6');
    const bar = hero.querySelector('[role="progressbar"]') as HTMLElement;
    expect(bar.getAttribute('aria-valuenow')).toBe('43');
  }, 20_000);

  it('says there is no estimate when the member has no recent pace', async () => {
    const { fixture } = await mount({ pass: passFixture({ me: { pace_xp_per_day: null } }) });

    const hero = fixture.nativeElement.querySelector('app-season-hero') as HTMLElement;
    expect(hero.textContent).toContain('season.hero.noPace');
    expect(hero.textContent).not.toContain('season.me.eta');
  }, 20_000);

  it('flags an ETA that lands after the season ends', async () => {
    const { fixture } = await mount({ pass: passFixture({ me: { pace_xp_per_day: 10 } }) });

    const hero = fixture.nativeElement.querySelector('app-season-hero') as HTMLElement;
    expect(hero.textContent).toContain('season.me.etaAfterEnd|75');
  }, 20_000);

  it('centres the track on the current level and expands it on demand', async () => {
    const { fixture } = await mount();
    const el = fixture.nativeElement as HTMLElement;

    const levels = () =>
      [...el.querySelectorAll('.milestone .milestone__level')].map((node) => node.textContent?.trim());
    // Milestones: 1, 2, 4, 6, 7, 8, 10 (you), 12, 14, 20, 30 -> window of six around level 10.
    expect(levels()).toEqual([
      'season.pass.level|7',
      'season.pass.level|8',
      'season.pass.level|10',
      'season.pass.level|12',
      'season.pass.level|14',
      'season.pass.level|20',
    ]);
    expect(el.querySelector('.milestone--current')?.getAttribute('aria-current')).toBe('step');

    const toggle = el.querySelector('.track__toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('season.pass.showAll|11');
    toggle.click();
    fixture.detectChanges();

    expect(levels()).toHaveLength(11);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  }, 20_000);

  it('labels every reward state with text, not colour alone', async () => {
    const { fixture } = await mount();
    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('.track__toggle') as HTMLButtonElement).click();
    fixture.detectChanges();

    const text = el.querySelector('.track')?.textContent ?? '';
    expect(text).toContain('season.pass.state.delivered');
    expect(text).toContain('season.pass.state.unlocked');
    expect(text).toContain('season.pass.awaiting');
    expect(text).toContain('season.pass.state.skipped');
    expect(text).toContain('season.pass.state.locked');
  }, 20_000);

  it('lists only XP sources that pay and asks to link Albion when battles pay XP', async () => {
    const { fixture } = await mount({ pass: passFixture({ me: { albion_linked: false } }) });
    const el = fixture.nativeElement as HTMLElement;

    const earn = [...el.querySelectorAll('.earn__row')].map((row) => row.textContent ?? '');
    expect(earn).toHaveLength(4);
    expect(earn.some((row) => row.includes('season.earn.vod'))).toBe(false);
    expect(el.querySelector('.notice')?.textContent).toContain('season.albion.title');
  }, 20_000);

  it('hides the Albion notice once the character is linked', async () => {
    const { fixture } = await mount();
    expect(fixture.nativeElement.querySelector('.notice')).toBeNull();
  }, 20_000);

  it('shows an error state with retry when the pass fails to load', async () => {
    const { fixture } = await mount({ passFails: true });
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('app-season-pass-panel')).toBeNull();
    expect(el.querySelector('app-error-state')?.textContent).toContain('season.pass.loadError');
  }, 20_000);

  it('explains the pass is closed without a season', async () => {
    const { fixture } = await mount({ pass: passFixture({ rest: { season: null, rewards: [] } }) });
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('.track')).toBeNull();
    expect(el.textContent).toContain('season.pass.noSeason');
  }, 20_000);

  it('scopes the Intel boards and report to the active season window', async () => {
    const { intelWindows } = await mount();

    expect(intelWindows.length).toBeGreaterThan(0);
    for (const [from, to] of intelWindows) {
      expect(from).toBe(season.starts_at);
      expect(to).toBe(season.ends_at);
    }
  }, 20_000);

  it('explains an empty ranking instead of rendering a blank panel', async () => {
    const { fixture } = await mount();

    const empty = fixture.nativeElement.querySelector('app-empty-state') as HTMLElement | null;
    expect(empty?.textContent).toContain('season.empty.season');
    expect(fixture.nativeElement.querySelector('app-data-table')).toBeNull();
  }, 20_000);

  it('puts the top three on a podium and lists the rest from fourth place', async () => {
    const { fixture } = await mount({
      leaderboardItems: ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((username, index) => ({
        user_id: index + 1,
        username,
        xp: 1000 - index * 100,
        level: 9 - index,
        rank: index + 1,
      })),
    });
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('app-empty-state')).toBeNull();
    const podium = [...el.querySelectorAll('.podium__place')].map((node) => node.getAttribute('data-rank'));
    expect(podium).toEqual(['1', '2', '3']);
    const rows = [...el.querySelectorAll('.rows .row__name')].map((node) => node.textContent?.trim());
    expect(rows).toEqual(['Delta', 'Echo']);
    expect(el.querySelector('.rows')?.textContent).toContain('season.board.level|6');
  }, 20_000);
});
