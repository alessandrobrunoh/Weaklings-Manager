# Bot services

## Overview

This directory contains reusable bot workflows and lifecycle services used by command and interaction handlers. The inspected boundaries include per-guild poller management, tenant gates, command registration, event lifecycle operations, and event-thread helpers.

## Interface

- `poller-manager.ts` reconciles pollers against registered guilds and provides per-guild setup and teardown.
- `poller.ts` posts new battles with `battleAnnouncement` from `modules/battles/`: Components V2, the server's language and the tenant brand.
- `tenant-gate.ts` reads and caches guild registration and the tenant brand name.
- `registry.ts` registers the framework commands of one guild. Commands and subcommands of modules the tenant switched off are left out (`GET /api/tenants/{id}/capabilities`), so an alliance server never sees the guild-only modules; when that document cannot be read every command is registered and each still checks its module when used.
- `event-lifecycle.ts` coordinates Mass, Start, Stop, and voice-channel lifecycle operations.
- `event-shared.ts` decides how shared events are announced. An event is owned by the server that created it; every other server holds a link (`is_link`) that its own poller announces. A shared event (a link, a guild event with `ping_alliance`, or any event of an alliance server) is announced publicly even where the server uses calendar delivery. A link pings the server's own event role, and the poller runs no Mass, Start, Stop or voice work for a link: those belong to the owner. The guild poller no longer posts to the alliance channel.
- `event-announcement-thread.ts` provides reusable event-thread operations. Application and ticket threads live in `src/modules/applications`.
- `event-banner.ts` sends and edits event announcements with their banner PNG (`modules/events/banner.ts`, drawn with sharp). The banner uses the tenant's brand colours (`SettingsService#brandColors`, `GET api/admin/branding`) and the Discord server icon, downloaded as a static 256 px PNG (`forceStatic`, so animated icons work) and cached per guild and icon hash; the initial is drawn only when the server has no icon. The attachment name carries a fingerprint of what the banner draws: an edit keeps the attachment while it is unchanged, replaces it when the title, start time, type, brand, colours or icon change, and converts older announcements in place. A banner drawn while the icon could not be downloaded is named `…-i.png`, so the next edit retries the icon. A banner that cannot be drawn never blocks the announcement.
- The poller posts the applications panel updates, the open/closed announcement, new giveaway cards and giveaway winners with the Components V2 builders the modules export, in the server language; it edits legacy embed messages in place.
- The poller posts the backend's achievement announcement queue (`GET api/progression/achievements/announcements/pending`) with `achievementAnnouncement` from `modules/progression/`, one message per rare unlock in the configured channel, pinging only the member, then acks each one (`POST …/announcements/{id}/ack`).
- `events-runtime.ts` implements the events module's runtime port on the guild poller: refresh, add a member to the event thread, find the event of a thread, post in it, announce a start, release a stopped event's voice channel and refresh the calendars. The poller builds every public event message with `modules/events/posts.ts`.
- `temp-voice.ts` runs the temporary voice channel hubs (`discord_voice_hubs`): `TempVoiceService` creates a member's channel when they join a trigger, moves them in, deletes it when no human is left and sweeps leftovers at startup; `TempVoiceStore` keeps the channels it created in `temp-voice-<guildId>.json`.
- Other service modules cover additional bot workflows; see their implementation for their specific entry points.

## Invariants

- Poller reconciliation skips overlapping runs, starts pollers for registered guilds, and does not tear down a running poller solely because a status check failed.
- Guild-specific pollers use guild-scoped API clients. Tenant status is cached per guild for 60 seconds.
- Event auto-stop requires that a live voice channel was occupied and then remained empty for two consecutive ticks. Stop retains an occupied voice channel.
- Achievement announcements: nothing is posted without a channel or with an empty queue. A failed post is not acked, so it and the ones behind it retry next tick; a posted id stays in the checkpoint until its ack succeeds, so a failed ack never posts twice.
- Poller checkpoints are per numeric guild ID. An uninitialized checkpoint is used to avoid treating existing records as new announcements at startup.

## Side Effects

- Services make backend API requests and register commands with Discord.
- Event, ticket, and announcement workflows create, update, lock, archive, or delete Discord threads and voice channels; cleanup is best-effort in several failure paths.
- Poller services persist per-guild checkpoint state and manage recurring polling and reconciliation work.
- Tenant-gate failures are logged and treated as unregistered; Discord-facing gate responses are ephemeral.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
