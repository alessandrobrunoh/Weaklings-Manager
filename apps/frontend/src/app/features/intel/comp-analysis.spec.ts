import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { IntelCompAnalysis } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { chartChrome, roleColors } from '../../shared/components/chart/chart-theme';
import { bestHealerBucket, CompAnalysis, deathsPerAppearance } from './comp-analysis';
import { buildRoleMixChart } from './intel-charts';

const record = (fights: number, wins: number, decided = fights) => ({
  fights,
  wins,
  decided,
  win_rate: decided > 0 ? (wins / decided) * 100 : null,
});

const ANALYSIS: IntelCompAnalysis = {
  fights: 12,
  by_size: [
    { bucket: '11-20', ...record(8, 6), roles: [{ role: 'dps', count: 100 }, { role: 'healer', count: 25 }] },
    { bucket: '31+', ...record(4, 1), roles: [{ role: 'dps', count: 120 }, { role: 'tank', count: 20 }] },
  ],
  healer_share: [
    { bucket: '<10', ...record(4, 1) },
    { bucket: '15-20', ...record(6, 5) },
    { bucket: '20+', ...record(2, 2) },
  ],
  role_mix: {
    ours: [{ role: 'dps', count: 220 }, { role: 'healer', count: 25 }],
    theirs: [{ role: 'dps', count: 300 }, { role: 'unknown', count: 40 }],
  },
  our_weapons: [{ weapon: '2H_CLAYMORE', role: 'dps', appearances: 40, deaths: 10, ...record(9, 6) }],
  enemy_weapons: [{ weapon: '2H_LONGBOW', role: 'dps', appearances: 30, deaths: 0, ...record(7, 2) }],
  role_deaths: [{ role: 'dps', appearances: 220, deaths: 110, deaths_per_appearance: 0.5 }],
};

describe('bestHealerBucket', () => {
  it('ignores buckets with too few decided fights', () => {
    expect(bestHealerBucket(ANALYSIS.healer_share)?.bucket).toBe('15-20');
    expect(bestHealerBucket([])).toBeNull();
  });
});

describe('deathsPerAppearance', () => {
  it('divides deaths by appearances', () => {
    expect(deathsPerAppearance(ANALYSIS.our_weapons[0])).toBe(0.25);
    expect(deathsPerAppearance({ ...ANALYSIS.our_weapons[0], appearances: 0 })).toBeNull();
  });
});

describe('buildRoleMixChart', () => {
  it('stacks shares per row, drops absent roles and keeps counts in the table', () => {
    const chart = buildRoleMixChart({
      rows: [
        { label: 'Us', counts: [{ role: 'dps', count: 3 }, { role: 'healer', count: 1 }] },
        { label: 'Them', counts: [{ role: 'dps', count: 2 }] },
      ],
      roles: ['tank', 'healer', 'dps'],
      roleName: (role) => role,
      groupHeader: 'Side',
      colors: roleColors(false),
      chrome: chartChrome(false),
    });
    const series = chart.option.series as { name: string; data: number[] }[];
    expect(series.map((s) => s.name)).toEqual(['healer', 'dps']);
    expect(series[1].data).toEqual([75, 100]);
    expect(chart.tableHead).toEqual(['Side', 'healer', 'dps']);
    expect(chart.tableRows[0]).toEqual(['Us', '1 (25%)', '3 (75%)']);
  });
});

describe('CompAnalysis', () => {
  async function render(analysis: IntelCompAnalysis) {
    const weaponRoles = vi.fn().mockReturnValue(of([{ weapon: '2H_HOLYSTAFF', role: 'healer', kind: 'holy', sure: false }]));
    await TestBed.configureTestingModule({
      imports: [CompAnalysis],
      providers: [provideZonelessChangeDetection(), TranslateService, { provide: IntelService, useValue: { weaponRoles } }],
    }).compileComponents();
    TestBed.inject(TranslateService).use('en');
    const fixture = TestBed.createComponent(CompAnalysis);
    fixture.componentRef.setInput('analysis', analysis);
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, weaponRoles };
  }

  it('answers each comp question once', async () => {
    const { fixture } = await render(ANALYSIS);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('How the comp changes with numbers');
    expect(text).toContain('Best with 15-20% healers');
    expect(text).toContain('Claymore');
    expect(text).toContain('Longbow');
    expect(text).toContain('0.5');
  });

  it('loads the weapon role table only when the panel opens', async () => {
    const { fixture, weaponRoles } = await render(ANALYSIS);
    expect(weaponRoles).not.toHaveBeenCalled();
    // jsdom does not deliver <details> toggle events, so open it the way the handler sees it.
    const details = fixture.nativeElement.querySelector('details') as HTMLDetailsElement;
    details.open = true;
    const page = fixture.componentInstance as unknown as { onReferenceToggle: (event: Event) => void };
    page.onReferenceToggle({ target: details } as unknown as Event);
    page.onReferenceToggle({ target: details } as unknown as Event);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(weaponRoles).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.textContent).toContain('To check');
  });

  it('says so when no fight has player data', async () => {
    const { fixture } = await render({ ...ANALYSIS, fights: 0 });
    expect(fixture.nativeElement.textContent).toContain('No fight in this period has player data');
  });
});
