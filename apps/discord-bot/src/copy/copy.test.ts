import assert from 'node:assert/strict';
import test from 'node:test';
import { DICTIONARIES, interpolate, localizations, publicLocale, resolveLocale, translator } from './index.js';

function leaves(node: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof node === 'string') {
    out.set(prefix, node);
    return out;
  }
  for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
    for (const [path, value] of leaves(child, prefix ? `${prefix}.${key}` : key)) out.set(path, value);
  }
  return out;
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

test('Italian has exactly the English keys', () => {
  const en = leaves(DICTIONARIES.en);
  const it = leaves(DICTIONARIES.it);
  assert.deepEqual([...it.keys()].sort(), [...en.keys()].sort());
});

test('Italian uses the same placeholders as English, key by key', () => {
  const en = leaves(DICTIONARIES.en);
  const it = leaves(DICTIONARIES.it);
  for (const [key, source] of en) {
    assert.deepEqual(placeholders(it.get(key) ?? ''), placeholders(source), key);
  }
});

test('no copy names a guild: the brand comes from the tenant', () => {
  for (const dict of Object.values(DICTIONARIES)) {
    for (const [key, text] of leaves(dict)) {
      assert.doesNotMatch(text, /weaklings/i, key);
    }
  }
});

test('no Italian string is left in English by mistake', () => {
  const en = leaves(DICTIONARIES.en);
  const it = leaves(DICTIONARIES.it);
  // Words that read the same in both languages.
  const same = new Set(['warn.menu.name', 'help.detailTitle', 'common.modules.albion_link', 'common.modules.intel', 'common.modules.discord', 'common.modules.regears', 'common.modules.splits', 'common.modules.giveaways', 'albion.area', 'albion.lookup.fame', 'albion.rosterView.area', 'progression.rankView.rewardKind.buff', 'progression.achievement.tier', 'split.forum.hideout', 'events.flashFlow.audienceCommunity']);
  // "silver" is the game's currency and "VOD" its own word in both languages.
  for (const key of ['bank.panel.figure', 'bank.review.amount', 'bank.dm.amount', 'users.me.bank', 'users.me.vodButton', 'users.vod.area', 'users.vod.urlHint']) same.add(key);
  for (const [key, text] of en) {
    if (same.has(key)) continue;
    // Only placeholders and punctuation: nothing to translate.
    if (!/[a-z]{3,}/i.test(text.replace(/\{\w+\}/g, ''))) continue;
    assert.notEqual(it.get(key), text, key);
  }
});

test('translator interpolates, pluralizes and falls back to English', () => {
  const en = translator('en');
  const it = translator('it');
  assert.equal(en('warn.notMember.title', { user: '<@1>' }), '<@1> is not in this server');
  assert.equal(it('warn.notMember.title', { user: '<@1>' }), '<@1> non è in questo server');
  assert.equal(en.plural('help.hidden', 1), '1 command is hidden because it needs permissions you do not have.');
  assert.equal(it.plural('help.hidden', 6), '6 comandi nascosti perché richiedono permessi che non hai.');
  assert.equal(en.lookup('common.modules.warns'), 'Moderation');
  assert.equal(en.lookup('common.modules.nope'), undefined);
  assert.equal(interpolate('{a} and {b}', { a: 1 }), '1 and {b}');
});

test('locales: member language for replies, server language for public messages', () => {
  assert.equal(resolveLocale('it'), 'it');
  assert.equal(resolveLocale('en-GB'), 'en');
  assert.equal(resolveLocale('de'), 'en');
  assert.equal(resolveLocale(undefined), 'en');
  assert.equal(publicLocale({ preferredLocale: 'it' }), 'it');
  assert.equal(publicLocale({ preferredLocale: 'it' }, 'en'), 'en');
  assert.equal(publicLocale(null), 'en');
  assert.deepEqual(localizations('help.command.description'), { it: 'Mostra i comandi che puoi usare in questo server' });
});
