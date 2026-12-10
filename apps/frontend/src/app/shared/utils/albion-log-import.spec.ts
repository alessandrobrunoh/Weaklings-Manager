import { describe, expect, it } from 'vitest';

import {
  albionDateToIso,
  detectAlbionLogFormat,
  detectSeparator,
  isAlbionLogReady,
  normalizeAlbionDate,
  parseAlbionAmount,
  parseAlbionLog,
  splitDelimitedLine,
} from './albion-log-import';

const GALVDON = {
  date: '2026-11-16 23:10:00',
  player: 'Galvdon',
  reason: 'Withdrawal',
  amount: '-7414881',
};

describe('detectAlbionLogFormat', () => {
  it('reads [ and { as JSON, anything else as rows, and blank text as nothing', () => {
    expect(detectAlbionLogFormat('  \n [{"Date":1}]')).toBe('json');
    expect(detectAlbionLogFormat('﻿{"rows":[]}')).toBe('json');
    expect(detectAlbionLogFormat('"Date"\t"Player"')).toBe('rows');
    expect(detectAlbionLogFormat('2026-11-16 23:10:00,Galvdon')).toBe('rows');
    expect(detectAlbionLogFormat(' \n\t ')).toBeNull();
  });
});

describe('parseAlbionAmount', () => {
  it('accepts plain, signed and numeric amounts', () => {
    expect(parseAlbionAmount('-7414881')).toBe('-7414881');
    expect(parseAlbionAmount('+10')).toBe('10');
    expect(parseAlbionAmount(6400000)).toBe('6400000');
    expect(parseAlbionAmount(-12.5)).toBe('-12.5');
    expect(parseAlbionAmount('−7414881')).toBe('-7414881');
  });

  it('strips Albion thousand separators in every locale', () => {
    expect(parseAlbionAmount('-7,414,881')).toBe('-7414881');
    expect(parseAlbionAmount('7.414.881')).toBe('7414881');
    expect(parseAlbionAmount('7 414 881')).toBe('7414881');
    expect(parseAlbionAmount('7 414 881')).toBe('7414881');
    expect(parseAlbionAmount("7'414'881")).toBe('7414881');
    expect(parseAlbionAmount('1,234')).toBe('1234');
    expect(parseAlbionAmount('1.234')).toBe('1234');
  });

  it('keeps a decimal part written with either mark', () => {
    expect(parseAlbionAmount('1,234.50')).toBe('1234.5');
    expect(parseAlbionAmount('1.234,5')).toBe('1234.5');
    expect(parseAlbionAmount('12,5')).toBe('12.5');
    expect(parseAlbionAmount('0.500')).toBe('0.5');
    expect(parseAlbionAmount('007')).toBe('7');
  });

  it('normalizes zero without a sign', () => {
    expect(parseAlbionAmount('-0')).toBe('0');
    expect(parseAlbionAmount('0,00')).toBe('0');
  });

  it('rejects text that is not a number', () => {
    for (const bad of ['', 'abc', '1,23,456', '1.234.56', '--5', '5-', '1e5', '1,234,5678', null, undefined, true, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseAlbionAmount(bad)).toBeNull();
    }
  });
});

describe('normalizeAlbionDate', () => {
  it('keeps the Albion UTC format', () => {
    expect(normalizeAlbionDate('2026-11-16 23:10:00')).toBe('2026-11-16 23:10:00');
  });

  it('accepts T, missing seconds, fractions, slashes and short fields', () => {
    expect(normalizeAlbionDate('2026-11-16T23:10:00')).toBe('2026-11-16 23:10:00');
    expect(normalizeAlbionDate('2026-11-16 23:10')).toBe('2026-11-16 23:10:00');
    expect(normalizeAlbionDate('2026-11-16 23:10:00.123')).toBe('2026-11-16 23:10:00');
    expect(normalizeAlbionDate('2026/1/6 3:04:05')).toBe('2026-01-06 03:04:05');
  });

  it('converts an explicit zone to UTC', () => {
    expect(normalizeAlbionDate('2026-11-16T23:10:00Z')).toBe('2026-11-16 23:10:00');
    expect(normalizeAlbionDate('2026-11-17T01:10:00+02:00')).toBe('2026-11-16 23:10:00');
    expect(normalizeAlbionDate('2026-11-16T20:10:00-0300')).toBe('2026-11-16 23:10:00');
  });

  it('rejects impossible or foreign dates', () => {
    for (const bad of ['2026-02-30 10:00:00', '2026-13-01 10:00:00', '2026-11-16 24:00:00', '16/11/2026 23:10', 'yesterday', '', 42]) {
      expect(normalizeAlbionDate(bad)).toBeNull();
    }
  });

  it('turns a normalized date into RFC 3339', () => {
    expect(albionDateToIso('2026-11-16 23:10:00')).toBe('2026-11-16T23:10:00Z');
  });
});

