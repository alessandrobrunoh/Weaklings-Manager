# Discord bot source

## Overview

This directory contains the bot runtime entrypoint, environment configuration, and shared formatting helper, with behavior split across the framework, its modules, and the API, embed, and service modules. The container launches JavaScript compiled from `index.ts`.

## Interface

- `Config` and `config` expose the Zod-validated runtime configuration; `formatSilver` formats silver amounts.
- The [framework](framework/README.md) routes every command and component; the [modules](modules/README.md) are built on it, with the [message kit](ui/README.md), the [copy](copy/README.md) and the [test harness](testing/README.md). `index.ts` hands every interaction to the framework router and answers what it does not claim (left over from an older build) with a private notice.
- The [API modules](api/README.md) own backend requests and wire types.
- The [embed modules](embeds/README.md) keep the shared brand name and legacy embed theme.
- The [services](services/README.md) own reusable workflows, tenant gates, and polling/lifecycle work.

## Invariants

- Configuration is parsed eagerly. `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, and `BOT_API_SECRET` must be non-empty; URL settings are validated.
- `POLL_INTERVAL_MS` defaults to `60_000`, `POLLER_STATE_DIR` defaults to `/app/data`, and `GUILD_NAME` defaults to `Weaklings`. `GUILD_NAME` is only the fallback embed brand of legacy embeds: interactions and poll ticks brand embeds with the tenant's registered name, and framework messages never read it.
- Invalid configuration is logged and terminates the process with exit status 1.

## Side Effects

- Importing `config.ts` reads environment variables and exits the process if validation fails.
- `formatSilver` only formats a value. Backend requests, Discord interactions, and poller state are handled by the child modules.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
