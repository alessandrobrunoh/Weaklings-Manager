# Slash-command modules

## Overview

This directory held the legacy slash-command interface. Every command moved to `src/modules/` on the [framework](../framework/README.md): `/warn`, `/warns` and `/unwarn` became `/warn issue|list|revoke|ack`; the event commands (`/events`, `/event-create`, `/event-join`, `/event-leave`, `/event-roster`, `/event-calendar-refresh`, `/vod`, `/flash`, `/join`, `/leave` and `Apps → Flash mass`) became `/event …`, `/flash`, `/join`, `/leave` and `Apps → Flash mass`; `/me`, `/users`, `/link`, `/register`, `/player`, `/roster`, `/rank`, `/leaderboard` and `/xp` became `/me`, `/member`, `/albion`, `/xp adjust`, `/rank` and `/leaderboard` (`/users` has no successor); `/battles` and `/build` became `/battle` and `/build view`; `/balance` and `/balance-request` became `/bank`; `/applications-panel` became `/admin applications panel`.

## Interface

- `BotCommand` and `BotMessageCommand` are the legacy command contracts; `commands` and `messageCommands` are empty.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
