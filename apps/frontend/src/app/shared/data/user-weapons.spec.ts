import { describe, expect, it } from 'vitest';

import type { OpenAlbionItem, ParticipantWeapon, UserWeapon } from '../../core/models/api.models';
import {
  buildWeaponEntries,
  countWeaponDraftChanges,
  draftsFromWeapons,
  filterWeaponEntries,
  groupWeaponEntries,
  groupWeaponDrafts,
  groupBuildsByWeapon,
  manageUserWeaponsRequest,
  seatWeaponWarning,
  sortBenchForWeapon,
  summarizeWeaponDrafts,
  updateMyWeaponsRequest,
  weaponDraftsChanged,
  weaponFiltersActive,
  weaponFamilyOfKey,
  weaponCertified,
  weaponFit,
  weaponKeyForIdentifier,
  weaponOptionsFromCatalog,
  withCertification,
  type WeaponDraft,
  type WeaponFilters,
} from './user-weapons';
import type { WeaponFamilyId } from './albion-weapon-families';

const POLE = 'weapon:2H_POLEHAMMER';
const HOLY = 'weapon:MAIN_HOLYSTAFF';

function weapon(
  weapon_key: string,
  proficiency: ParticipantWeapon['proficiency'],
  locked = false,
  certified = false,
): ParticipantWeapon {
  return { weapon_key, proficiency, locked, certified };
}

function row(
  weapon_key: string,
  weapon_name: string,
  proficiency: UserWeapon['proficiency'],
  extra: Partial<UserWeapon> = {},
): UserWeapon {
  return {
    weapon_key,
    weapon_name,
    proficiency,
    locked: false,
    certified: false,
    certified_by_user_id: null,
    certified_by_name: null,
    certified_at: null,
    updated_at: '',
    ...extra,
  };
}

describe('weaponKeyForIdentifier', () => {
  it('strips tier and enchantment', () => {
    expect(weaponKeyForIdentifier('T8_2H_POLEHAMMER@2')).toBe(POLE);
    expect(weaponKeyForIdentifier('main_holystaff')).toBe(HOLY);
  });
});

describe('weapon requests', () => {
  const drafts: WeaponDraft[] = [
    { weapon_key: POLE, weapon_name: 'Polehammer', proficiency: 'main', locked: false },
    { weapon_key: HOLY, weapon_name: 'Holy Staff', proficiency: 'basic', locked: true },
    { weapon_key: 'weapon:2H_BOW', weapon_name: 'Bow', proficiency: null, locked: true },
    { weapon_key: 'weapon:2H_AXE', weapon_name: 'Greataxe', proficiency: null, locked: false },
  ];

  it('sends only declared, unlocked weapons for the member', () => {
    expect(updateMyWeaponsRequest(drafts)).toEqual({
      weapons: [{ weapon_key: POLE, proficiency: 'main' }],
    });
  });

  it('sends levels and locks for the officer and drops empty rows', () => {
    expect(manageUserWeaponsRequest(drafts).weapons).toEqual([
      { weapon_key: POLE, proficiency: 'main', locked: false },
      { weapon_key: HOLY, proficiency: 'basic', locked: true },
      { weapon_key: 'weapon:2H_BOW', proficiency: null, locked: true },
    ]);
  });

  it('detects changes regardless of order', () => {
    expect(weaponDraftsChanged(drafts, [...drafts].reverse())).toBe(false);
    expect(
      weaponDraftsChanged(drafts, [{ ...drafts[0], proficiency: 'basic' }, ...drafts.slice(1)]),
    ).toBe(true);
  });

  it('orders loaded rows main, basic, then rows with no level', () => {
    const rows = draftsFromWeapons([
      row('weapon:A', 'Zed', null, { locked: true }),
      row('weapon:B', 'Basic', 'basic'),
      row('weapon:C', 'Main', 'main'),
    ]);
    expect(rows.map((entry) => entry.weapon_name)).toEqual(['Main', 'Basic', 'Zed']);
  });

  it('never sends a certification with a list save', () => {
    const certifiedOnly: WeaponDraft[] = [
      { weapon_key: POLE, weapon_name: 'Polehammer', proficiency: null, locked: false, certified: true },
    ];
    expect(updateMyWeaponsRequest(certifiedOnly).weapons).toEqual([]);
    expect(manageUserWeaponsRequest(certifiedOnly).weapons).toEqual([]);
  });
});

