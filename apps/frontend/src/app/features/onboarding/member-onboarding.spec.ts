import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { AlbionLinkStatus, DiscordUserProfile, EventView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { MemberOnboarding, tryableEvents, visibleSteps } from './member-onboarding';

function profile(features: string[]): DiscordUserProfile {
  return {
    id: '1',
    username: 'newbie',
    avatar: null,
    email: null,
    user_id: 7,
    roles: [],
    highest_role: 'User',
    is_superadmin: false,
    is_platform_admin: false,
    permissions: [],
    tenant_id: 'guild',
    tenant_kind: 'guild',
    features,
    onboarding_pending: true,
  } as DiscordUserProfile;
}

function event(id: number, kind: 'organized' | 'flash' = 'organized'): EventView {
  return {
    id,
    title: `Event ${id}`,
    event_kind: kind,
    comp_id: kind === 'flash' ? null : 1,
    comp_name: kind === 'flash' ? null : 'Brawl comp',
    mass_time_utc: '2026-12-21T19:00:00Z',
  } as EventView;
}

async function render(options: { linked: boolean; features?: string[]; events?: EventView[] }) {
  const auth = {
    profile: signal<DiscordUserProfile | null>(
      profile(options.features ?? ['events', 'bank', 'comps']),
    ),
    setProfile: vi.fn(),
  };
  auth.setProfile.mockImplementation((next: DiscordUserProfile) => auth.profile.set(next));
  const link: AlbionLinkStatus = options.linked
    ? { linked: true, albion_player_name: 'Newbie' }
    : { linked: false };
  const api = {
    get: vi.fn((path: string) => {
      if (path === 'api/albion/link/me') return of(link);
      if (path === 'api/albion/search') {
        return of({ players: [{ id: 'p1', name: 'Newbie', guild_name: 'Weaklings' }] });
      }
      if (path === 'api/events') return of({ items: options.events ?? [] });
      if (path.endsWith('/signup-options')) return of({ is_already_registered: false });
      if (path === 'api/users/me/weapons') return of([]);
      return of(null);
    }),
    post: vi.fn((path: string) => {
      if (path === 'api/albion/link') return of({ linked: true, albion_player_name: 'Newbie' });
      if (path === 'api/users/me/onboarding') return of({ completed_at: '2026-12-20T10:00:00Z' });
      return of({});
    }),
    put: vi.fn(() => of([])),
    delete: vi.fn(() => of(null)),
  };
  const router = { navigateByUrl: vi.fn(() => Promise.resolve(true)) };
  await TestBed.configureTestingModule({
    imports: [MemberOnboarding],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: api },
      { provide: AuthService, useValue: auth },
      { provide: Router, useValue: router },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: AlbionCatalogService, useValue: { load: async () => [] } },
      {
        provide: TranslateService,
        useValue: {
          t: (key: string, params?: Record<string, unknown>) =>
            params ? `${key} ${JSON.stringify(params)}` : key,
          locale: () => 'en',
        },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(MemberOnboarding);
  await fixture.whenStable();
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const click = async (selector: string) => {
    el.querySelector<HTMLButtonElement>(selector)?.click();
    await settle();
  };
  return { fixture, el, api, auth, router, settle, click };
}

describe('visibleSteps', () => {
  it('drops the steps of modules the guild turned off', () => {
    expect(visibleSteps(['events']).map((step) => step.id)).toEqual([
      'name',
      'weapons',
      'events',
      'done',
    ]);
    expect(visibleSteps(['events', 'bank', 'comps'])).toHaveLength(6);
  });
});

describe('tryableEvents', () => {
  it('keeps organized events only, at most three', () => {
    const events = [event(1, 'flash'), event(2), event(3), event(4), event(5)];
    expect(tryableEvents(events).map((e) => e.id)).toEqual([2, 3, 4]);
  });
});

describe('MemberOnboarding', () => {
  it('asks an unlinked member for their character before going on', async () => {
    const { el, api, click, settle } = await render({ linked: false });
    const next = () => el.querySelector<HTMLButtonElement>('[data-testid="next"]');
    expect(next()?.disabled).toBe(true);

    const input = el.querySelector<HTMLInputElement>('#ob-name-search');
    if (input) {
      input.value = 'Newbie';
      input.dispatchEvent(new Event('input'));
    }
    el.querySelector<HTMLFormElement>('.ob-search')?.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true }),
    );
    await settle();
    expect(api.get).toHaveBeenCalledWith('api/albion/search', { q: 'Newbie' });

    await click('.ob-player');
    expect(api.post).toHaveBeenCalledWith('api/albion/link', {
      albion_player_id: 'p1',
      albion_player_name: 'Newbie',
    });
    expect(el.querySelector('[data-testid="linked"]')?.textContent).toContain('Newbie');
    expect(next()?.disabled).toBe(false);
  });

  it('signs up to an upcoming event as Fill on the events step', async () => {
    const { el, api, click } = await render({
      linked: true,
      events: [event(1, 'flash'), event(9)],
    });
    await click('[data-testid="next"]'); // weapons
    await click('[data-testid="next"]'); // events
    expect(el.textContent).toContain('Event 9');
    expect(el.textContent).not.toContain('Event 1');

    await click('[data-testid="join"]');
    expect(api.post).toHaveBeenCalledWith('api/events/9/participate', { build_ids: [] });
    expect(el.querySelector('[data-testid="joined"]')).not.toBeNull();
  });

  it('says so when no event is scheduled', async () => {
    const { el, click } = await render({ linked: true, events: [] });
    await click('[data-testid="next"]');
    await click('[data-testid="next"]');
    expect(el.querySelector('[data-testid="no-events"]')).not.toBeNull();
  });

  it('skipping stores the flag and closes the tutorial', async () => {
    const { el, api, auth, settle } = await render({ linked: true });
    Array.from(el.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('onboarding.skip'))
      ?.click();
    await settle();
    expect(api.post).toHaveBeenCalledWith('api/users/me/onboarding', {});
    expect(auth.profile()?.onboarding_pending).toBe(false);
  });

  it('opens the chosen page from the last step', async () => {
    const { el, router, click } = await render({ linked: true, features: [] });
    await click('[data-testid="next"]'); // weapons
    await click('[data-testid="next"]'); // done
    const goals = Array.from(el.querySelectorAll<HTMLButtonElement>('.ob-goal'));
    expect(goals.map((goal) => goal.textContent?.trim())).toEqual(['onboarding.goal.weapons']);
    goals[0].click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(router.navigateByUrl).toHaveBeenCalledWith('/profile/weapons');
  });
});
