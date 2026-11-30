import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dayHeading,
  duration,
  FLASH_MAX_AHEAD_MS,
  formatWhen,
  keepMassGap,
  parseWhen,
  reminderDue,
  shortDateTime,
  zonedTimeToUtc,
} from './time.js';

// Wednesday 2 December 2026, 13:00 in Rome (UTC+1).
const NOW = new Date('2026-12-02T12:00:00Z');
const ROME = { timeZone: 'Europe/Rome', now: NOW };

function at(input: string, options: Partial<Parameters<typeof parseWhen>[1]> = {}): string {
  const result = parseWhen(input, { ...ROME, ...options });
  return 'at' in result ? result.at.toISOString() : `error:${result.error}`;
}

test('a bare time is the next time the clock shows it, in the server zone', () => {
  assert.equal(at('21:00'), '2026-12-02T20:00:00.000Z');
  assert.equal(at('21.00'), '2026-12-02T20:00:00.000Z');
  assert.equal(at('2100'), '2026-12-02T20:00:00.000Z');
  assert.equal(at('21h00'), '2026-12-02T20:00:00.000Z');
  assert.equal(at('10:00'), '2026-12-03T09:00:00.000Z', 'already gone today: tomorrow');
});

test('today, tomorrow and weekdays, in Italian or English', () => {
  assert.equal(at('oggi 21:00'), '2026-12-02T20:00:00.000Z');
  assert.equal(at('tonight 21:00'), '2026-12-02T20:00:00.000Z');
  assert.equal(at('oggi 10:00'), 'error:past', '"today" at a time already gone is a mistake');
  assert.equal(at('domani 20:30'), '2026-12-03T19:30:00.000Z');
  assert.equal(at('Tomorrow 20:30'), '2026-12-03T19:30:00.000Z');
  assert.equal(at('mer 21:00'), '2026-12-02T20:00:00.000Z', 'today is Wednesday and 21:00 is ahead');
  assert.equal(at('wed 12:00'), '2026-12-09T11:00:00.000Z', 'Wednesday 12:00 is gone: next week');
  assert.equal(at('venerdì 21:00'), '2026-12-04T20:00:00.000Z');
  assert.equal(at('sat 18:00'), '2026-12-05T17:00:00.000Z');
});

test('dates, with and without a year, and ISO instants', () => {
  assert.equal(at('2026-12-03 21:00'), '2026-12-03T20:00:00.000Z');
  assert.equal(at('3/12 21:00'), '2026-12-03T20:00:00.000Z');
  assert.equal(at('3.12.2026 21:00'), '2026-12-03T20:00:00.000Z');
  assert.equal(at('5/1 20:00'), '2027-01-05T19:00:00.000Z', 'a day gone this year is next year');
  assert.equal(at('2026-12-03T20:00:00Z'), '2026-12-03T20:00:00.000Z');
  assert.equal(at('2026-12-03T21:00:00+01:00'), '2026-12-03T20:00:00.000Z');
});

test('anything unclear is refused with a reason, never guessed', () => {
  assert.equal(at(''), 'error:empty');
  assert.equal(at('21'), 'error:unrecognized', 'a bare number is a day, not a time');
  assert.equal(at('stasera alle nove'), 'error:unrecognized');
  assert.equal(at('25:00'), 'error:invalidTime');
  assert.equal(at('21:75'), 'error:invalidTime');
  assert.equal(at('31/2 20:00'), 'error:invalidTime');
  assert.equal(at('2026-12-01 20:00'), 'error:past');
  assert.equal(at('21:00', { timeZone: 'Mars/Olympus' }), 'error:timezone');
});

test('flash masses accept a delay from now, up to 12 hours ahead', () => {
  const flash = { relative: true, maxAheadMs: FLASH_MAX_AHEAD_MS };
  assert.equal(at('45m', flash), '2026-12-02T12:45:00.000Z');
  assert.equal(at('1h30m', flash), '2026-12-02T13:30:00.000Z');
  assert.equal(at('1h 30m', flash), '2026-12-02T13:30:00.000Z');
  assert.equal(at('13h', flash), 'error:tooFar');
  assert.equal(at('0m', flash), 'error:invalidTime');
  assert.equal(at('domani 20:30', flash), 'error:tooFar');
  assert.equal(at('45m'), 'error:unrecognized', 'organized events take a time, not a delay');
});

test('wall clock and UTC agree on both sides of a DST change', () => {
  assert.equal(zonedTimeToUtc(2026, 7, 1, 21, 0, 'Europe/Rome').toISOString(), '2026-07-01T19:00:00.000Z');
  assert.equal(zonedTimeToUtc(2026, 12, 1, 21, 0, 'Europe/Rome').toISOString(), '2026-12-01T20:00:00.000Z');
  assert.equal(formatWhen(new Date('2026-07-01T19:00:00Z'), 'Europe/Rome'), '2026-07-01 21:00');
  assert.equal(formatWhen(new Date('2026-12-03T20:00:00Z'), 'Europe/Rome'), '2026-12-03 21:00');
});

test('what the edit form shows reads back to the same instant', () => {
  const start = new Date('2026-12-03T20:00:00Z');
  assert.equal(at(formatWhen(start, 'Europe/Rome')), start.toISOString());
});

test('day headings and short titles are in the server zone and language', () => {
  const late = new Date('2026-12-03T23:30:00Z'); // already Friday in Rome
  assert.equal(dayHeading(late, 'Europe/Rome', 'en'), 'Friday 4 December');
  assert.equal(dayHeading(late, 'Europe/Rome', 'it'), 'Venerdì 4 dicembre');
  assert.match(shortDateTime(late, 'Europe/Rome', 'en'), /^Fri 4 Dec,? 00:30$/);
  assert.match(shortDateTime(late, 'Europe/Rome', 'it'), /^ven 4 dic,? 00:30$/);
});

test('the reminder is due once the mass is within the hour', () => {
  const mass = new Date('2026-12-02T13:00:00Z');
  assert.equal(reminderDue(mass, new Date('2026-12-02T11:59:00Z')), false);
  assert.equal(reminderDue(mass, new Date('2026-12-02T12:00:00Z')), true);
  assert.equal(reminderDue(mass, new Date('2026-12-02T12:59:00Z')), true);
  assert.equal(reminderDue(mass, new Date('2026-12-02T13:00:00Z')), false, 'the mass call takes over');
});

test('moving the start keeps the mass the same time before it', () => {
  const oldStart = new Date('2026-12-03T20:00:00Z');
  const oldMass = new Date('2026-12-03T19:30:00Z');
  const moved = keepMassGap(oldStart, oldMass, new Date('2026-12-04T21:00:00Z'));
  assert.equal(moved?.toISOString(), '2026-12-04T20:30:00.000Z');
  assert.equal(keepMassGap(oldStart, null, new Date('2026-12-04T21:00:00Z')), null);
});

test('durations read in hours and minutes', () => {
  assert.equal(duration(35 * 60_000), '35 min');
  assert.equal(duration(2 * 3_600_000), '2 h');
  assert.equal(duration(102 * 60_000), '1 h 42 min');
  assert.equal(duration(-5), '0 min');
});
