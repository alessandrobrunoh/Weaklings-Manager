import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { AdminGiveaways } from './admin-giveaways';

describe('AdminGiveaways required fields', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('marks the required title and end time, while keeping prize inputs optional alternatives', async () => {
    await TestBed.configureTestingModule({
      imports: [AdminGiveaways],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({}),
            },
          },
        },
        {
          provide: ApiService,
          useValue: {
            get: vi.fn((url: string) =>
              of(url === 'api/giveaways' ? { items: [], total_items: 0 } : []),
            ),
            post: vi.fn(),
            put: vi.fn(),
          },
        },
        {
          provide: AuthService,
          useValue: { hasPermission: (permission: string) => permission === 'giveaways.create' },
        },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        {
          provide: TranslateService,
          useValue: { t: (key: string) => key, locale: () => 'en-US', language: () => 'en' },
        },
        { provide: AlbionCatalogService, useValue: { load: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();

    const fixture: ComponentFixture<AdminGiveaways> = TestBed.createComponent(AdminGiveaways);
    await fixture.whenStable();
    fixture.detectChanges();

    const form = (fixture.nativeElement as HTMLElement).querySelectorAll(
      'form',
    )[0] as HTMLFormElement;
    expect(form.textContent).toContain('validation.requiredLegend');
    // The title input and the end time picker's hidden validity input.
    expect(form.querySelectorAll('input[required]')).toHaveLength(2);
    expect(form.querySelector('app-datetime-input #giveaway-ends-at')).not.toBeNull();
    expect(form.querySelector('input[type="datetime-local"]')).toBeNull();
    expect(form.querySelectorAll('label [aria-hidden="true"]')).toHaveLength(2);
    expect(form.checkValidity()).toBe(false);
    expect(form.querySelector('input[type="number"][required]')).toBeNull();
    const prizeGroup = form.querySelector(
      'fieldset[aria-describedby="giveaway-prize-requirement"]',
    );
    expect(prizeGroup?.querySelector('legend [aria-hidden="true"]')?.textContent).toBe('*');
    expect(prizeGroup?.querySelector('#giveaway-prize-requirement')?.textContent).toContain(
      'giveaways.needPrize',
    );
    expect(prizeGroup?.querySelector('input[inputmode="numeric"][required]')).toBeNull();
  }, 30_000);

  it('shows open giveaways as live cards and every giveaway in the history table', async () => {
    const open = {
      id: 7,
      title: 'T8 Armored Horse',
      ends_at: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      status: 'open',
      created_by: 1,
      created_by_username: 'Officer',
      created_at: '2026-12-01T00:00:00Z',
      entry_count: 27,
      prizes: [],
      silver_amount: null,
    };
    const drawn = {
      ...open,
      id: 3,
      title: '10m silver',
      status: 'drawn',
      winner_username: 'Brann',
      entry_count: 41,
      drawn_at: '2026-11-30T12:00:00Z',
    };
    const get = vi.fn((url: string, params?: Record<string, unknown>) =>
      of(
        url === 'api/giveaways'
          ? params?.['status'] === 'open'
            ? { items: [open], total_items: 1 }
            : { items: [open, drawn], total_items: 2 }
          : [],
      ),
    );
    await TestBed.configureTestingModule({
      imports: [AdminGiveaways],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: ApiService, useValue: { get, post: vi.fn(), put: vi.fn() } },
        { provide: AuthService, useValue: { hasPermission: (permission: string) => permission === 'giveaways.manage' } },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        { provide: TranslateService, useValue: { t: (key: string) => key, locale: () => 'en-GB', language: () => 'en' } },
        { provide: AlbionCatalogService, useValue: { load: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AdminGiveaways);
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(get).toHaveBeenCalledWith('api/giveaways', expect.objectContaining({ status: 'open' }));
    const cards = root.querySelectorAll('.live-card');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('T8 Armored Horse');
    expect(cards[0].textContent).toContain('27');
    expect(cards[0].textContent).toContain('giveaways.drawNow');
    expect(root.querySelector('table')?.textContent).toContain('Brann');
    // No create permission: the primary action is hidden.
    expect(root.textContent).not.toContain('giveaways.create');
  });
});
