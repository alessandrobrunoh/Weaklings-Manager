# Guild Pass and Inventory

## Overview

`GuildPass` (route `/pass`, `guild-pass.ts`, guild members only) is the season's level track. It loads `GET /api/progression/pass`, the same view the dashboard and `/season` read, which carries the track, the caller, every counted member, the week's stats, the season-end rewards and the inventory count.

- `PassHero` (`pass-hero.ts`): level ring, season XP and bar, "Level N in about D days · ~X XP per day · no level cap" (or the last level), the buff/debuff multiplier chip, and the guild position with the gap to the member above (`rivalFor` from `features/leaderboards/season-pass.ts`).
- `PassTrack` (`pass-track.ts`): the gold "Claim" button, filter pills (All, Silver, Items, Regear, Buffs) and a Track / All rewards switch.
  - Track: a horizontal rail of level columns (members on that level above the node, the caller's "You · N XP to L" marker, reward cards with kind, art, quantity badge, title, detail, destination chip and state), a hover/focus popover with how to collect the reward and when it unlocks, and scroll arrows. A vertical mouse wheel over the rail scrolls it sideways until it reaches an end, then the page scrolls.
  - Minimap: a `role="slider"` under the rail. Press or drag to move the view, arrow keys move one level, Page Up / Down ten, Home / End to either end. It shows the reached part of the track, a mark for every level with rewards (gold when one is claimable), member dots, the caller and the visible window, with "Back to my level" when the caller is out of view.
  - All rewards: every reward grouped by level, with its description, destination (its steps in a tooltip) and state.
- `PassSeasonRewards` (`pass-season-rewards.ts`): rank tiers (#1, #2–3…) and level tiers (Level N+) with who would get them if the season ended today, a "you'd get…" chip and the tie-break footnote.
- `PassEarn` (`pass-earn.ts`): the XP rates that pay, the achievements closest to unlocking with the XP each pays (from `GET /api/progression/achievements/users/{id}`, linked to the profile), and "This week" (events, XP, rank change).
- `pass-rules.ts`: pure rules (filters, card state, destination, claimable rewards, track building, member spread, minimap ticks, positions, level under a minimap point and reward markers, rewards grouped by level, item tier, season-end tiers, inventory status and action), unit-tested in `pass-rules.spec.ts`. `pass-track.spec.ts` mounts the track.

`Inventory` (route `/inventory`, `inventory.ts`) is part of the member's profile area: the compact profile header with its Inventory tab sits on top, and the profile menu links to it too. It lists the caller's items from `GET /api/progression/inventory/me` in two tabs, "To collect" (available and requested) and "Delivered", with Request and Cancel request.

## Layout

Header: season chip with the days left, "Guild Pass" `h1`, a Standings link to `/season` and an Inventory link with a badge (available + requested). Then the exempt banner (exempt members) or the hero, the level track full width, and a two-column grid (stacked on narrow screens): season-end rewards on the left, how to earn XP and this week on the right.

## Invariants

- An unlimited track has `max_level = 0`; the pass sends levels up to the highest one reached plus 10, and the minimap ends in "∞".
- Claiming posts `{ reward_ids }` to `api/progression/pass/claim` and replaces the pass with the response. The button claims every claimable reward, labelled with the level when they all share one.
- Destinations: silver with an amount goes to the wallet balance, buffs and achievements are granted automatically at the level, rewards with `delivery = automatic` (titles, Discord roles, regear requests) are applied on claim, and everything else goes to the inventory for an officer to hand over. Card state is always icon plus text.
- Every level column has the same node-row height, so the caller's larger node never pushes its cards below the neighbours'. Fills are flat: no gradients (`styles.spec.ts`).
- Inventory status moves available → requested (the owner) → delivered (an officer, from the member's Inventory tab under Members). Only the owner can request or cancel; a delivered item is final.
- Exempt members see the track with a "You · exempt" marker but no hero, no claim button and no week stats; they are absent from member avatars, counts and season-end holders (the backend leaves them out).
- The popover closes on Escape, mouse leave and blur.

## Side Effects

Requests the pass, posts claims, and requests, cancels and lists inventory items. No polling.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`pass-rules.spec.ts`, `pass-track.spec.ts`, `leaderboards-rank.spec.ts`, `nav.spec.ts`, `styles.spec.ts`).
