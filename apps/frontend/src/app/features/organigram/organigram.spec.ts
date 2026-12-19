import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { type Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type {
  LogisticsMemberView,
  LogisticsView,
  OrganigramView,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import { Organigram } from './organigram';
import {
  busHalves,
  contactsOf,
  helpTopics,
  logisticsIcon,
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
    duty: null,
    role_id: null,
    role_name: null,
    ...overrides,
  };
}

function unit(id: number, name: string, members: LogisticsMemberView[] = []): LogisticsView {
  return { id, name, description: null, icon: null, position: id, members };
}

function view(): OrganigramView {
  return {
    roles: [
      {
        role_id: 'gm',
        role_name: 'Guild Master',
        priority: 100,
        members: [{ user_id: 1, username: 'boss', display_name: 'Varnhal', blocked: false }],
      },
      {
        role_id: 'council',
        role_name: 'Council',
        priority: 80,
        members: [{ user_id: 2, username: 'morr', display_name: 'Morrigane', blocked: false }],
      },
      {
        role_id: 'officer',
        role_name: 'Officer',
        priority: 50,
        members: [
          { user_id: 4, username: 'kraviz', display_name: 'Kraviz', blocked: false },
          { user_id: 9, username: 'free', display_name: 'Freelancer', blocked: false },
        ],
      },
    ],
    logistics: [
      unit(11, 'Hideout', [member(3, 'Outpost', { duty: 'Hideout energy' })]),
      unit(12, 'Treasury', [
        member(4, 'Kraviz', {
          is_lead: true,
          role_id: 'officer',
          role_name: 'Officer',
          duty: 'Treasurer',
        }),
        member(5, 'Aurik', { duty: 'Silver withdrawals' }),
        member(6, 'LadyTen', { duty: 'Regear claims' }),
      ]),
      unit(13, 'Politics'),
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

function texts(el: Element | null | undefined, selector: string): string[] {
  return Array.from(el?.querySelectorAll(selector) ?? []).map(
    (node) => node.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  );
}

describe('Organigram', () => {
  it('puts the staff without a unit in the leadership box, the top role crowned', async () => {
    const { el, api } = await render(of(view()));
    expect(api.get).toHaveBeenCalledWith('api/organigram');
    // Kraviz runs Treasury, so he is shown there, not in the box.
    expect(texts(el, '.leader .who__name')).toEqual(['Varnhal', 'Morrigane', 'Freelancer']);
    const top = el.querySelector('.leader--top');
    expect(top?.textContent).toContain('Varnhal');
    expect(top?.querySelector('app-icon[name="crown"]')).not.toBeNull();
    expect(el.querySelector('.tally')?.textContent).toContain(
      'organigram.people.other {"count":7} · 1 Guild Master · 1 Council · 2 Officer',
    );
  });

  it('shows one column per unit: leads in the card, the rest hanging below', async () => {
    const { el } = await render(of(view()));
    const treasury = el.querySelector('[data-unit="12"]');
    expect(texts(treasury, '.contacts .who__name')).toEqual(['Kraviz']);
    expect(texts(treasury, '.contacts .who__sub')).toEqual(['Officer · Treasurer']);
    expect(texts(treasury, '.crew .who__name')).toEqual(['Aurik', 'LadyTen']);
    expect(texts(treasury, '.crew .who__sub')).toEqual(['Silver withdrawals', 'Regear claims']);
    expect(treasury?.querySelector('.unit__count')?.textContent).toContain(
      'organigram.people.other {"count":3}',
    );

    // No lead: everyone is in the card.
    const hideout = el.querySelector('[data-unit="11"]');
    expect(texts(hideout, '.contacts .who__name')).toEqual(['Outpost']);
    expect(hideout?.querySelector('.crew')).toBeNull();
    expect(hideout?.querySelector('.unit__count')?.textContent).toContain('organigram.people.one');

    expect(el.querySelector('[data-unit="13"]')?.textContent).toContain('organigram.unitEmpty');
  });

  it('lights the path to whom to ask when a topic is picked, and clears it on a second click', async () => {
    const { fixture, el } = await render(of(view()));
    const chips = Array.from(el.querySelectorAll<HTMLButtonElement>('.topic'));
    expect(chips.map((chip) => chip.textContent?.trim())).toEqual([
      'Hideout energy',
      'Treasurer',
      'Silver withdrawals',
      'Regear claims',
    ]);
    expect(el.querySelector('[data-testid="help-answer"]')?.textContent).toContain(
      'organigram.pickTopic',
    );

    chips[2].click();
    fixture.detectChanges();
    expect(chips[2].getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('[data-testid="help-answer"]')?.textContent).toContain(
      'organigram.askIn {"name":"Aurik","unit":"Treasury"}',
    );
    expect(el.querySelector('.board')?.classList).toContain('board--path');
    expect(el.querySelector('[data-unit="12"]')?.classList).toContain('branch--path');
    expect(el.querySelector('[data-unit="11"]')?.classList).not.toContain('branch--path');
    expect(texts(el, '.person--target .who__name')).toEqual(['Aurik']);

    chips[2].click();
    fixture.detectChanges();
    expect(chips[2].getAttribute('aria-pressed')).toBe('false');
    expect(el.querySelector('.person--target')).toBeNull();
    expect(el.querySelector('.board')?.classList).not.toContain('board--path');
  });

  it('says so when there is nobody yet, and offers a retry when loading fails', async () => {
    const empty = await render(of({ roles: [], logistics: [] }));
    expect(empty.el.textContent).toContain('organigram.empty');
    expect(empty.el.querySelector('.board')).toBeNull();
    TestBed.resetTestingModule();

    const failed = await render(throwError(() => new Error('down')));
    expect(failed.el.textContent).toContain('organigram.loadError');
    expect(failed.el.querySelector('.board')).toBeNull();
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
  });

  it('turns duties into topics, merging the same duty across people', () => {
    const topics = helpTopics([
      unit(1, 'Treasury', [
        member(1, 'Aurik', { duty: 'Regears' }),
        member(2, 'Quiet'),
        member(3, 'Blank', { duty: '   ' }),
      ]),
      unit(2, 'PvP', [member(4, 'Brann', { duty: ' regears ' })]),
    ]);
    expect(topics).toHaveLength(1);
    expect(topics[0].label).toBe('Regears');
    expect(topics[0].targets.map((target) => `${target.name}@${target.unitName}`)).toEqual([
      'Aurik@Treasury',
      'Brann@PvP',
    ]);
  });

  it('lights the joining line between the stem and the target units only', () => {
    // Five units, stem over the middle one (index 2), target index 0.
    const halves = [0, 1, 2, 3, 4].map((index) => busHalves(index, 5, [0]));
    expect(halves).toEqual([
      { left: false, right: true },
      { left: true, right: true },
      { left: true, right: false },
      { left: false, right: false },
      { left: false, right: false },
    ]);
    // Four units: the stem meets the line between index 1 and 2.
    expect(busHalves(2, 4, [3])).toEqual({ left: true, right: true });
    expect(busHalves(1, 4, [3])).toEqual({ left: false, right: false });
    // One unit: no joining line at all.
    expect(busHalves(0, 1, [0])).toEqual({ left: false, right: false });
  });
});