describe('detectSeparator and splitDelimitedLine', () => {
  it('prefers tab, then semicolon, then comma, ignoring quoted separators', () => {
    expect(detectSeparator('a\tb,c;d')).toBe('\t');
    expect(detectSeparator('a;b,c')).toBe(';');
    expect(detectSeparator('"a;b",c')).toBe(',');
    expect(detectSeparator('single')).toBe(',');
  });

  it('removes quotes, keeps quoted separators and unescapes doubled quotes', () => {
    expect(splitDelimitedLine('"2026-11-16 23:10:00"\t"Gal""vdon"\t"Deposit, bags"\t"-7,414,881"', '\t')).toEqual([
      '2026-11-16 23:10:00',
      'Gal"vdon',
      'Deposit, bags',
      '-7,414,881',
    ]);
    expect(splitDelimitedLine(' a , "b,c" ,d', ',')).toEqual(['a', 'b,c', 'd']);
    expect(splitDelimitedLine('a;;c', ';')).toEqual(['a', '', 'c']);
  });
});

describe('parseAlbionLog: rows', () => {
  it('parses the tab-separated in-game copy with its quoted header', () => {
    const text = [
      '"Date"\t"Player"\t"Reason"\t"Amount"',
      '"2026-11-16 23:10:00"\t"Galvdon"\t"Withdrawal"\t"-7,414,881"',
      '"2026-11-16 23:12:00"\t"Arya"\t"Deposit"\t"6.400.000"',
    ].join('\r\n');
    const result = parseAlbionLog(text);
    expect(result.format).toBe('rows');
    expect(result.fatal).toBeNull();
    expect(result.errors).toEqual([]);
    expect(result.total).toBe(2);
    expect(result.rows).toEqual([
      { position: 2, ...GALVDON },
      { position: 3, date: '2026-11-16 23:12:00', player: 'Arya', reason: 'Deposit', amount: '6400000' },
    ]);
    expect(isAlbionLogReady(result)).toBe(true);
  });

  it('works without a header and with semicolons or commas', () => {
    expect(parseAlbionLog('2026-11-16 23:10:00;Galvdon;Withdrawal;-7 414 881').rows).toEqual([
      { position: 1, ...GALVDON },
    ]);
    expect(parseAlbionLog('2026-11-16 23:10:00,Galvdon,Withdrawal,"-7,414,881"').rows).toEqual([
      { position: 1, ...GALVDON },
    ]);
  });

  it('glues an unquoted grouped amount back together in comma-separated rows', () => {
    expect(parseAlbionLog('2026-11-16 23:10:00,Galvdon,Withdrawal,-7,414,881').rows).toEqual([
      { position: 1, ...GALVDON },
    ]);
  });

  it('follows a reordered header and ignores extra columns', () => {
    const text = 'Player,Amount,Note,Date,Reason\nGalvdon,-7414881,late,2026-11-16 23:10:00,Withdrawal';
    expect(parseAlbionLog(text).rows).toEqual([{ position: 2, ...GALVDON }]);
  });

  it('skips blank lines, trailing separators and a repeated header', () => {
    const text = [
      '',
      'Date\tPlayer\tReason\tAmount',
      '2026-11-16 23:10:00\tGalvdon\tWithdrawal\t-7414881\t',
      '   ',
      'Date\tPlayer\tReason\tAmount',
      '2026-11-16 23:10:00\tGalvdon\tWithdrawal\t-7414881',
    ].join('\n');
    const result = parseAlbionLog(text);
    expect(result.total).toBe(2);
    expect(result.rows.map((row) => row.position)).toEqual([3, 6]);
  });

  it('reports every bad line with its line number and keeps the good ones', () => {
    const text = [
      'Date\tPlayer\tReason\tAmount',
      '2026-11-16 23:10:00\tGalvdon\tWithdrawal\t-7414881',
      '2026-11-16 23:10:00\tGalvdon\tWithdrawal',
      'not-a-date\tGalvdon\tWithdrawal\t-1',
      '2026-11-16 23:10:00\tGalvdon\tWithdrawal\tlots',
      '2026-11-16 23:10:00\tGalvdon\tWithdrawal\t0',
      '2026-11-16 23:10:00\t\tWithdrawal\t5',
      `2026-11-16 23:10:00\t${'x'.repeat(65)}\tWithdrawal\t5`,
    ].join('\n');
    const result = parseAlbionLog(text);
    expect(result.rows).toHaveLength(1);
    expect(result.total).toBe(7);
    expect(result.errors).toEqual([
      { position: 3, code: 'columns', detail: '3' },
      { position: 4, code: 'date', detail: 'not-a-date' },
      { position: 5, code: 'amount', detail: 'lots' },
      { position: 6, code: 'zeroAmount' },
      { position: 7, code: 'missing', detail: 'Player' },
      { position: 8, code: 'playerLength' },
    ]);
    expect(isAlbionLogReady(result)).toBe(false);
  });

  it('applies the reason length limit', () => {
    const line = `2026-11-16 23:10:00\tGalvdon\t${'r'.repeat(65)}\t5`;
    expect(parseAlbionLog(line).errors).toEqual([]);
    expect(parseAlbionLog(line, { maxReasonLength: 64 }).errors).toEqual([
      { position: 1, code: 'reasonLength' },
    ]);
  });

  it('flags a header-only paste as having no rows', () => {
    const result = parseAlbionLog('"Date"\t"Player"\t"Reason"\t"Amount"');
    expect(result.total).toBe(0);
    expect(isAlbionLogReady(result)).toBe(false);
  });
});

