import assert from 'node:assert/strict';
import test from 'node:test';
import { translator } from '../copy/index.js';
import { assertGolden } from '../testing/golden.js';
import { ChannelType, ComponentType } from 'discord.js';
import { LIMITS, capOptions, channelSelect, roleSelect, stringSelect, text, userSelect } from './components.js';
import { bar, plain, silver, ts } from './format.js';
import { createKit } from './kit.js';
import { message } from './message.js';
import { TONES } from './tones.js';

const kit = (locale: 'en' | 'it' = 'en') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example/' });

test('header line carries the tenant brand and the area', () => {
  assert.equal(kit().header('Moderation'), '-# ⚔ Iron Wolves · Moderation');
  assert.equal(kit().header('Event', 'Scheduled'), '-# ⚔ Iron Wolves · Event · Scheduled');
  assert.equal(kit().miniHeader('Castle Fight', 'Signup 1/2'), '-# ⚔ Castle Fight · Signup 1/2');
  const compact = kit().card({ area: 'Castle Fight', compact: true, title: 'x' });
  assert.equal((compact.components[0] as { components: Array<{ content: string }> }).components[0]!.content, '-# ⚔ Castle Fight\n### x');
});

test('entity selects carry their defaults and channel types', () => {
  const users = userSelect({ customId: 'v1:a:b', placeholder: 'p', maxValues: 10, defaults: ['1'] });
  assert.equal(users.type, ComponentType.UserSelect);
  assert.deepEqual(users.default_values, [{ id: '1', type: 'user' }]);
  assert.equal(roleSelect({ customId: 'v1:a:c', placeholder: 'p' }).type, ComponentType.RoleSelect);
  assert.deepEqual(channelSelect({ customId: 'v1:a:d', placeholder: 'p' }).channel_types, [ChannelType.GuildText]);
});

test('every payload is Components V2 and pings nobody unless asked', () => {
  const card = kit().card({ title: 'x', body: 'y' });
  assert.equal(card.flags, 1 << 15);
  assert.deepEqual(card.allowedMentions, { parse: [], users: [], roles: [] });
  const ping = kit().card({ title: 'x', ping: '<@&9>', mentions: { roles: ['9', '9'], users: ['1'] } });
  assert.deepEqual(ping.allowedMentions, { parse: [], users: ['1'], roles: ['9'] });
});

test('tones keep the agreed colours', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(TONES).map(([k, v]) => [k, `#${v.color.toString(16).padStart(6, '0').toUpperCase()}`])),
    { brand: '#C5A059', success: '#23A55A', info: '#5865F2', warning: '#F0B232', denied: '#80848E', error: '#F23F43' },
  );
});

test('selects stop at 25 options; capOptions says how many were cut', () => {
  const options = Array.from({ length: 30 }, (_, i) => ({ label: `o${i}`, value: String(i) }));
  assert.throws(() => stringSelect({ customId: 'v1:a:b', placeholder: 'p', options }), RangeError);
  const { shown, hidden } = capOptions(options);
  assert.equal(shown.length, LIMITS.selectOptions);
  assert.equal(hidden, 5);
  assert.equal(stringSelect({ customId: 'v1:a:b', placeholder: 'p', options: shown }).options.length, 25);
});

test('messages past Discord limits fail when built', () => {
  assert.throws(() => message([text('x'.repeat(4001))]), RangeError);
  assert.throws(() => message(Array.from({ length: 41 }, () => text('x'))), RangeError);
});

test('format helpers', () => {
  assert.equal(ts('2026-12-01T20:30:00Z', 'R'), '<t:1796157000:R>');
  assert.equal(ts('nope'), '');
  assert.equal(silver(12_450_000, 'it'), '12.450.000');
  assert.equal(silver(12_450_000, 'en'), '12,450,000');
  assert.equal(bar(5, 10, 10), '█████░░░░░');
  assert.equal(bar(5, 0, 4), '░░░░');
  assert.equal(plain('**bold**\n  _x_'), '\\*\\*bold\\*\\* \\_x\\_');
});

test('golden: kit notices, confirm and paginator', () => {
  const ui = kit();
  assertGolden(import.meta.url, 'notice-success', ui.notice('success', { title: 'Signed up', body: 'You are in the roster.', footer: 'You can change role from the card.' }));
  assertGolden(import.meta.url, 'notice-denied', ui.notice('denied', { title: "You can't do this", body: 'It needs `events.manage`.' }));
  assertGolden(import.meta.url, 'confirm', ui.confirm({ title: 'Cancel ZvZ?', body: '18 signed up.', confirmLabel: 'Cancel event', confirmId: 'v1:fw:confirm:0123456789abcdef', cancelId: 'v1:fw:cancel:0123456789abcdef' }));
  assertGolden(import.meta.url, 'paginator-it', kit('it').paginator({ page: 2, pages: 3, customId: (p) => `v1:warn:page:1:2:${p}` }));
  assertGolden(import.meta.url, 'card-brand', ui.card({ area: 'Commands', title: 'What you can do here', body: 'Intro', blocks: [ui.separator(), ui.text('**Events**')], actions: [ui.row(ui.openOnSite('/events'))], footer: 'Footer' }));
});
