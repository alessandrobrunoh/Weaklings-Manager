import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  AlbionLinkStatus,
  BalanceSummary,
  EventRosterSeat,
  EventRosterView,
  EventView,
  ProgressionPassView,
  UserMetrics,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { Dashboard } from './dashboard';
import {
  countEventsWithin,
  etaDays,
  formatCompactSilver,
  levelProgressPercent,
  selectNextMass,
  summarizeRoster,
} from './dashboard.data';

type Get = (path: string, params?: { status?: string }) => unknown;

const HOUR = 60 * 60 * 1000;

const mockBalance: BalanceSummary = {
  user_id: 7,
  pending_total: 1_700_000,
  pending_count: 3,
  requested_total: 400_000,
  requested_count: 1,
};

const mockMetrics: UserMetrics = {
  events_total: 20,
  attendance_rate: 80,
  attendance_streak: 3,
  next_event_title: 'Outposts',
  next_event_at: '2026-09-04T19:30:00Z',
  battles_fought: 10,
  kills: 40,
  deaths: 12,
  kill_fame: 100_000,
  regears_claimed: 2,
  regears_pending: 1,
  regears_approved: 1,
  regear_silver: 50_000,
  splits_joined: 5,
  split_earnings: 2_500_000,
  most_played_build: 'Kite',
  events_attended: 16,
  total_estimated_loss: 100_000,
  top_estimated_loss: 20_000,
};

const mockPass = {
  season: {
    id: 1,
    name: 'Season 8',
    starts_at: '2026-01-01T00:00:00Z',
    ends_at: '2026-12-31T00:00:00Z',
    is_active: true,
  },
  days_left: 23,
  season_progress: 0.6,
  max_level: 50,
  levels: [],
  ranks: [],
  rewards: [],
  rates: {
    message: 1,
    message_cooldown_secs: 60,
    message_min_chars: 5,
    event_create: 10,
    fight_attendance: 5,
    event_complete: 5,
    vod: 5,
  },
  me: {
    level: 12,
    xp: 840,
    level_floor_xp: 600,
    next_level_at: 1200,
    xp_to_next: 360,
    rank: 8,
    multiplier: 1,
    pace_xp_per_day: 100,
    pace_window_days: 14,
    albion_linked: true,
    lifetime_xp: 9000,
    exempt: false,
  },
  members: [],
  week: { events: 0, xp: 0, rank_change: 0 },
  season_rewards: [],
  inventory: { available: 0, requested: 0 },
} as ProgressionPassView;

const mockAlbion: AlbionLinkStatus = { linked: true, albion_player_name: 'GalvdonAO' };

const emptyPage = { items: [], total_items: 0, total_pages: 0, current_page: 1, limit: 10 };

function baseGet(path: string): unknown {
  switch (path) {
    case 'api/bank/balance':
      return of(mockBalance);
    case 'api/users/me/metrics':
      return of(mockMetrics);
    case 'api/progression/pass':
      return of(mockPass);
    case 'api/albion/link/me':
      return of(mockAlbion);
    default:
      return of(emptyPage);
  }
}

