# Battles

## Overview

This directory contains the battle list, battle detail analytics, multi-battle group view, and outcome-label helper. The list distinguishes canonical guild Fight aggregates from raw personal AlbionBB battles.

## Interface

- The list switches `guild` and `me` with a segmented `app-tabs` under the page header (refresh is a soft secondary action), supports `BattleSummary | FightListItem` rows, and sets page size 10 with a 300-second refresh interval shown as a countdown pill next to the scope title.
- Sync buttons in the page header. Members with `fights.edit` get "Sync battles", which asks the battle-sync worker for a run (`POST /api/battles/refresh`). Admins (`admin.settings.manage`) also get "Force sync", behind an `app-dialog` confirmation (`POST /api/battles/refresh?force=true`): it walks the guild's whole battle history, refetches unfinished battles, seeds missing fights and retries failed repairs. The server answers `started`, `already_running`, `cooldown` (5 min normal, 15 min forced, with the seconds left) or `unavailable`, and each answer becomes a toast. A started or running sync is polled every 3 s (`GET /api/battles/refresh`) while the button shows the phase and the stored count; when it ends, the list reloads and a toast reports what was stored, refreshed and seeded, or the error. The page stops following after 10 min (30 min forced). On open it resumes following a manual sync that is still running, but not a scheduled one. Members without `fights.edit` keep the plain "Refresh now" list reload. The server enforces the same permissions.
- The guild tab lists every fight (`GET /api/fights`) without a `min_players` filter. A fight whose battles have no stored snapshot yet reports 0 players, and the old filter of 10 hid those fights.
- The personal tab reads `GET /api/battles/me`, which the server answers from stored snapshots and which carries the caller's own line (`personal`: kills, deaths, kill fame) on each battle. `buildPersonalScopeStats` sums those lines, so the tab makes no request per battle and does not call `api/albion/link/me` (it used to fetch every battle's detail, which ran into Albion rate limits).
- The list state lives in the URL: `tab`, `search`, `outcome`, `from`/`to` (`yyyy-mm-dd`, sent as whole UTC days), the size bounds `min_players` … `max_fame` (whole numbers; anything else is ignored), and on the guild tab `participant` (a player name), `mine` (only fights the caller fought in, sent as `participant_user_id`), `guild` (guild or alliance, either side), `event=yes|no` (`has_event`) and `review` (`needs_review`), plus the table's `page`, `size` and `sort`. The filter bar holds the search and the date range in its primary slot, the segmented outcome switch (All / Victory / Defeat / Draw / Unknown) as a facet, and the bounds and guild facets behind "More filters" (open while one of them is set). The personal tab sends only the dates and bounds and hides the guild facets; switching tabs clears every filter. Bounds apply on blur or Enter, text facets after a short pause. The data table writes its own keys. Every change to that state reloads the list. Personal battles are selected with `app-checkbox`, and selected battles open a floating pill bar with the "group selected" primary action.
- Detail pages share the [combat UI](combat-ui/README.md) primitives: chart and summary blocks are `app-combat-panel` cards, main tables sit on the page background under a 22/700 section title, and `app-combat-back-link` leads back to the list.
- The summary band shows figures for the rows on the page. The guild tab shows K/D or win rate and the largest fight; the personal tab shows deaths and players. Guild fights do not expose deaths yet, so the deaths column is personal only.
- The table is in server mode with no cell accessors or comparators, so the client never filters the server's page again. Outcome uses `app-status-chip` with a tone override: victory is success, defeat is error, draw and unknown are neutral.
- Detail types include tab/filter/role unions and enriched player/guild rows. The group page derives totals and K/D from loaded battles.
- Battle detail has five tabs (overview, players, guild roster, guilds, kills). Its header is `app-entity-header` with a summary band of six figures and an overflow menu (copy link, open on AlbionZvZ). External battle links go to `www.albionzvz.com/battles/:id` (`albionZvzBattleUrl`): albionbattles.com redirects a region-less battle link to the West server.
- The guild roster tab is `app-guild-roster` ([guild-roster/](guild-roster/guild-roster.ts)), shared with fight detail. It reads `GET /api/battles/:id/roster` (or `/api/fights/:id/roster`) and lists our guild's members with K/D/A, fame, IP and the build read from the kill feed (killer, victim, participants and the killer's party all carry equipment, so only members who never appear in a kill have none). When the battle belongs to an event, each member's build is checked against the build of their roster seat: exact, similar (right weapon, other gear; the differing slots are named), other seat (the weapon of another comp build), wrong, not seen, or no seat; tier and enchantment are ignored. Seated members who are in no battle are listed as absent. A row opens the observed build next to the seat's build. Players, alliances, guilds and the kill feed are `app-data-table`; the kill feed filters with `app-tabs` (segmented) and `app-filter-bar`, and a kill's gear opens in a dialog.
- Detail types include tab/filter/role unions and enriched player/guild rows. The group page derives totals and K/D from loaded battles; it uses a page header with a back link, one summary band, and a guild table.
- `battle-outcome.ts` defines the displayed outcome vocabulary and translation lookup.

## Invariants

- Display outcomes are `victory`, `defeat`, `draw`, or `unknown`; missing outcomes map to `unknown`.
- Group K/D returns kills when deaths are zero and kills are positive, otherwise zero when both are zero.
- Group chart maxima have a floor of one; comparative charts show up to eight guilds.

## Side Effects

Templates expose refresh, tab, navigation, copy-link, and scout actions. Clicking a timeline minute filters the kill feed to that minute and opens the kills tab. Handler effects for the larger pages were outside the inspected ranges; the outcome helper performs a translation-key lookup.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. Large sources were inspected only through bounded excerpts; tests were excluded.
