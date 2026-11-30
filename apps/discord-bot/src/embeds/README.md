# Discord message builders

## Overview

Every bot message is a Components V2 message built by its framework module (`src/modules/`) with the kit in `src/ui/`. What is left here is shared: the tenant brand name and the legacy embed theme used for the few generic notices outside the framework.

## Interface

- `createBaseEmbed` and `createResponseEmbed` (`theme.ts`) provide branded and status-oriented embed builders; `buildAsciiBar`, `buildAsciiChart`, and `formatCompactNumber` provide display helpers.
- `brandName()` and `withBrandName()` (`branding.ts`) give the tenant name for the current interaction or poll tick.

## Side Effects

- The builders return Discord embed objects; they do not send messages, call the backend, or persist state.
- Headers and footers use `brandName()`: the tenant name set by `withBrandName` for the current interaction or poll tick, else the `GUILD_NAME` setting.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
