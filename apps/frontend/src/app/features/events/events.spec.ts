import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  EventRosterSeat,
  EventRosterView,
  EventView,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { Events } from './events';

const HOUR = 3_600_000;
const at = (hours: number): string => new Date(Date.now() + hours * HOUR).toISOString();

function event(overrides: Partial<EventView> & Pick<EventView, 'id' | 'title'>): EventView {
  const start = overrides.start_time_utc ?? at(2);
  return {
    description: null,
    call_to_arms: false,
    event_kind: 'organized',
    discord_role_ids: [],
    regear: false,
    comp_id: 7,
    comp_name: 'Kite 20',
    created_by: 200,
    created_by_username: 'Officer',
    event_date_utc: start,
    mass_time_utc: start,
    start_time_utc: start,
    created_at: start,
    updated_at: start,
    status: 'scheduled',
    started_at: null,
    stopped_at: null,
    auto_stop_deadline: null,
    link_status: 'none',
    link_attempts: 0,
    link_last_error: null,
    link_battles_completed_at: null,
    ...overrides,
  };
}

function seat(n: number, role: string, build: string, userId: number | null): EventRosterSeat {
  return {
    key: `party:1:build:${n}:1`,
    party_id: 1,
    party_name: null,
    party_position: 1,
    party_number: 1,
    position: n,
    build_id: n,
    build_name: build,
    build_version: 1,
    role,
    weapon_key: null,
    participant:
      userId === null
        ? null
        : {
            user_id: userId,
            username: `user${userId}`,
            discord_id: null,
            primary_build_id: n,
            primary_build_name: build,
            secondary_build_id: null,
            secondary_build_name: null,
            weapons: [],
          },
  };
}

function roster(eventId: number, seats: EventRosterSeat[]): EventRosterView {
  return { event_id: eventId, roster_version: 1, active_comp_id: 7, parties: [], seats, bench: [] };
}

function page(items: EventView[], totalPages = 1) {
  return { items, total_items: items.length, total_pages: totalPages, current_page: 1, limit: 20 };
}

