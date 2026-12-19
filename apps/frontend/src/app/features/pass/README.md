# Guild Pass and Inventory

## Overview

`GuildPass` (route `/pass`, `guild-pass.ts`, guild members only) is the season's level track. It loads `GET /api/progression/pass`, the same view the dashboard and `/season` read, which carries the track, the caller, every counted member, the week's stats, the season-end rewards and the inventory count.

- `PassHero` (`pass-hero.ts`): level ring, season XP and bar, "Level N in about D days · ~X XP per day · no level cap" (or the last level), the buff/debuff multiplier chip, and the guild position with the gap to the member above (`rivalFor` from `features/leaderboards/season-pass.ts`).
- `PassTrack` (`pass-track.ts`): filter pills (All, Silver, Items, Regear, Buffs), the gold "Claim" button, a horizontal rail of level columns (members on that level above the node, the caller's "You · N XP to L" marker, reward cards), a hover/focus popover with how to collect the reward and when it unlocks, scroll arrows, and a minimap of the whole track with member dots, the visible window and click-to-jump.
- `PassSeasonRewards` (`pass-season-rewards.ts`): rank tiers (#1, #2–3…) and level tiers (Level N+) with who would get them if the season ended today, a "you'd get…" chip and the tie-break footnote.
- `PassEarn` (`pass-earn.ts`): the XP rates that pay and "This week" (events, XP, rank change).
- `pass-rules.ts`: pure rules (filters, card state, destination, claimable rewards, track building, member spread, minimap ticks and positions, item tier, season-end tiers, inventory status and action), unit-tested in `pass-rules.spec.ts`.

`Inventory` (route `/inventory`, `inventory.ts`) lists the caller's items from `GET /api/progression/inventory/me` in two tabs, "To collect" (available and requested) and "Delivered", with Request and Cancel request.

## Layout

Header: season chip with the days left, "Guild Pass" `h1`, a Standings link to `/season` and an Inventory link with a badge (available + requested). Then the exempt banner (exempt members) or the hero, the level track full width, and a two-column grid (stacked on narrow screens): season-end rewards on the left, how to earn XP and this week on the right.

## Invariants

- An unlimited track has `max_level = 0`; the pass sends levels up to the highest one reached plus 10, and the minimap ends in "∞".
- Claiming posts `{ reward_ids }` to `api/progression/pass/claim` and replaces the pass with the response. The button claims every claimable reward, labelled with the level when they all share one.
- Destinations: silver with an amount goes to the wallet balance, buffs and achievements are granted automatically, everything else goes to the inventory. Card state is always icon plus text.
- Inventory status moves available → requested (the owner) → delivered (an officer in `/admin/inventory`). Only the owner can request or cancel; a delivered item is final.
- Exempt members see the track with a "You · exempt" marker but no hero, no claim button and no week stats; they are absent from member avatars, counts and season-end holders (the backend leaves them out).
- The popover closes on Escape, mouse leave and blur.

## Side Effects

Requests the pass, posts claims, and requests, cancels and lists inventory items. No polling.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`pass-rules.spec.ts`, `leaderboards-rank.spec.ts`, `nav.spec.ts`).
