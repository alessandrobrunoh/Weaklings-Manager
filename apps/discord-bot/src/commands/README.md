# Slash-command modules

## Overview

This directory defines the legacy slash-command interface plus registered message context actions. `index.ts` maps slash commands and the `Flash mass` message action to their modules. Commands move to `src/modules/` on the [framework](../framework/README.md) one module per slice; the slice deletes the files it replaces here. `/warn`, `/warns` and `/unwarn` became `/warn issue|list|revoke|ack` in `modules/warn/`. `/me`, `/users`, `/link`, `/register`, `/player`, `/roster`, `/rank`, `/leaderboard` and `/xp` became `/me`, `/member`, `/albion`, `/xp adjust`, `/rank` and `/leaderboard` in `modules/users/`, `modules/albion/` and `modules/progression/`; `/users` has no successor. `/battles` and `/build` became `/battle` in `modules/battles/` and `/build view` in `modules/comps/`.

## Interface

- The shared `BotCommand` contract pairs a slash-command builder (`data`) with an async `execute(interaction, api)` function.
- `BotMessageCommand` registers Discord message context-menu actions; the `Flash mass` action opens the same editable modal as `/flash` with title/time/notes prefilled from the selected message.
- Command executors receive a `ChatInputCommandInteraction` and an `ApiClient`.
- The command set covers event, balance, application and related guild workflows. The top-level bot README retains the user-facing feature list.

## Invariants

- The registry keys match the names supplied by each command builder.
- Command executors commonly include the invoking Discord user ID on user-scoped API requests.
- Only `applications-panel` sets `ManageGuild` as builder-level default permission in this directory. Descriptions such as “Officer+” are not themselves permission enforcement; additional authorization may occur outside this module.
- `event-join` displays signup controls; participation is submitted later by the interaction handler.
- `/join` and `/leave` (see `event-thread-actions.ts`) are button twins: they only work inside an event's discussion thread or forum post, where the poller's thread mapping resolves the event. `/join` accepts an optional `build` argument for organized events. The thread card also has a **Ping** button that posts the event reminder; only the creator or an administrator (`events.manage`) can use it, and a link to another server's event (shared guild and alliance events) does not show it. Starting, stopping, cancelling and reopening an event are not available from Discord; they are done on the site, where the backend applies the same creator-or-administrator rule.
- `event-create` creates the backend event and delegates announcement work to the poller rather than posting its own announcement or thread.
- `/flash` creates a comp-less binary event. Backend `events.create` permission controls launch access; the poller is still the sole announcement owner, gives the author 30 seconds to undo before the role ping, and retries delivery failures from its checkpoint.

## Side Effects

- Commands respond to Discord interactions and may call backend APIs or mutate Discord messages and channels.
- `applications-panel` reads the settings as the invoking member first, so a member without `admin.settings.manage` gets the backend's 403 before anything is posted; it then sends the panel and persists its message ID as that member.
- Event calendar refresh delegates to the poller; balance commands submit their corresponding API operations. Automated poller lifecycle jobs remain bot-driven.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
