import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import type { IntelMemberLifetime } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import { lifetimeRows, MemberLifetime, parts } from './member-lifetime';

const LIFE: IntelMemberLifetime = {
  pve: { total: 1000, royal: 100, outlands: 600, avalon: 0, hellgate: 0, corrupted_dungeon: 300, mists: 0 },
  gathering: { total: 50, fiber: 0, hide: 10, ore: 40, rock: 0, wood: 0 },
  crafting: 0,
  fishing: 20,
  farming: 0,
  crystal_league: 0,
  stats_at: null,
  fetched_at: '2026-12-08T06:00:00Z',
};

describe('lifetimeRows', () => {
  it('sets each figure against the guild median', () => {
    const rows = lifetimeRows(LIFE, { members: 30, pve: 400, gathering: 0, crafting: 10, fishing: 20, farming: 0 });
    const pve = rows.find((row) => row.key === 'pve')!;
    expect(pve.value).toBe(1000);
    expect(pve.times).toBe(2.5);
    expect(rows.find((row) => row.key === 'gathering')!.times).toBeNull();
    expect(rows.find((row) => row.key === 'fishing')!.times).toBe(1);
  });

  it('has no median without stored guild statistics', () => {
    expect(lifetimeRows(LIFE, null).every((row) => row.median === null && row.times === null)).toBe(true);
  });
});

describe('parts', () => {
  it('drops zeros and sorts the rest largest first', () => {
    const pve = parts(LIFE.pve, [
      { key: 'royal', label: 'intel.life.pve.royal' },
      { key: 'outlands', label: 'intel.life.pve.outlands' },
      { key: 'avalon', label: 'intel.life.pve.avalon' },
      { key: 'corrupted_dungeon', label: 'intel.life.pve.corrupted' },
    ]);
    expect(pve.map((part) => part.value)).toEqual([600, 300, 100]);
  });
});

describe('MemberLifetime', () => {
  async function render(lifetime: IntelMemberLifetime | null): Promise<string> {
    await TestBed.configureTestingModule({
      imports: [MemberLifetime],
      providers: [provideZonelessChangeDetection(), TranslateService],
    }).compileComponents();
    TestBed.inject(TranslateService).use('en');
    const fixture = TestBed.createComponent(MemberLifetime);
    fixture.componentRef.setInput('lifetime', lifetime);
    fixture.componentRef.setInput('medians', { members: 30, pve: 400, gathering: 0, crafting: 10, fishing: 20, farming: 0 });
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement.textContent as string;
  }

  it('shows where the PvE fame comes from, as shares', async () => {
    const text = await render(LIFE);
    expect(text).toContain('Outside our fights');
    expect(text).toContain('Outlands');
    expect(text).toContain('60%');
    expect(text).toContain('×2.5');
    expect(text).toContain('middle member of 30');
  });

  it('explains why there is nothing yet', async () => {
    const text = await render(null);
    expect(text).toContain('No lifetime statistics for this member yet');
  });
});
