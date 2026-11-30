import { en } from './en/index.js';
import { it } from './it/index.js';
import type { Copy, CopyKey, CopyPluralKey } from './schema.js';
import type { Locale, Plural, Vars } from './types.js';

export type { Copy, CopyKey, CopyPluralKey } from './schema.js';
export type { Locale, Plural, Vars } from './types.js';
export { LOCALES } from './types.js';

/** Every dictionary, by locale. */
export const DICTIONARIES: Readonly<Record<Locale, Copy>> = { en, it };

/** The bot's language for a Discord locale (`it`, `en-US`, …): Italian or English. */
export function resolveLocale(discordLocale: string | null | undefined): Locale {
  return discordLocale?.toLowerCase().startsWith('it') ? 'it' : 'en';
}

/**
 * The language of a public message (channel, thread, forum, DM sent by the bot).
 *
 * The server's `discord_locale` setting wins when it is `it` or `en` (it arrives in slice 7),
 * then the guild's preferred locale, then English. Ephemeral replies use the member's own
 * `interaction.locale` instead.
 */
export function publicLocale(
  guild: { preferredLocale?: string | null } | null | undefined,
  setting?: string | null,
): Locale {
  if (setting === 'it' || setting === 'en') return setting;
  return guild?.preferredLocale ? resolveLocale(guild.preferredLocale) : 'en';
}

/** Replaces `{name}` placeholders; an unknown placeholder is left as written. */
export function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

function walk(dict: Copy, key: string): unknown {
  let node: unknown = dict;
  for (const part of key.split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function isPlural(node: unknown): node is Plural {
  return (
    node !== null &&
    typeof node === 'object' &&
    typeof (node as Plural).one === 'string' &&
    typeof (node as Plural).other === 'string'
  );
}

/** Copy in one language. Call it with a key: `t('warn.issued.title', { user })`. */
export interface Translator {
  (key: CopyKey, vars?: Vars): string;
  readonly locale: Locale;
  /** A count-dependent entry; `{count}` is filled in. */
  plural(key: CopyPluralKey, count: number, vars?: Vars): string;
  /** A key built at run time (`common.modules.${key}`); `undefined` when it does not exist. */
  lookup(key: string, vars?: Vars): string | undefined;
}

const cache = new Map<Locale, Translator>();

/** The translator for `locale`. Falls back to English for a key a dictionary lacks. */
export function translator(locale: Locale): Translator {
  const cached = cache.get(locale);
  if (cached) return cached;
  const dict = DICTIONARIES[locale];
  const rules = new Intl.PluralRules(locale);

  const lookup = (key: string, vars?: Vars): string | undefined => {
    const node = walk(dict, key) ?? walk(en, key);
    return typeof node === 'string' ? interpolate(node, vars) : undefined;
  };
  const t = ((key: CopyKey, vars?: Vars) => lookup(key, vars) ?? key) as Translator;
  Object.defineProperties(t, {
    locale: { value: locale },
    lookup: { value: lookup },
    plural: {
      value: (key: CopyPluralKey, count: number, vars?: Vars): string => {
        const node = walk(dict, key) ?? walk(en, key);
        if (!isPlural(node)) return key;
        const form = rules.select(count) === 'one' ? node.one : node.other;
        return interpolate(form, { ...vars, count });
      },
    },
  });
  cache.set(locale, t);
  return t;
}

/** `{ it: '…' }` for a key, for Discord's `*_localizations` maps (English is the default). */
export function localizations(key: CopyKey): Record<string, string> {
  return { it: translator('it')(key) };
}
