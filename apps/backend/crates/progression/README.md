# Progression module

## Overview

Progression provides season-scoped XP accounts, levels, awards, leaderboards, and administrative adjustment. Other modules should award XP through `ProgressionService::award` rather than implementing the curve themselves.

## Interface

The router documents operations under `/api/progression`: caller snapshot, leaderboard, message award, settings, season list/create/update/activate, user snapshot/ledger, and user adjustment. Message award is documented as bot-only. The service also exposes `award` for module callers.

## Invariants

- `threshold(level)` is zero at level 1 or below and otherwise rounds the configured curve; `level_for_xp` is capped at `max_level.max(1)`, and `xp_to_next` is zero at cap.
- Multiplier awards floor the adjusted amount plus carried fractional remainder. Non-finite results apply zero XP and zero remainder.
- Account XP is documented as nonnegative; account multipliers are clamped to `[0, 5]`. Season start/end are inclusive and entity comments specify at most one active season.
- XP source tags are stable snake-case values. Ledger idempotency is keyed by season and idempotency key.
- Awards skip non-positive rates, require a covering active season, and return `Duplicate` for an existing season/key pair. Message awards also check eligibility, cooldown, and duplicate message key.
- Pass and season-end rewards carry a `delivery`: `manual` (an officer hands the inventory item over) or `automatic` (the system applies it). Buffs and achievements are always automatic and granted at the level; titles, Discord roles, regear requests and silver may be automatic, and are applied when the member claims (season-end rewards: when officers grant them). A title is marked delivered, a regear credits `quantity` bonus regear requests, a Discord role is assigned through the bot; if applying fails, the item stays available for an officer. An automatic Discord role needs a role id. Other kinds are rejected as automatic.
- `POST /seasons/{id}/reset` (`season_reset.rs`, settings permission) wipes what members earned in a season in one transaction: accounts, XP ledger, pass deliveries, pass and season-end inventory items, seasonal achievement unlocks and pending event XP, and revokes buffs granted by pass and season rewards. The reward configuration stays; silver already paid out is not taken back. A running season restarts: its `starts_at` moves to now, so achievement metrics count from the reset.

## Side Effects

An award locks the account row, writes a ledger row, and creates or updates the season account in one transaction. Expired multipliers reset to 1; message awards update `last_message_xp_at`. `apply_account_multiplier` can create an account and clamps the multiplier. A season reset writes the audit log entry `PROGRESSION_SEASON_RESET`.

## Verification

From the repository root, run `cargo test -p backend-progression`. The scan did not inspect migration constraints or callers outside this directory.
