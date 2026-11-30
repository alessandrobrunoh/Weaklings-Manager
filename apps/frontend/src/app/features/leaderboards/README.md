# Leaderboards

## Overview

`SeasonOverview` (route `/season`) shows the active season's timeline, the caller's Guild Pass, and category rankings with the season totals. The pass comes from `GET /api/progression/pass`; Season XP from the progression leaderboard; every Intel category and the battle and fame totals from `IntelService`.

`SeasonPassPanel` (`app-season-pass-panel`) renders the pass blocks from one `ProgressionPassView` input: an Albion link notice, "Your season" (guild rank badge, level, guild position, lifetime XP, XP bar from `level_floor_xp` to `next_level_at`, next rank with missing XP and a pace-based ETA), the Guild Pass track (rail with rank and reward marks plus a "you are here" pointer, then a milestone list with reward state), and "How to earn XP" from `rates`.

`season-pass.ts` holds the pure rules (ETA, level progress, track positions, milestones, the default window, reward state) and is unit-tested in `season-pass.spec.ts`.

## Interface

- Selectors: `app-season-overview` and `app-season-pass-panel` (`pass` input, required); both use `OnPush`.
- Board keys include `season` and Intel categories `kills`, `killfame`, `attendance`, `payout`, `deaths`, `siphoned`, and `deathfame`.
- `selectTab`, `reloadAll`, `reloadActive`, and `reloadPass` control the visible board and refresh behavior.

## Invariants

- The active tab defaults to `season`; non-forced loads skip data already marked loaded.
- Intel boards and the report load after the season resolves and are scoped to the active season window (`from`/`to`). With no known season the backend default (the last 30 days) applies, and the page says so.
- Season and Intel results have separate load generations; stale results are discarded.
- Season selection prefers an active season, then the first season, with the pass season as fallback.
- The pass has its own load state: skeleton on first load, error state with retry on failure; a refresh keeps the loaded pass on screen.
- ETA = ceil(XP to the next rank / `pace_xp_per_day`). A null or zero pace reads "no recent activity" with no estimate; an ETA beyond `days_left` says it lands after the season ends.
- Milestones are levels with a rank (`min_level`) or a reward, plus the member's level. The list shows two before and three after the current level until "show all" (`aria-expanded`) is pressed; it is a vertical list under 640px and a grid above.
- Reward state is always icon plus text (`locked`, `unlocked`, `delivered`, `skipped`); reached milestones share one accent tint. The rail is `aria-hidden`; the summary line and the list carry the same facts.
- "How to earn XP" lists only sources whose rate is above zero. The Albion notice shows only when the character is unlinked and battle attendance pays XP.
- Without a season covering now the pass shows an empty state instead of the track.
- An empty board renders an empty state that names the period it was checked against; a failed load renders the error state, never the empty state.
- Rankings are plain `app-data-table` lists (rank, player, value). There is no podium or medal treatment.

## Side Effects

The page requests progression seasons, the pass and the leaderboard, and calls `IntelService` for leaderboards and the report, passing the season window. Failures set the relevant error state and clear its loaded flag.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
