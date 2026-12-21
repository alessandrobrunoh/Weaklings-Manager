# Admin module

## Overview

This directory contains tenant-level admin router, service, models, and entity code.

## Interface

The router documents its API under `/api/admin` and provides:

- Permission matrix read/reload.
- Role create/update/delete and permission replacement.
- Discord role/channel/member pickers.
- Settings, branding, and autorole read/update operations. `discord_voice_hubs` (stored as JSON
  on `guild_settings`) is the list of temporary voice channel hubs the bot serves: each one a
  trigger voice channel, a category and a channel name where `{user}` is the member. A save
  replaces the whole list; at most 10 hubs, both ids are snowflakes, a trigger belongs to one
  hub and a blank name becomes `{user}`.
- Tenant feature read/update operations.
- The organigram (`organigram/`): the staff roles with their holders, the logistics units and
  who staffs them, under `/api/admin/organigram` (`roles.manage`). The staff roles are those
  flagged `grants_staff`, or, when none is flagged, every role except the default fallback and
  the generic staff role. Units carry an optional icon; members carry a lead flag (leads listed
  first) and a duty of up to 60 characters ("Silver withdrawals"), which members pick as a help
  topic. Several members can be added in one call (up to 25). `POST /verify` checks every staff
  holder and unit member on Discord, refreshes their cached role and marks those who left. The
  officers' view flags blocked and departed members; the members' view (`organigram/public.rs`,
  `GET /api/organigram`, any signed-in member) hides them.

(Details pending/documentation failed) Request/response shapes and routes beyond the bounded router-registration excerpt require review.

## Invariants

- The bounded permission-update handler rejects missing roles and unknown keys, deduplicates keys, and replaces the role's permission set.
- (Details pending/documentation failed) Role lifecycle, settings, and tenant-feature invariants require a compliant bounded review.

## Side Effects

The bounded permission-update handler commits database changes before reloading in-memory permissions.

(Details pending/documentation failed) Other database, audit, cache, and Discord effects require a compliant bounded review.

## Verification

From the repository root, run `cargo test -p backend-identity`.
