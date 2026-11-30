# Discord message builders

## Overview

This directory builds Discord embeds, components, and message payloads for the bot's legacy battle and event workflows. Shared theme and formatting helpers live in `theme.ts`. Applications, tickets and giveaways build Components V2 messages in their framework modules (`src/modules/`).

## Interface

- `createBaseEmbed` and `createResponseEmbed` provide branded and status-oriented embed builders; `buildAsciiBar`, `buildAsciiChart`, and `formatCompactNumber` provide display helpers.
- Battle builders create result/list embeds.
- Event builders create event embeds, calendar controls, and announcement, reminder, Mass, and Start payloads.

## Invariants

- Event message payloads suppress generic parsed mentions and explicitly allowlist the roles or users they intend to mention.
- Event timestamps fall back to the event date when mass or start times are absent.
- Calendar action rows include scheduled/live events with thread IDs, with at most 25 events considered.

## Side Effects

- The inspected builders return Discord embed, component, or message-payload objects; they do not send messages, call the backend, or persist state.
- Headers and footers use `brandName()` from `branding.ts`: the tenant name set by `withBrandName` for the current interaction or poll tick, else the `GUILD_NAME` setting.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
