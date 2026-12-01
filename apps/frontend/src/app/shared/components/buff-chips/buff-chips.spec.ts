import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActiveBuff, UserBuffsView } from '../../../core/models/api.models';
import { ApiService } from '../../../core/services/api.service';
import { TranslateService } from '../../../core/services/translate.service';
import { BuffChips } from './buff-chips';
import {
  activeBuffChips,
  type BuffChipItem,
  formatSignedAmount,
  formatSignedPercent,
  MINUS,
  splitBuffChips,
  toPercent,
} from './buff-format';
import { UserBuffChips } from './user-buff-chips';

const callerCut: ActiveBuff = {
  assignment_id: null,
  definition_id: 1,
  name: "Caller's Cut",
  target: 'split_weight',
  stacking: 'unique',
  value_percent: '3',
  source: 'rule',
  expires_at: null,
};

const penalty: ActiveBuff = {
  assignment_id: 9,
  definition_id: 2,
  name: 'Warn penalty',
  target: 'xp_multiplier',
  stacking: 'stack',
  value_percent: '-10.50',
  source: 'warn',
  expires_at: '2026-12-31T00:00:00Z',
};

describe('buff-format', () => {
  it('parses API decimals and falls back to 0', () => {
    expect(toPercent('3.25')).toBe(3.25);
    expect(toPercent(-5)).toBe(-5);
    expect(toPercent('n/a')).toBe(0);
    expect(toPercent(null)).toBe(0);
  });

  it('always writes the sign of a percent and of a silver delta', () => {
    expect(formatSignedPercent('3', 'en')).toBe('+3%');
    expect(formatSignedPercent('-12.5', 'en')).toBe(`${MINUS}12.5%`);
    expect(formatSignedPercent(0, 'en')).toBe('0%');
    expect(formatSignedAmount('14229.4', 'en')).toBe('+14,229');
    expect(formatSignedAmount(-749, 'en')).toBe(`${MINUS}749`);
    expect(formatSignedAmount(null, 'en')).toBe('0');
  });

  it('puts buffs before debuffs, strongest first', () => {
    const chips = activeBuffChips([penalty, callerCut]);
    expect(chips.map((chip) => chip.name)).toEqual(["Caller's Cut", 'Warn penalty']);
    expect(chips[0]).toMatchObject({ id: 'd1-1', percent: 3, expiresAt: null, source: 'rule' });
    expect(chips[1]).toMatchObject({ id: 'a9', percent: -10.5, expiresAt: '2026-12-31T00:00:00Z' });
  });

  it('maps split buffs without an expiry', () => {
    const chips = splitBuffChips([
      { name: 'Probation', percent: '-5', source: 'manual' },
      { name: "Caller's Cut", percent: '3', source: 'rule' },
    ]);
    expect(chips.map((chip) => chip.percent)).toEqual([3, -5]);
    expect(chips[0].expiresAt).toBeUndefined();
    expect(splitBuffChips(undefined)).toEqual([]);
  });
});

describe('BuffChips', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [BuffChips],
      providers: [provideZonelessChangeDetection(), TranslateService],
    });
    TestBed.inject(TranslateService).use('en');
  });

  function render(buffs: readonly BuffChipItem[], showExpiry = false) {
    const fixture = TestBed.createComponent(BuffChips);
    fixture.componentRef.setInput('buffs', buffs);
    fixture.componentRef.setInput('showExpiry', showExpiry);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('renders nothing for an empty list', () => {
    expect(render([]).querySelector('ul')).toBeNull();
  });

  it('marks a debuff with more than colour', () => {
    const root = render(activeBuffChips([callerCut, penalty]), true);
    const items = root.querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0].getAttribute('data-buff-kind')).toBe('buff');
    expect(items[0].textContent).toContain('+3%');
    expect(items[0].textContent).toContain('until revoked');
    expect(items[1].getAttribute('data-buff-kind')).toBe('debuff');
    expect(items[1].classList).toContain('buff-chip--debuff');
    expect(items[1].querySelector('.sr-only')?.textContent).toContain('Debuff');
    expect(items[1].textContent).toContain(`${MINUS}10.5%`);
    expect(items[1].textContent).toContain('until');
  });

  it('hides the expiry unless asked', () => {
    const root = render(activeBuffChips([penalty]));
    expect(root.textContent).not.toContain('until');
  });
});

describe('UserBuffChips', () => {
  let api: { get: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    api = { get: vi.fn() };
    TestBed.configureTestingModule({
      imports: [UserBuffChips],
      providers: [provideZonelessChangeDetection(), TranslateService, { provide: ApiService, useValue: api }],
    });
    TestBed.inject(TranslateService).use('en');
  });

  async function render(userId: number) {
    const fixture = TestBed.createComponent(UserBuffChips);
    fixture.componentRef.setInput('userId', userId);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it("loads and shows the member's live buffs", async () => {
    const view: UserBuffsView = { user_id: 7, buffs: [callerCut], totals: [] };
    api.get.mockReturnValue(of(view));
    const root = await render(7);
    expect(api.get).toHaveBeenCalledWith('api/progression/buffs/users/7');
    expect(root.querySelector('h3')?.textContent).toContain('Active buffs');
    expect(root.textContent).toContain("Caller's Cut");
  });

  it('stays empty without buffs or on error', async () => {
    api.get.mockReturnValue(of({ user_id: 7, buffs: [], totals: [] }));
    expect((await render(7)).querySelector('section')).toBeNull();

    api.get.mockReturnValue(throwError(() => new Error('forbidden')));
    expect((await render(8)).querySelector('section')).toBeNull();
  });
});
