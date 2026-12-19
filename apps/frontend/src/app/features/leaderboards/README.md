# Season

## Overview

`SeasonOverview` (route `/season`, `leaderboards.ts`) shows the season name with the time left, the caller's hero, the leaderboard, how XP is earned, the season totals and a link card to the Guild Pass (`/pass`, see `features/pass`). The pass comes from `GET /api/progression/pass`; Season XP from the progression leaderboard; every Intel category and the battle and fame totals from `IntelService`. The page is reached from the Guild menu ("Season standings") and from the Guild Pass header.

- `SeasonHero` (`season-hero.ts`): level ring, season XP, bar to the next level, "Level N in about D days · you earn ~X XP a day", the guild position with the gap to the place above (or the lead at the top), then the guild rank badge, the next rank with missing XP and ETA, the multiplier (when not ×1) and lifetime XP.
- `SeasonBoard` (`season-board.ts`): podium for the top three (second, first, third visually; rank order in the DOM), then a list from fourth to ninth place with "Show all N members". The viewer is marked "You" and pinned under the shortened list when below it. The Season XP board adds "Lv N".
- `SeasonEarnCard` (`season-earn-card.ts`): XP sources that pay, each with an icon and "+N XP".
- `season-pass.ts`: pure rules (ETA, level progress, track positions, milestones, window, reward state, `rivalFor`), unit-tested in `season-pass.spec.ts`. The Guild Pass page reuses them.

## Layout

Header (time-left chip, season name `h1`, dates, Refresh), the Albion notice when needed, the hero, then a two-column grid (stacked under 64rem): the leaderboard with a category `app-select` on the left; "How to earn XP" and "Season so far" (members, XP earned, battles, kill fame) on the right. The Guild Pass link card follows full width while a season runs and the pass loaded.

## Invariants

- The category defaults to Season XP; non-forced loads skip data already marked loaded. The Siphoned category needs `siphoned.view`.
- Intel boards and the report load after the season resolves and are scoped to its window (`from`/`to`). With no known season the backend default (the last 30 days) applies, and the page says so.
- Season and Intel results have separate load generations; stale results are discarded.
- The pass has its own load state: the hero and the Guild Pass link appear only once it loaded with a season.
- ETA = ceil(XP missing / `pace_xp_per_day`). A null or zero pace gives no estimate; an ETA beyond `days_left` says it lands after the season ends.
- The Albion notice shows only when the character is unlinked and battle attendance pays XP; it links to `/settings`.
- An empty board names the period it was checked against; a failed load renders the error state, never the empty state.

## Side Effects

The page requests progression seasons, the pass and the leaderboard, and calls `IntelService` for leaderboards and the report, passing the season window.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`leaderboards-rank.spec.ts`, `season-pass.spec.ts`).
