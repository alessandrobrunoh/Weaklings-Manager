# Profile, What I play and Settings

## Overview

The member's own area is three routed pages that share `app-profile-header` (avatar, name, routed tabs Overview / What I play / Settings):

- `/profile` — `Profile` (`profile.ts`): the overview.
- `/profile/weapons` — `WhatIPlay` (`what-i-play.ts`): the weapons the member plays.
- `/settings` — `Settings` (`settings.ts`): account, appearance and language.

`profile-routes.ts` holds the three URLs and `profileTabRedirect`, which keeps the old `/profile?tab=…` links working: `weapons` → `/profile/weapons`, `settings` / `preferences` → `/settings`, `ledgers` / `battles` → `/profile#ledgers` / `/profile#battles`.

## Layout

- Header (`profile-header.ts`): full variant on Profile (112px avatar with a primary ring, the name as the page `h1`, chips for guild rank, season level and app role with icons, "Plays as {Albion name}", buff chips, and three stats: events attended, show-up rate, season position). Compact variant on the other two pages (small avatar and name; the page owns its `h1`). Tabs are `app-tabs` in routed mode.
- Profile: a main column and a 340px side column (stacked under 64rem). Main: achievements (`profile-achievements-panel.ts`: earned badges newest first, six until "All N" is pressed, then "Almost there" with the three next tiers closest to done), Activity (attendance, regear budget, loot splits), Ledgers (`#ledgers`: summary band, bank transactions, siphoned entries with `siphoned.view`), Battles (`#battles`: table). Side: an Albion link prompt when unlinked (links to Settings), What I play (main weapon icons, counts, Edit), the season card (level, XP bar, lifetime XP, multiplier, link to `/season`), Last battles (three newest, "See all" scrolls to `#battles`).
- What I play: title and lead, counts of mains and can-play weapons, the save state, a name search, filter chips (All, Mine, then each family present), then one grid of weapon tiles per family. A tile shows the icon, the name and its state as icon plus text (Main, Can play, Add, Locked by an officer) and "Officer approved" when certified.
- Settings: eyebrow sections of label-and-control rows, max 760px. Account: name in game (Albion link with Verified chip and Unlink, or Link character), Discord name, email, role with user ID, the device time zone. Appearance: theme (segmented). Language: the five languages (segmented).

## Invariants

- Rendered content is gated by loading, then error, then data on every page.
- What I play: a tap cycles none → can play (`basic`) → main → none. Locked weapons do not change. Saving is automatic: 600 ms after the last tap the whole list is `PUT` to `api/users/me/weapons` (declared, unlocked rows only); a tap during a save queues one more save; a save answer replaces the list only if nothing changed meanwhile; a failure shows "Not saved" with Retry; leaving the page flushes a pending save.
- The Albion lookup starts at two characters and debounces 300 ms; only the latest request's results are shown and a failed lookup shows an i18n toast. Unlink always goes through a confirmation dialog.
- Theme and language are saved in the browser only, and the hint says so.
- The shared `app-profile-achievements` (with grant and revoke) stays on the admin member page; the profile uses the read-only local panel.

## Side Effects

- Profile reads bank balance and transactions, Albion link status, battles, metrics, regear budget, progression, the member's weapons, achievements, and siphoned balances with `siphoned.view`.
- What I play reads `api/users/me/weapons` and the catalog (`AlbionCatalogService`) and writes the list with `PUT`.
- Settings reads `api/albion/link/me`; linking and unlinking call `api/albion/link` (POST and DELETE).

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`settings.spec.ts`).
