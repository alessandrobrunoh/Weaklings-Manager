import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../../core/services/api.service';
import { AuthService } from '../../../core/services/auth.service';
import { ToastService } from '../../../core/services/toast.service';
import { TranslateService } from '../../../core/services/translate.service';
import type { ProfileAchievements as ProfileData, UserAchievement } from './achievement-format';
import { ProfileAchievements } from './profile-achievements';

function stubDialogApi(): void {
  if (typeof HTMLDialogElement === 'undefined') return;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

function unlock(overrides: Partial<UserAchievement>): UserAchievement {
  return {
    id: 1,
    definition_id: 1,
    key: 'slayer_2',
    name: 'Slayer II',
    category: 'combat',
    tier: 2,
    scope: 'permanent',
    kind: 'auto',
    earned_at: '2026-11-20T10:00:00Z',
    source: 'auto',
    xp_awarded: 50,
    rarity_percent: 4.2,
    ...overrides,
  };
}

const PROFILE: ProfileData = {
  user_id: 42,
  earned: [
    unlock({ id: 11, definition_id: 1 }),
    unlock({
      id: 12,
      definition_id: 2,
      key: 'first_blood',
      name: 'First Blood',
      tier: null,
      source: 'backfill',
      xp_awarded: 0,
      rarity_percent: 60,
    }),
    unlock({
      id: 13,
      definition_id: 3,
      key: 'mvp_week',
      name: 'MVP of the Week',
      kind: 'manual',
      scope: 'seasonal',
      season_name: 'Season 4',
      source: 'manual',
      granted_by: 'Officer',
      reason: 'Castle defence',
      xp_awarded: 100,
      tier: null,
      rarity_percent: 1,
    }),
  ],
  showcase: [unlock({ id: 13, name: 'MVP of the Week', tier: null }), unlock({ id: 11 })],
  progress: [
    {
      definition_id: 9,
      key: 'slayer_3',
      name: 'Slayer III',
      category: 'combat',
      tier: 3,
      scope: 'permanent',
      xp_reward: 150,
      current: 640,
      threshold: 1000,
    },
  ],
  catalog_size: 48,
};

describe('ProfileAchievements', () => {
  let fixture: ComponentFixture<ProfileAchievements>;
  let get: ReturnType<typeof vi.fn>;
  let post: ReturnType<typeof vi.fn>;
  let permissions: string[];
  let ownUserId: number;

  async function render(manageable: boolean, userId = 42): Promise<HTMLElement> {
    fixture = TestBed.createComponent(ProfileAchievements);
    fixture.componentRef.setInput('userId', userId);
    fixture.componentRef.setInput('manageable', manageable);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(async () => {
    stubDialogApi();
    permissions = [];
    ownUserId = 7;
    get = vi.fn().mockImplementation((path: string) => {
      if (path === 'api/progression/achievements/definitions') {
        return of([
          {
            id: 3,
            key: 'mvp_week',
            name: 'MVP of the Week',
            category: 'recognition',
            scope: 'seasonal',
            kind: 'manual',
            xp_reward: 100,
            hidden: false,
            repeatable: true,
            announce: false,
            holders: 1,
            rarity_percent: 1,
          },
        ]);
      }
      return of(PROFILE);
    });
    post = vi.fn().mockReturnValue(of(true));

    await TestBed.configureTestingModule({
      imports: [ProfileAchievements],
      providers: [
        provideZonelessChangeDetection(),
        TranslateService,
        { provide: ApiService, useValue: { get, post } },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        {
          provide: AuthService,
          useValue: {
            profile: () => ({ user_id: ownUserId }),
            hasPermission: (permission: string) => permissions.includes(permission),
          },
        },
      ],
    }).compileComponents();
    TestBed.inject(TranslateService).use('en');
  });

  it('shows the count, the showcase, the earned grid and the next tiers', async () => {
    const root = await render(false);
    expect(get).toHaveBeenCalledWith('api/progression/achievements/users/42');
    expect(root.querySelector('[data-testid="achievements-count"]')?.textContent).toContain('3 / 48 unlocked');
    expect(root.querySelectorAll('[data-testid="achievements-showcase"] li')).toHaveLength(2);

    const earned = root.querySelector('[data-testid="achievements-earned"]') as HTMLElement;
    expect(earned.querySelectorAll('li')).toHaveLength(3);
    expect(earned.textContent).toContain('+50 XP');
    expect(earned.textContent).toContain('Retroactive, no XP');
    expect(earned.textContent).toContain('Seasonal: Season 4');
    expect(earned.textContent).toContain('Permanent');
    expect(earned.textContent).toContain('4.2% of members');
    expect(earned.textContent).toContain('Granted by Officer');
    expect(earned.textContent).toContain('Reason: Castle defence');

    const progress = root.querySelector('[data-testid="achievements-progress"]') as HTMLElement;
    expect(progress.textContent).toContain('Slayer III');
    expect(progress.textContent).toContain('640 / 1,000');
    expect(progress.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('640');
  });

  it('offers no grant or revoke without the permission', async () => {
    const root = await render(true);
    expect(root.textContent).not.toContain('Grant achievement');
    expect(root.textContent).not.toContain('Revoke');
  });

  it('never offers grant or revoke on the viewer’s own profile', async () => {
    permissions = ['achievements.grant'];
    ownUserId = 42;
    const root = await render(true);
    expect(root.textContent).not.toContain('Grant achievement');
  });

  it('revokes an unlock with a reason after confirming', async () => {
    permissions = ['achievements.grant'];
    const root = await render(true);
    const revoke = root.querySelector('button[aria-label="Revoke Slayer II"]') as HTMLButtonElement;
    expect(revoke).toBeTruthy();
    revoke.click();
    fixture.detectChanges();

    const form = document.querySelector('form[id$="-revoke-form"]') as HTMLFormElement;
    expect(form).toBeTruthy();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(post).not.toHaveBeenCalled();
    expect(form.textContent).toContain('Enter a reason.');

    const reason = form.querySelector('textarea') as HTMLTextAreaElement;
    reason.value = 'Duplicate account';
    reason.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(post).toHaveBeenCalledWith('api/progression/achievements/grants/11/revoke', {
      reason: 'Duplicate account',
    });
  });

  it('grants a manual achievement with the catalog XP and a reason', async () => {
    permissions = ['achievements.grant'];
    const root = await render(true);
    const grant = Array.from(root.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Grant achievement'),
    ) as HTMLButtonElement;
    grant.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(get).toHaveBeenCalledWith('api/progression/achievements/definitions');

    const component = fixture.componentInstance as unknown as {
      grantDefinitionId: { set(value: string): void };
      grantReason: { set(value: string): void };
    };
    component.grantDefinitionId.set('3');
    component.grantReason.set('MVP of the castle fight');
    fixture.detectChanges();
    const form = document.querySelector('form[id$="-grant-form"]') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(post).toHaveBeenCalledWith('api/progression/achievements/grants', {
      user_id: 42,
      definition_id: 3,
      reason: 'MVP of the castle fight',
    });
  });

  it('shows the empty state when nothing is earned or in progress', async () => {
    get.mockReturnValue(of({ user_id: 42, earned: [], showcase: [], progress: [], catalog_size: 10 }));
    const root = await render(false);
    expect(root.textContent).toContain('No achievements yet.');
    expect(root.textContent).toContain('0 / 10 unlocked');
  });
});
