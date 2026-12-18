import { Component, input, provideZonelessChangeDetection, type Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  IntelFightRow,
  IntelFights,
  IntelKillboard,
  IntelKillers,
  IntelMass,
  IntelPeriodView,
  IntelRivals,
} from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { Chart } from '../../shared/components/chart/chart';
import { IntelChartCard } from './intel-chart-card';
import { IntelFightsPage } from './intel-fights';
import { IntelKillboardPage } from './intel-killboard';
import { IntelMassPage } from './intel-mass';
import { IntelPeriodState } from './intel-period';
import { IntelRivalsPanel } from './intel-rivals';

/** The real chart pulls in ECharts; the cards only need to hand it an option. */
@Component({ selector: 'app-chart', template: '' })
class ChartStub {
  readonly option = input<unknown>();
  readonly height = input<string>();
  readonly stale = input<boolean>();
  readonly label = input<string>();
  readonly tableHead = input<readonly string[]>();
  readonly tableRows = input<readonly unknown[]>();
}

const PERIOD: IntelPeriodView = { key: '30d', from: '2026-11-10T00:00:00Z', to: '2026-12-10T00:00:00Z' };

function fightRow(over: Partial<IntelFightRow> = {}): IntelFightRow {
  return {
    fight_id: 9,
    started_at: '2026-12-08T19:00:00Z',
    event_id: 3,
    event_title: 'ZvZ night',
    comp_id: 2,
    comp_name: 'Frontline',
    outcome: 'victory',
    opponent: 'Nemesis',
    segments: 2,
    our_players: 22,
    enemy_players: 30,
    kills: 12,
    deaths: 5,
    kd_ratio: 2.4,
    kill_fame: 3_000_000,
    death_fame: 1_000_000,
    avg_item_power: 1410,
    enemy_avg_item_power: 1390,
    estimated_silver_lost: null,
    ...over,
  };
}

const FIGHTS: IntelFights = {
  period: PERIOD,
  total: 2,
  fights: [
    { fight: fightRow(), first_blood: 'us', healers_lost: 1, tanks_lost: 0, healers_killed: 3, enemy_guilds: 2, duration_minutes: 14 },
    {
      fight: fightRow({ fight_id: 10, started_at: '2026-12-01T20:00:00Z', outcome: 'defeat', opponent: 'Doom', segments: 1 }),
      first_blood: 'them',
      healers_lost: 3,
      tanks_lost: 1,
      healers_killed: 0,
      enemy_guilds: 1,
      duration_minutes: 6,
    },
  ],
  win_factors: [],
  kill_minutes: [{ minute: 0, our_kills: 4, our_deaths: 1 }],
  data_quality: { fights_without_stats: 0, fights_unknown_outcome: 0, fights_without_comp: 0 },
};

const MASS: IntelMass = {
  period: PERIOD,
  scope: 'all',
  rhythm: [{ weekday: 1, hour: 20, fights: 3, wins: 2, decided: 3, win_rate: 66.7 }],
  sessions: [
    {
      started_at: '2026-12-08T19:00:00Z',
      last_fight_at: '2026-12-08T19:45:00Z',
      fights: 3,
      wins: 2,
      losses: 1,
      draws: 0,
      kills: 30,
      deaths: 12,
      kill_fame: 900_000,
      peak_players: 24,
      duration_minutes: 45,
      members: 18,
    },
  ],
  session_count: 1,
  turnout: [{ fight_id: 9, started_at: '2026-12-08T19:00:00Z', outcome: 'victory', our_players: 22, enemy_players: 30 }],
  members: [
    {
      user_id: 1,
      username: 'alice',
      albion_name: 'AliceAlbion',
      fights: 3,
      sessions: 1,
      session_rate: 100,
      wins: 2,
      decided: 3,
      win_rate: 66.7,
      first_seen: '2026-12-08T19:00:00Z',
      last_seen: '2026-12-08T19:45:00Z',
      hours: Array.from({ length: 24 }, (_, h) => (h === 19 ? 3 : 0)),
      weekdays: [0, 3, 0, 0, 0, 0, 0],
    },
  ],
  pairs: [],
  absent: [{ user_id: 2, username: 'bob', albion_name: null, linked: false }],
};

