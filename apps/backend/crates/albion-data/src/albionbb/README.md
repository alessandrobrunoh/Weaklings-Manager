# AlbionBB module

## Overview

The battle-history integration. Its client talks to the official Albion Online gameinfo API (the types keep their `AlbionBb*` names from the retired community API). The `battles` module consumes its service and reshapes data for a configured guild.

## Interface

All handlers use session-cookie security and the application mounts this router at `/api/albionbb`:

- `GET /battles` lists with optional server/search/guild/player filters and page.
- `GET /battles/{battle_id}` returns detail.
- `GET /battles/{battle_id}/kills` returns kill events with the upstream payload in `raw`.
- `GET /guilds/{guild_id}` returns guild information.
- `GET /players/{player_id}/stats` returns upstream JSON player stats.

`AlbionBbService` exposes the matching operations plus `guild_battle_catalog`, `refresh_guild_battle_catalog` (bypasses the cache), `forget_battle` (drops a battle's cached detail and kill feed) and `is_rate_limited`.

## Invariants

- Server aliases normalize to `eu`, `na`, or `asia`; absent/unrecognized values default to `eu`.
- Typed battle/guild models tolerate upstream field naming/shape variation and ignore unknown JSON fields. Player stats remain `serde_json::Value`.
- Caches (process-wide, shared by every clone, single-flight per key): battle detail 24 h once settled and 2 min before; kill feeds 30 min once settled and 2 min before, at most 64 feeds; guild info 24 h; player profiles 10 min; guild catalogs 4 min (1 min when a later page failed and the walk kept the pages it read). Battle list pages are not cached.
- A cached lookup whose refetch fails serves the expired value when one is held (logged), instead of an error. Kill feeds are never served stale.
- Requests: at most 4 in flight per client. 5xx and connection failures are retried twice, 429 three times, waiting for `Retry-After` (capped at 30 s) or a jittered backoff. A 429 also pauses every clone of the client for that delay, so other callers wait instead of hitting the limit again; `is_rate_limited` reports the pause.
- The `test_support` loopback upstream (scripted responses, request counting) is compiled for this crate's tests and for dependents that enable the `test-support` feature.

## Side Effects

Client requests go to the gameinfo API over HTTP. The service does not persist results to the database.

## Verification

From the repository root, run `cargo test -p backend-albion-data`. No upstream requests are made by this check.
