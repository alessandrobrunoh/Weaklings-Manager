import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { type Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { LogisticsMemberView, OrganigramView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import { Organigram } from './organigram';
import {
  contactsOf,
  logisticsIcon,
  matchesQuery,
  suggestLogisticsIcon,
  unitTone,
} from './organigram-shared';

function member(
  user_id: number,
  display_name: string,
  overrides: Partial<LogisticsMemberView> = {},
): LogisticsMemberView {
  return {
    user_id,
    username: display_name.toLowerCase(),
    display_name,
    active: true,
    blocked: false,
    is_lead: false,
    role_id: 'member',
    role_name: 'Member',
    ...overrides,
  };
}

function view(): OrganigramView {
  return {
    roles: [
      {
        role_id: 'gm',
        role_name: 'Guild Master',
        priority: 100,
        members: [{ user_id: 1, username: 'boss', display_name: 'BossAlbion', blocked: false }],
      },
      {
        role_id: 'officer',
        role_name: 'Officer',
        priority: 50,
        members: [
          { user_id: 2, username: 'keeper', display_name: 'Keeper', blocked: false },
          { user_id: 3, username: 'smith', display_name: 'Smith', blocked: false },
        ],
      },
      { role_id: 'council', role_name: 'Council', priority: 40, members: [] },
    ],
    logistics: [
      {
        id: 11,
        name: 'Hideout Logistics',
        description: 'Food and repairs',
        icon: 'house',
        position: 0,
        members: [member(4, 'Zelda', { is_lead: true, role_name: 'Officer' }), member(5, 'Ana')],
      },
      {
        id: 12,
        name: 'Crafting Logistics',
        description: null,
        icon: null,
        position: 1,
        members: [member(6, 'Héloïse')],
      },
      { id: 13, name: 'Politics', description: null, icon: null, position: 2, members: [] },
    ],
  };
}

async function render(response: Observable<OrganigramView>) {
  const api = { get: vi.fn(() => response) };
  await TestBed.configureTestingModule({
    imports: [Organigram],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: ApiService, useValue: api },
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
  const fixture = TestBed.createComponent(Organigram);
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, api };
}

async function search(
  fixture: Awaited<ReturnType<typeof render>>['fixture'],
  el: HTMLElement,
  text: string,
): Promise<void> {
  const input = el.querySelector<HTMLInputElement>('#organigram-search');
  if (!input) throw new Error('no search input');
  input.value = text;
  input.dispatchEvent(new Event('input'));
  await fixture.whenStable();
  fixture.detectChanges();
}

function tierNames(el: HTMLElement): string[] {
  return Array.from(el.querySelectorAll('.tier__name')).map((h) => h.textContent?.trim() ?? '');
}

function unitNames(el: HTMLElement): string[] {
  return Array.from(el.querySelectorAll('.unit__title')).map((h) => h.textContent?.trim() ?? '');
}

describe('Organigram', () => {
  it('shows the chain of command top first, with vacant roles marked', async () => {
    const { el, api } = await render(of(view()));
    expect(api.get).toHaveBeenCalledWith('api/organigram');
    expect(tierNames(el)).toEqual(['Guild Master', 'Officer', 'Council']);
    const top = el.querySelector('[data-role="gm"]');
    expect(top?.classList).toContain('tier--top');
    expect(top?.textContent).toContain('BossAlbion');
    expect(el.querySelector('[data-role="council"]')?.textContent).toContain(
      'organigram.roleVacant',
    );
    // Three distinct staff, three units.
    const stats = Array.from(el.querySelectorAll('.stat dd')).map((dd) => dd.textContent?.trim());
    expect(stats).toEqual(['3', '3']);
  });

  it('puts the leads of a unit under "ask first" and the rest under the team', async () => {
    const { el } = await render(of(view()));
    expect(unitNames(el)).toEqual(['Hideout Logistics', 'Crafting Logistics', 'Politics']);

    const hideout = el.querySelector('[data-unit="11"]');
    expect(hideout?.textContent).toContain('organigram.askFirst');
    expect(hideout?.querySelector('.contacts')?.textContent).toContain('Zelda');
    expect(hideout?.querySelector('.contacts')?.textContent).not.toContain('Ana');
    expect(hideout?.querySelector('.crew')?.textContent).toContain('Ana');
    expect(hideout?.querySelector('.lead-tag')?.textContent).toContain('organigram.lead');

    // No lead: everyone is a contact, labelled as plain members.
    const crafting = el.querySelector('[data-unit="12"]');
    expect(crafting?.textContent).toContain('organigram.members');
    expect(crafting?.textContent).not.toContain('organigram.askFirst');
    expect(crafting?.querySelector('.crew')).toBeNull();

    expect(el.querySelector('[data-unit="13"]')?.textContent).toContain('organigram.unitEmpty');
  });

  it('filters people and units by name, ignoring case and accents', async () => {
    const { fixture, el } = await render(of(view()));

    await search(fixture, el, 'heloise');
    expect(tierNames(el)).toEqual([]);
    expect(unitNames(el)).toEqual(['Crafting Logistics']);

    await search(fixture, el, 'officer');
    // The Officer tier matches by role name; Hideout matches through Zelda's role.
    expect(tierNames(el)).toEqual(['Officer']);
    expect(unitNames(el)).toEqual(['Hideout Logistics']);

    await search(fixture, el, 'nobody here');
    expect(el.textContent).toContain('organigram.noMatches');
    expect(el.querySelector('.chain')).toBeNull();
    expect(el.querySelector('.units')).toBeNull();
  });

  it('offers a retry when the organigram cannot be loaded', async () => {
    const { el } = await render(throwError(() => new Error('down')));
    expect(el.textContent).toContain('organigram.loadError');
    expect(el.querySelector('#organigram-search')).toBeNull();
  });
});

describe('organigram helpers', () => {
  it('suggests an icon from the unit name and falls back to the default', () => {
    expect(suggestLogisticsIcon('Economy Logistics')).toBe('coins');
    expect(suggestLogisticsIcon('Logistica Reclutamento')).toBe('user-search');
    expect(suggestLogisticsIcon('Something else')).toBeNull();
    expect(logisticsIcon({ icon: 'hammer' })).toBe('hammer');
    expect(logisticsIcon({ icon: 'not-an-icon' })).toBe('building');
    expect(logisticsIcon({ icon: null })).toBe('building');
  });

  it('cycles unit tones and picks leads as contacts', () => {
    expect(unitTone(0)).toBe(unitTone(6));
    expect(unitTone(-1)).toBe(unitTone(5));
    const lead = member(1, 'Lead', { is_lead: true });
    const other = member(2, 'Other');
    expect(contactsOf({ members: [other, lead] })).toEqual([lead]);
    expect(contactsOf({ members: [other] })).toEqual([other]);
    expect(matchesQuery('Héloïse', ' HELO ')).toBe(true);
    expect(matchesQuery('Keeper', 'smith')).toBe(false);
  });
});
