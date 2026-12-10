import { provideZonelessChangeDetection, type Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { Profile } from './profile';
import { profileTabTarget } from './profile-routes';
import { Settings } from './settings';
import { WhatIPlay, nextProficiency } from './what-i-play';

const metrics = {
  most_played_build: null,
  events_attended: 18,
  total_estimated_loss: 0,
  top_estimated_loss: 0,
  events_total: 20,
  attendance_rate: 84,
  attendance_streak: 0,
  next_event_title: null,
  next_event_at: null,
  battles_fought: 0,
  kills: 0,
  deaths: 0,
  kill_fame: 0,
  regears_claimed: 0,
  regears_pending: 0,
  regears_approved: 0,
  regear_silver: 0,
  splits_joined: 0,
  split_earnings: 0,
};

function apiGetMock(weapons: unknown[] = []) {
  return vi.fn().mockImplementation((path: string) => {
    switch (path) {
      case 'api/bank/balance':
        return of({ user_id: 7, pending_total: 0, pending_count: 0, requested_total: 0, requested_count: 0 });
      case 'api/bank/transactions':
      case 'api/battles/me':
        return of({ items: [], total_items: 0, total_pages: 0, current_page: 1, limit: 50 });
      case 'api/albion/link/me':
        return of({ linked: true, albion_player_name: 'Galvdon' });
      case 'api/users/me/metrics':
        return of(metrics);
      case 'api/regear/me/summary':
      case 'api/progression/me':
        return of(null);
      case 'api/users/me/weapons':
        return of(weapons);
      case 'api/progression/achievements/users/7':
        return of({ user_id: 7, earned: [], showcase: [], progress: [], catalog_size: 0 });
      default:
        return of({ items: [], total_items: 0, total_pages: 0, current_page: 1, limit: 10 });
    }
  });
}

async function mount<T>(
  component: Type<T>,
  apiGet = apiGetMock(),
  apiPut = vi.fn(),
): Promise<ComponentFixture<T>> {
  await TestBed.configureTestingModule({
    imports: [component],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      TranslateService,
      { provide: ApiService, useValue: { get: apiGet, put: apiPut, post: vi.fn(), delete: vi.fn() } },
      {
        provide: AuthService,
        useValue: {
          profile: vi.fn().mockReturnValue({
            id: '1',
            username: 'Galvdon',
            avatar: null,
            email: null,
            user_id: 7,
            roles: ['Member'],
            highest_role: 'Member',
            is_superadmin: false,
            is_platform_admin: false,
            permissions: [],
          }),
          hasPermission: vi.fn().mockReturnValue(false),
        },
      },
      {
        provide: AlbionCatalogService,
        useValue: {
          load: vi.fn().mockResolvedValue([
            {
              id: 1,
              name: 'Bow',
              tier: 'T8',
              type: 'weapon',
              category_id: null,
              subcategory_id: null,
              identifier: 'T8_2H_BOW',
              icon: null,
            },
          ]),
        },
      },
    ],
  }).compileComponents();

  TestBed.inject(TranslateService).use('en');
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  await fixture.whenStable();
  return fixture;
}

async function settle(fixture: ComponentFixture<unknown>, predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    if (predicate()) return;
  }
  throw new Error(`view did not settle: ${fixture.nativeElement.textContent}`);
}

afterEach(() => TestBed.resetTestingModule());

describe('profile tab redirects', () => {
  it('sends the old ?tab= links to the new pages', () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const router = TestBed.inject(Router);
    const url = (tab: string | null) => {
      const tree = profileTabTarget(router, tab);
      return tree ? router.serializeUrl(tree) : null;
    };

    expect(url('weapons')).toBe('/profile/weapons');
    expect(url('settings')).toBe('/settings');
    expect(url('ledgers')).toBe('/profile#ledgers');
    expect(url('battles')).toBe('/profile#battles');
    expect(url(null)).toBeNull();
  });
});

describe('Settings', () => {
  it('groups the page into account, appearance and language sections', async () => {
    const fixture = await mount(Settings);
    await settle(fixture, () => fixture.nativeElement.querySelector('#settings-account-title') !== null);

    const headings = [...fixture.nativeElement.querySelectorAll('h2')].map((heading) =>
      (heading as HTMLElement).textContent?.trim(),
    );
    expect(headings).toEqual(['Account', 'Appearance', 'Language']);
    expect(fixture.nativeElement.textContent).toContain('Galvdon');
    expect(fixture.nativeElement.querySelector('h1')?.textContent).toContain('Settings');
  });

  it('links the profile tabs to the three pages', async () => {
    const fixture = await mount(Settings);
    const links = [...fixture.nativeElement.querySelectorAll('app-profile-header a')].map((a) =>
      (a as HTMLAnchorElement).getAttribute('href'),
    );
    expect(links).toEqual(['/profile', '/profile/weapons', '/settings']);
  });
});

describe('Profile', () => {
  it('shows the member name as the page heading with the headline stats', async () => {
    const fixture = await mount(Profile);
    await settle(fixture, () => fixture.nativeElement.querySelector('#ledgers') !== null);

    expect(fixture.nativeElement.querySelector('h1')?.textContent).toContain('Galvdon');
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('84%');
    expect(text).toContain('Plays as Galvdon');
    expect(fixture.nativeElement.querySelector('#battles')).not.toBeNull();
  });
});

describe('What I play', () => {
  it('cycles none, can play, main and back', () => {
    expect(nextProficiency(null)).toBe('basic');
    expect(nextProficiency('basic')).toBe('main');
    expect(nextProficiency('main')).toBeNull();
  });

  it('marks a weapon on tap and saves the list on its own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const apiPut = vi.fn().mockReturnValue(
        of([
          {
            weapon_key: 'weapon:2H_BOW',
            weapon_name: 'Bow',
            proficiency: 'basic',
            locked: false,
            certified: false,
            certified_by_user_id: null,
            certified_by_name: null,
            certified_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
        ]),
      );
      const fixture = await mount(WhatIPlay, apiGetMock(), apiPut);
      await settle(fixture, () => fixture.nativeElement.querySelector('.tile') !== null);

      (fixture.nativeElement.querySelector('.tile') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.tile--basic')).not.toBeNull();

      await vi.advanceTimersByTimeAsync(700);
      expect(apiPut).toHaveBeenCalledWith('api/users/me/weapons', {
        weapons: [{ weapon_key: 'weapon:2H_BOW', proficiency: 'basic' }],
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