const RIVALS: IntelRivals = {
  period: PERIOD,
  guilds: [
    {
      name: 'Nemesis',
      alliance: 'Doom Alliance',
      fights: 4,
      wins: 1,
      decided: 4,
      win_rate: 25,
      main_fights: 3,
      losses: 3,
      draws: 0,
      our_kills: 10,
      their_kills: 25,
      kill_fame: 1_000_000,
      death_fame: 3_000_000,
      avg_players: 28,
      avg_item_power: 1420,
      last_met: '2026-12-08T19:00:00Z',
    },
  ],
  alliances: [{ name: 'Doom Alliance', guilds: 1, fights: 4, wins: 1, decided: 4, win_rate: 25, our_kills: 10, their_kills: 25, avg_players: 28 }],
  calendar: { top: ['Nemesis'], weeks: [{ week_start: '2026-12-07', counts: [4] }] },
};

const KILLBOARD: IntelKillboard = {
  period: PERIOD,
  kills: 20,
  deaths: 8,
  kill_fame: 4_000_000,
  death_fame: 1_500_000,
  avg_victim_ip: 1380,
  avg_ip_at_death: 1400,
  daily: [{ day: '2026-12-08', kills: 20, deaths: 8, kill_fame: 4_000_000, death_fame: 1_500_000 }],
  hourly: [{ hour: 19, kills: 20, deaths: 8 }],
  top_killers: [{ name: 'AliceAlbion', user_id: 1, count: 9, fame: 2_000_000 }],
  last_hits: [],
  deaths_by_member: [],
  kills_with: [{ weapon: '2H_HAMMER', count: 9 }],
  held_at_death: [],
  ip_gap_at_kill: [],
  ip_gap_at_death: [],
  victim_roles: [],
  death_roles: [],
  healer_kills: 2,
  healer_kill_weapons: [],
  items_lost: [],
  richest_kills: [
    {
      fight_id: 9,
      occurred_at: '2026-12-08T19:05:00Z',
      killer: 'AliceAlbion',
      killer_guild: 'Weaklings',
      victim: null,
      victim_guild: 'Nemesis',
      fame: 800_000,
      killer_item_power: 1400,
      victim_item_power: 1350,
      weapon: '2H_HAMMER',
    },
  ],
  costliest_deaths: [],
};

const KILLERS: IntelKillers = {
  period: PERIOD,
  against_us: { kills: 0, killers: [], weapons: [], guilds: [] },
  by_us: { kills: 0, killers: [], weapons: [], guilds: [] },
};

async function settle<T>(fixture: ComponentFixture<T>): Promise<void> {
  for (let i = 0; i < 10; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
  }
  fixture.detectChanges();
}

let fixture: ComponentFixture<unknown> | undefined;

async function mount<T>(component: Type<T>, intel: Record<string, unknown>, permissions: string[] = ['intel.view']): Promise<ComponentFixture<T>> {
  await TestBed.configureTestingModule({
    imports: [component],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      TranslateService,
      IntelPeriodState,
      { provide: IntelService, useValue: intel },
      { provide: AuthService, useValue: { hasPermission: (p: string) => permissions.includes(p), profile: () => ({ user_id: 1 }) } },
    ],
  })
    .overrideComponent(IntelChartCard, { remove: { imports: [Chart] }, add: { imports: [ChartStub] } })
    .compileComponents();
  TestBed.inject(TranslateService).use('en');
  const created = TestBed.createComponent(component);
  fixture = created as ComponentFixture<unknown>;
  await settle(created);
  return created;
}

function text(f: ComponentFixture<unknown>): string {
  return f.nativeElement.textContent as string;
}

afterEach(() => {
  fixture?.destroy();
  fixture = undefined;
});

