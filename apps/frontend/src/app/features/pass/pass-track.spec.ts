import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PassRewardView, ProgressionPassView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import { PassTrack } from './pass-track';

const reward = (
  id: number,
  level: number,
  kind: string,
  state: string,
  delivery: PassRewardView['delivery'] = 'manual',
): PassRewardView => ({
  id,
  season_id: 1,
  level,
  title: `Reward ${id}`,
  kind,
  quantity: id === 2 ? 3 : 1,
  automatic: kind === 'buff' || kind === 'achievement',
  delivery: kind === 'buff' || kind === 'achievement' ? 'automatic' : delivery,
  state,
});

/** Twenty levels, the caller at 5, rewards at 3 (claimable), 5, 5 and 12. */
function passFixture(): ProgressionPassView {
  return {
    season: { id: 1, name: 'Season 1', starts_at: '2026-01-01T00:00:00Z', ends_at: null, is_active: true },
    max_level: 20,
    levels: Array.from({ length: 20 }, (_, index) => ({ level: index + 1, xp: index * 100 })),
    ranks: [],
    rates: {
      message: 1,
      message_cooldown_secs: 60,
      message_min_chars: 10,
      event_create: 25,
      fight_attendance: 20,
      event_complete: 15,
      vod: 0,
    },
    rewards: [
      reward(1, 3, 'item', 'unlocked'),
      reward(2, 5, 'title', 'locked', 'automatic'),
      reward(3, 5, 'buff', 'unlocked'),
      { ...reward(4, 12, 'silver', 'locked'), silver_amount: 100_000 },
    ],
    me: {
      level: 5,
      xp: 450,
      level_floor_xp: 400,
      next_level_at: 500,
      xp_to_next: 50,
      multiplier: '1.00',
      pace_window_days: 14,
      albion_linked: true,
      lifetime_xp: 450,
      exempt: false,
    },
    members: [],
    week: { events: 0, xp: 0, rank_change: 0 },
    season_rewards: [],
    inventory: { available: 0, requested: 0 },
  } as unknown as ProgressionPassView;
}

const scrollCalls: ScrollToOptions[] = [];

async function mount() {
  await TestBed.configureTestingModule({
    imports: [PassTrack],
    providers: [
      provideZonelessChangeDetection(),
      {
        provide: TranslateService,
        useValue: {
          t: (key: string, params?: Record<string, string | number>) =>
            params ? `${key}|${Object.values(params).join('|')}` : key,
          locale: () => 'en-US',
        },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(PassTrack);
  fixture.componentRef.setInput('pass', passFixture());
  fixture.componentRef.setInput('meId', 7);
  fixture.detectChanges();
  await fixture.whenStable();
  return fixture;
}

describe('PassTrack', () => {
  beforeEach(() => {
    scrollCalls.length = 0;
    // jsdom lays nothing out and has no element scrolling: record where the track is sent.
    Element.prototype.scrollTo = function (options?: ScrollToOptions | number) {
      if (typeof options === 'object') {
        scrollCalls.push(options);
      }
    } as Element['scrollTo'];
    Element.prototype.scrollBy = function () {} as Element['scrollBy'];
  });

  afterEach(() => TestBed.resetTestingModule());

  it('draws a column per level and says where each reward goes', async () => {
    const fixture = await mount();
    const host: HTMLElement = fixture.nativeElement;

    expect(host.querySelectorAll('.col')).toHaveLength(20);
    // Every column has the same node row, the current one included, so nothing steps down.
    expect(host.querySelectorAll('.col .col__node')).toHaveLength(20);
    expect(host.querySelector('.col--current')?.getAttribute('aria-current')).toBe('step');

    const cards = [...host.querySelectorAll<HTMLElement>('.rcard')];
    expect(cards).toHaveLength(4);
    const dest = (index: number) => cards[index].querySelector('.dest')?.textContent?.trim();
    expect(dest(0)).toBe('pass.state.toInventory');
    expect(dest(1)).toBe('pass.state.applied');
    expect(dest(2)).toBe('pass.state.automatic');
    expect(dest(3)).toBe('pass.state.toBalance');
    expect(cards[1].querySelector('.qty')?.textContent?.trim()).toBe('×3');
  });

  it('marks the levels with rewards on the minimap and scrolls the track from the keyboard', async () => {
    const fixture = await mount();
    const host: HTMLElement = fixture.nativeElement;
    const slider = host.querySelector<HTMLElement>('[role="slider"]')!;

    expect(slider.getAttribute('aria-valuemax')).toBe('20');
    const markers = [...host.querySelectorAll('.minimap__reward')];
    expect(markers).toHaveLength(3);
    // Level 3's item waits to be claimed; level 5's buff was granted on its own.
    expect(markers.map((marker) => marker.classList.contains('minimap__reward--claimable'))).toEqual([
      true,
      false,
      false,
    ]);

    scrollCalls.length = 0;
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    // Without layout the column falls back to 168px and the rail to 0px: level 20 is 19 columns in.
    expect(scrollCalls.at(-1)).toEqual({ left: 19 * 168 + 84, behavior: 'instant' });
  });

  it('lists every reward grouped by level and follows the filter', async () => {
    const fixture = await mount();
    const host: HTMLElement = fixture.nativeElement;
    const listButton = [...host.querySelectorAll<HTMLButtonElement>('.seg__btn')].find((button) =>
      button.textContent?.includes('pass.view.list'),
    )!;

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    listButton.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(host.querySelector('.rail')).toBeNull();
    expect([...host.querySelectorAll('.lgroup__label')].map((label) => label.textContent?.trim())).toEqual([
      'season.pass.level|3',
      'season.pass.level|5',
      'season.pass.level|12',
    ]);
    expect(host.querySelectorAll('.lcard')).toHaveLength(4);

    const silverPill = [...host.querySelectorAll<HTMLButtonElement>('.pill')].find((button) =>
      button.textContent?.includes('pass.filter.silver'),
    )!;
    silverPill.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(host.querySelectorAll('.lcard')).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it('claims every unlocked reward that needs claiming', async () => {
    const fixture = await mount();
    const emitted: number[][] = [];
    fixture.componentInstance.claim.subscribe((ids) => emitted.push(ids));

    fixture.nativeElement.querySelector('.claim').click();
    expect(emitted).toEqual([[1]]);
  });
});
