import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompSummary, EventDiscordRoleView, SplitIsland } from '../../core/models/api.models';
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
  let roles: EventDiscordRoleView[];

  const get = vi.fn((path: string) => {
    switch (path) {
      case 'api/comps':
        return of({ items: COMPS, total_items: 2, total_pages: 1, current_page: 1, limit: 100 });
      case 'api/splits/islands':
        return of(islands);
      case 'api/alliances/me':
        return of(alliance);
      case 'api/events/discord-roles':
        return of(roles);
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
    roles = [
      { id: 'r1', name: 'Members', position: 1, managed: false, community: false, guild: true },
      { id: 'r2', name: 'Healers', position: 2, managed: false, community: false },
      { id: 'r3', name: 'Homie', position: 3, managed: false, community: true },
      { id: 'r4', name: 'Allies', position: 4, managed: false, community: false, alliance: true },
    ];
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

  function stepTitles(): (string | undefined)[] {
    return [...fixture.nativeElement.querySelectorAll('.ec-step__title')].map((node) =>
      (node as HTMLElement).textContent?.replace(/\s+/g, ' ').trim(),
    );
  }

  function pickKind(kind: 'organized' | 'cta' | 'flash'): void {
    el<HTMLButtonElement>(`#event-kind [data-kind="${kind}"]`).click();
    fixture.detectChanges();
  }

  function audienceCard(audience: 'guild' | 'community'): HTMLButtonElement {
    return el<HTMLButtonElement>(`#event-audience [data-audience="${audience}"]`);
  }

  function lastRequest(): Record<string, unknown> {
    const call = post.mock.calls.at(-1);
    expect(call?.[0]).toBe('api/events');
    return call?.[1] as Record<string, unknown>;
  }

  it('asks the kind first, then the audience, when, comp and details, beside one Post action', () => {
    expect(stepTitles()).toEqual([
      '1 What are you posting?',
      '2 Who is it for?',
      '3 When and where?',
      '4 Who do you need?',
      '5 Anything else?',
    ]);
    const kinds = [...fixture.nativeElement.querySelectorAll('#event-kind [role="radio"]')].map((node) =>
      (node as HTMLElement).querySelector('.ec-card__name')?.textContent?.trim(),
    );
    expect(kinds).toEqual(['Event', 'Call to Arms', 'Flash']);
    expect(fixture.nativeElement.querySelectorAll('h1').length).toBe(1);
    expect(el('.ec-side').textContent).toContain('How members will see it');
    const primary = fixture.nativeElement.querySelectorAll('.btn--primary');
    expect(primary.length).toBe(1);
    expect(primary[0].textContent).toContain('Post event');
  });

  it('offers the comp categories as a filter and narrows the comps to the picked one', () => {
    const categories = () => [...fixture.nativeElement.querySelectorAll('.ec-category')] as HTMLButtonElement[];
    expect(categories().map((node) => node.textContent?.trim())).toEqual(['Anything', 'Castle', 'ZvZ']);
    expect(fixture.nativeElement.querySelectorAll('.ec-cards--comps [role="radio"]').length).toBe(2);

    const zvz = categories()[2];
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

  it('moves the kind choice with the arrow keys, one tab stop per group', () => {
    const cards = [...fixture.nativeElement.querySelectorAll('#event-kind [role="radio"]')] as HTMLButtonElement[];
    expect(cards.map((card) => card.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    cards[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(cards[1].getAttribute('aria-checked')).toBe('true');
    expect(cards[1].getAttribute('tabindex')).toBe('0');
    expect(cards[0].getAttribute('tabindex')).toBe('-1');
  });

  it('posts a flash: one time, no comp step and no comp options', async () => {
    pickKind('flash');
    expect(stepTitles()).toEqual([
      '1 What are you posting?',
      '2 Who is it for?',
      '3 When does it start?',
      '4 Anything else?',
    ]);
    expect(el('#event-comp')).toBeNull();
    expect(el('#event-mass-time')).toBeNull();
    expect(el('#event-min-sets')).toBeNull();
    expect(el('#event-regear')).toBeNull();
    expect(el('#event-island')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('app-time-input').length).toBe(1);
    expect(el('.btn--primary').textContent).toContain('Post flash');

    typeTitle('Quick roam');
    await submit();
    const request = lastRequest();
    expect(request).toMatchObject({
      title: 'Quick roam',
      event_kind: 'flash',
      audience: 'guild',
      discord_role_ids: ['r1'],
    });
    expect(request['mass_time_utc']).toBe(request['start_time_utc']);
    expect(request).not.toHaveProperty('comp_id');
    expect(request).not.toHaveProperty('min_sets');
    expect(request).not.toHaveProperty('call_to_arms');
  });

  it('keeps a Call to Arms in the guild with regear on by default, which can be turned off', async () => {
    expect(el('#event-regear').getAttribute('aria-checked')).toBe('false');
    pickKind('cta');
    expect(audienceCard('community').disabled).toBe(true);
    expect(audienceCard('guild').getAttribute('aria-checked')).toBe('true');
    expect(el('#event-audience-note').textContent).toContain('A Call to Arms is for the guild only.');
    expect(el('#event-regear').getAttribute('aria-checked')).toBe('true');
    expect(el('.ec-preview').textContent).toContain('Call to Arms');

    pickComp('Lady Kite v14');
    typeTitle('Castle CTA');
    await submit();
    expect(lastRequest()).toMatchObject({ call_to_arms: true, regear: true, audience: 'guild' });

    el<HTMLButtonElement>('#event-regear').click();
    fixture.detectChanges();
    await submit();
    expect(lastRequest()).toMatchObject({ call_to_arms: true, regear: false });
  });

  it('pings the guild, the alliance and the Community on a Community event', async () => {
    audienceCard('community').click();
    fixture.detectChanges();
    const pings = [...fixture.nativeElement.querySelectorAll('.ec-pings .chip')].map((node) =>
      (node as HTMLElement).textContent?.trim(),
    );
    expect(pings).toEqual(['@Members', '@Allies', '@Homie']);
    expect(el('.ec-preview').textContent).toContain('@Members @Allies @Homie');

    // The picker offers only the other roles: the fixed three are always pinged.
    const options = await pickRole('', '@Healers');
    expect(options.map((option) => option.textContent?.trim())).toEqual([expect.stringContaining('@Healers')]);

    pickComp('Castle core');
    typeTitle('Open castle');
    await submit();
    expect(lastRequest()).toMatchObject({ audience: 'community', discord_role_ids: ['r2'], ping_alliance: false });
  });

  it('offers no Community event when no Community role is set', async () => {
    roles = roles.map((role) => ({ ...role, community: false }));
    fixture.destroy();
    await render();
    expect(audienceCard('community').disabled).toBe(true);
    expect(el('#event-audience-note').textContent).toContain('No Community role is set yet');
  });

  it('sends the minimum sets, 1 by default, and refuses a malformed value', async () => {
    expect(el<HTMLInputElement>('#event-min-sets').value).toBe('1');
    expect(el('.ec-preview').textContent).toContain('Minimum sets: 1');
    pickComp('Castle core');
    typeTitle('Castle run');

    const sets = el<HTMLInputElement>('#event-min-sets');
    sets.value = '1 + 2';
    sets.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(el('.ec-preview').textContent).toContain('Minimum sets: 1+2');
    await submit();
    expect(lastRequest()).toMatchObject({ min_sets: '1+2' });

    post.mockClear();
    sets.value = '1,2';
    sets.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await submit();
    expect(post).not.toHaveBeenCalled();
    expect(el('#event-error-summary').textContent).toContain('Minimum sets');
    expect(sets.getAttribute('aria-invalid')).toBe('true');

    sets.value = '';
    sets.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await submit();
    expect(lastRequest()).not.toHaveProperty('min_sets');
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

  it('posts a guild event pinging the event role by default, and opens it', async () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    expect(el('#event-roles').textContent).toContain('@Members');
    pickComp('Lady Kite v14');
    typeTitle('Saturday ZvZ');
    await pickRole('Heal', '@Healers');
    expect(el('#event-roles').textContent).toContain('@Healers');

    await submit();
    expect(post).toHaveBeenCalledWith(
      'api/events',
      expect.objectContaining({
        title: 'Saturday ZvZ',
        event_kind: 'organized',
        audience: 'guild',
        comp_id: 1,
        call_to_arms: false,
        regear: false,
        min_sets: '1',
        vod_forum_post_enabled: false,
        ping_alliance: false,
        discord_role_ids: ['r1', 'r2'],
        create_split: false,
      }),
    );
    expect(navigate).toHaveBeenCalledWith(['/events', 42]);
  });

  it('never offers the Community role in the picker: the audience decides it', async () => {
    const options = await pickRole('hom', '@Homie');
    expect(options).toEqual([]);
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
