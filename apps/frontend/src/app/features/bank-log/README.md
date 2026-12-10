# Bank log

## Overview

`app-bank-log` compares the in-game Albion guild bank log with the Manager's own records. The Manager is the source of truth; the game log is a second check. Each imported row ends up linked to a Manager record, explained in a note, or still open.

## Interface

- Route: `/admin/bank-log`, an admin panel (listed in the admin sidebar and hub). Guilds only; needs `banklog.view`, and its own `banklog` area in the permission matrix.
- Header: "Import log" (soft) appears only with `banklog.manage`; "Fill all suggested (n)" is the primary action before it while rows have suggestions. "Refresh suggestions" and "Refresh" sit in the overflow menu.
- Fill all (`bank-log-fill-dialog.ts`): lists the best suggestion of every row (game row → Manager record, with its score). Each row has an `app-checkbox` (label visually hidden, the row title is its accessible name) and toggles on click too. Matches scoring 50 or more start ticked; Confirm sends the ticked link ids in one request and toasts how many were confirmed or skipped.
- Before the first import: an onboarding card with the export steps and a link to the reminder settings.
- After it: a one-line import status (state chip, last import, days ago) with a meter of the 28-day game window; reminder problems link to `/admin/discord`.
- Import dialog: one textarea that accepts either the game's JSON export (an array of `Date`/`Player`/`Reason`/`Amount` objects) or rows copied from the game (tab, comma or semicolon separated, quoted fields, optional header, thousand separators in amounts). The format is detected from the first non-space character (`[` or `{` means JSON). `app-albion-log-preview` shows the detected format, the ready count, each bad line or item and the first rows; "Import rows" stays disabled until every row parses. Parsing lives in `shared/utils/albion-log-import.ts`; rows are sent normalized (`Date` as UTC `YYYY-MM-DD HH:MM:SS`, `Amount` as a plain signed number string).
- Toolbar: a search box (debounced 300 ms), status and category `app-select`s, and a period `app-select` (last 28, 14 or 7 UTC days, or custom from/to `app-date-input`s). The page owns these filters and sends them to the API; the table's own search and column filters are hidden.
- Log rows: server-paged `app-data-table` with CSV export, preceded by the covered range of game rows. Columns: when, player, reason (tag), category, amount (signed, green in and red out) and "Linked to" (status icon and label, plus the linked record when matched). Clicking a row opens the detail dialog.
- Overview, after the table: a summary band (to review, reconciled, game in, game out, payout difference). The payout difference only appears when the period has imported rows.
- By category: a `.table` of the categories that have rows.
- Row dialog (`bank-log-entry-dialog.ts`): the game row with its status and category, then confirmed links, or three tabs:
  - Match: ranked suggestion cards (score, amount fit, time gap) with Confirm/Reject, "Search again" for this row, and a finder with search, a ±1/7/30-day window, Bags/Loot sale for deposits and "Show already linked". Ticked records show their total against the row.
  - Explain: preset reasons and a note.
  - New transaction: a preview sentence, the member and the amount (needs `bank.transactions.create`; hidden once the row created one).
- Scores (`bank-log-score.ts`): 75+ Likely, 50+ Possible, below that Long shot.
- Imports: a table of pasted batches; officers with `banklog.manage` delete one from its row menu.

## Invariants

- The import mirrors the server limits before sending: at most 5,000 rows, player names up to 64 characters, reasons up to 255, no zero amounts.
- Money values arrive as decimal strings and are converted with `Number` only for display and totals.
- A manual link's kind follows the row: withdrawals and payouts link as `payout`, bag deposits as `bags`, loot sales as `loot_sale`, anything else as `manual`. Candidate totals are compared with the matching split figure.
- Suggestions are confirmed or rejected through the link endpoints; confirmed links are removed with the same DELETE.
- The table does not sync to the URL. A search, filter or period change remounts it so its page returns to 1.

## Side Effects

Every write (import, category, explanation, link, transaction, batch delete) posts through the API, toasts the result, then reloads the summary, the table and the open row.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The import parser is covered by `shared/utils/albion-log-import.spec.ts` and `shared/utils/pasted-json.spec.ts`, its preview by `shared/components/albion-log-preview/albion-log-preview.spec.ts`; the page itself has no spec file yet.
