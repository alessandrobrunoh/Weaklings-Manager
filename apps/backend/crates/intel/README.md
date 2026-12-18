# Intel module

## Overview

This directory contains the intel feature module. Its detailed contract is limited to the bounded excerpts listed below; additional service behavior remains pending.

## Interface

The router documents routes under `/api/intel` for scout list/detail/update/delete, battle scouting and backfill, scout similarity/counters, composition threats, matchups, reports and refresh, leaderboards, and player reports.

(Details pending/documentation failed) Runtime permission mapping, response shapes, and routes beyond the bounded router excerpt require review.

### Our side over a period (`analytics`, `analytics/insights`)

Every view takes the same period (`period=7d|30d|90d|all` or `from`/`to`) and is computed from the stored tables (`fights`, `fight_stats`, `battle_player_stats`, `battle_guild_stats`, `battle_kills`, `battle_kill_items`). Nothing calls Albion.

| Route | Permission | Computes |
| --- | --- | --- |
| `GET /api/intel/overview` | `intel.view` | Totals, previous period, weekly trend, recent fights, top opponents, rhythm, sessions, win factors |
| `GET /api/intel/fights` | `intel.view` (silver lost needs `intel.report.view`; `participant` other than yourself needs `intel.report.view`) | Every fight (newest first, capped 500) with first blood, healers/tanks lost, enemy healers killed, enemy guilds (count, names and alliances) and duration; win factors; kills pooled by minute since the fight's start (minute 30 = 30+). `participant=<user_id>` keeps the fights that member took part in, before the cap |
| `GET /api/intel/mass` | `intel.view`; member lists for everyone need `intel.report.view` (else `scope: self`) | Weekday × hour rhythm, sessions (fights < 40 min apart) with length and distinct members, turnout per fight, per-member presence (fights, sessions, win rate, hours, weekdays), pairs sharing ≥ 3 fights, active members who never fought |
| `GET /api/intel/rivals` | `intel.view` | Per enemy guild and alliance met: fights, record, kills each way and fame, their average players and item power, last met; weekly fights against the five most met guilds |
| `GET /api/intel/killboard` | `intel.view`; enemy player names need `intel.opponents.view` | Kills and deaths per day and hour, top killers, last hits, deaths per player, weapons killed with / held at death, item power gap buckets, victim and death roles, enemy healers killed, items lost, richest kills and costliest deaths |
| `GET /api/intel/comps` | `intel.view` | Comps fielded plus the comp analysis (size mix, healer share, role mix, weapons, role deaths, tank count, healer edge, role mix in wins vs defeats) |
| `GET /api/intel/roster`, `/roster/{user_id}` | `intel.view` (own) / `intel.report.view` (everyone) | Member rows; the member page adds weekly trend, fights, weapons, roles, builds, comps, killers, teammates and victims |
| `GET /api/intel/killers` | `intel.opponents.view` | Both directions of the kill ledger |
| `GET /api/intel/alliance` | `intel.view` | Each friendly guild's weight, alone vs together |

A kill's side comes from `killers::side_of` against the battle's friendly player keys, so allies count as us. The killer of a kill is the credited one (top damage of the killing side), else the last hit.

## Invariants

- The bounded model excerpt defines `full_weapon_coverage` as `weapon_sample_size >= player_count`.
- The bounded listing excerpt excludes archived scouts by default, rejects unknown categories, and falls back to `saved_at` for unknown sort values.
- (Details pending/documentation failed) Merge semantics, report rules, and schema-level uniqueness need a compliant bounded review.

## Side Effects

The bounded `scout_battle` excerpt shows that dry-run returns before persistence and the normal path inserts or merges scouts and links battles.

(Details pending/documentation failed) Update/delete, report caching, and other persistence or notification effects need a compliant bounded review.

## Verification

From the repository root, run `cargo test -p backend-intel`. Schema-level uniqueness and cascade behavior should be checked against migrations before relying on the service comments as database guarantees.
