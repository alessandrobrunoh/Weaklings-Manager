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
import { EventCreatePage, categoryIcon, freeIslandTabs } from './event-create';
import { dateInDays } from './event-create-schedule';

/** The handlers the custom pickers call, reached directly instead of driving their popups. */
interface CreatePageInternals {
  draftEventDate(): string;
  draftIslandId(): string;
  draftTabId(): string;
  islandOptions(): readonly { value: string; label: string }[];
  tabOptions(): readonly { value: string; label: string }[];
  onIslandChange(value: string): void;
  onTabChange(value: string): void;
}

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
          { id: 'r1', name: 'Members', position: 1, managed: false, community: false },
          { id: 'r2', name: 'Healers', position: 2, managed: false, community: false },
          { id: 'r3', name: 'Homie', position: 3, managed: false, community: true },
        ]);
      default:
        return of([]);
    }
  });
  const post = vi.fn((..._args: unknown[]) => of({ id: 42 }));
  let granted: (permission: string) => boolean = () => true;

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

  function page(): CreatePageInternals {
    return component as unknown as CreatePageInternals;
  }

  function pickComp(name: string): void {
    const card = [...fixture.nativeElement.querySelectorAll('.ec-cards--comps [role="radio"]')].find((node) =>
      (node as HTMLElement).textContent?.includes(name),
    ) as HTMLButtonElement;
    card.click();
    fixture.detectChanges();
  }

  function typeTitle(value: string): void {
    const title = el<HTMLInputElement>('#event-title');
    title.value = value;
    title.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  /** Opens the role picker, types `query` and picks the option labelled `label`. */
  async function pickRole(query: string, label: string): Promise<HTMLButtonElement[]> {
    // A multiple picker stays open after a pick; clicking the trigger again would close it.
    if (!el('#event-roles input[type="search"]')) {
      el<HTMLButtonElement>('#event-roles .ss__trigger').click();
      fixture.detectChanges();
      await fixture.whenStable();
    }
    const search = el<HTMLInputElement>('#event-roles input[type="search"]');
    search.value = query;
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
    const options = [...fixture.nativeElement.querySelectorAll('#event-roles .ss__option')] as HTMLButtonElement[];
    options.find((option) => option.textContent?.includes(label))?.click();
    fixture.detectChanges();
    return options;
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
    granted = () => true;
    await TestBed.configureTestingModule({
      imports: [EventCreatePage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: { get, post } },
        {
          provide: AuthService,
          useValue: {
            hasPermission: (permission: string) => granted(permission),
            profile: () => ({ tenant_kind: 'guild', user_id: 100, username: 'Galvdon' }),
          },
        },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        TranslateService,
      ],
    }).compileComponents();
    // A successful post opens the event; the test router has no such route.
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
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
    expect(fixture.nativeElement.querySelectorAll('.ec-cards--comps [role="radio"]').length).toBe(2);

    const zvz = fixture.nativeElement.querySelectorAll('.ec-card--type')[2] as HTMLButtonElement;
    zvz.click();
    fixture.detectChanges();
    expect(zvz.getAttribute('aria-checked')).toBe('true');
    const comps = [...fixture.nativeElement.querySelectorAll('.ec-cards--comps [role="radio"]')].map((node) =>
      (node as HTMLElement).textContent,
    );
    expect(comps.length).toBe(1);
    expect(comps[0]).toContain('Lady Kite v14');
    expect(comps[0]).toContain('40 players · 2 parties');
  });

  it('moves the type choice with the arrow keys, one tab stop per group', () => {
    const cards = [...fixture.nativeElement.querySelectorAll('.ec-card--type')] as HTMLButtonElement[];
    expect(cards.map((card) => card.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    cards[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(cards[1].getAttribute('aria-checked')).toBe('true');
    expect(cards[1].getAttribute('tabindex')).toBe('0');
    expect(cards[0].getAttribute('tabindex')).toBe('-1');
  });

  it('never takes the name from the picked comp', async () => {
    pickComp('Lady Kite v14');
    expect(el<HTMLInputElement>('#event-title').value).toBe('');
    expect(el('.ec-preview__title').textContent?.trim()).toBe('Untitled event');
    expect(el('.ec-preview').textContent).toContain('0 of 40 going');

    // A comp alone is not enough: the name is required.
    await submit();
    expect(post).not.toHaveBeenCalled();
    expect(el('#event-error-summary').textContent).toContain('Name');

    typeTitle('Saturday ZvZ');
    pickComp('Castle core');
    expect(el<HTMLInputElement>('#event-title').value).toBe('Saturday ZvZ');
    expect(el('.ec-preview__title').textContent?.trim()).toBe('Saturday ZvZ');
  });

  it('sets the date from the day shortcuts', () => {
    const tomorrow = [...fixture.nativeElement.querySelectorAll('.ec-chip')].find(
      (node) => (node as HTMLElement).textContent?.trim() === 'Tomorrow',
    ) as HTMLButtonElement;
    tomorrow.click();
    fixture.detectChanges();
    expect(page().draftEventDate()).toBe(dateInDays(1));
    expect(tomorrow.getAttribute('aria-pressed')).toBe('true');
  });

  it('uses the custom date and time pickers, never native ones', () => {
    expect(fixture.nativeElement.querySelector('app-date-input')).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('app-time-input').length).toBe(2);
    expect(
      fixture.nativeElement.querySelector(
        'select, input[type="radio"], input[type="checkbox"], input[type="date"], input[type="time"]',
      ),
    ).toBeNull();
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
    page().onIslandChange('3');
    fixture.detectChanges();
    expect(el('#event-tab')).not.toBeNull();
    await submit();
    expect(post).not.toHaveBeenCalled();
    expect(el('#event-error-summary').textContent).toContain('Tab');
  });

  it('offers no loot split without splits.create and never asks for one', async () => {
    islands = [{ id: 3, name: 'Main', kind: 'city', city: 'lymhurst', tabs: [{ id: 9, name: 'Loot' }] } as SplitIsland];
    granted = (permission) => permission !== 'splits.create';
    fixture.destroy();
    await render();
    expect(el('#event-island')).toBeNull();
    pickComp('Castle core');
    page().onIslandChange('3');
    await submit();
    expect(post).not.toHaveBeenCalledWith('api/events', expect.objectContaining({ create_split: true }));
  });

  it('offers only free tabs and hides a location whose tabs are all occupied', async () => {
    islands = [
      {
        id: 3,
        name: 'Main',
        kind: 'city',
        city: 'lymhurst',
        tabs: [
          { id: 9, name: 'Loot', sort_order: 0, occupied: true },
          { id: 10, name: 'Spare', sort_order: 1, occupied: false },
          { id: 11, name: 'Legacy', sort_order: 2 },
        ],
      } as SplitIsland,
      {
        id: 4,
        name: 'Full',
        kind: 'city',
        city: 'bridgewatch',
        tabs: [{ id: 12, name: 'Busy', sort_order: 0, occupied: true }],
      } as SplitIsland,
    ];
    fixture.destroy();
    await render();
    expect(page().islandOptions().map((option) => option.value)).toEqual(['', '3']);
    page().onIslandChange('3');
    fixture.detectChanges();
    expect(page().tabOptions().map((option) => option.label)).toEqual(['Spare', 'Legacy']);
    expect(el('#event-tab-free-hint').textContent).toContain('Only free tabs');
    expect(el('.ec-empty')).toBeNull();

    pickComp('Castle core');
    typeTitle('Castle run');
    page().onTabChange('10');
    await submit();
    expect(post).toHaveBeenCalledWith(
      'api/events',
      expect.objectContaining({ create_split: true, island_tab_id: 10 }),
    );
  });

  it('says so when every tab is occupied, with a way to manage tabs', async () => {
    islands = [
      {
        id: 3,
        name: 'Main',
        kind: 'city',
        city: 'lymhurst',
        tabs: [{ id: 9, name: 'Loot', sort_order: 0, occupied: true }],
      } as SplitIsland,
    ];
    fixture.destroy();
    await render();
    expect(page().islandOptions().map((option) => option.value)).toEqual(['']);
    const empty = el('.ec-empty');
    expect(empty.getAttribute('role')).toBe('status');
    expect(empty.textContent).toContain('No free tab');
    expect(empty.querySelector('a')?.getAttribute('href')).toBe('/tabs');
  });

  it('keeps only the tabs the server reports as free', () => {
    const island = {
      id: 1,
      name: 'X',
      tabs: [
        { id: 1, name: 'A', sort_order: 0, occupied: true },
        { id: 2, name: 'B', sort_order: 1, occupied: false },
        { id: 3, name: 'C', sort_order: 2 },
      ],
    } as SplitIsland;
    expect(freeIslandTabs(island).map((tab) => tab.id)).toEqual([2, 3]);
  });

  it('posts the event with the chosen options and opens it', async () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    pickComp('Lady Kite v14');
    typeTitle('Saturday ZvZ');
    el<HTMLButtonElement>('#event-call-to-arms').click();
    await pickRole('Heal', '@Healers');
    expect(el('#event-roles').textContent).toContain('@Healers');

    await submit();
    expect(post).toHaveBeenCalledWith(
      'api/events',
      expect.objectContaining({
        title: 'Saturday ZvZ',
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

  it('searches the roles to ping and says when pinging the Community role makes a Community event', async () => {
    expect(el('.ec-audience').textContent).toContain('Guild');

    // The search narrows the list: only Homie matches "hom", and it is marked Community.
    const options = await pickRole('hom', '@Homie');
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      expect.stringContaining('@Homie'),
    ]);
    expect(options[0].textContent).toContain('Community');
    expect(el('.ec-audience').classList).toContain('ec-audience--community');
    expect(el('.ec-audience').textContent).toContain('Community channel');

    // Adding a guild role too keeps it Community: the event is open to both.
    await pickRole('mem', '@Members');
    expect(el('.ec-audience').classList).toContain('ec-audience--community');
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
