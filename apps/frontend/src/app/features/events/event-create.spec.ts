import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompSummary, SplitIsland } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { EventCreatePage, categoryIcon } from './event-create';
import { dateInDays } from './event-create-schedule';

function comp(id: number, name: string, categoryId: number, categoryName: string, size: number): CompSummary {
  return {
    id,
    name,
    description: null,
    category_id: categoryId,
    version: 1,
    category_name: categoryName,
    created_by_id: 100,
    created_by_username: 'Galvdon',
    created_at: '2026-01-01T00:00:00Z',
    build_count: 5,
    total_quantity: size,
    parent_id: null,
    archived_at: null,
  };
}

const COMPS = [
  comp(1, 'Lady Kite v14', 10, 'ZvZ', 40),
  comp(2, 'Castle core', 20, 'Castle', 20),
];

describe('EventCreatePage', () => {
  let fixture: ComponentFixture<EventCreatePage>;
  let component: EventCreatePage;
  let islands: SplitIsland[];
  let alliance: unknown;

  const get = vi.fn((path: string) => {
    switch (path) {
      case 'api/comps':
        return of({ items: COMPS, total_items: 2, total_pages: 1, current_page: 1, limit: 100 });
      case 'api/splits/islands':
        return of(islands);
      case 'api/alliances/me':
        return of(alliance);
      case 'api/events/discord-roles':
        return of([
          { id: 'r1', name: 'Members', position: 1, managed: false },
          { id: 'r2', name: 'Healers', position: 2, managed: false },
        ]);
      default:
        return of([]);
    }
  });
  const post = vi.fn((..._args: unknown[]) => of({ id: 42 }));

  async function render(): Promise<void> {
    fixture = TestBed.createComponent(EventCreatePage);
    component = fixture.componentInstance;
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function el<T extends HTMLElement>(selector: string): T {
    return fixture.nativeElement.querySelector(selector) as T;
  }

  function pickComp(name: string): void {
    const label = [...fixture.nativeElement.querySelectorAll('.ec-cards--comps label')].find((node) =>
      (node as HTMLElement).textContent?.includes(name),
    ) as HTMLElement;
    label.querySelector('input')!.click();
    fixture.detectChanges();
  }

  async function submit(): Promise<void> {
    el<HTMLFormElement>('#create-event-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }

  beforeEach(async () => {
    get.mockClear();
    post.mockClear();
    islands = [];
    alliance = null;
    await TestBed.configureTestingModule({
      imports: [EventCreatePage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: { get, post } },
        {
          provide: AuthService,
          useValue: {
            hasPermission: () => true,
            profile: () => ({ tenant_kind: 'guild', user_id: 100, username: 'Galvdon' }),
          },
        },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        TranslateService,
      ],
    }).compileComponents();
    await render();
  });

  it('renders the four numbered steps, the preview and one Post event action', () => {
    const steps = [...fixture.nativeElement.querySelectorAll('.ec-step__title')].map((node) =>
      (node as HTMLElement).textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(steps).toEqual([
      '1 What are you planning?',
      '2 When and where?',
      '3 Who do you need?',
      '4 Anything else?',
    ]);
    expect(fixture.nativeElement.querySelectorAll('h1').length).toBe(1);
    expect(el('.ec-side').textContent).toContain('How members will see it');
    const primary = fixture.nativeElement.querySelectorAll('.btn--primary');
    expect(primary.length).toBe(1);
    expect(primary[0].textContent).toContain('Post event');
  });

  it('offers the comp categories and narrows the comps to the picked one', () => {
    const types = [...fixture.nativeElement.querySelectorAll('.ec-card--type')].map((node) =>
      (node as HTMLElement).textContent?.trim(),
    );
    expect(types).toEqual(['Anything', 'Castle', 'ZvZ']);
    expect(fixture.nativeElement.querySelectorAll('.ec-cards--comps label').length).toBe(2);

    (fixture.nativeElement.querySelectorAll('.ec-card--type input')[2] as HTMLInputElement).click();
    fixture.detectChanges();
    const comps = [...fixture.nativeElement.querySelectorAll('.ec-cards--comps label')].map((node) =>
      (node as HTMLElement).textContent,
    );
    expect(comps.length).toBe(1);
    expect(comps[0]).toContain('Lady Kite v14');
    expect(comps[0]).toContain('40 players · 2 parties');
  });

  it('proposes the name from the picked comp until the member types one', () => {
    pickComp('Lady Kite v14');
    expect(el<HTMLInputElement>('#event-title').value).toBe('Lady Kite v14 · ZvZ');
    expect(el('.ec-preview__title').textContent?.trim()).toBe('Lady Kite v14 · ZvZ');
    expect(el('.ec-preview').textContent).toContain('0 of 40 going');

    const title = el<HTMLInputElement>('#event-title');
    title.value = 'Saturday ZvZ';
    title.dispatchEvent(new Event('input'));
    pickComp('Castle core');
    expect(el<HTMLInputElement>('#event-title').value).toBe('Saturday ZvZ');
  });

  it('sets the date from the day shortcuts', () => {
    const tomorrow = [...fixture.nativeElement.querySelectorAll('.ec-chip')].find(
      (node) => (node as HTMLElement).textContent?.trim() === 'Tomorrow',
    ) as HTMLButtonElement;
    tomorrow.click();
    fixture.detectChanges();
    expect(el<HTMLInputElement>('#event-date').value).toBe(dateInDays(1));
    expect(tomorrow.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows a summary and inline errors when posting an incomplete draft', async () => {
    await submit();
    expect(post).not.toHaveBeenCalled();
    const summary = el('#event-error-summary');
    expect(summary.textContent).toContain('Composition is required.');
    expect(summary.textContent).toContain('Name');
    expect(el('#event-comp').getAttribute('aria-invalid')).toBe('true');
    expect(el('#event-title').getAttribute('aria-describedby')).toContain('event-title-error');
  });

  it('requires a tab once a loot split location is picked', async () => {
    islands = [{ id: 3, name: 'Main', kind: 'city', city: 'lymhurst', tabs: [{ id: 9, name: 'Loot' }] } as SplitIsland];
    fixture.destroy();
    await render();
    pickComp('Castle core');
    const island = el<HTMLSelectElement>('#event-island');
    island.value = '3';
    island.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await submit();
    expect(post).not.toHaveBeenCalled();
    expect(el('#event-error-summary').textContent).toContain('Tab');
  });

  it('posts the event with the chosen options and opens it', async () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    pickComp('Lady Kite v14');
    el<HTMLButtonElement>('#event-call-to-arms').click();
    const add = el<HTMLSelectElement>('#event-role-add');
    add.value = 'r2';
    add.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(el('.ec-roles').textContent).toContain('@Healers');

    await submit();
    expect(post).toHaveBeenCalledWith(
      'api/events',
      expect.objectContaining({
        title: 'Lady Kite v14 · ZvZ',
        comp_id: 1,
        call_to_arms: true,
        regear: false,
        vod_forum_post_enabled: false,
        ping_alliance: false,
        discord_role_ids: ['r2'],
        create_split: false,
      }),
    );
    expect(navigate).toHaveBeenCalledWith(['/events', 42]);
  });

  it('shows the alliance sync switch only for a guild in an active alliance', async () => {
    expect(el('#event-ping-alliance')).toBeNull();
    alliance = { alliance_id: 'a1', membership_status: 'active' };
    fixture.destroy();
    await render();
    expect(el('#event-ping-alliance')?.getAttribute('aria-checked')).toBe('false');
  });

  it('guesses an icon from the category name', () => {
    expect(categoryIcon('ZvZ')).toBe('swords');
    expect(categoryIcon('Castle')).toBe('shield');
    expect(categoryIcon('Hellgate')).toBe('zap');
    expect(categoryIcon('Small scale')).toBe('users');
    expect(categoryIcon('Misc')).toBe('circle-dot');
  });
});
