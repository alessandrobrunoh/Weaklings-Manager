# Interaction handlers

## Overview

Every button, menu and form belongs to a framework module in `src/modules/`, including the legacy ids on messages posted before the migration (`event:*`, `events:*`, `bank:*`, `application:*`, `ticket:*`, `giveaway:*`), which the modules claim with `legacy` parsers. This directory only answers what no module claims.

## Interface

- `handleButton(interaction, api)` answers an unclaimed button with a private "Unknown action" notice.
- `handleModal(interaction, api)` answers an unclaimed form with a private "Unknown form" notice.
- An unclaimed select menu is answered as expired by `src/index.ts`.

## Invariants

- `src/index.ts` runs the tenant registration gate before any handler, as it does for commands; an unregistered server gets the setup link.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
