# Combat tests

## Overview

This is an application feature for saved combat scenarios, not a unit-test harness. It lists and creates scenarios, presents scenario setup/results, and supports timeline editing.

## Interface

- `Tests` switches between active and archived scenario lists and navigates to scenario details.
- `TestDetailPage` heads the scenario with `app-entity-header` (one primary Run action, overflow menu for rename, new version and archive), switches Setup / Timeline / Results with `app-tabs`, and shows the latest run as an `app-summary-band`. Unsaved edits sit in a warning banner above the tabs. Groups, casts and every results block are `app-combat-panel` cards (see [combat UI](../battles/combat-ui/README.md)); secondary actions are soft buttons, so Run stays the only primary action. The HP chart takes the chart theme's ally colour and a neutral dashed enemy line.
- `hpOverTimeSeries` derives ally/enemy HP points from a scenario result.
- The timeline editing boundary is documented in [timeline](timeline/README.md).

## Invariants

- Scenario creation trims names and rejects blank values.
- The archived list filters for scenarios with `archived_at`. The Active / Archived switch sits in the filter bar and reloads from the server; the search box filters the loaded list client-side by name and creator.
- Each row shows its state as a status chip (`active` / `archived`); the single primary action is "New test".
- HP replay floors unit HP at zero, ignores unknown target IDs, and expects casts ordered by landing time; healing is not capped at starting HP.

## Side Effects

The list reads and creates `api/combat/tests` scenarios and archives/unarchives through action endpoints. It navigates to detail pages and shows toasts. The detail template exposes save/run/archive/rename/version/import actions; their handlers were outside the scan range.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The detail source was limited to its first 300 lines.