describe('parseAlbionLog: JSON', () => {
  it('parses the game JSON export, including rich-text whitespace', () => {
    const text = '[\n  {"Date": "2026-11-16 23:10:00", "Player": "Galvdon", "Reason": "Withdrawal", "Amount": "-7414881"}\n]';
    const result = parseAlbionLog(text);
    expect(result.format).toBe('json');
    expect(result.rows).toEqual([{ position: 1, ...GALVDON }]);
    expect(isAlbionLogReady(result)).toBe(true);
  });

  it('accepts lowercase and API keys, numeric amounts and grouped strings', () => {
    const text = JSON.stringify([
      { occurred_at: '2026-11-16T23:10:00Z', player_name: 'Galvdon', reason: 'Withdrawal', amount: -7414881 },
      { date: '2026-11-16 23:10:00', player: 'Galvdon', reason: 'Withdrawal', amount: '-7,414,881' },
    ]);
    expect(parseAlbionLog(text).rows).toEqual([
      { position: 1, ...GALVDON },
      { position: 2, ...GALVDON },
    ]);
  });

  it('accepts a rows wrapper, a single row object and positional arrays', () => {
    const row = { Date: '2026-11-16 23:10:00', Player: 'Galvdon', Reason: 'Withdrawal', Amount: '-7414881' };
    expect(parseAlbionLog(JSON.stringify({ rows: [row] })).rows).toEqual([{ position: 1, ...GALVDON }]);
    expect(parseAlbionLog(JSON.stringify(row)).rows).toEqual([{ position: 1, ...GALVDON }]);
    expect(parseAlbionLog(JSON.stringify([['2026-11-16 23:10:00', 'Galvdon', 'Withdrawal', -7414881]])).rows).toEqual([
      { position: 1, ...GALVDON },
    ]);
  });

  it('keeps identical rows, which the server may store as duplicates', () => {
    const row = { Date: '2026-11-16 23:10:00', Player: 'Galvdon', Reason: 'Withdrawal', Amount: '-1' };
    expect(parseAlbionLog(JSON.stringify([row, row])).rows).toHaveLength(2);
  });

  it('reports bad items by array position', () => {
    const text = JSON.stringify([
      { Date: '2026-11-16 23:10:00', Player: 'Galvdon', Reason: 'Withdrawal', Amount: '-1' },
      'oops',
      { Date: '2026-11-16 23:10:00', Player: 'Galvdon', Reason: 'Withdrawal' },
      { Date: 1731798600, Player: 'Galvdon', Reason: 'Withdrawal', Amount: '-1' },
      { Date: '2026-11-16 23:10:00', Player: 'Galvdon', Reason: 'Withdrawal', Amount: { value: 1 } },
    ]);
    expect(parseAlbionLog(text).errors).toEqual([
      { position: 2, code: 'notRow' },
      { position: 3, code: 'missing', detail: 'Amount' },
      { position: 4, code: 'date', detail: '1731798600' },
      { position: 5, code: 'missing', detail: 'Amount' },
    ]);
  });

  it('fails the whole text when the JSON is broken or not a list of rows', () => {
    expect(parseAlbionLog('[{"Date": "2026-11-16 23:10:00",]').fatal).toBe('invalidJson');
    expect(parseAlbionLog('{"Player": "unfinished}').fatal).toBe('invalidJson');
    expect(parseAlbionLog('{"hello": 1}').fatal).toBe('notArray');
    expect(parseAlbionLog('{"rows": 3}').fatal).toBe('notArray');
    const broken = parseAlbionLog('[1,');
    expect(broken.rows).toEqual([]);
    expect(isAlbionLogReady(broken)).toBe(false);
  });

  it('treats an empty array as no rows', () => {
    const result = parseAlbionLog('[]');
    expect(result.fatal).toBeNull();
    expect(result.total).toBe(0);
    expect(isAlbionLogReady(result)).toBe(false);
  });
});

describe('parseAlbionLog: limits and empty input', () => {
  it('returns an empty result for blank text', () => {
    expect(parseAlbionLog('   ')).toEqual({ format: null, rows: [], errors: [], fatal: null, total: 0, maxRows: null });
  });

  it('flags more rows than one import may hold', () => {
    const line = '2026-11-16 23:10:00\tGalvdon\tWithdrawal\t-1';
    const result = parseAlbionLog([line, line, line].join('\n'), { maxRows: 2 });
    expect(result.fatal).toBe('tooManyRows');
    expect(result.total).toBe(3);
    expect(result.maxRows).toBe(2);
    expect(isAlbionLogReady(result)).toBe(false);
  });
});