describe('IntelFightsPage', () => {
  it('loads the period from the intel fights endpoint and lists every fight', async () => {
    const fights = vi.fn().mockReturnValue(of(FIGHTS));
    const f = await mount(IntelFightsPage, { fights });
    expect(fights).toHaveBeenCalledWith({ period: '30d' });
    const body = text(f);
    expect(body).toContain('Multi-board fights');
    expect(body).toContain('What decides a fight');
    expect(body).toContain('Nemesis');
    expect(body).toContain('Doom');
    const links = Array.from(f.nativeElement.querySelectorAll('a')) as HTMLAnchorElement[];
    expect(links.some((link) => link.getAttribute('href') === '/fights/9')).toBe(true);
  });

  it('narrows the list client-side and asks the server for one member’s fights', async () => {
    const fights = vi.fn().mockReturnValue(of(FIGHTS));
    const f = await mount(IntelFightsPage, { fights });
    const page = f.componentInstance as unknown as {
      setFilter: (key: string, value: string) => void;
      fights: () => unknown[];
    };
    expect(f.nativeElement.querySelector('app-filter-bar')).not.toBeNull();
    const all = page.fights().length;
    expect(all).toBeGreaterThan(0);

    page.setFilter('q', 'no-such-guild');
    await settle(f);
    expect(page.fights()).toHaveLength(0);
    expect(text(f)).toContain('No fight matches these filters.');

    page.setFilter('q', '');
    page.setFilter('member', '1');
    await settle(f);
    expect(fights).toHaveBeenLastCalledWith({ period: '30d', participant: 1 });
    expect(page.fights()).toHaveLength(all);
  });

  it('offers a retry when loading fails', async () => {
    const fights = vi.fn().mockReturnValue(throwError(() => new Error('offline')));
    const f = await mount(IntelFightsPage, { fights });
    expect(f.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong.');
  });
});

describe('IntelMassPage', () => {
  it('shows rhythm, turnout and who comes for the whole roster', async () => {
    const mass = vi.fn().mockReturnValue(of(MASS));
    const f = await mount(IntelMassPage, { mass }, ['intel.view', 'intel.report.view']);
    expect(mass).toHaveBeenCalledWith({ period: '30d' });
    const body = text(f);
    expect(body).toContain('When we play');
    expect(body).toContain('Turnout per fight');
    expect(body).toContain('Most present');
    expect(body).toContain('alice');
    expect(body).toContain('Never showed');
    expect(body).toContain('bob');
  });

  it('tells a member they only see their own presence', async () => {
    const mass = vi.fn().mockReturnValue(of({ ...MASS, scope: 'self', absent: [], pairs: [] }));
    const f = await mount(IntelMassPage, { mass });
    const body = text(f);
    expect(body).toContain('You see your own presence; officers see the whole roster.');
    expect(body).not.toContain('Most present');
  });
});

describe('IntelKillboardPage', () => {
  it('hides enemy names and the ledger without the opponents permission', async () => {
    const killboard = vi.fn().mockReturnValue(of(KILLBOARD));
    const killers = vi.fn().mockReturnValue(of(KILLERS));
    const f = await mount(IntelKillboardPage, { killboard, killers });
    expect(killboard).toHaveBeenCalledWith({ period: '30d' });
    const body = text(f);
    expect(body).toContain('Top killers');
    expect(body).toContain('AliceAlbion');
    expect(body).toContain('Enemy names are shown only to officers');
    expect(body).not.toContain('Kill ledger');
    expect(killers).not.toHaveBeenCalled();
  });

  it('adds the kill ledger for officers who see opponents', async () => {
    const killboard = vi.fn().mockReturnValue(of(KILLBOARD));
    const killers = vi.fn().mockReturnValue(of(KILLERS));
    const f = await mount(IntelKillboardPage, { killboard, killers }, ['intel.view', 'intel.opponents.view']);
    expect(text(f)).toContain('Kill ledger');
    expect(killers).toHaveBeenCalledWith({ period: '30d' });
  });

  it('shows an empty state when nobody killed or died', async () => {
    const killboard = vi.fn().mockReturnValue(of({ ...KILLBOARD, kills: 0, deaths: 0 }));
    const f = await mount(IntelKillboardPage, { killboard, killers: vi.fn() });
    expect(text(f)).toContain('No kills or deaths in this period');
  });
});

describe('IntelRivalsPanel', () => {
  it('names the nemesis and lists every guild met', async () => {
    const rivals = vi.fn().mockReturnValue(of(RIVALS));
    const f = await mount(IntelRivalsPanel, { rivals });
    expect(rivals).toHaveBeenCalledWith({ period: '30d' });
    const body = text(f);
    expect(body).toContain('Nemesis');
    expect(body).toContain('Killed 25 of ours');
    expect(body).toContain('Doom Alliance');
    expect(body).toContain('Enemy alliances');
  });

  it('shows an empty state when no guild was met', async () => {
    const rivals = vi.fn().mockReturnValue(of({ ...RIVALS, guilds: [], alliances: [], calendar: { top: [], weeks: [] } }));
    const f = await mount(IntelRivalsPanel, { rivals });
    expect(text(f)).toContain('No enemy guilds met in this period');
  });
});