describe('withCertification', () => {
  const draft = (key: string, proficiency: WeaponDraft['proficiency'], certified = false): WeaponDraft => ({
    weapon_key: key,
    weapon_name: key,
    proficiency,
    locked: false,
    certified,
  });

  it('takes only the certification into the draft, keeping an unsaved level', () => {
    const certifiedRow = row(POLE, 'Polehammer', 'basic', {
      certified: true,
      certified_by_name: 'olga',
    });
    // The officer changed the level to Main without saving; the server still says Base.
    const next = withCertification([draft(POLE, 'main'), draft(HOLY, 'basic')], POLE, certifiedRow, 'draft');
    expect(next.find((entry) => entry.weapon_key === POLE)).toMatchObject({
      proficiency: 'main',
      certified: true,
      certified_by_name: 'olga',
    });
    expect(next.find((entry) => entry.weapon_key === HOLY)?.proficiency).toBe('basic');
  });

  it('adds a certified weapon nobody declared and drops it again once withdrawn', () => {
    const certifiedRow = row(POLE, 'Polehammer', null, { certified: true });
    const added = withCertification([], POLE, certifiedRow, 'draft');
    expect(added).toHaveLength(1);
    expect(withCertification(added, POLE, undefined, 'draft')).toEqual([]);
  });

  it('takes the server row as a whole for the saved list', () => {
    const certifiedRow = row(POLE, 'Polehammer', 'basic', { certified: true });
    const saved = withCertification([draft(POLE, 'main')], POLE, certifiedRow, 'server');
    expect(saved).toEqual([expect.objectContaining({ proficiency: 'basic', certified: true })]);
  });
});

describe('weaponOptionsFromCatalog', () => {
  const item = (id: number, identifier: string, name: string, type = 'weapon'): OpenAlbionItem => ({
    id,
    name,
    tier: 'T8',
    type,
    category_id: null,
    subcategory_id: null,
    identifier,
  });

  it('lists each weapon once without tiers, grouped by family', () => {
    const options = weaponOptionsFromCatalog([
      item(1, 'T8_MAIN_HOLYSTAFF', 'Holy Staff'),
      item(2, 'T4_MAIN_HOLYSTAFF', 'Holy Staff'),
      item(3, 'T8_2H_BOW', 'Bow'),
      item(4, 'T8_2H_POLEHAMMER', 'Polehammer'),
      item(5, 'T8_HEAD_PLATE_SET1', 'Soldier Helmet', 'armor'),
    ]);
    expect(options.map((option) => option.key)).toEqual([POLE, 'weapon:2H_BOW', HOLY]);
    expect(options.map((option) => option.family)).toEqual(['hammers', 'bows', 'holy_staffs']);
  });
});

describe('weapon fit on a seat', () => {
  it('has no fit when the seat has no weapon', () => {
    expect(weaponFit([weapon(POLE, 'main')], null)).toBeNull();
    expect(seatWeaponWarning([weapon(POLE, 'main', true)], null)).toBeNull();
  });

  it('reads the declared level', () => {
    expect(weaponFit([weapon(POLE, 'basic')], POLE)).toBe('basic');
  });

  it('counts a certified weapon the member never declared as Base, and never warns on it', () => {
    const weapons = [weapon(HOLY, 'main'), weapon(POLE, null, false, true)];
    expect(weaponFit(weapons, POLE)).toBe('basic');
    expect(weaponCertified(weapons, POLE)).toBe(true);
    expect(seatWeaponWarning(weapons, POLE)).toBeNull();
    expect(weaponCertified([weapon(POLE, 'main', true, true)], POLE)).toBe(false);
  });

  it('distinguishes no declarations from a weapon that was not declared', () => {
    expect(weaponFit([], POLE)).toBe('no_declarations');
    expect(weaponFit(undefined, POLE)).toBe('no_declarations');
    expect(weaponFit([weapon(HOLY, 'main')], POLE)).toBe('not_declared');
  });

  it('treats a lock-only row as no declaration but a lock as the worst fit', () => {
    expect(weaponFit([weapon(HOLY, null, true)], POLE)).toBe('no_declarations');
    expect(weaponFit([weapon(POLE, null, true)], POLE)).toBe('locked');
    expect(weaponFit([weapon(POLE, 'main', true)], POLE)).toBe('locked');
  });

  it('warns only for a locked weapon (danger) or an undeclared one (warning)', () => {
    expect(seatWeaponWarning([weapon(POLE, 'main', true)], POLE)).toBe('locked');
    expect(seatWeaponWarning([weapon(HOLY, 'main')], POLE)).toBe('not_declared');
    expect(seatWeaponWarning([], POLE)).toBeNull();
    expect(seatWeaponWarning([weapon(POLE, 'basic')], POLE)).toBeNull();
  });
});

