# Bot services

## Overview

This directory contains reusable bot workflows and lifecycle services used by command and interaction handlers. The inspected boundaries include per-guild poller management, tenant gates, command registration, event lifecycle operations, and application/event-thread helpers.

## Interface

- `poller-manager.ts` reconciles pollers against registered guilds and provides per-guild setup and teardown.
- `tenant-gate.ts` checks guild registration and supplies a guild-scoped `ApiClient` for registered tenants.
- `registry.ts` registers the legacy commands and the framework commands of one guild in one list. Framework commands and subcommands of modules the tenant switched off are left out (`GET /api/tenants/{id}/capabilities`); when that document cannot be read every framework command is registered. A name used by both a legacy and a framework command fails registration.
- `command-gate.ts` keeps the alliance allowlist for legacy commands; framework commands rely on the module switches instead.
- `event-lifecycle.ts` coordinates Mass, Start, Stop, and voice-channel lifecycle operations.
- `event-shared.ts` decides how shared events are announced. An event is owned by the server that created it; every other server holds a link (`is_link`) that its own poller announces. A shared event (a link, a guild event with `ping_alliance`, or any event of an alliance server) is announced publicly even where the server uses calendar delivery. A link pings the server's own event role, and the poller runs no Mass, Start, Stop or voice work for a link: those belong to the owner. The guild poller no longer posts to the alliance channel.
- `application-ticket.ts` and `event-announcement-thread.ts` provide reusable ticket and event-thread operations.
- `events-runtime.ts` implements the events module's runtime port on the guild poller: refresh, add a member to the event thread, find the event of a thread, post in it, announce a start, release a stopped event's voice channel and refresh the calendars. The poller builds every public event message with `modules/events/posts.ts`.
- Other service modules cover additional bot workflows; see their implementation for their specific entry points.

## Invariants

- Poller reconciliation skips overlapping runs, starts pollers for registered guilds, and does not tear down a running poller solely because a status check failed.
- Guild-specific pollers use guild-scoped API clients. Tenant status is cached per guild for 60 seconds.
- Event auto-stop requires that a live voice channel was occupied and then remained empty for two consecutive ticks. Stop retains an occupied voice channel.
- Poller checkpoints are per numeric guild ID. An uninitialized checkpoint is used to avoid treating existing records as new announcements at startup.

## Side Effects

- Services make backend API requests and register commands with Discord.
- Event, ticket, and announcement workflows create, update, lock, archive, or delete Discord threads and voice channels; cleanup is best-effort in several failure paths.
- Poller services persist per-guild checkpoint state and manage recurring polling and reconciliation work.
- Tenant-gate failures are logged and treated as unregistered; Discord-facing gate responses are ephemeral.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
