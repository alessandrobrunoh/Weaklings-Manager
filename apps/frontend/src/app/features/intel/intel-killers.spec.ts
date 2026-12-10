import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { IntelKillers } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { IntelKillersPanel } from './intel-killers';
import { IntelPeriodState } from './intel-period';

const KILLERS: IntelKillers = {
  period: { key: '30d', from: '2026-11-09T00:00:00Z', to: '2026-12-09T00:00:00Z' },
  against_us: {
    kills: 14,
    killers: [{ name: 'Brute', guild_name: 'Nemesis', weapon: '2H_CLAYMORE', kills: 6 }],
    weapons: [{ weapon: '2H_CLAYMORE', count: 6 }],
    guilds: [{ name: 'Nemesis', kills: 9 }],
  },
  by_us: { kills: 0, killers: [], weapons: [], guilds: [] },
};

async function settle(fixture: ComponentFixture<IntelKillersPanel>): Promise<void> {
  for (let i = 0; i < 6; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
  }
}

async function mount(killers: ReturnType<typeof vi.fn>) {
  await TestBed.configureTestingModule({
    imports: [IntelKillersPanel],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      TranslateService,
      IntelPeriodState,
      { provide: IntelService, useValue: { killers } },
    ],
  }).compileComponents();
  TestBed.inject(TranslateService).use('en');
  const fixture = TestBed.createComponent(IntelKillersPanel);
  await settle(fixture);
  return fixture;
}

describe('IntelKillersPanel', () => {
  it('shows both directions of the ledger for the default period', async () => {
    const killers = vi.fn().mockReturnValue(of(KILLERS));
    const fixture = await mount(killers);
    expect(killers).toHaveBeenCalledWith({ period: '30d' });
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Who kills us');
    expect(text).toContain('14 of our players');
    expect(text).toContain('Brute');
    expect(text).toContain('Nemesis');
    expect(text).toContain('Claymore');
    expect(text).toContain('Whom we kill');
    expect(text).toContain('No kills recorded in this period.');
  });

  it('offers a retry when loading fails', async () => {
    const killers = vi.fn().mockReturnValue(throwError(() => new Error('offline')));
    const fixture = await mount(killers);
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong.');
  });
});