describe('sortBenchForWeapon', () => {
  const member = (name: string, weapons: ParticipantWeapon[]) => ({ name, weapons });
  const bench = [
    member('locked', [weapon(POLE, 'main', true)]),
    member('not-declared', [weapon(HOLY, 'main')]),
    member('none', []),
    member('basic', [weapon(POLE, 'basic')]),
    member('main', [weapon(POLE, 'main')]),
    member('certified-basic-a', [weapon(POLE, 'basic', false, true)]),
    member('certified-only', [weapon(POLE, null, false, true)]),
    member('certified-main', [weapon(POLE, 'main', false, true)]),
  ];

  it('puts certified main, main, certified base, base, no declarations, not declared, locked last', () => {
    expect(sortBenchForWeapon(bench, POLE).map((entry) => entry.name)).toEqual([
      'certified-main',
      'main',
      'certified-basic-a',
      'certified-only',
      'basic',
      'none',
      'not-declared',
      'locked',
    ]);
  });

  it('keeps the original order when the seat has no weapon', () => {
    expect(sortBenchForWeapon(bench, null).map((entry) => entry.name)).toEqual(
      bench.map((entry) => entry.name),
    );
  });

  it('does not mutate its input', () => {
    const copy = [...bench];
    sortBenchForWeapon(bench, POLE);
    expect(bench).toEqual(copy);
  });
});

describe('groupBuildsByWeapon', () => {
  const build = (id: number, weapon_key: string | null, weapon_name: string | null) => ({
    id,
    weapon_key,
    weapon_name,
  });

  it('groups by weapon, sorted by name, with weaponless builds last', () => {
    const groups = groupBuildsByWeapon([
      build(1, null, null),
      build(2, POLE, 'Polehammer'),
      build(3, HOLY, 'Holy Staff'),
      build(4, POLE, 'Polehammer'),
    ]);
    expect(groups.map((group) => [group.name, group.builds.map((entry) => entry.id)])).toEqual([
      ['Holy Staff', [3]],
      ['Polehammer', [2, 4]],
      [null, [1]],
    ]);
  });

  it('returns nothing for no builds', () => {
    expect(groupBuildsByWeapon([])).toEqual([]);
  });
});

describe('groupWeaponDrafts', () => {
  const draft = (
    weapon_key: string,
    weapon_name: string,
    proficiency: WeaponDraft['proficiency'] = 'basic',
    locked = false,
    certified = false,
  ): WeaponDraft => ({ weapon_key, weapon_name, proficiency, locked, certified });

  it('classifies a weapon key into its family', () => {
    expect(weaponFamilyOfKey(POLE)).toBe('hammers');
    expect(weaponFamilyOfKey(HOLY)).toBe('holy_staffs');
    expect(weaponFamilyOfKey('weapon:MAIN_UNKNOWN_WIDGET')).toBe('other');
  });

  it('groups by family in display order and sorts by name so a level change never moves a row', () => {
    const groups = groupWeaponDrafts([
      draft(HOLY, 'Holy Staff', 'main'),
      draft('weapon:2H_BOW', 'Bow', 'basic'),
      draft('weapon:2H_LONGBOW', 'Longbow', 'main'),
      draft('weapon:2H_WARBOW', 'Warbow', 'basic'),
    ]);
    expect(groups.map((group) => group.family)).toEqual(['bows', 'holy_staffs']);
    expect(groups[0].drafts.map((entry) => entry.weapon_name)).toEqual(['Bow', 'Longbow', 'Warbow']);
  });

  it('counts levels, certifications and locks', () => {
    expect(
      summarizeWeaponDrafts([
        draft(POLE, 'Polehammer', 'main', false, true),
        draft(HOLY, 'Holy Staff', 'main', true),
        draft('weapon:2H_BOW', 'Bow', null, true),
        draft('weapon:2H_AXE', 'Greataxe', 'basic'),
        draft('weapon:2H_LONGBOW', 'Longbow', null, false, true),
      ]),
    ).toEqual({ main: 2, basic: 1, certified: 2, locked: 2 });
  });
});

