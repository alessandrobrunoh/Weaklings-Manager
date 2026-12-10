# Siphoned balances

## Overview

`app-siphoned` shows siphoned energy: a summary of the whole guild, the per-member balances, the raw ledger entries and the import batches. Officers with `siphoned.ingest` can import Albion exports, add or edit manual entries and settle debts.

## Interface

- Header: refresh sits in the overflow menu; "Add manual entry" (soft) and "Import export" (primary) appear only with `siphoned.ingest`. Without that permission an info banner says so; the last refresh time is a pill beside the page hint.
- Section tabs (`app-tabs`, underline): `balances` (default), `entries`, `batches`.
- Summary band (`app-summary-band`): total deposited, total withdrawn, net, and members in debt. Always guild-wide.
- Balances: `app-filter-bar` with a search box and a segmented Balance switch (All / In debt / In credit). The `app-data-table` is client-side, sortable on every numeric column, with a totals row that adds up the members in the current view.
- Entries: server-paged `app-data-table` with its own search and reason filter, URL-synced (`reason` filter key).
- Batches: `app-data-table` of immutable imports, with delete for officers.
- Import dialog: one textarea that accepts either rows copied from the game (tab, comma or semicolon separated, quoted fields, optional header that may reorder the columns, thousand separators in amounts) or JSON (an array of `Date`/`Player`/`Reason`/`Amount` objects, `occurred_at`/`player_name` keys, positional arrays, or `{ "rows": [...] }`). The format is detected from the first non-space character (`[` or `{` means JSON). `app-albion-log-preview` shows the detected format, the ready count, each bad line or item and the first rows; the import button stays disabled until every row parses. Parsing lives in `shared/utils/albion-log-import.ts`.
- Manual entry dialog: the date is an `app-datetime-input` (minute precision); editing an imported entry keeps its seconds unless the minute changes.

## Invariants

- Imported timestamps are read as UTC (Albion writes them without a zone) and sent as RFC 3339; the import mirrors the server limits (at most 1,000 rows, player and reason up to 64 characters, no zero amounts).
- All members are fetched once (up to 1,000 balances) on every load. The summary band and the balances table both derive from that list; the table never pages on the server.
- Debt is a negative net. "Settle debt" is shown only for negative nets and only with `siphoned.ingest` and `bank.transactions.create`; it creates a bank transaction through a confirmed quote.
- Summary figures are computed over every member. The balances totals row is computed over the members currently shown.
- The entries query recognizes a `reason` filter. The batch load uses the first batch's `ingested_at` for "last updated", which assumes the API returns batches newest first.

## Side Effects

Refresh reloads the balances and the batch timestamp. Ingest, entry saves, entry deletes, batch deletes and settlement post or delete through the API, close their dialogs, show toasts and reload the page data.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The import parser is covered by `shared/utils/albion-log-import.spec.ts` and its preview by `shared/components/albion-log-preview/albion-log-preview.spec.ts`; the page itself has no spec file yet.