describe('Dashboard', () => {
  let fixture: ComponentFixture<Dashboard>;
  let component: Dashboard;
  let profile: Record<string, unknown>;

  const api = {
    get: vi.fn<Get>(),
    delete: vi.fn(),
  };
  const toasts = { success: vi.fn(), error: vi.fn() };

  const refresh = () => (component as unknown as { refreshNow(): Promise<void> }).refreshNow();

  async function render(): Promise<HTMLElement> {
    fixture = TestBed.createComponent(Dashboard);
    component = fixture.componentInstance;
    await refresh();
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(async () => {
    profile = {
      id: '123456',
      username: 'Galvdon',
      avatar: null,
      email: null,
      user_id: 7,
      roles: ['Guild Master'],
      highest_role: 'Guild Master',
      is_superadmin: false,
      is_platform_admin: false,
      permissions: [],
      tenant_kind: 'guild',
    };
    api.get.mockReset().mockImplementation(baseGet);
    api.delete.mockReset().mockReturnValue(of(null));
    toasts.success.mockReset();
    toasts.error.mockReset();

    await TestBed.configureTestingModule({
      imports: [Dashboard],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: api },
        { provide: AuthService, useValue: { profile: () => profile } },
        { provide: ToastService, useValue: toasts },
        TranslateService,
      ],
    }).compileComponents();

    TestBed.inject(TranslateService).use('en');
  });

  afterEach(() => {
    fixture?.destroy();
  });

  it('greets the member and sums up their silver in one sentence', async () => {
    const root = await render();
    expect(root.querySelector('h1')?.textContent).toContain('Galvdon');
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    expect(root.textContent).toContain('You have 1.70M silver ready to withdraw.');
  });

  it('falls back to the Albion character when there is no silver to withdraw', async () => {
    api.get.mockImplementation((path) =>
      path === 'api/bank/balance' ? of({ ...mockBalance, pending_total: 0 }) : baseGet(path),
    );
    const root = await render();
    expect(root.textContent).toContain('Albion character: GalvdonAO');
  });

  it('shows the season, the week count and attendance in the banner', async () => {
    const root = await render();
    const stats = root.querySelector('dl.stats') as HTMLElement;
    expect(stats.getAttribute('aria-label')).toBe('Your snapshot');
    expect(stats.textContent).toContain('Season 8');
    expect(stats.textContent).toContain('23 days left');
    expect(stats.textContent).toContain('events in 7 days');
    expect(stats.textContent).toContain('80%');
  });

  it('renders the wallet card with the exact balance, earnings and pending payouts', async () => {
    const root = await render();
    const text = root.textContent ?? '';
    expect(text).toContain('Your silver');
    expect(text).toContain('1,700,000');
    expect(text).toContain('2.50M earned from 5 splits');
    expect(text).toContain('1 withdrawals awaiting payout');
    const withdraw = Array.from(root.querySelectorAll('a')).find((a) => a.textContent?.includes('Withdraw'));
    expect(withdraw?.getAttribute('href')).toBe('/bank');
  });

  it('renders the season card with rank, level, progress and a pace-based estimate', async () => {
    const root = await render();
    const text = root.textContent ?? '';
    expect(text).toContain('#8 in guild');
    expect(text).toContain('Level 12 · 840 XP');
    expect(text).toContain('Next level in about 4 days');
    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('40');
  });

  it('says how much XP is missing when there is no pace to estimate from', async () => {
    api.get.mockImplementation((path) =>
      path === 'api/progression/pass'
        ? of({ ...mockPass, me: { ...mockPass.me, pace_xp_per_day: null } })
        : baseGet(path),
    );
    const root = await render();
    expect(root.textContent).toContain('360 XP to level 13');
  });

  it('skips the season pass for alliance tenants', async () => {
    profile = { ...profile, tenant_kind: 'alliance' };
    const root = await render();
    expect(api.get).not.toHaveBeenCalledWith('api/progression/pass');
    expect(root.textContent).not.toContain('Season 8');
    expect(root.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('shows a failed season pass as an error, not as an empty season', async () => {
    api.get.mockImplementation((path) =>
      path === 'api/progression/pass' ? throwError(() => new Error('offline')) : baseGet(path),
    );
    const root = await render();
    expect(root.textContent).toContain('Something went wrong.');
    expect(root.textContent).not.toContain('No active season');
  });

  it('lists only personal notices the cards do not already show', async () => {
    api.get.mockImplementation((path) =>
      path === 'api/albion/link/me' ? of({ linked: false, albion_player_name: null }) : baseGet(path),
    );
    const root = await render();
    const notices = root.querySelector('.notices') as HTMLElement;
    expect(notices.textContent).toContain('1 regear requests pending');
    expect(notices.textContent).toContain('Link your Albion character');
    expect(notices.textContent).not.toContain('silver');
  });

  it('shows empty states when nothing is scheduled', async () => {
    const root = await render();
    expect(root.textContent).toContain('No scheduled or live events.');
    expect(root.textContent).toContain('Nothing else on the calendar.');
  });

  it('shows loading instead of zeros or empty states while refreshing', async () => {
    fixture = TestBed.createComponent(Dashboard);
    component = fixture.componentInstance;
    const pending = new Subject<BalanceSummary>();
    api.get.mockImplementation((path) => (path === 'api/bank/balance' ? pending : baseGet(path)));
    const running = refresh();
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Loading…');
    expect(text).not.toContain('No scheduled or live events.');
    expect(text).not.toContain('1,700,000');
    pending.next(mockBalance);
    pending.complete();
    await running;
  });

  it('reports a failed event source without claiming an empty schedule', async () => {
    api.get.mockImplementation((path, params) =>
      path === 'api/events' && params?.status === 'live' ? throwError(() => new Error('offline')) : baseGet(path),
    );
    const root = await render();
    expect(root.textContent).toContain('Something went wrong.');
    expect(root.textContent).not.toContain('No scheduled or live events.');
    expect(root.textContent).not.toContain('Nothing else on the calendar.');
  });

  describe('with events', () => {
    const nextMass = new Date(Date.now() + 2 * HOUR);
    const hero = eventFixture({
      id: 7,
      title: 'Outposts',
      status: 'scheduled',
      comp_name: 'Kite 20',
      mass_time_utc: nextMass.toISOString(),
      start_time_utc: new Date(nextMass.getTime() + HOUR / 2).toISOString(),
      event_date_utc: new Date(nextMass.getTime() + HOUR / 2).toISOString(),
    });
    const later = eventFixture({
      id: 8,
      title: 'Castle defence',
      status: 'scheduled',
      comp_name: 'Brawl',
      mass_time_utc: new Date(Date.now() + 50 * HOUR).toISOString(),
      start_time_utc: new Date(Date.now() + 51 * HOUR).toISOString(),
      event_date_utc: new Date(Date.now() + 51 * HOUR).toISOString(),
    });

    function withEvents(rosters: Record<number, EventRosterView>) {
      api.get.mockImplementation((path, params) => {
        if (path === 'api/events') return of({ ...emptyPage, items: params?.status === 'scheduled' ? [later, hero] : [] });
        const match = /^api\/events\/(\d+)\/roster$/.exec(path);
        if (match) return of(rosters[Number(match[1])]);
        return baseGet(path);
      });
    }

    it('puts the next event in the hero with the member seat and build', async () => {
      withEvents({
        7: roster(7, [seat({ role: 'tank', build_name: 'Earthrune Staff', participant: member(7, 'Galvdon') })]),
        8: roster(8, [
          seat({ role: 'tank', participant: member(9, 'Other') }),
          seat({ role: 'healer' }),
          seat({ role: 'healer' }),
        ]),
      });
      const root = await render();
      const heroCard = root.querySelector('.hero') as HTMLElement;
      expect(heroCard.querySelector('h2')?.textContent).toContain('Outposts');
      expect(heroCard.textContent).toContain('Kite 20');
      expect(heroCard.textContent).toContain('Called by Officer');
      const today = nextMass.toDateString() === new Date().toDateString();
      expect(heroCard.textContent).toContain(today ? 'Today' : 'Tomorrow');
      expect(heroCard.textContent).toContain(
        nextMass.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false }),
      );
      expect(heroCard.textContent).toContain('Mass in 2h');
      expect(heroCard.textContent).toContain("You're the Tank in Party 1");
      expect(heroCard.textContent).toContain('Earthrune Staff');
      expect(heroCard.textContent).toContain('See what to bring');
      expect(heroCard.textContent).toContain("Can't make it");
      expect(heroCard.querySelector('.hero__art img')?.getAttribute('src')).toContain('size=217');
      expect(root.textContent).toContain(
        today ? "You're playing today and have 1.70M silver ready to withdraw." : 'You have 1.70M silver',
      );
    });

    it('lists the following events with seats going, open roles and a sign-up link', async () => {
      withEvents({
        7: roster(7, []),
        8: roster(8, [
          seat({ role: 'tank', participant: member(9, 'Other') }),
          seat({ role: 'healer' }),
          seat({ role: 'healer' }),
        ]),
      });
      const root = await render();
      const rows = root.querySelectorAll('.rows > li');
      expect(rows).toHaveLength(1);
      const row = rows[0] as HTMLElement;
      expect(row.querySelector('h3')?.textContent).toContain('Castle defence');
      expect(row.textContent).toContain('Brawl');
      expect(row.textContent).toContain('1/3 going');
      expect(row.textContent).toContain('2 Healer');
      const signUp = row.querySelector('a.btn') as HTMLAnchorElement;
      expect(signUp.textContent).toContain('Sign up');
      expect(signUp.getAttribute('href')).toBe('/events/8');
    });

    it('marks events the member already joined', async () => {
      withEvents({
        7: roster(7, []),
        8: roster(8, [seat({ role: 'healer' })], [member(7, 'Galvdon')]),
      });
      const root = await render();
      const row = root.querySelector('.rows > li') as HTMLElement;
      expect(row.textContent).toContain("You're in");
      expect(row.querySelector('a.btn')).toBeNull();
      expect(row.textContent).not.toContain('Needs');
    });

    it('offers to sign up when the member is not on the next event', async () => {
      withEvents({ 7: roster(7, [seat({ role: 'dps' })]), 8: roster(8, []) });
      const root = await render();
      const heroCard = root.querySelector('.hero') as HTMLElement;
      expect(heroCard.textContent).toContain("You're not signed up yet");
      expect(heroCard.querySelector('a.btn--primary')?.textContent).toContain('Sign up');
      expect(heroCard.textContent).not.toContain("Can't make it");
    });

    it('shows a waiting member their first choice', async () => {
      withEvents({ 7: roster(7, [seat({ role: 'dps' })], [member(7, 'Galvdon')]), 8: roster(8, []) });
      const root = await render();
      expect(root.textContent).toContain("You're signed up, waiting for a seat");
      expect(root.textContent).toContain('First choice: Kite');
    });

    it('leaves the event after confirming and reloads its roster', async () => {
      const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
      proto['showModal'] ??= function (this: HTMLDialogElement) {
        this.setAttribute('open', '');
      };
      proto['close'] ??= function (this: HTMLDialogElement) {
        this.removeAttribute('open');
      };
      withEvents({
        7: roster(7, [seat({ role: 'tank', participant: member(7, 'Galvdon') })]),
        8: roster(8, []),
      });
      const root = await render();
      const cantMakeIt = Array.from(root.querySelectorAll('button')).find((b) =>
        b.textContent?.includes("Can't make it"),
      ) as HTMLButtonElement;
      cantMakeIt.click();
      fixture.detectChanges();
      expect(document.body.textContent).toContain('Leave Outposts?');

      api.get.mockClear();
      await (component as unknown as { confirmLeave(event: EventView): Promise<void> }).confirmLeave(hero);
      expect(api.delete).toHaveBeenCalledWith('api/events/7/participate');
      expect(toasts.success).toHaveBeenCalledWith('You left the event.');
      expect(api.get).toHaveBeenCalledWith('api/events/7/roster');
    });
  });
});

