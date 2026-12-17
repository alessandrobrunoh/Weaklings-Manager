# Battles module

## Overview

This directory contains the battles module: the guild-scoped battle list, battle detail, the caller's own battles, the on-demand refresh of the battle sync, the evidence files, and the shared outcome logic.

## Interface

| Method and path | Permission | Behavior |
|---|---|---|
| `GET /api/battles` | `fights.view` | Lists configured-guild battles from the cached upstream catalog (20 pages, filtered, sorted and paged locally). |
| `GET /api/battles/{battle_id}` | `fights.view` | Battle detail, estimated losses and the linked event. Served from the stored snapshot when it is final; fetched and stored otherwise. |
| `GET /api/battles/me` | `fights.view` | The caller's battles, from the stored battles only, each with the caller's own line in `personal`. Besides search, outcome and sort it takes `from`/`to` (RFC 3339 start bounds) and `min_`/`max_` `players`, `kills` and `fame` (`BattleRangeFilters`), all inclusive. |
| `GET /api/battles/refresh` | `fights.view` | Refresh state: run in progress (phase and counters), last run, cooldowns left. |
| `POST /api/battles/refresh` | `fights.edit` | Wakes the tenant's battle-sync worker for a normal cycle. |
| `POST /api/battles/refresh?force=true` | `admin.settings.manage` | Forced cycle: whole catalog, partial snapshots refetched, missing fights seeded, every stored battle re-derived. |

`refresh.rs` holds the `BattleRefreshHub` the HTTP handlers and the workers share. The POST answers `202` with `outcome: "started"`, or `200` with `already_running`, `cooldown` (see `retry_after_seconds` / `force_retry_after_seconds`) or `unavailable` (no worker for this tenant).

Service helpers the sync worker (`apps/backend/src/battle_sync.rs`) uses: `upstream_battle_page` (one uncached upstream list page), `fetch_and_store_battle`, `refetch_battle` (drops the cached detail and kill feed first), `seed_missing_fights` and `rederive_stored_battle`.

## Invariants

- One refresh run per tenant at a time; a normal refresh is accepted every 5 minutes and a forced one every 15, each counted from its last accepted request. The guards are process-local.
- A stored snapshot is final once it was fetched at least 30 minutes after the battle ended and, when the battle had kills, its kill feed is not empty. Only final snapshots are served without an upstream request.
- `GET /api/battles/me` makes no upstream request. It matches `battle_player_stats` on the linked player id, or on the lowercased name for rows stored without one.
- Every stored battle has a canonical Fight: storing creates it, and `seed_missing_fights` creates the ones a failed or older store left out.
- The sync stores battles with at least 10 players (`SYNC_MIN_PLAYERS`), the same threshold as the list.

## Side Effects

Fetching a battle persists its snapshot, evidence, enemy facts, equipment fingerprints, loss estimate and canonical Fight. Serving a final snapshot only re-attaches a newly linked event to the battle's Fight.

## Verification

From the repository root, run `cargo test -p backend-battles`.
