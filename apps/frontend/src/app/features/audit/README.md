# Audit log

## Overview

`app-audit` shows the audit trail as a server-paginated `app-data-table` with the design's columns: When (relative time, absolute on hover), Who, What (the action in plain words from `ACTION_LABELS`, with its target; unknown codes show the raw code) and Area (a toned chip from `ENTITY_AREAS`). An `app-filter-bar` above it holds search, who, area, action and a period preset (any, today, 7 days, 30 days, custom from/to). Each row's details open in a dialog; CSV export is the table's own.

## Interface

- `AuditLog` requires `id`, `action`, and `created_at`, and permits `entity_type`, `entity_id`, `split_id`, `user_id`, and `details`.
- The component exposes no declared inputs or outputs. Filter and table state is mirrored to the URL (`q`, `action`, `entity`, `actor`, `period`, `from`, `to` (custom period only), plus the table's `page`, `size`, `sort`). A link with only `from`/`to` opens on the custom period.

## Invariants

- The server-mode table uses page size 20. Search (`q`, sent as `search`), action type (`action`), target type (`entity` sent as `entity_type`) and actor (`actor` sent as `user_id`) are server filters; any change restarts at page 1.
- Search input is debounced (300 ms). Stale responses from superseded requests are ignored.
- The actor picker is fed by `api/users` (first 100 members). If that list fails, the picker offers only "Anyone" and rows show `User #id`.
- The period (presets count local days back from today, or `from`/`to`) is client-side and narrow only the rows already loaded for the current page, because `GET /api/audit` has no date parameters. The filter bar says so.
- Rows are tracked by `id`. Failed loads show the shared error state and a generic toast; raw API text is never shown.

## Side Effects

Construction loads members and the first page. Filter changes update the URL with `replaceUrl` and reload. Refresh reloads the current query.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. No spec file covers this page yet.
