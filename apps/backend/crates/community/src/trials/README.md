# Trials module

## Overview

This module persists trial periods created from accepted applications, lists them with each member's record during the trial, and applies the manager's decision: keep the member, extend the trial, or remove them.

## Interface

- `TrialConfig` carries the configured trial role ID and default duration in days.
- `TrialService::trial_config` reads guild settings and validates that configuration.
- `TrialService::start_from_accept` creates a trial from an accepted application; `TrialService::start` is the lower-level creation operation.
- `review::TrialReview` lists trials (`active`, `ended`, `all`), lists the due ones (active, past `ends_at`, not announced), marks one announced, and keeps, extends (1–90 days) or removes one.
- `review::TrialStats` is the member's record between `started_at` and the end (or now): events scheduled and signed up for, attendance rate, guild battles fought (matched on the linked Albion character, else the character given in the application), kills, deaths, fame, average item power and the last fight.
- `router` serves `/api/trials`: `GET /` (`?status=`), `GET /due`, `GET /{id}`, `POST /{id}/notified`, `POST /{id}/keep`, `POST /{id}/extend` (`{ days }`) and `POST /{id}/remove`. Every route requires `applications.manage`.

## Invariants

- Guild settings must exist. The role ID is trimmed and must be non-empty; duration must be between 1 and 365 days inclusive.
- New trials have `active` status, an end time derived from the configured duration, and the creating actor recorded.
- `ends_at` is the due time; remaining time is derived rather than stored.
- A trial ends once: keep (`converted`) and remove (`removed`) only move a row that is still `active`, so two managers clicking at once get one decision and a `409`.
- Extending moves the deadline from `max(ends_at, now)` and clears `notified_at`, so the new deadline is announced again.

## Side Effects

Configuration lookup reads guild settings. Starting a trial inserts a trial row. Keep removes the trial role on Discord and remove removes the trial role and the member role (the applications "accepted" role, else the default role), best effort through the backend's bot token; `roles_updated: false` tells the bot to change them itself. The bot posts the "trial is over" notice in `discord_trials_channel_id` and then calls `POST /{id}/notified`.

## Verification

From the repository root, run `cargo test -p backend-community`.
