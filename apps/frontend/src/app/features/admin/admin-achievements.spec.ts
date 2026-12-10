import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { AchievementDefinition } from '../../shared/components/profile-achievements/achievement-format';
import { AdminAchievements } from './admin-achievements';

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

function def(overrides: Partial<AchievementDefinition>): AchievementDefinition {
  return {
    id: 1,
    key: 'slayer_1',
    name: 'Slayer I',
    category: 'combat',
    tier: 1,
    scope: 'permanent',
    kind: 'auto',
    metric: 'lifetime_kills',
    threshold: 100,
    xp_reward: 25,
    hidden: false,
    repeatable: false,
    announce: false,
    holders: 3,
    rarity_percent: 12.5,
    ...overrides,
  };
}

const CATALOG: AchievementDefinition[] = [
  def({ id: 1 }),
  def({
    id: 2,
    key: 'castle_taker',
    name: 'Castle Taker',
    category: 'conquest',
    tier: null,
    kind: 'manual',
    metric: null,
    threshold: null,
    xp_reward: 100,
    announce: true,
  }),
  def({
    id: 3,
    key: 'season_champion',
    name: 'Champion',
    category: 'leaderboard',
    scope: 'seasonal',
    metric: 'season_final_rank',
    threshold: 1,
    xp_reward: 0,
  }),
  def({ id: 4, key: 'old', name: 'Retired one', archived_at: '2026-10-01T00:00:00Z' }),
];

describe('AdminAchievements', () => {
  let fixture: ComponentFixture<AdminAchievements>;
  let get: ReturnType<typeof vi.fn>;
  let post: ReturnType<typeof vi.fn>;
  let patch: ReturnType<typeof vi.fn>;
  let permissions: string[];

  async function render(): Promise<HTMLElement> {
    fixture = TestBed.createComponent(AdminAchievements);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(async () => {
    stubDialogApi();
    permissions = ['achievements.grant', 'achievements.manage'];
    get = vi.fn().mockReturnValue(of(CATALOG));
    post = vi.fn().mockImplementation((path: string) => {
      if (path === 'api/progression/achievements/evaluate') {
        return of({ unlocked: 4, backfilled: 120, xp_awarded: 300 });
      }
      return of(def({ id: 9, key: 'new_one', name: 'New one', kind: 'manual', metric: null }));
    });
    patch = vi.fn().mockImplementation((_path: string, body: { archived?: boolean }) =>
      of({ ...CATALOG[0], archived_at: body.archived ? '2026-11-30T00:00:00Z' : null }),
    );

    await TestBed.configureTestingModule({
      imports: [AdminAchievements],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        TranslateService,
        { provide: ApiService, useValue: { get, post, patch } },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        {
          provide: AuthService,
          useValue: {
            profile: () => ({ user_id: 7 }),
            hasPermission: (permission: string) => permissions.includes(permission),
          },
        },
      ],
    }).compileComponents();
    TestBed.inject(TranslateService).use('en');
  });

  it('lists the active catalog with readable rules and flags', async () => {
    const root = await render();
    expect(get).toHaveBeenCalledWith('api/progression/achievements/definitions', { include_archived: true });
    const text = root.textContent ?? '';
    expect(text).toContain('Slayer I');
    expect(text).toContain('Kills (lifetime) ≥ 100');
    expect(text).toContain('Granted by an officer');
    expect(text).toContain('Finishes the season in the top 1');
    expect(text).toContain('Title only');
    expect(text).toContain('Announced');
    expect(text).not.toContain('Retired one');
  });

  it('shows retired definitions only with the filter on', async () => {
    const root = await render();
    const toggle = root.querySelector('#achv-filter-archived') as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(root.textContent).toContain('Retired one');
  });

  it('runs the evaluator and shows its summary', async () => {
    const root = await render();
    const button = Array.from(root.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Evaluate now'),
    ) as HTMLButtonElement;
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(post).toHaveBeenCalledWith('api/progression/achievements/evaluate');
    const summary = root.querySelector('[data-testid="achievements-evaluation"]') as HTMLElement;
    expect(summary.textContent).toContain('120');
    expect(summary.textContent).toContain('300');
    expect(summary.textContent).toContain('First run of a definition, no XP');
  });

  it('hides catalog editing and evaluation from officers who can only grant', async () => {
    permissions = ['achievements.grant'];
    const root = await render();
    expect(root.textContent).not.toContain('New achievement');
    expect(root.textContent).not.toContain('Evaluate now');
    expect(root.textContent).toContain('Grant manually');
  });

  it('shows each definition as a card with its type and how many members hold it', async () => {
    const root = await render();
    const cards = root.querySelectorAll('.act-tile');
    expect(cards).toHaveLength(3);
    const manual = Array.from(cards).find((card) => card.textContent?.includes('Castle Taker')) as HTMLElement;
    expect(manual.textContent).toContain('Manual');
    // formatRarity drops decimals at 10% and above.
    expect(manual.textContent).toContain('13% have it (3)');
    expect(manual.textContent).toContain('+100 XP');
  });

  it('offers only manual, non-title definitions in the grant dialog and refuses a self-grant', async () => {
    const root = await render();
    (Array.from(root.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Grant manually'),
    ) as HTMLButtonElement).click();
    fixture.detectChanges();
    const page = fixture.componentInstance as unknown as {
      grantOptions(): { id: string }[];
      grantUserId: { set(value: string): void };
      grantDefinitionId: { set(value: string): void };
      grantReason: { set(value: string): void };
    };
    expect(page.grantOptions().map((option) => option.id)).toEqual(['2']);

    page.grantUserId.set('7');
    page.grantDefinitionId.set('2');
    page.grantReason.set('Took the castle');
    fixture.detectChanges();
    const form = document.querySelector('#achv-grant-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(post).not.toHaveBeenCalled();
    expect(form.textContent).toContain('You cannot grant an achievement to yourself.');

    page.grantUserId.set('42');
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(post).toHaveBeenCalledWith('api/progression/achievements/grants', {
      user_id: 42,
      definition_id: 2,
      reason: 'Took the castle',
    });
  });

  it('creates a definition from the editor', async () => {
    const root = await render();
    const create = Array.from(root.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('New achievement'),
    ) as HTMLButtonElement;
    create.click();
    fixture.detectChanges();

    const form = document.querySelector('#achv-definition-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(post).not.toHaveBeenCalled();
    expect(form.textContent).toContain('Use 1–48 lowercase letters, digits, or _.');

    const page = fixture.componentInstance as unknown as {
      patchDraft(patch: Record<string, unknown>): void;
    };
    page.patchDraft({ key: 'new_one', name: 'New one', category: 'recognition', xpReward: '50' });
    fixture.detectChanges();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(post).toHaveBeenCalledWith(
      'api/progression/achievements/definitions',
      expect.objectContaining({ key: 'new_one', kind: 'manual', metric: null, xp_reward: 50 }),
    );
  });

  it('retires a definition from the row menu', async () => {
    await render();
    const page = fixture.componentInstance as unknown as {
      onRowAction(row: AchievementDefinition, action: string): void;
    };
    page.onRowAction(CATALOG[0], 'archive');
    await fixture.whenStable();
    expect(patch).toHaveBeenCalledWith('api/progression/achievements/definitions/1', { archived: true });
  });
});
