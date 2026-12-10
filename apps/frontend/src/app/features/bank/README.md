# Wallet and Guild Bank

## Overview

- `app-bank` (`bank.ts`, route `/bank`) is the member **Wallet** (design U8541): the caller's own money only.
- `app-guild-bank` (`guild-bank.ts`, route `/guild-bank`, guarded by `bank.withdraw.accept` or `bank.view_others`) is the officer **Guild Bank** (design z591Cq): what the guild owes and the requests to send.
- `money.ts` holds the silver/date formatters shared with the Regears pages (full, signed, compact amounts; "today/yesterday/Dec 5"; time of day).

The full filterable withdrawal queue stays at `/admin/withdrawals` (admin economy), linked from the Guild Bank menu.

## Wallet (`bank.ts`)

- Header: title only, overflow menu (refresh; "Review guild requests" → `/guild-bank` for `bank.withdraw.accept`).
- Balance hero: "Ready to withdraw" (`pending_total`), hint, **Withdraw silver** (the page's only primary; disabled at 0) and "How payouts work" (outline, opens a short steps dialog).
- "On the way" banner (warning tint) when `requested_total > 0`, with when the newest request was made.
- Alliance tenants: one card per guild (ready amount, credits, amount on the way).
- "What happened": the whole personal ledger is fetched once (`fetchAllPages`), filtered in memory by a segmented status switch (All, Ready, Awaiting payout, Paid out, Rejected; empty statuses hidden), shown 10 at a time with "Show more". Each entry: icon tile by type (split coins, regear shield, siphoned zap, giveaway sparkles, adjustment edit; negative = red), title (split link or type), meta (state, paying officer, guild), signed amount (green while still in the wallet, plain once paid out/donated) and day. "Download CSV" exports the filtered entries.
- Side card "All time": earned from splits, regears paid back, withdrawn (sums of the ledger).
- The withdrawal dialog is unchanged: guild `app-select` for alliances with several guilds, requestable credits consolidated per split, selection capped by the net balance, Select all.

## Guild Bank (`guild-bank.ts`)

- Header: title, subtitle, overflow menu (refresh, full withdrawal queue, Finance for `bank.view_others`, my wallet).
- Three stat cards: owed to members (ready + requested, members with a balance), requests to send (count, total and newest request), sent this week (payouts with `withdrawn_at` in the last 7 days).
- "Waiting for you": one card per member's open requests (oldest first): "{name} wants {amount} silver", "Has {ready} · asked {day} at {time}". Reject (outline) and **Mark as sent** (primary on the first card, soft after), both confirmed in a dialog, posting `withdraw/reject` / `withdraw/accept` with all of the member's requested transaction ids.
- "Who is owed the most": members sorted by amount owed, client-side name search, first 8 then "Show all"; rows link to `/users/:id` (guild tenants only), meta shows last payout and any amount on the way.
- Side: "Recently sent" (5 newest payouts, grouped per member/officer/minute, "by {officer}") and "Siphoned energy" (sum of `total_deposited` from `api/siphoned/balances`, only with `siphoned.view`; hidden on failure).

## Data and limits

- Global ledger reads: `GET api/bank/transactions?global=true` with `status=pending|rejected` (all pages) and `status=requested|withdrawn` (newest 500 each). "Last paid", "Recently sent" and "this week" therefore look at the newest 500 payout rows.
- Not available from the API, so not shown: split names and loot size on wallet entries, the collection city, cancelling a request, per-member siphoned energy, season-bounded totals (the totals card says "All time").

## Verification

`npx vitest run src/app/features/bank` from `apps/frontend`.
