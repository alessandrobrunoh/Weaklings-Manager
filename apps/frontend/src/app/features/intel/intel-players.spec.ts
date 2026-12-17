import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IntelMemberLifetime, IntelRoster, IntelRosterMember } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { IntelPeriodState } from './intel-period';
import {
  IntelPlayersPage,
  lifetimeValue,
  mainFocus,
  NO_MAIN_ROLE,
  type RosterFilters,
} from './intel-players';

function member(over: Partial<IntelRosterMember>): IntelRosterMember {
  return {
    user_id: 1,
    username: 'alice',
    albion_name: 'AliceAlbion',
    role: 'Member',
    is_officer: false,
    active: true,
    linked: true,
    fights: 8,
    attendance_rate: 80,
    wins: 5,
    losses: 3,
    draws: 0,
    win_rate: 62.5,
    kills: 20,
    deaths: 10,
    kd_ratio: 2,
    kill_fame: 500_000,
    death_fame: 200_000,
    avg_item_power: 1400,
    weapons: [{ weapon: 'T8_2H_HAMMER', count: 5 }],
    main_role: 'tank',
    last_fight_at: '2026-11-10T19:00:00Z',
    last_fight_id: 9,
    damage_done: 120_000,
    healing_done: 0,
    assists: 14,
    survival_rate: 50,
    build_compliance: { checked: 6, matched: 4, secondary: 1, mismatched: 1, unobserved: 0, rate: 83.3 },
    ...over,
  };
}

function roster(over: Partial<IntelRoster> = {}): IntelRoster {
  return {
    period: { key: '30d', from: '2026-10-13T00:00:00Z', to: '2026-11-12T00:00:00Z' },
    total_fights: 10,
    scope: 'all',
    members: [
      member({}),
      member({ user_id: 2, username: 'bob', albion_name: null, linked: false, fights: 0, win_rate: null, kd_ratio: null, attendance_rate: null, weapons: [], main_role: null, last_fight_at: null, last_fight_id: null }),
    ],
    unlinked_players: [{ name: 'StrangerOne', fights: 3 }],
    ...over,
  };
}

const LIFETIME: IntelMemberLifetime = {
  pve: { total: 5_000_000, royal: 0, outlands: 5_000_000, avalon: 0, hellgate: 0, corrupted_dungeon: 0, mists: 0 },
  gathering: { total: 12_000_000, fiber: 0, hide: 0, ore: 12_000_000, rock: 0, wood: 0 },
  crafting: 0,
  fishing: 0,
  farming: 300,
  crystal_league: 0,
  stats_at: null,
  fetched_at: '2026-12-08T06:00:00Z',
};

describe('lifetimeValue / mainFocus', () => {
  it('reads totals and picks the biggest activity', () => {
    const m = member({ lifetime: LIFETIME });
    expect(lifetimeValue(m, 'pve')).toBe(5_000_000);
    expect(lifetimeValue(m, 'gathering')).toBe(12_000_000);
    expect(lifetimeValue(m, 'farming')).toBe(300);
    expect(mainFocus(m)).toBe('gathering');
  });

  it('is null without statistics or when everything is zero', () => {
    expect(lifetimeValue(member({}), 'pve')).toBeNull();
    expect(mainFocus(member({}))).toBeNull();
    const empty = { ...LIFETIME, pve: { ...LIFETIME.pve, total: 0 }, gathering: { ...LIFETIME.gathering, total: 0 }, farming: 0 };
    expect(mainFocus(member({ lifetime: empty }))).toBeNull();
  });
});

async function settle(fixture: ComponentFixture<IntelPlayersPage>): Promise<void> {
  for (let i = 0; i < 10; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
  }
  fixture.detectChanges();
}

