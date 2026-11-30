# Profile achievements

## Overview

`app-profile-achievements` shows a member's achievements on a profile: the three rarest as a showcase, the earned grid, progress toward the next tier of each automatic family, and "N / catalog". `achievement-format.ts` holds the generated achievement types and the pure helpers shared with the admin page.

## Interface

- Selector `app-profile-achievements`. Inputs: required `userId` (local user id) and `manageable` (default `false`).
- Reads `GET api/progression/achievements/users/{id}` (`ProfileAchievementsView`) whenever `userId` changes.
- With `manageable` set, a viewer holding `achievements.grant` or `achievements.manage` who is not the member gets "Grant achievement" in the card header and a revoke button on every unlock. Grant opens a dialog with the manual definitions (`GET api/progression/achievements/definitions`, loaded on first open) and a required reason, then posts `api/progression/achievements/grants`. Revoke confirms in a dialog that names the achievement and requires a reason, then posts `api/progression/achievements/grants/{id}/revoke`.
- `achievement-format.ts` exports the achievement types (aliases of `components['schemas']` in `api.gen.ts`), `tierNumeral`, `tierToShow`, `displayName`, `achievementIcon`, `formatRarity`, `progressPercent`, `xpOutcome`, `earnedCount`, `normalizeProfile`, `isTitleOnly` and `grantableDefinitions`.

## Invariants

- Only earned achievements and the backend's next-tier progress are listed; unearned hidden achievements never appear (the backend leaves them out of `progress` and `catalog_size`).
- Every unlock says its scope (seasonal with the season name, or permanent) as glyph plus text, its earned date, its rarity, and what it paid: "+N XP", "Retroactive, no XP" for `backfill` unlocks, or "No XP" (leaderboard titles).
- The tier shows beside the name only when the name does not already end with its numeral.
- The count is distinct definitions earned, capped at `catalog_size`.
- Grant and revoke never appear on the viewer's own profile (the backend refuses self-grants and self-revokes too). Grant options exclude retired definitions, leaderboard titles (`season_final_rank`) and permanent non-repeatable ones the member already holds; the XP comes from the catalog only.
- Loading, error (with retry) and empty states do not overlap.

## Side Effects

HTTP requests through `ApiService` and success or error toasts after grant and revoke; the profile reloads after either.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`achievement-format.spec.ts`, `profile-achievements.spec.ts`).
