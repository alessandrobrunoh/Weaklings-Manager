import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AdminProgression } from './admin-progression';

const settings = {
  xp_base: 100,
  xp_exponent: 1.5,
  max_level: 50,
  xp_message: 1,
  xp_event_create: 25,
  xp_fight_attendance: 10,
  xp_event_complete: 15,
  xp_vod: 40,
  message_cooldown_secs: 60,
  message_min_chars: 2,
  warn_threshold: 3,
  vod_forum_channel_id: null,
  message_channel_deny_list: [],
  level_preview: [],
  discord_achievements_channel_id: null,
  guild_ranks: [{ name: 'Recruit', min_level: 1, min_xp: 0, discord_role_id: null }],
};

const DAY = 86_400_000;

/** One running season (it started yesterday) and one that ended last year. */
const seasons = [
  {
    id: 7,
    name: 'Winter',
    starts_at: new Date(Date.now() - DAY).toISOString(),
    ends_at: new Date(Date.now() + 30 * DAY).toISOString(),
    is_active: true,
  },
  {
    id: 3,
    name: 'Autumn',
    starts_at: new Date(Date.now() - 400 * DAY).toISOString(),
    ends_at: new Date(Date.now() - 300 * DAY).toISOString(),
    is_active: false,
  },
];

function stubDialogApi(): void {
  if (typeof HTMLDialogElement === 'undefined') return;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

function buttonWithText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((button) => button.textContent?.includes(text));
}

interface Harness {
  fixture: ComponentFixture<AdminProgression>;
  api: {
    get: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
  };
  toasts: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
  };
}

async function render(permissions: readonly string[]): Promise<Harness> {
  stubDialogApi();
  const api = {
    get: vi.fn((url: string) =>
      of(
        url === 'api/progression/settings'
          ? settings
          : url === 'api/progression/seasons'
            ? seasons
            : [],
      ),
    ),
    put: vi.fn(() => of(settings)),
    post: vi.fn(() =>
      of({
        season_id: 7,
        accounts: 12,
        xp_entries: 340,
        deliveries: 4,
        inventory_items: 5,
        achievements: 2,
        buffs_revoked: 1,
        restarted: true,
      }),
    ),
  };
  const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  await TestBed.configureTestingModule({
    imports: [AdminProgression],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: api },
      { provide: ToastService, useValue: toasts },
      {
        provide: AuthService,
        useValue: { hasPermission: (key: string) => permissions.includes(key) },
      },
      {
        provide: TranslateService,
        useValue: { t: (key: string) => key, language: () => 'en', locale: () => 'en-US' },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(AdminProgression);
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, api, toasts };
}

describe('AdminProgression season reset', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('hides the reset action without progression.settings.edit', async () => {
    const { fixture } = await render([]);
    const panel = (fixture.nativeElement as HTMLElement).querySelector(
      '#progression-seasons',
    ) as HTMLElement;
    expect(buttonWithText(panel, 'admin.progression.seasonReset')).toBeUndefined();
  });

  it('explains what is wiped, asks for the season name and resets a running season', async () => {
    const { fixture, api, toasts } = await render(['progression.settings.edit']);
    const compiled = fixture.nativeElement as HTMLElement;
    const panel = compiled.querySelector('#progression-seasons') as HTMLElement;
    const resetButtons = [...panel.querySelectorAll('button')].filter((button) =>
      button.textContent?.includes('admin.progression.seasonReset'),
    );
    // Every season can be reset, the running one included.
    expect(resetButtons).toHaveLength(2);
    expect(resetButtons[0].getAttribute('aria-label')).toBe('admin.progression.seasonResetNamed');
    resetButtons[0].click();
    fixture.detectChanges();

    const form = compiled.querySelector<HTMLFormElement>('#season-reset-form');
    expect(form).not.toBeNull();
    const text = form?.textContent ?? '';
    expect(text).toContain('admin.progression.seasonResetWipeXp');
    expect(text).toContain('admin.progression.seasonResetWipeClaims');
    expect(text).toContain('admin.progression.seasonResetWipeAchievements');
    expect(text).toContain('admin.progression.seasonResetWipeBuffs');
    expect(text).toContain('admin.progression.seasonResetKeepRewards');
    expect(text).toContain('admin.progression.seasonResetKeepSilver');
    expect(text).toContain('admin.progression.seasonResetRestart');

    const confirm = compiled.querySelector<HTMLButtonElement>('button[form="season-reset-form"]');
    expect(confirm?.disabled).toBe(true);

    const input = form?.querySelector<HTMLInputElement>('input') as HTMLInputElement;
    input.value = 'Wint';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(confirm?.disabled).toBe(true);
    // A submit before the name matches does nothing.
    form?.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(api.post).not.toHaveBeenCalled();

    input.value = 'Winter';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(confirm?.disabled).toBe(false);

    const seasonLoads = api.get.mock.calls.filter(
      (call) => call[0] === 'api/progression/seasons',
    ).length;
    form?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.post).toHaveBeenCalledWith('api/progression/seasons/7/reset', {});
    expect(toasts.success).toHaveBeenCalledWith('admin.progression.seasonResetRestarted');
    expect(api.get.mock.calls.filter((call) => call[0] === 'api/progression/seasons').length).toBe(
      seasonLoads + 1,
    );
    expect(compiled.querySelector('#season-reset-form')).toBeNull();
  });

  it('does not announce a restart for a season that already ended', async () => {
    const { fixture } = await render(['progression.settings.edit']);
    const compiled = fixture.nativeElement as HTMLElement;
    const panel = compiled.querySelector('#progression-seasons') as HTMLElement;
    const resetButtons = [...panel.querySelectorAll('button')].filter((button) =>
      button.textContent?.includes('admin.progression.seasonReset'),
    );
    resetButtons[1].click();
    fixture.detectChanges();
    const form = compiled.querySelector<HTMLFormElement>('#season-reset-form');
    expect(form?.textContent).not.toContain('admin.progression.seasonResetRestart');
  });
});
