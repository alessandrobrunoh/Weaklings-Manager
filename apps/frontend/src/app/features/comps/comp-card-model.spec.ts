import { describe, expect, it } from 'vitest';

import type { BuildRole, CompBuildEntry } from '../../core/models/api.models';
import { categoryIcon, categoryTone, relativeAge, weaponPreview } from './comp-card-model';

function entry(id: number, role: BuildRole, quantity: number): CompBuildEntry {
  return {
    build_id: id,
    quantity,
    build: {
      id,
      name: `Build ${id}`,
      description: null,
      role,
      category_id: 1,
      version: 1,
      category_name: 'ZvZ',
      created_by_id: 1,
      created_by_username: 'officer',
      updated_at: '2026-09-01T00:00:00Z',
      item_count: 1,
      main_item_count: 1,
      archived_at: null,
      weapon_key: `weapon:W${id}`,
      weapon_name: null,
    },
  };
}

describe('categoryTone', () => {
  it('gives the well-known styles their colour whatever the id', () => {
    expect(categoryTone({ id: 7, name: 'Lady Kite' })).toBe('info');
    expect(categoryTone({ id: 7, name: 'Brawl' })).toBe('danger');
    expect(categoryTone({ id: 7, name: 'Bomb squad' })).toBe('warning');
    expect(categoryTone({ id: 7, name: 'Open world' })).toBe('success');
    expect(categoryIcon({ id: 7, name: 'Brawl' })).toBe('swords');
  });

  it('keeps any other category on one stable colour', () => {
    expect(categoryTone({ id: 3, name: 'ZvZ' })).toBe(categoryTone({ id: 3, name: 'Renamed' }));
    expect(categoryIcon({ id: 3, name: 'ZvZ' })).toBe('shield');
  });
});

describe('weaponPreview', () => {
  it('shows the front line first, most-used first, and counts the rest', () => {
    const preview = weaponPreview(
      [entry(1, 'dps', 5), entry(2, 'tank', 1), entry(3, 'tank', 4), entry(4, 'healer', 2)],
      3,
    );
    expect(preview.shown.map((item) => item.buildId)).toEqual([3, 2, 4]);
    expect(preview.more).toBe(1);
  });
});

describe('relativeAge', () => {
  const now = Date.parse('2026-09-10T12:00:00Z');

  it('says how long ago in the reader’s language', () => {
    expect(relativeAge('2026-09-08T12:00:00Z', now, 'en')).toBe('2 days ago');
    expect(relativeAge('2026-09-10T11:59:50Z', now, 'en')).toBe('this minute');
  });

  it('reads an unparseable date as a dash', () => {
    expect(relativeAge('nope', now, 'en')).toBe('—');
    expect(relativeAge(null, now, 'en')).toBe('—');
  });
});
