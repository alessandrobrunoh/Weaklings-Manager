import assert from 'node:assert/strict';
import test from 'node:test';
import { translator } from '../../copy/index.js';
import { createKit } from '../../ui/kit.js';
import type { EventDetail } from './api.js';
import {
  bannerDate,
  bannerFileName,
  bannerHeadline,
  bannerInput,
  bannerKey,
  bannerColors,
  bannerSvg,
  contrast,
  DEFAULT_PALETTE,
  fitHeadline,
  normalizeHex,
  readableOn,
  resolvePalette,
  type BannerInput,
} from './banner.js';
import { EVENT_IDS } from './index.js';

const ctx = (locale: 'en' | 'it') => ({
  kit: createKit({ brand: 'Weaklings 🐺', t: translator(locale), frontendUrl: 'https://guild.example' }),
  timezone: 'Europe/Rome',
  ids: EVENT_IDS,
});

const EVENT = {
  id: 42,
  title: 'Small Scale - Shitfight',
  call_to_arms: false,
  event_kind: 'organized',
  start_time_utc: '2026-12-08T20:00:00Z',
  mass_time_utc: '2026-12-08T19:30:00Z',
} as unknown as EventDetail;

const BRAND = { primary: '#b3263a', secondary: '#6d1b3b', tertiary: '#e0782f' };

const INPUT: BannerInput = {
  kicker: 'WEAKLINGS · EVENTO ORGANIZZATO',
  headline: 'Small Scale',
  date: 'MAR 8 DIC · 21:00',
  cta: false,
  ribbon: 'CALL TO ARMS',
  monogram: 'W',
  palette: BRAND,
};

test('banner headline: the event type before the separator, else the whole title', () => {
  assert.equal(bannerHeadline('Small Scale - Shitfight'), 'Small Scale');
  assert.equal(bannerHeadline('ZvZ – Martlock'), 'ZvZ');
  assert.equal(bannerHeadline('Castle Fight'), 'Castle Fight');
  assert.equal(bannerHeadline('⚔️ Ganking'), 'Ganking');
});

test('banner date: weekday, day, month and time in the server zone and language', () => {
  const at = new Date('2026-12-08T20:00:00Z');
  assert.equal(bannerDate(at, 'Europe/Rome', 'it'), 'MAR 8 DIC · 21:00');
  assert.equal(bannerDate(at, 'Europe/Rome', 'en'), 'TUE 8 DEC · 21:00');
  assert.equal(bannerDate(at, 'UTC', 'en'), 'TUE 8 DEC · 20:00');
});

test('banner headline fits: short names big on one line, long ones on two, too long cut', () => {
  const short = fitHeadline('ZvZ');
  assert.deepEqual(short.lines, ['ZVZ']);
  assert.ok(short.size >= 100);
  const long = fitHeadline('Castle Fight Martlock Territory');
  assert.deepEqual(long.lines, ['CASTLE FIGHT', 'MARTLOCK TERRITORY']);
  const word = fitHeadline('Supercalifragilisticexpialidociousness');
  assert.equal(word.lines.length, 1);
  assert.ok(word.lines[0].endsWith('…'));
});

test('banner input: brand and area as kicker, guild colours, emoji dropped, flash has none', () => {
  const input = bannerInput(ctx('it'), EVENT, BRAND);
  assert.deepEqual(input, { ...INPUT, palette: BRAND });
  const cta = bannerInput(ctx('en'), { ...EVENT, call_to_arms: true }, null);
  assert.equal(cta?.kicker, 'WEAKLINGS');
  assert.equal(cta?.ribbon, 'CALL TO ARMS');
  assert.deepEqual(cta?.palette, DEFAULT_PALETTE);
  assert.equal(bannerInput(ctx('it'), { ...EVENT, event_kind: 'flash' }), null);
});

test('palette: hex normalized, unset or invalid colours fall back to the website defaults', () => {
  assert.equal(normalizeHex('#ABC'), '#aabbcc');
  assert.equal(normalizeHex('B3263A'), '#b3263a');
  assert.equal(normalizeHex('red'), null);
  assert.deepEqual(resolvePalette({ primary: '#B3263A', secondary: '', tertiary: null }), {
    primary: '#b3263a',
    secondary: DEFAULT_PALETTE.secondary,
    tertiary: DEFAULT_PALETTE.tertiary,
  });
});

test('colours stay readable: a dark primary is lifted for the kicker and the stripe', () => {
  for (const primary of ['#1a1a40', '#000000', '#b3263a', '#fde047', '#5865f2']) {
    const colors = bannerColors({ palette: resolvePalette({ primary }), cta: false });
    assert.ok(contrast(colors.kicker, colors.ground) >= 4.5, `kicker on ${primary}`);
    assert.ok(contrast(colors.accent, colors.ground) >= 3, `stripe on ${primary}`);
    assert.ok(contrast(colors.text, colors.ground) >= 7, `text on ${primary}`);
  }
  assert.equal(readableOn('#ffffff', '#000000'), '#ffffff');
});

test('banner svg: guild colours, escaped text, the server icon or the initial', () => {
  const svg = bannerSvg({ ...INPUT, headline: 'Fish & <Chips>' });
  assert.match(svg, /^<svg [^>]*width="1200" height="375"/);
  assert.match(svg, /FISH &amp; &lt;CHIPS&gt;/);
  assert.match(svg, />W<\/text>/);
  assert.match(svg, /MAR 8 DIC · 21:00/);
  assert.match(svg, /stop-color="#b3263a"/);
  assert.match(svg, /stop-color="#e0782f"/);
  assert.doesNotMatch(svg, /<image /);
  assert.doesNotMatch(svg, /CALL TO ARMS/);

  const withLogo = bannerSvg(INPUT, { data: Buffer.from('png'), mime: 'image/png' });
  assert.match(withLogo, /<image href="data:image\/png;base64,cG5n"/);
  assert.doesNotMatch(withLogo, />W<\/text>/);
});

test('call to arms: gold frame, ribbon and corner ornaments over the guild colours', () => {
  const svg = bannerSvg({ ...INPUT, kicker: 'WEAKLINGS', cta: true });
  assert.match(svg, /<linearGradient id="gold"/);
  assert.match(svg, /stroke="url\(#gold\)" stroke-width="10"/);
  assert.match(svg, />CALL TO ARMS<\/text>/);
  assert.equal(svg.match(/<path d="M[^"]*" fill="none" stroke="url\(#gold\)"/g)?.length, 4);
  assert.match(svg, /stop-color="#b3263a"/);
});

test('banner key changes with what is drawn, not otherwise', () => {
  const key = bannerKey(INPUT, null);
  assert.equal(bannerKey({ ...INPUT }, null), key);
  assert.notEqual(bannerKey({ ...INPUT, date: 'MER 9 DIC · 21:00' }, null), key);
  assert.notEqual(bannerKey({ ...INPUT, palette: DEFAULT_PALETTE }, null), key);
  assert.notEqual(bannerKey(INPUT, '1:a_iconhash'), key);
  assert.match(bannerFileName(42, key), /^event-42-[0-9a-f]{10}\.png$/);
});
