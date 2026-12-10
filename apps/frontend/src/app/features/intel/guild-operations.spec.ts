import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { IntelPeriodView, ReportOperations } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { GuildOperations } from './guild-operations';

const PERIOD: IntelPeriodView = { key: '30d', from: '2026-11-09T00:00:00Z', to: '2026-12-09T00:00:00Z' };

const OPS: ReportOperations = {
  roster: 40,
  officers: 4,
  unlinked: 2,
  events_total: 12,
  events_live: 0,
  events_scheduled: 2,
  events_finished: 10,
  call_to_arms: 6,
  cta_rate: 50,
  attendance: 180,
  slots: 240,
  fill_rate: 75,
  role_need: { healer: 30, tank: 20 },
  role_fill: { healer: 22, tank: 20 },
  inactive_members: ['Sleepy', 'Ghost'],
};

async function settle(fixture: ComponentFixture<GuildOperations>): Promise<void> {
  for (let i = 0; i < 6; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
  }
}

async function mount(report: ReturnType<typeof vi.fn>) {
  await TestBed.configureTestingModule({
    imports: [GuildOperations],
    providers: [provideZonelessChangeDetection(), TranslateService, { provide: IntelService, useValue: { report } }],
  }).compileComponents();
  TestBed.inject(TranslateService).use('en');
  const fixture = TestBed.createComponent(GuildOperations);
  fixture.componentRef.setInput('period', PERIOD);
  await settle(fixture);
  return fixture;
}

describe('GuildOperations', () => {
  it('reads the members period and shows fill, short roles and inactive members', async () => {
    const report = vi.fn().mockReturnValue(of({ operations: OPS }));
    const fixture = await mount(report);
    expect(report).toHaveBeenCalledWith(PERIOD.from, PERIOD.to);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Event operations');
    expect(text).toContain('75%');
    expect(text).toContain('Short by 8');
    expect(text).toContain('Covered');
    expect(text).toContain('Sleepy');
    expect(text).toContain('of 40 members, no signups');
  });

  it('stays hidden when the report fails', async () => {
    const fixture = await mount(vi.fn().mockReturnValue(throwError(() => new Error('forbidden'))));
    expect((fixture.nativeElement.textContent as string).trim()).toBe('');
  });
});
