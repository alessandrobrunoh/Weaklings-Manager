# Slash-command modules

## Overview

This directory defines the legacy slash-command interface. `index.ts` maps slash commands to their modules. Commands move to `src/modules/` on the [framework](../framework/README.md) one module per slice; the slice deletes the files it replaces here. `/warn`, `/warns` and `/unwarn` became `/warn issue|list|revoke|ack` in `modules/warn/`. The event commands (`/events`, `/event-create`, `/event-join`, `/event-leave`, `/event-roster`, `/event-calendar-refresh`, `/vod`, `/flash`, `/join`, `/leave` and `Apps → Flash mass`) became `/event …`, `/flash`, `/join`, `/leave` and `Apps → Flash mass` in `modules/events/`.

## Interface

- The shared `BotCommand` contract pairs a slash-command builder (`data`) with an async `execute(interaction, api)` function.
- `BotMessageCommand` registers Discord message context-menu actions; none is left here.
- Command executors receive a `ChatInputCommandInteraction` and an `ApiClient`.
- The command set covers battle, balance, build, member, registration, application, progression, and related guild workflows. The top-level bot README retains the user-facing feature list.

## Invariants

- The registry keys match the names supplied by each command builder.
- Command executors commonly include the invoking Discord user ID on user-scoped API requests.
- Only `applications-panel` sets `ManageGuild` as builder-level default permission in this directory. Descriptions such as “Officer+” are not themselves permission enforcement; additional authorization may occur outside this module.

## Side Effects

- Commands respond to Discord interactions and may call backend APIs or mutate Discord messages and channels.
- `applications-panel` reads the settings as the invoking member first, so a member without `admin.settings.manage` gets the backend's 403 before anything is posted; it then sends the panel and persists its message ID as that member.
- Balance and progression commands submit their corresponding API operations. Automated poller lifecycle jobs remain bot-driven.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