describe('IntelPlayersPage', () => {
  let fixture: ComponentFixture<IntelPlayersPage>;
  let rosterCall: ReturnType<typeof vi.fn>;
  let permissions: Set<string>;

  async function mount(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [IntelPlayersPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        TranslateService,
        IntelPeriodState,
        { provide: IntelService, useValue: { roster: rosterCall } },
        {
          provide: AuthService,
          useValue: {
            hasPermission: (permission: string) => permissions.has(permission),
            profile: () => ({ user_id: 1 }),
          },
        },
      ],
    }).compileComponents();
    TestBed.inject(TranslateService).use('en');
    fixture = TestBed.createComponent(IntelPlayersPage);
  }

  beforeEach(() => {
    permissions = new Set(['intel.view', 'intel.report.view']);
    rosterCall = vi.fn().mockReturnValue(of(roster()));
  });

  afterEach(() => {
    fixture?.destroy();
  });

  it('lists every member for an officer and links to their pages', async () => {
    await mount();
    await settle(fixture);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('alice');
    expect(text).toContain('bob');
    expect(text).toContain('62.5%');
    expect(text).toContain('Hammer');
    expect(text).not.toContain('You can see your own record here.');
    const links = Array.from(fixture.nativeElement.querySelectorAll('a')) as HTMLAnchorElement[];
    expect(links.some((link) => link.getAttribute('href')?.startsWith('/intel/players/2'))).toBe(true);
  });

  it('narrows the roster by rank, main role, minimum fights and guild membership', async () => {
    rosterCall.mockReturnValue(
      of(
        roster({
          members: [
            member({}),
            member({ user_id: 2, username: 'bob', role: 'Officer', main_role: 'healer', fights: 2 }),
            member({ user_id: 3, username: 'cara', main_role: null, fights: 5, active: false }),
          ],
        }),
      ),
    );
    await mount();
    await settle(fixture);
    const page = fixture.componentInstance as unknown as {
      setFilter: (change: Partial<RosterFilters>) => void;
      rows: () => { username: string }[];
    };
    const names = () => page.rows().map((row) => row.username);
    expect(fixture.nativeElement.querySelector('#intel-pl-min-fights')).not.toBeNull();
    expect(names()).toEqual(['alice', 'cara', 'bob']);

    page.setFilter({ rank: 'Officer' });
    expect(names()).toEqual(['bob']);
    page.setFilter({ rank: '', mainRole: NO_MAIN_ROLE });
    expect(names()).toEqual(['cara']);
    page.setFilter({ mainRole: '', minFights: '3', activeOnly: true });
    expect(names()).toEqual(['alice']);
  });

  it('shows a dash, not 0%, for a member with no fights', async () => {
    await mount();
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('No fights');
  });

  it('lists characters seen in fights but not linked to a member', async () => {
    await mount();
    await settle(fixture);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Characters not linked to a member');
    expect(text).toContain('StrangerOne');
  });

  it('tells a member they only see themselves and links only their own row', async () => {
    permissions = new Set(['intel.view']);
    rosterCall.mockReturnValue(of(roster({ scope: 'self', members: [member({})], unlinked_players: [] })));
    await mount();
    await settle(fixture);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('You can see your own record here.');
    expect(text).not.toContain('Characters not linked to a member');
    const links = Array.from(fixture.nativeElement.querySelectorAll('a')) as HTMLAnchorElement[];
    expect(links.some((link) => link.getAttribute('href')?.startsWith('/intel/players/1'))).toBe(true);
  });

  it('switches to the production view with lifetime fame and the main activity', async () => {
    rosterCall.mockReturnValue(of(roster({ members: [member({ lifetime: LIFETIME }), member({ user_id: 2, username: 'bob' })] })));
    await mount();
    await settle(fixture);
    (fixture.componentInstance as unknown as { setView: (id: string) => void }).setView('production');
    await settle(fixture);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Main activity');
    expect(text).toContain('Gathering');
    expect(text).toContain('12M');
    expect(text).toContain('last on Dec 8, 2026');
    expect(text).not.toContain('On build');
  });

  it('finds a member by their Albion character name as well as their Discord name', async () => {
    await mount();
    await settle(fixture);
    const input = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement;
    input.value = 'alicealb';
    input.dispatchEvent(new Event('input'));
    await settle(fixture);
    const body = fixture.nativeElement.querySelector('app-data-table tbody')?.textContent ?? '';
    expect(body).toContain('alice');
    expect(body).not.toContain('bob');
  });

  it('sorts numeric columns by value, not as text', async () => {
    await mount();
    await settle(fixture);
    const page = fixture.componentInstance as unknown as {
      columns: () => { key: string; comparator?: (a: IntelRosterMember, b: IntelRosterMember) => number }[];
    };
    const kills = page.columns().find((column) => column.key === 'kills');
    const rows = [member({ kills: 9 }), member({ kills: 10 }), member({ kills: 100 })];
    expect([...rows].sort(kills!.comparator!).map((row) => row.kills)).toEqual([9, 10, 100]);
    const winRate = page.columns().find((column) => column.key === 'win_rate');
    const rates = [member({ win_rate: 50 }), member({ win_rate: null })];
    expect([...rates].sort(winRate!.comparator!).map((row) => row.win_rate)).toEqual([null, 50]);
  });

  it('shows the squad charts and leaderboards to an officer only', async () => {
    await mount();
    await settle(fixture);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Squad at a glance');
    expect(text).toContain('Role pool');
    expect(text).toContain('Most damage');
    fixture.destroy();

    TestBed.resetTestingModule();
    permissions = new Set(['intel.view']);
    rosterCall.mockReturnValue(of(roster({ scope: 'self', members: [member({})], unlinked_players: [] })));
    await mount();
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('Squad at a glance');
  });

  it('does not link another member to someone without the officer permission', async () => {
    permissions = new Set(['intel.view']);
    await mount();
    await settle(fixture);
    const links = Array.from(fixture.nativeElement.querySelectorAll('a')) as HTMLAnchorElement[];
    expect(links.some((link) => link.getAttribute('href')?.startsWith('/intel/players/2'))).toBe(false);
  });
});
