import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { IntelAlliance, IntelPeriodView } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import { IntelAlliancePage } from './intel-alliance';
import { IntelPeriodState } from './intel-period';

const PERIOD: IntelPeriodView = { key: '30d', from: '2026-11-09T00:00:00Z', to: '2026-12-09T00:00:00Z' };

const ALLIANCE: IntelAlliance = {
  period: PERIOD,
  fights: 12,
  guilds: [
    {
      name: 'Weaklings',
      own: true,
      fights: 10,
      wins: 6,
      decided: 9,
      win_rate: 66.7,
      avg_players: 18.5,
      kills: 120,
      deaths: 80,
      kill_fame: 4_200_000,
      player_share: 70,
      kill_share: 75,
    },
    {
      name: 'Brothers',
      own: false,
      fights: 5,
      wins: 4,
      decided: 5,
      win_rate: 80,
      avg_players: 9,
      kills: 40,
      deaths: 20,
      kill_fame: 1_100_000,
      player_share: 30,
      kill_share: 25,
    },
  ],
  alone: { fights: 7, wins: 3, decided: 7, win_rate: 42.9 },
  together: { fights: 5, wins: 4, decided: 5, win_rate: 80 },
};

async function settle(fixture: ComponentFixture<IntelAlliancePage>): Promise<void> {
  for (let i = 0; i < 6; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
  }
}

async function mount(alliance: ReturnType<typeof vi.fn>) {
  await TestBed.configureTestingModule({
    imports: [IntelAlliancePage],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      TranslateService,
      IntelPeriodState,
      { provide: IntelService, useValue: { alliance } },
    ],
  }).compileComponents();
  TestBed.inject(TranslateService).use('en');
  const fixture = TestBed.createComponent(IntelAlliancePage);
  await settle(fixture);
  return fixture;
}

describe('IntelAlliancePage', () => {
  it('compares together and alone, and weighs each guild', async () => {
    const alliance = vi.fn().mockReturnValue(of(ALLIANCE));
    const fixture = await mount(alliance);
    expect(alliance).toHaveBeenCalledWith({ period: '30d' });
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Win rate together');
    expect(text).toContain('5 fights, 4 won');
    expect(text).toContain('we win 80% of decided fights; with one guild alone, 42.9%');
    expect(text).toContain('Who carries the weight?');
    expect(text).toContain('Brothers');
    expect(text).toContain('Our guild');
    expect(fixture.nativeElement.querySelectorAll('app-meter').length).toBe(4);
  });

  it('says when there is nothing to compare', async () => {
    const solo: IntelAlliance = {
      ...ALLIANCE,
      guilds: [ALLIANCE.guilds[0]],
      together: { fights: 0, wins: 0, decided: 0, win_rate: null },
    };
    const fixture = await mount(vi.fn().mockReturnValue(of(solo)));
    expect(fixture.nativeElement.textContent).toContain('Nothing to compare yet');
  });

  it('shows the empty state without fights', async () => {
    const empty: IntelAlliance = { ...ALLIANCE, fights: 0, guilds: [] };
    const fixture = await mount(vi.fn().mockReturnValue(of(empty)));
    expect(fixture.nativeElement.textContent).toContain('No fights with a guild of ours on record');
  });

  it('offers a retry when loading fails', async () => {
    const alliance = vi.fn().mockReturnValue(throwError(() => new Error('offline')));
    const fixture = await mount(alliance);
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong.');
  });
});