describe('dashboard data helpers', () => {
  it('picks the next mass by its first (mass) time and keeps a live one first', () => {
    const laterStart = eventFixture({
      id: 99,
      title: 'Night ZvZ',
      status: 'scheduled',
      mass_time_utc: '2026-09-10T21:30:00Z',
      start_time_utc: '2026-09-10T22:00:00Z',
    });
    const firstToday = eventFixture({
      id: 7,
      title: 'Outposts',
      status: 'scheduled',
      mass_time_utc: '2026-09-04T19:30:00Z',
      start_time_utc: '2026-09-04T20:00:00Z',
    });
    const secondToday = eventFixture({
      id: 8,
      title: 'Evening CTA',
      status: 'scheduled',
      mass_time_utc: '2026-09-04T21:30:00Z',
      start_time_utc: '2026-09-04T22:00:00Z',
    });
    const events = [laterStart, secondToday, firstToday];

    expect(selectNextMass(events, new Date('2026-09-04T10:00:00Z'))?.id).toBe(7);
    expect(selectNextMass(events, new Date('2026-09-04T19:45:00Z'))?.id).toBe(7);
    expect(selectNextMass(events, new Date('2026-09-04T20:05:00Z'))?.id).toBe(8);

    const live = eventFixture({ id: 3, title: 'Live', status: 'live', mass_time_utc: '2026-09-04T09:00:00Z' });
    expect(selectNextMass([...events, live], new Date('2026-09-04T10:00:00Z'))?.id).toBe(3);
  });

  it('counts upcoming events within the horizon', () => {
    const now = new Date('2026-09-04T10:00:00Z');
    const events = [
      eventFixture({ id: 1, title: 'a', status: 'scheduled', mass_time_utc: '2026-09-05T19:00:00Z', start_time_utc: '2026-09-05T20:00:00Z' }),
      eventFixture({ id: 2, title: 'b', status: 'scheduled', mass_time_utc: '2026-09-20T19:00:00Z', start_time_utc: '2026-09-20T20:00:00Z' }),
      eventFixture({ id: 3, title: 'c', status: 'live' }),
    ];
    expect(countEventsWithin(events, 7, now)).toBe(2);
  });

  it('summarises a roster for the viewer', () => {
    const snapshot = roster(1, [
      seat({ role: 'dps', participant: member(9, 'Other') }),
      seat({ role: 'healer' }),
      seat({ role: 'tank' }),
      seat({ role: 'healer' }),
    ], [member(7, 'Galvdon')]);
    const glance = summarizeRoster(snapshot, 7);
    expect(glance.going).toBe(2);
    expect(glance.seatTotal).toBe(4);
    expect(glance.spot.state).toBe('waiting');
    expect(glance.needs).toEqual([
      { role: 'tank', count: 1 },
      { role: 'healer', count: 2 },
    ]);
    expect(glance.usernames.get(9)).toBe('Other');
    expect(summarizeRoster(snapshot, 9).spot.state).toBe('seated');
    expect(summarizeRoster(snapshot, null).spot.state).toBe('not-joined');
  });

  it('estimates level progress and the days to the next level', () => {
    expect(levelProgressPercent(840, 600, 1200)).toBe(40);
    expect(levelProgressPercent(10, 10, 10)).toBe(100);
    expect(etaDays(360, 100)).toBe(4);
    expect(etaDays(0, null)).toBe(0);
    expect(etaDays(10, 0)).toBeNull();
  });

  it('formats silver compactly', () => {
    expect(formatCompactSilver(1_700_000)).toBe('1.70M');
    expect(formatCompactSilver(40_820_000)).toBe('40.82M');
    expect(formatCompactSilver(10_800_000, true)).toBe('+10.80M');
    expect(formatCompactSilver(500)).toBe('500');
    expect(formatCompactSilver(null)).toBe('—');
  });
});

