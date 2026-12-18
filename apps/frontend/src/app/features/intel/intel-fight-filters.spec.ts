import { convertToParamMap } from '@angular/router';
import { describe, expect, it } from 'vitest';

import type { IntelFightInsight, IntelFightRow } from '../../core/models/api.models';
import {
  activeFightFilterCount,
  activeFightRangeCount,
  EMPTY_FIGHT_FILTERS,
  fightFilterParams,
  type IntelFightFilters,
  matchesFightFilters,
  NO_COMP,
  parseFightFilters,
} from './intel-fight-filters';

function insight(fight: Partial<IntelFightRow>, over: Partial<IntelFightInsight> = {}): IntelFightInsight {
  return {
    fight: {
      fight_id: 1,
      started_at: '2026-12-01T20:00:00Z',
      event_id: null,
      event_title: null,
      comp_id: null,
      comp_name: null,
      outcome: 'victory',
      opponent: 'Rivals',
      segments: 1,
      our_players: 20,
      enemy_players: 25,
      kills: 30,
      deaths: 10,
      kd_ratio: 3,
      kill_fame: 1000,
      death_fame: 500,
      avg_item_power: 1400,
      enemy_avg_item_power: 1350,
      estimated_silver_lost: null,
      ...fight,
    },
    first_blood: null,
    healers_lost: 0,
    tanks_lost: 0,
    healers_killed: 0,
    enemy_guilds: 2,
    enemy_guild_names: ['Rivals', 'Lesser Foes'],
    enemy_alliances: ['BIGA'],
    duration_minutes: 5,
    ...over,
  };
}

const filters = (over: Partial<IntelFightFilters>): IntelFightFilters => ({ ...EMPTY_FIGHT_FILTERS, ...over });

describe('intel fight filters', () => {
  it('passes every fight with no filter', () => {
    expect(matchesFightFilters(insight({}), EMPTY_FIGHT_FILTERS)).toBe(true);
  });

  it('matches any enemy guild or alliance, not only the main opponent', () => {
    expect(matchesFightFilters(insight({}), filters({ q: 'lesser' }))).toBe(true);
    expect(matchesFightFilters(insight({}), filters({ q: 'biga' }))).toBe(true);
    expect(matchesFightFilters(insight({}), filters({ q: 'nobody' }))).toBe(false);
  });

  it('filters on outcome, comp and the event link', () => {
    const row = insight({ outcome: 'defeat', comp_id: 7, comp_name: 'Brawl', event_id: 3 });
    expect(matchesFightFilters(row, filters({ outcome: 'victory' }))).toBe(false);
    expect(matchesFightFilters(row, filters({ outcome: 'defeat', comp: '7', event: 'yes' }))).toBe(true);
    expect(matchesFightFilters(row, filters({ comp: NO_COMP }))).toBe(false);
    expect(matchesFightFilters(insight({}), filters({ comp: NO_COMP, event: 'no' }))).toBe(true);
    expect(matchesFightFilters(row, filters({ event: 'no' }))).toBe(false);
  });

  it('bounds both sides, K/D and IP inclusively, and an unknown figure fails a bound', () => {
    const row = insight({});
    expect(matchesFightFilters(row, filters({ our_min: '20', our_max: '20' }))).toBe(true);
    expect(matchesFightFilters(row, filters({ enemy_max: '24' }))).toBe(false);
    expect(matchesFightFilters(row, filters({ kd_min: '2.5', ip_min: '1400' }))).toBe(true);
    expect(matchesFightFilters(row, filters({ ip_max: '1399' }))).toBe(false);
    expect(matchesFightFilters(insight({ kd_ratio: null }), filters({ kd_min: '0' }))).toBe(false);
  });

  it('round-trips through the URL and drops unusable values', () => {
    const parsed = parseFightFilters(
      convertToParamMap({ outcome: 'victory', comp: 'x', kd_min: '1.5', ip_max: '-3', member: '42', event: 'maybe' }),
    );
    expect(parsed).toMatchObject({ outcome: 'victory', comp: '', kd_min: '1.5', ip_max: '', member: '42', event: '' });
    expect(fightFilterParams(parsed)).toMatchObject({ outcome: 'victory', kd_min: '1.5', member: '42', comp: null });
    expect(activeFightFilterCount(parsed)).toBe(3);
    expect(activeFightRangeCount(parsed)).toBe(1);
  });
});
