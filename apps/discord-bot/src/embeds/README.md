# Discord message builders

## Overview

This directory builds Discord embeds, components, and message payloads for the bot's application/ticket, battle, and giveaway workflows. Shared theme and formatting helpers live in `theme.ts`. Event messages are Components V2 messages built by `modules/events/posts.ts` and `view.ts`.

## Interface

- `createBaseEmbed` and `createResponseEmbed` provide branded and status-oriented embed builders; `buildAsciiBar`, `buildAsciiChart`, and `formatCompactNumber` provide display helpers.
- Application builders create application panels, forms, status messages, resolution controls, and ticket responses.
- Battle and giveaway builders create result/list embeds and giveaway announcement/action payloads.

## Invariants

- Giveaway message payloads suppress generic parsed mentions and explicitly allowlist the roles or users they intend to mention.
- Giveaway participation controls are disabled unless the giveaway is open.
- The application modal requires a 2–64 character short-text value and limits its title to 45 characters; final application controls are disabled in final responses.
## Side Effects

- The inspected builders return Discord embed, component, or message-payload objects; they do not send messages, call the backend, or persist state.
- Headers and footers use `brandName()` from `branding.ts`: the tenant name set by `withBrandName` for the current interaction or poll tick, else the `GUILD_NAME` setting.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
