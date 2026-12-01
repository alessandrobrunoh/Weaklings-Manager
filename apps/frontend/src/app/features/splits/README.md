# Splits

## Overview

This directory contains the split list/KPI page and split detail/editor for participant payouts, events, islands, and related transactions.

## Interface

- The list (`splits.ts`) reads top to bottom as: header (one primary "New split", refresh and island catalog in the overflow menu), a summary band (distributed, pending, volume, participants), a batch strip while pending splits can be completed, status tabs (all and each status), a filter bar (search, island, show archived), then a server-paged `app-data-table`. Columns: name (with the event and read-only/archived tags), date, net total, per-member share (net divided evenly), status chip, created by and row actions. The table footer totals the current page only. Rows open the detail.
- The page owns search (`q`), status (`status`), island (`island`) and archived (`archived`) state and writes it to the URL; the table owns page, size and sort (`page`, `size`, `sort`, `order`). The table's own search box is hidden.
- Per-member share is an even split for display only; weighted shares are exact in the detail page.
- The detail page (`split-detail.ts`, `.html`, `.css`) reads top to bottom as: header (back link, title, one primary action for the current state, edit and an overflow menu for the rest), overview (status chips, activity, location, author, dates), money flow (estimated value, market tax on the loot when the split has one, bags, repairs, subtotal, fee, net, all in silver with explicit signs) beside the payout state and next step, a participants table (sortable, totals row, per-participant paid/pending state with icon and text, horizontal scroll inside the table on narrow screens), and the bank transactions table for users who may see it.
- Split buffs: when any participant has a split-weight buff or debuff, the participants table adds a Buffs column (chips with name and signed percent), Effective weight (`weight × (1 + Σbuffs)`) and Buff effect (`buff_delta`, the silver gained or given up versus an unbuffed share, always signed). A note above the table says the buffs are paid from the split, never by the guild, whether they are live (open split) or frozen (paid), and how much silver they moved. Share of pool and the estimated amounts use the effective weights. Helpers live in `split-buffs.ts`; when the API leaves `buff_delta` out it is estimated locally.
- The primary action is Complete & Credit while pending, Unarchive when archived, otherwise Edit. Not-completed, lost, archive and alliance share live in the overflow menu; not-completed, lost and archive ask for confirmation.
- Edit mode is one inline form (details, amounts with live net preview, roster). Validation errors are tied to their fields (`aria-invalid`, `aria-describedby`) and shown after a save attempt; on a non-completed split, adding or removing a participant is saved immediately.
- Load states: skeleton while loading, a distinct "split not found" state for HTTP 404, and a retryable error for other failures. Toasts never show raw API text; they use `splits.detail.error.*` keys.
- The exported participant-weight validator requires a nonempty list of positive weights.

## Invariants

- Create/edit/delete/island-management capabilities require corresponding permissions and a non-alliance tenant.
- Batch selection includes only pending, non-archived splits.
- Participant weights are relative shares (100 is one full share) and only need to be positive; the table shows each weight and its percentage of the total.
- Fees must be in the range 0–100. Detail edits are constrained by tenant/split state and separate transaction permissions.

## Side Effects

The pages load split lists/KPIs, create and update splits, complete batches, archive/unarchive, share/unshare, and update bank transactions. API failures and successful actions are surfaced with toasts and refreshes.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The scan used 300 selected lines per direct source within the directory byte cap.
