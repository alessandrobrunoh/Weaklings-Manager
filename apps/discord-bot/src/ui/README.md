# Message kit

## Overview

Components V2 builders for framework messages. They return plain API JSON, so messages compare
and snapshot as data.

## Interface

- `createKit({ brand, t, frontendUrl })` returns the `Kit` handlers get as `ctx.ui` / `ctx.uiPublic`: `card`, `notice`, `confirm`, `paginator`, `header`, `miniHeader`, `deepLink`, `openOnSite`, `list`, `section`, `gallery`, `select`, `selectRow`, `userSelect`, `roleSelect`, `channelSelect`, `capOptions`, `modal`, `textField`, `selectField` and the formatters. A card with `compact` drops the brand from its header (`-# ⚔ {area}`), for private replies about something the area names.
- `components.ts`: raw builders and `LIMITS`. `format.ts`: `ts` (Discord timestamps), `silver`, `num`, `bar`, `plain`, `truncate`, `mention`. `message.ts`: `message(components, mentions)` and `UiMessage`. `tones.ts`: `TONES`.

## Invariants

- Tones: brand `#C5A059`, success `#23A55A`, info `#5865F2`, warning `#F0B232`, denied `#80848E`, error `#F23F43`. Notices prefix the title with the tone's icon.
- The header line is `-# ⚔ {brand} · {area}`; the brand is the tenant's registered name.
- Every payload sets `allowedMentions` with `parse: []`: only the users and roles listed in `mentions` are pinged.
- `message` throws past 40 components or 4000 characters, a select throws past 25 options, a custom id past 100 characters: a builder that Discord would refuse fails in its test.

## Side Effects

None: the kit only builds data.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot` (`ui/kit.test.ts` and the goldens under `ui/__golden__/`).