describe('weapon grid helpers', () => {
  const BOW = 'weapon:2H_BOW';
  const draft = (
    weapon_key: string,
    weapon_name: string,
    proficiency: WeaponDraft['proficiency'],
    locked = false,
  ): WeaponDraft => ({ weapon_key, weapon_name, proficiency, locked });
  const option = (key: string, name: string, family: WeaponFamilyId) => ({
    key,
    name,
    icon: null,
    family,
  });
  const options = [
    option(POLE, 'Polehammer', 'hammers'),
    option(BOW, 'Bow', 'bows'),
    option('weapon:2H_LONGBOW', 'Longbow', 'bows'),
    option(HOLY, 'Holy Staff', 'holy_staffs'),
  ];

  it('merges the catalog with the member declarations and keeps unknown declared weapons', () => {
    const entries = buildWeaponEntries(options, [
      draft(BOW, 'Bow', 'main'),
      draft('weapon:2H_AXE', 'Greataxe', null, true),
    ]);
    expect(entries).toHaveLength(5);
    expect(entries.find((entry) => entry.key === BOW)).toMatchObject({
      proficiency: 'main',
      locked: false,
    });
    expect(entries.find((entry) => entry.key === POLE)).toMatchObject({
      proficiency: null,
      locked: false,
    });
    expect(entries.find((entry) => entry.key === 'weapon:2H_AXE')).toMatchObject({
      family: 'axes',
      locked: true,
    });
  });

  it('filters by name, family and level together', () => {
    const entries = buildWeaponEntries(options, [
      draft(BOW, 'Bow', 'main'),
      draft('weapon:2H_LONGBOW', 'Longbow', 'basic'),
    ]);
    const names = (filters: WeaponFilters) =>
      filterWeaponEntries(entries, filters).map((entry) => entry.name);

    expect(names({ query: '', family: 'all', level: 'all' })).toHaveLength(4);
    expect(names({ query: '  LONG ', family: 'all', level: 'all' })).toEqual(['Longbow']);
    expect(names({ query: '', family: 'bows', level: 'main' })).toEqual(['Bow']);
    expect(names({ query: '', family: 'all', level: 'declared' })).toEqual(['Bow', 'Longbow']);
    expect(names({ query: '', family: 'all', level: 'undeclared' })).toEqual([
      'Polehammer',
      'Holy Staff',
    ]);
    expect(names({ query: 'staff', family: 'bows', level: 'all' })).toEqual([]);
  });

  it('filters locked weapons', () => {
    const entries = buildWeaponEntries(options, [draft(POLE, 'Polehammer', null, true)]);
    expect(
      filterWeaponEntries(entries, { query: '', family: 'all', level: 'locked' }).map(
        (entry) => entry.key,
      ),
    ).toEqual([POLE]);
  });

  it('filters certified weapons and counts them as declared', () => {
    const entries = buildWeaponEntries(options, [
      { ...draft(BOW, 'Bow', null), certified: true, certified_by_name: 'olga' },
      draft(POLE, 'Polehammer', 'main'),
    ]);
    const keys = (level: WeaponFilters['level']) =>
      filterWeaponEntries(entries, { query: '', family: 'all', level }).map((entry) => entry.key);
    expect(keys('certified')).toEqual([BOW]);
    expect(keys('declared')).toEqual([POLE, BOW]);
    expect(entries.find((entry) => entry.key === BOW)?.certifiedBy).toBe('olga');
  });

  it('knows when a filter is active', () => {
    expect(weaponFiltersActive({ query: ' ', family: 'all', level: 'all' })).toBe(false);
    expect(weaponFiltersActive({ query: 'a', family: 'all', level: 'all' })).toBe(true);
    expect(weaponFiltersActive({ query: '', family: 'bows', level: 'all' })).toBe(true);
    expect(weaponFiltersActive({ query: '', family: 'all', level: 'declared' })).toBe(true);
  });

  it('groups entries by family in display order with declared counts', () => {
    const groups = groupWeaponEntries(
      buildWeaponEntries(options, [draft('weapon:2H_LONGBOW', 'Longbow', 'basic')]),
    );
    expect(groups.map((group) => group.family)).toEqual(['hammers', 'bows', 'holy_staffs']);
    expect(groups[1].entries.map((entry) => entry.name)).toEqual(['Bow', 'Longbow']);
    expect(groups[1].declared).toBe(1);
  });

  it('counts the weapons that differ from the saved list', () => {
    const saved = [draft(POLE, 'Polehammer', 'main'), draft(BOW, 'Bow', 'basic')];
    expect(countWeaponDraftChanges(saved, saved)).toBe(0);
    expect(
      countWeaponDraftChanges(saved, [
        draft(POLE, 'Polehammer', 'basic'),
        draft(HOLY, 'Holy Staff', 'main'),
      ]),
    ).toBe(3);
    expect(countWeaponDraftChanges(saved, [...saved].reverse())).toBe(0);
  });
});
