import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDisplayName,
  compDisplayName,
  findBuildMatches,
  findCompMatches,
  pickedId,
  searchWord,
  type BuildKey,
} from './lookup.js';

function build(id: number, creator: string): BuildKey & { id: number } {
  return { id, name: 'Fire', category_name: 'ZvZ', created_by_username: creator };
}

test('build display keys use spaces and include category and creator', () => {
  assert.equal(buildDisplayName(build(1, 'Alessandro')), 'Fire ZvZ Alessandro');
  assert.ok(!buildDisplayName(build(1, 'Alessandro')).includes('-'));
  assert.equal(buildDisplayName({ name: 'Fire', category_name: null, created_by_username: 'Marco' }), 'Fire Marco');
});

test('full display key selects one variant without ambiguity', () => {
  const matches = findBuildMatches([build(1, 'Alessandro'), build(2, 'Marco')], ' fire   zvz  marco ');
  assert.deepEqual(matches.map((item) => item.id), [2]);
});

test('plain build name returns all variants for an ambiguity response', () => {
  const matches = findBuildMatches([build(1, 'Alessandro'), build(2, 'Marco')], 'Fire');
  assert.deepEqual(matches.map((item) => item.id), [1, 2]);
});

test('comps match on "Name Category", then on the bare name', () => {
  const comps = [
    { id: 1, name: 'Brawl 20', category_name: 'ZvZ' },
    { id: 2, name: 'Brawl 20', category_name: 'Clap' },
  ];
  assert.equal(compDisplayName(comps[0]), 'Brawl 20 ZvZ');
  assert.deepEqual(findCompMatches(comps, 'brawl 20 clap').map((c) => c.id), [2]);
  assert.deepEqual(findCompMatches(comps, 'Brawl 20').map((c) => c.id), [1, 2]);
});

test('an autocomplete pick submits #id; typed text is searched by its first word', () => {
  assert.equal(pickedId('#42'), 42);
  assert.equal(pickedId('42'), null);
  assert.equal(pickedId('Fire #42'), null);
  assert.equal(searchWord('  Hand of Justice Tank Nyx'), 'Hand');
  assert.equal(searchWord('   '), undefined);
});
