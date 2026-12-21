import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { GuildRosterMember, GuildRosterView } from '../../../core/models/api.models';
import { ApiService } from '../../../core/services/api.service';
import { TranslateService } from '../../../core/services/translate.service';
import { GuildRoster } from './guild-roster';
import {
  buildCompliancePercent,
  filterMembers,
  itemDisplayName,
  itemIconUrl,
  missingBattleCount,
  toEquipmentSlots,
  verdictTone,
} from './guild-roster.logic';

function member(overrides: Partial<GuildRosterMember>): GuildRosterMember {
  return {
    albion_player_id: 'p1',
    name: 'Alpha',
    user_id: 1,
    username: 'alpha',
    battles_present: 1,
    kills: 0,
    deaths: 0,
    assists: 0,
    kill_fame: 0,
    death_fame: 0,
    item_power: 0,
    damage_done: 0,
    healing_done: 0,
    role: null,
    loadout: [],
    loadout_source: null,
    observations: 0,
    weapons_seen: [],
    assigned: null,
    verdict: 'no_event',
    mismatched_slots: [],
    matched_build: null,
    ...overrides,
  };
}

const VERDICTS = { exact: 0, similar: 0, other_build: 0, wrong: 0, unobserved: 0, no_seat: 0, no_event: 0 };

describe('guild roster logic', () => {
  it('scores build compliance over seated members whose build was seen', () => {
    expect(buildCompliancePercent({ ...VERDICTS, exact: 6, similar: 2, other_build: 1, wrong: 1, unobserved: 5 })).toBe(80);
    expect(buildCompliancePercent({ ...VERDICTS, unobserved: 3, no_seat: 2 })).toBeNull();
  });

  it('filters members by verdict and counts the battles not synced yet', () => {
    const members = [member({ name: 'A', verdict: 'exact' }), member({ name: 'B', verdict: 'wrong' })];
    expect(filterMembers(members, 'all')).toHaveLength(2);
    expect(filterMembers(members, 'wrong').map((m) => m.name)).toEqual(['B']);
    expect(
      missingBattleCount({ battle_ids: [1, 2, 3], stored_battle_ids: [2] } as GuildRosterView),
    ).toBe(2);
  });

  it('renders observed items from their identifier and planned ones from their stored icon', () => {
    expect(itemIconUrl({ slot: 'weapon', item_type: 'T8_2H_HOLYSTAFF@2', name: null, icon: null })).toBe(
      'https://render.albiononline.com/v1/item/T8_2H_HOLYSTAFF%402.png',
    );
    expect(itemIconUrl({ slot: 'weapon', item_type: '2H_HOLYSTAFF', name: 'Holy', icon: 'https://x/icon.png' })).toBe(
      'https://x/icon.png',
    );
    expect(itemDisplayName('T8_2H_HOLYSTAFF@2')).toBe('2h Holystaff');
    expect(toEquipmentSlots([{ slot: 'head', item_type: 'T8_HEAD_CLOTH_SET2', name: null, icon: null }])[0]).toMatchObject({
      loadout: 'main',
      slot: 'head',
      openalbion_item_name: 'Head Cloth Set2',
    });
  });

  it('tones only the judged verdicts', () => {
    expect(verdictTone('exact')).toBe('success');
    expect(verdictTone('wrong')).toBe('error');
    expect(verdictTone('no_seat')).toBe('neutral');
  });
});

describe('GuildRoster', () => {
  async function render(kind: 'battle' | 'fight', roster: GuildRosterView) {
    const api = { get: vi.fn().mockReturnValue(of(roster)) };
    await TestBed.configureTestingModule({
      imports: [GuildRoster],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: api },
        TranslateService,
      ],
    }).compileComponents();
    TestBed.inject(TranslateService).use('en');
    const fixture = TestBed.createComponent(GuildRoster);
    fixture.componentRef.setInput('kind', kind);
    fixture.componentRef.setInput('entityId', 7);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, api, text: () => fixture.nativeElement.textContent as string };
  }

  it('loads the fight roster and shows the seat check, the absent members and the battles column', async () => {
    const { api, text } = await render('fight', {
      battle_ids: [1, 2],
      stored_battle_ids: [1, 2],
      event: { id: 3, title: 'Castle call' },
      members: [
        member({
          name: 'Alpha',
          battles_present: 2,
          kills: 4,
          verdict: 'similar',
          mismatched_slots: ['head'],
          loadout: [{ slot: 'weapon', item_type: 'T8_2H_HOLYSTAFF', name: null, icon: null }],
          assigned: { build_id: 5, name: 'Holy healer', role: 'healer', party_name: 'Party 1', items: [] },
        }),
        member({ albion_player_id: 'p2', name: 'Bravo', user_id: null, username: null, verdict: 'no_seat' }),
      ],
      absent: [{ user_id: 9, username: 'charlie', build_name: 'Golem', party_name: 'Party 2' }],
      verdicts: { ...VERDICTS, similar: 1, no_seat: 1 },
    });

    expect(api.get).toHaveBeenCalledWith('api/fights/7/roster');
    expect(text()).toContain('Compared with Castle call');
    expect(text()).toContain('Holy healer');
    expect(text()).toContain('Differs in: Helmet');
    expect(text()).toContain('No linked account');
    expect(text()).toContain('charlie');
    expect(text()).toContain('2 / 2');
  });

  it('reads the battle roster and leaves the seat columns out without an event', async () => {
    const { api, text } = await render('battle', {
      battle_ids: [7],
      stored_battle_ids: [],
      event: null,
      members: [],
      absent: [],
      verdicts: VERDICTS,
    });

    expect(api.get).toHaveBeenCalledWith('api/battles/7/roster');
    expect(text()).toContain('1 battles are not synced yet');
    expect(text()).not.toContain('Build check');
  });
});
