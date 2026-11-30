import assert from 'node:assert/strict';
import test from 'node:test';
import { creditGroups, parseAmount, pickCredits } from './amount.js';

const amount = (value: number) => ({ kind: 'amount', value });

test('amounts: suffixes, both decimal conventions and grouped thousands', () => {
  assert.deepEqual(parseAmount('2m'), amount(2_000_000));
  assert.deepEqual(parseAmount('500k'), amount(500_000));
  assert.deepEqual(parseAmount('1.5m'), amount(1_500_000));
  assert.deepEqual(parseAmount('1,5m'), amount(1_500_000));
  assert.deepEqual(parseAmount(' 2 M '), amount(2_000_000));
  assert.deepEqual(parseAmount('1b'), amount(1_000_000_000));
  assert.deepEqual(parseAmount('2000000'), amount(2_000_000));
  assert.deepEqual(parseAmount('2.000.000'), amount(2_000_000));
  assert.deepEqual(parseAmount('12,450,000'), amount(12_450_000));
  assert.deepEqual(parseAmount('750000 silver'), amount(750_000));
  assert.deepEqual(parseAmount('1.25k'), amount(1_250));
});

test('amounts: "all" only where the whole balance makes sense', () => {
  assert.deepEqual(parseAmount('tutto', { allowAll: true }), { kind: 'all' });
  assert.deepEqual(parseAmount('ALL', { allowAll: true }), { kind: 'all' });
  assert.equal(parseAmount('all'), null);
});

test('amounts: signs, zero and garbage', () => {
  assert.equal(parseAmount('-500k'), null, 'a withdrawal is never negative');
  assert.deepEqual(parseAmount('-500k', { signed: true }), amount(-500_000));
  assert.deepEqual(parseAmount('+2m', { signed: true }), amount(2_000_000));
  for (const bad of ['', '   ', '0', '0k', 'abc', '2mm', '1.2.3m', '2 milioni', '12,45,000', '9999999999999', null, undefined]) {
    assert.equal(parseAmount(bad, { allowAll: true, signed: true }), null, String(bad));
  }
});

const credit = (id: number, value: string, created: string, split: number | null = null) => ({
  id,
  amount: value,
  split_id: split,
  created_at: `2026-11-${created}T20:00:00Z`,
});

test('credits: rows of one split are one credit, a clawback nets against it', () => {
  const groups = creditGroups([
    credit(1, '1000000.00', '01', 7),
    credit(2, '-200000.00', '02', 7),
    credit(3, '300000.00', '03'),
    credit(4, '-50000.00', '04', 9),
  ]);
  assert.deepEqual(groups, [
    { ids: [1], amount: 800_000, createdAt: '2026-11-01T20:00:00Z' },
    { ids: [3], amount: 300_000, createdAt: '2026-11-03T20:00:00Z' },
  ]);
});

test('credits: the oldest that fit, whole, never more than asked', () => {
  const groups = creditGroups([
    credit(1, '1540000', '02'),
    credit(2, '850000', '01'),
    credit(3, '620000', '03'),
  ]);
  assert.deepEqual(pickCredits(groups, 2_000_000), { ids: [2, 3], total: 1_470_000 }, '850k + 1.54m would pass 2m; 620k still fits');
  assert.deepEqual(pickCredits(groups, 3_010_000), { ids: [2, 1, 3], total: 3_010_000 });
  assert.deepEqual(pickCredits(groups, 100_000), { ids: [], total: 0 });
});
