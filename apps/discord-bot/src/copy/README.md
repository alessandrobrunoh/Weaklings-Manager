# Copy

## Overview

The bot's text in English and Italian. English (`en/`) is the source, written `as const`; the
Italian files (`it/`) are typed against it, so a missing or extra key fails the build.

## Interface

- One file per module and language (`en/warn.ts`, `it/warn.ts`), merged by each `index.ts`.
- `translator(locale)` returns `t(key, vars)` with typed dot-path keys, `t.plural(key, count, vars)` for `{ one, other }` entries and `t.lookup(key)` for keys built at run time.
- `resolveLocale(discordLocale)`: Italian for `it*`, English otherwise. `publicLocale(guild, setting?)`: the server's language for public messages. `localizations(key)` for Discord command localizations.

## Invariants

- Both languages have the same keys and the same `{placeholders}` (`copy.test.ts`).
- No string names a guild; the brand is interpolated.
- Ephemeral replies use the member's language; channel posts and DMs the server's.

## Side Effects

None.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`.
