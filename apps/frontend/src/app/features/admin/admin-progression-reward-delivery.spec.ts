import { provideZonelessChangeDetection, type Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AdminProgressionRewards } from './admin-progression-rewards';
import { AdminProgressionSeasonRewards } from './admin-progression-season-rewards';
import { defaultDelivery } from './progression-admin.models';

const ROLE_ID = '123456789012345678';

const season = {
  id: 5,
  name: 'Winter',
  starts_at: '2026-01-01T00:00:00Z',
  ends_at: '2026-03-01T00:00:00Z',
  is_active: false,
};

function passReward(overrides: Record<string, unknown>) {
  return {
    id: 1,
    season_id: 5,
    level: 3,
    title: 'Champion',
    description: null,
    kind: 'title',
    quantity: 1,
    automatic: false,
    delivery: 'manual',
    ...overrides,
  };
}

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

function radio(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) =>
    button.textContent?.includes(label),
  );
}

type Mock = ReturnType<typeof vi.fn>;

interface Harness<T> {
  fixture: ComponentFixture<T>;
  api: { get: Mock; post: Mock; put: Mock; delete: Mock };
  toasts: { success: Mock; error: Mock; info: Mock };
}

async function setup<T>(component: Type<T>, rows: unknown[]): Promise<Harness<T>> {
  stubDialogApi();
  const api = {
    get: vi.fn((url: string) => (url.endsWith('rewards') ? of(rows) : of([]))),
    post: vi.fn(() => of({})),
    put: vi.fn(() => of({})),
    delete: vi.fn(() => of(null)),
  };
  const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  await TestBed.configureTestingModule({
    imports: [component],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: api },
      { provide: ToastService, useValue: toasts },
      {
        provide: TranslateService,
        useValue: { t: (key: string) => key, language: () => 'en', locale: () => 'en-US' },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(component);
  fixture.componentRef.setInput('seasons', [season]);
  fixture.componentRef.setInput('seasonId', 5);
  fixture.componentRef.setInput('discordRoles', [{ id: ROLE_ID, name: 'Veteran' }]);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, api, toasts };
}

describe('defaultDelivery', () => {
  it('makes regears and silver automatic, a Discord role once picked, titles manual', () => {
    expect(defaultDelivery('regear')).toBe('automatic');
    expect(defaultDelivery('silver')).toBe('automatic');
    expect(defaultDelivery('title')).toBe('manual');
    expect(defaultDelivery('discord_role')).toBe('manual');
    expect(defaultDelivery('discord_role', ROLE_ID)).toBe('automatic');
    expect(defaultDelivery('item')).toBe('manual');
    expect(defaultDelivery('buff')).toBe('automatic');
  });
});

describe('Guild Pass reward delivery', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows the saved delivery in the table, not the old automatic flag', async () => {
    const { fixture } = await setup(AdminProgressionRewards, [
      passReward({
        id: 1,
        title: 'Champion',
        kind: 'title',
        delivery: 'automatic',
        automatic: false,
      }),
      passReward({ id: 2, title: 'Cape', kind: 'item', delivery: 'manual' }),
    ]);
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')];
    expect(rows[0].textContent).toContain('admin.progression.rewardAutomatic');
    expect(rows[1].textContent).toContain('admin.progression.rewardManual');
  });

  it('offers Manual / Automatic for a regear, defaults it to automatic and sends it', async () => {
    const { fixture, api } = await setup(AdminProgressionRewards, []);
    const component = fixture.componentInstance;
    const compiled = fixture.nativeElement as HTMLElement;
    component['openRewardDialog'](null);
    fixture.detectChanges();
    // An item reward is always manual: no choice offered.
    expect(compiled.querySelector('[role="radiogroup"]')).toBeNull();

    component['setKind']('regear');
    component['setDialogValue']('title', 'Two regears');
    component['setDialogValue']('quantity', '2');
    fixture.detectChanges();
    expect(radio(compiled, 'admin.progression.rewardAutomatic')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(compiled.textContent).toContain('admin.progression.rewardRegearCount');
    expect(compiled.textContent).toContain('admin.progression.deliveryAutoRegear.other');

    compiled
      .querySelector('#reward-dialog-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(api.post).toHaveBeenCalledWith(
      'api/progression/seasons/5/rewards',
      expect.objectContaining({ kind: 'regear', quantity: 2, delivery: 'automatic' }),
    );
  });

  it('makes a Discord role automatic once a role is picked, and lets the officer switch it back', async () => {
    const { fixture, api } = await setup(AdminProgressionRewards, []);
    const component = fixture.componentInstance;
    const compiled = fixture.nativeElement as HTMLElement;
    component['openRewardDialog'](null);
    component['setKind']('discord_role');
    component['setDialogValue']('title', 'Veteran role');
    fixture.detectChanges();
    expect(radio(compiled, 'admin.progression.rewardManual')?.getAttribute('aria-checked')).toBe(
      'true',
    );

    component['setRole'](ROLE_ID);
    fixture.detectChanges();
    expect(radio(compiled, 'admin.progression.rewardAutomatic')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(compiled.textContent).toContain('admin.progression.deliveryAutoRole');

    radio(compiled, 'admin.progression.rewardManual')?.click();
    fixture.detectChanges();
    compiled
      .querySelector('#reward-dialog-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(api.post).toHaveBeenCalledWith(
      'api/progression/seasons/5/rewards',
      expect.objectContaining({
        kind: 'discord_role',
        discord_role_id: ROLE_ID,
        delivery: 'manual',
      }),
    );
  });

  it('keeps the delivery of a saved title and shows buffs as always automatic', async () => {
    const { fixture, api } = await setup(AdminProgressionRewards, [
      passReward({ id: 1, kind: 'title', delivery: 'automatic' }),
    ]);
    const component = fixture.componentInstance;
    const compiled = fixture.nativeElement as HTMLElement;
    component['openRewardDialog'](component['rewards']()[0]);
    fixture.detectChanges();
    expect(radio(compiled, 'admin.progression.rewardAutomatic')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(compiled.textContent).toContain('admin.progression.deliveryAutoTitle');

    compiled
      .querySelector('#reward-dialog-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(api.put).toHaveBeenCalledWith(
      'api/progression/rewards/1',
      expect.objectContaining({ kind: 'title', delivery: 'automatic' }),
    );

    component['openRewardDialog'](null);
    component['setKind']('buff');
    fixture.detectChanges();
    expect(compiled.querySelector('[role="radiogroup"]')).toBeNull();
    expect(compiled.textContent).toContain('admin.progression.rewardAutomaticHint');
  });
});

describe('season-end reward delivery', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('offers a Discord role kind with a role picker and sends its delivery', async () => {
    const { fixture, api } = await setup(AdminProgressionSeasonRewards, []);
    const component = fixture.componentInstance;
    const compiled = fixture.nativeElement as HTMLElement;
    expect(component['kindOptions']().map((option: { value: string }) => option.value)).toContain(
      'discord_role',
    );
    component['openDialog'](null);
    component['setKind']('discord_role');
    component['setValue']('title', 'Champion role');
    component['setRole'](ROLE_ID);
    fixture.detectChanges();
    expect(compiled.querySelector('#season-reward-role')).not.toBeNull();
    expect(radio(compiled, 'admin.progression.rewardAutomatic')?.getAttribute('aria-checked')).toBe(
      'true',
    );

    compiled
      .querySelector('#season-reward-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(api.post).toHaveBeenCalledWith(
      'api/progression/seasons/5/season-rewards',
      expect.objectContaining({
        kind: 'discord_role',
        discord_role_id: ROLE_ID,
        delivery: 'automatic',
      }),
    );
  });

  it('refuses an automatic Discord role without a role', async () => {
    const { fixture, api, toasts } = await setup(AdminProgressionSeasonRewards, []);
    const component = fixture.componentInstance;
    const compiled = fixture.nativeElement as HTMLElement;
    component['openDialog'](null);
    component['setKind']('discord_role');
    component['setValue']('title', 'Champion role');
    component['setDelivery']('automatic');
    fixture.detectChanges();
    compiled
      .querySelector('#season-reward-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(api.post).not.toHaveBeenCalled();
    expect(toasts.error).toHaveBeenCalledWith('admin.progression.deliveryRoleRequired');
  });

  it('leaves the delivery of items to the server', async () => {
    const { fixture, api } = await setup(AdminProgressionSeasonRewards, []);
    const component = fixture.componentInstance;
    const compiled = fixture.nativeElement as HTMLElement;
    component['openDialog'](null);
    component['setValue']('title', 'Mount');
    fixture.detectChanges();
    expect(compiled.textContent).toContain('admin.progression.seasonRewardManualHint');
    compiled
      .querySelector('#season-reward-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(api.post).toHaveBeenCalledWith(
      'api/progression/seasons/5/season-rewards',
      expect.objectContaining({ kind: 'item', delivery: null }),
    );
  });
});
