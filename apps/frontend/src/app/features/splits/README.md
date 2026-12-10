# Splits

## Overview

This directory contains the splits home (`/splits`), the split detail/editor (`/splits/:splitId`) and the Tabs page (`/tabs`), for participant payouts, events, islands, tabs and related transactions.

## Interface

- The home (`splits.ts`) reads top to bottom as: header (one primary "New split"; refresh and island catalog in the overflow menu), three summary cards (silver to pay out with the number of payouts waiting, open splits to finish with the age of the oldest, free tabs out of all tabs with the free ones per location kind, linking to `/tabs`), the "Needs you" queue, and "Paid out recently" (the last five completed splits with net, people and date).
- "Needs you" lists every open split (pending and awaiting the event, not archived), oldest first. Each row has the name, creator, date and age (flagged after `STALE_AFTER_DAYS` days, with an icon and text), four step chips (Tab, Value, People, Event over; done or to do in text too) and the one next action from `nextSplitAction`: waiting for the event, "Assign a tab" / "Set the value" / "Add people" (open the detail with `?edit=<action>`, which opens the editor on the right field), "Finish & pay" (the batch confirm dialog for that split), or "Open" for someone who may not act on it.
- "All" (`view=all`, or any table parameter in the URL) opens the full index below: the lifetime summary band, the batch strip while pending splits can be completed, status tabs, a filter bar (search, island, show archived) and the server-paged `app-data-table` (name with event and read-only/archived tags, date, net total, per-member share, status chip, created by, row actions). The table footer totals the current page only. Rows open the detail. The table loads the first time it is opened.
- The page owns search (`q`), status (`status`), island (`island`) and archived (`archived`) state and writes it to the URL; the table owns page, size and sort (`page`, `size`, `sort`, `order`). The table's own search box is hidden.
- Per-member share is an even split for display only; weighted shares are exact in the detail page.
- The detail page (`split-detail.ts`, `.html`, `.css`) reads top to bottom as: back link, status chip ("Waiting · 3 days" while open) and location chip (hideout or city · tab), title with "Created by … on … · from <event>", and the net "silver to share" on the right; then a bar with the steps still missing (tab, value, event, people) or, once closed, the payout state with paid count, the next step, and the actions (Edit, the overflow menu, and the one primary action). Below, "Who gets paid · N" (Split evenly and Add quick actions for editors; sortable table with an initial avatar, payout state, weight, buffs, effective weight, share of pool, buff effect and amount, totals row, horizontal scroll inside the table on narrow screens) beside "How we got there" (estimated value, market tax when set, bags, repairs, subtotal, fee, net, with explicit signs) and the Discord photos; then the bank transactions table for users who may see it.
- Split buffs: when any participant has a split-weight buff or debuff, the participants table adds Buffs (chips with name and signed percent), Effective weight (`weight × (1 + Σbuffs)`) and Buff effect (`buff_delta`, always signed). A note above the table says the buffs are paid from the split, never by the guild, whether they are live (open split) or frozen (paid), and how much silver they moved. Helpers live in `split-buffs.ts`; when the API leaves `buff_delta` out it is estimated locally.
- The primary action is Complete & Credit while pending (disabled until tab, value and people are set), Assign tab when the tab is missing, Unarchive when archived, otherwise Edit. Not-completed, lost, archive and alliance share live in the overflow menu; not-completed, lost and archive ask for confirmation.
- Edit mode is one inline form (details, amounts with live net preview, roster). Validation errors are tied to their fields (`aria-invalid`, `aria-describedby`) and shown after a save attempt; on a non-completed split, adding or removing a participant (and Split evenly) is saved immediately.
- Load states: skeleton while loading, a distinct "split not found" state for HTTP 404, and a retryable error for other failures. Toasts never show raw API text.
- The Tabs page (`split-tabs.ts`) shows "N of M are free" in the subtitle, a banner when tabs are marked occupied with no open split (with "Free all" for managers), an occupancy filter, then each location (city islands first) with its kind and fee, the free count, and one card per tab: free (ready for the next split), busy (the open splits stored there, linked) or stale (no open split; "Free it"). Managers can flip any tab by hand.
- Local helpers: `split-steps.ts` (steps, next action, net, ages and short formats), `split-glyph.ts` (Lucide glyphs missing from the shared icon set), `split-location.ts`, `split-access.ts`, `split-photos.ts` (emits the photo count for the heading).

## Invariants

- Create/edit/delete/island-management capabilities require corresponding permissions and a non-alliance tenant.
- Batch selection includes only pending, non-archived splits stored in a tab.
- Participant weights are relative shares (100 is one full share) and only need to be positive; the table shows each weight and its percentage of the total.
- Fees must be in the range 0–100. Detail edits are constrained by tenant/split state and separate transaction permissions.

## Side Effects

The pages load split lists/KPIs/islands, create and update splits, complete batches, archive/unarchive, share/unshare, flip tab occupancy, and update bank transactions. API failures and successful actions are surfaced with toasts and refreshes.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