function member(userId: number, username: string) {
  return {
    user_id: userId,
    username,
    discord_id: null,
    primary_build_id: 1,
    primary_build_name: 'Kite',
    secondary_build_id: null,
    secondary_build_name: null,
    weapons: [],
  };
}

let seatCounter = 0;
function seat(overrides: Partial<EventRosterSeat> & Pick<EventRosterSeat, 'role'>): EventRosterSeat {
  seatCounter += 1;
  return {
    key: `party:1:build:1:${seatCounter}`,
    party_id: 1,
    party_name: null,
    party_position: 1,
    party_number: 1,
    position: seatCounter,
    build_id: 1,
    build_name: 'Kite',
    build_version: 1,
    weapon_key: 'weapon:MAIN_SWORD',
    participant: null,
    ...overrides,
  };
}

function roster(
  eventId: number,
  seats: EventRosterSeat[],
  bench: ReturnType<typeof member>[] = [],
): EventRosterView {
  return { event_id: eventId, roster_version: 1, active_comp_id: 1, parties: [], seats, bench };
}

function eventFixture(overrides: Partial<EventView> & Pick<EventView, 'id' | 'title' | 'status'>): EventView {
  return {
    description: null,
    call_to_arms: false,
    discord_role_ids: [],
    regear: false,
    comp_id: 1,
    comp_name: 'Main ZvZ',
    created_by: 1,
    created_by_username: 'Officer',
    created_at: '2026-09-01T10:00:00Z',
    updated_at: '2026-09-01T10:00:00Z',
    started_at: null,
    stopped_at: null,
    auto_stop_deadline: null,
    link_status: 'pending',
    link_attempts: 0,
    link_last_error: null,
    link_battles_completed_at: null,
    event_date_utc: '2026-09-04T22:00:00Z',
    mass_time_utc: '2026-09-04T21:30:00Z',
    start_time_utc: '2026-09-04T22:00:00Z',
    ...overrides,
  };
}