describe('Events', () => {
  let fixture: ComponentFixture<Events>;
  let component: Events;
  let currentUserId: number;
  let currentPermissions: Set<string>;
  let showModalDescriptor: PropertyDescriptor | undefined;

  const mine = event({ id: 1, title: 'Lady Kite', start_time_utc: at(1), call_to_arms: true });
  const open = event({ id: 2, title: 'Castle defence', start_time_utc: at(26) });
  const full = event({ id: 3, title: 'Hellgate 10v10', start_time_utc: at(27) });
  const flash = event({ id: 4, title: 'Flash ZvZ', start_time_utc: at(28), event_kind: 'flash', comp_id: null, comp_name: null });
  const live = event({ id: 5, title: 'Live roam', start_time_utc: at(-1), status: 'live' });
  const cancelled = event({ id: 6, title: 'Called off', start_time_utc: at(50), status: 'cancelled', created_by: 100 });
  const ownPosted = event({ id: 8, title: 'My own gank', start_time_utc: at(52), created_by: 100 });
  const pastStopped = event({ id: 10, title: 'Yesterday ZvZ', start_time_utc: at(-30), status: 'stopped' });
  const pastStillScheduled = event({ id: 11, title: 'Never started', start_time_utc: at(-5) });
  const archived = event({ id: 12, title: 'Old archived', start_time_utc: at(-200), status: 'stopped', archived_at: at(-100), created_by: 100 });

  const rosters: Record<number, EventRosterView> = {
    1: roster(1, [seat(1, 'tank', 'Earthrune Staff', 100), seat(2, 'healer', 'Hallowfall', null)]),
    2: roster(2, [seat(1, 'tank', 'Mace', null), seat(2, 'healer', 'Holy', null), seat(3, 'healer', 'Holy', null), seat(4, 'dps', 'Spear', 300)]),
    3: roster(3, [seat(1, 'dps', 'Spear', 300), seat(2, 'dps', 'Spear', 301)]),
    5: roster(5, [seat(1, 'support', 'Locus', 302)]),
    8: roster(8, [seat(1, 'tank', 'Mace', null)]),
  };

  const get = vi.fn((path: string, params?: Record<string, unknown>) => {
    if (path === 'api/events') {
      if (params?.['archived'] === 'true') return of(page([archived]));
      if (params?.['date_to']) {
        return of(page(params['page'] === 2 ? [event({ id: 13, title: 'Older run', start_time_utc: at(-80), status: 'auto_stopped' })] : [pastStillScheduled, pastStopped], 2));
      }
      switch (params?.['status']) {
        case 'live':
          return of(page([live]));
        case 'scheduled':
          return of(page([mine, open, full, flash, ownPosted]));
        case 'cancelled':
          return of(page([cancelled]));
      }
      return of(page([]));
    }
    const rosterMatch = /^api\/events\/(\d+)\/roster$/.exec(path);
    if (rosterMatch) {
      return of(rosters[Number(rosterMatch[1])] ?? roster(Number(rosterMatch[1]), []));
    }
    return of([]);
  });
  const post = vi.fn((..._args: unknown[]) => of({}));

  const mockAuthService = {
    hasPermission: vi.fn((permission: string) => currentPermissions.has(permission)),
    profile: () => ({ tenant_kind: 'guild', user_id: currentUserId, username: 'Galvdon' }),
  };

  async function render(): Promise<void> {
    fixture = TestBed.createComponent(Events);
    component = fixture.componentInstance;
    await component.load();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function row(id: number): HTMLElement | null {
    return fixture.nativeElement.querySelector(`[data-event-id="${id}"]`);
  }

  beforeEach(async () => {
    showModalDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = true;
      },
    });
    get.mockClear();
    post.mockClear();
    currentUserId = 100;
    currentPermissions = new Set(['events.create']);
    await TestBed.configureTestingModule({
      imports: [Events],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: { get, post } },
        { provide: AuthService, useValue: mockAuthService },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        TranslateService,
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    if (showModalDescriptor) {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModalDescriptor);
    } else {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    }
  });

  it('loads live, scheduled and future cancelled events, soonest first, grouped by day', async () => {
    await render();
    const listCalls = get.mock.calls.filter(([path]) => path === 'api/events').map(([, params]) => params);
    expect(listCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'live', sort: 'start_time_utc', order: 'asc' }),
        expect.objectContaining({ status: 'scheduled', sort: 'start_time_utc', order: 'asc' }),
        expect.objectContaining({ status: 'cancelled', date_from: expect.any(String) }),
      ]),
    );

    const ids = [...fixture.nativeElement.querySelectorAll('[data-event-id]')].map((el: Element) =>
      Number(el.getAttribute('data-event-id')),
    );
    expect(ids).toEqual([5, 1, 2, 3, 4, 6, 8]);

    const headings = [...fixture.nativeElement.querySelectorAll('.ev-day__label')].map((el: Element) =>
      el.textContent?.trim(),
    );
    expect(headings.length).toBeGreaterThanOrEqual(3);
    expect(fixture.nativeElement.querySelectorAll('h1').length).toBe(1);
  });

  it('shows the member’s own spot with what to bring', async () => {
    await render();
    const text = row(1)?.textContent ?? '';
    expect(text).toContain("You're in");
    expect(text).toContain('Tank · Earthrune Staff');
    expect(row(1)?.classList).toContain('ev-row--mine');
    const action = row(1)?.querySelector<HTMLAnchorElement>('.ev-row__actions a');
    expect(action?.textContent?.trim()).toBe('What to bring');
    expect(action?.getAttribute('href')).toBe('/events/1');
    expect(text).toContain('Call to arms');
  });

  it('lists open seats per role and the fill, with Sign up', async () => {
    await render();
    const needs = [...(row(2)?.querySelectorAll('.ev-need') ?? [])].map((el) => el.textContent?.trim());
    expect(needs).toEqual(['1 Tank', '2 Healer']);
    expect(row(2)?.textContent).toContain('1 of 4 going');
    const action = row(2)?.querySelector<HTMLAnchorElement>('.ev-row__actions a');
    expect(action?.textContent?.trim()).toBe('Sign up');
    expect(action?.classList).toContain('btn--primary');
  });

  it('marks a full event and offers the waiting list', async () => {
    await render();
    expect(row(3)?.textContent).toContain('Full');
    expect(row(3)?.textContent).toContain('2 of 2 going');
    expect(row(3)?.classList).toContain('ev-row--dim');
    expect(row(3)?.querySelector('.ev-row__actions a')?.textContent?.trim()).toBe('Waitlist');
  });

  it('points flash masses to Discord without loading their roster', async () => {
    await render();
    expect(row(4)?.textContent).toContain('Sign-up happens in Discord');
    expect(get.mock.calls.some(([path]) => path === 'api/events/4/roster')).toBe(false);
    expect(get.mock.calls.some(([path]) => path === 'api/events/6/roster')).toBe(false);
  });

  it('filters My events to events the member is in or posted', async () => {
    await render();
    (component as any).setView('mine');
    await settle();
    const ids = [...fixture.nativeElement.querySelectorAll('[data-event-id]')].map((el: Element) =>
      Number(el.getAttribute('data-event-id')),
    );
    expect(ids).toEqual([1, 6, 8]);
  });

  it('loads past events newest first, drops still-open ones and pages with Load more', async () => {
    await render();
    get.mockClear();
    (component as any).setView('past');
    await settle();
    expect(get).toHaveBeenCalledWith(
      'api/events',
      expect.objectContaining({ page: 1, order: 'desc', date_to: expect.any(String) }),
    );
    expect(row(10)).not.toBeNull();
    expect(row(11)).toBeNull();
    expect(row(10)?.textContent).toContain('Stopped');
    expect(fixture.nativeElement.querySelector('#events-search')).not.toBeNull();

    const more = [...fixture.nativeElement.querySelectorAll('.ev-more button')][0] as HTMLButtonElement;
    more.click();
    await settle();
    expect(get).toHaveBeenCalledWith('api/events', expect.objectContaining({ page: 2 }));
    expect(row(13)).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.ev-more')).toBeNull();
  });

  it('reaches the archive from the header menu and restores from the row menu', async () => {
    await render();
    (component as any).onHeaderMenu('archived');
    await settle();
    expect(get).toHaveBeenCalledWith('api/events', expect.objectContaining({ archived: 'true' }));
    expect(row(12)?.textContent).toContain('Archived');

    (component as any).onRowMenu(archived, 'unarchive');
    await settle();
    expect(post).toHaveBeenCalledWith('api/events/12/unarchive', {});
  });

  it('archives through the row menu after a confirmation', async () => {
    await render();
    expect(row(8)?.querySelector('app-menu')).not.toBeNull();
    expect(row(2)?.querySelector('app-menu')).toBeNull();
    (component as any).onRowMenu(ownPosted, 'archive');
    fixture.detectChanges();
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(
      (button) => button.textContent?.trim() === 'Archive',
    );
    confirm?.click();
    await settle();
    expect(post).toHaveBeenCalledWith('api/events/8/archive', {});
  });

  it('lets the creator reopen a cancelled event', async () => {
    await render();
    const reopen = row(6)?.querySelector<HTMLButtonElement>('.ev-row__actions button');
    expect(reopen?.textContent?.trim()).toBe('Reopen');
    reopen?.click();
    fixture.detectChanges();
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(
      (button) => button.textContent?.trim() === 'Reopen',
    );
    confirm?.click();
    await settle();
    expect(post).toHaveBeenCalledWith('api/events/6/uncancel', {});
  });

  it('links New event to the posting page only for members who can create', async () => {
    await render();
    const link = fixture.nativeElement.querySelector('a.btn--primary[href="/events/new"]');
    expect(link?.textContent).toContain('New event');
    fixture.destroy();

    currentPermissions = new Set();
    await render();
    expect(fixture.nativeElement.querySelector('a[href="/events/new"]')).toBeNull();
  });

  it('keeps the view in the URL', async () => {
    await render();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    (component as any).setView('past');
    expect(navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ queryParams: { view: 'past', search: null }, replaceUrl: true }),
    );
  });
});
