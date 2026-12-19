# Organigram

## Overview

`app-organigram` (`/organigram`, every signed-in member) shows who runs the guild and whom to ask for what. It sits in the Guild menu. Officers edit the same data on `/admin/organigram` (see the admin README).

## Interface

- The page reads `api/organigram` once and shows:
  - a hero with the Staff and Logistics counts;
  - a search box;
  - "Chain of command": the staff roles top first as connected tiers, the top one in gold, vacant roles marked;
  - "Logistics": one card per unit with its icon, the leads under "Ask first" (or every member under "Members" when the unit has no lead) and the rest as a "Team" chip list.
- `organigram-shared.ts` holds the helpers the admin page shares:
  - the icon set, `logisticsIcon` and `suggestLogisticsIcon` (the icon guessed from a unit name);
  - `unitTone`, `contactsOf`, and `matchesQuery` (case- and accent-insensitive).

## Invariants

- The server already hides blocked members and members who left. The page never shows them and has no edit controls.
- Search keeps a staff tier when its role name matches (all holders), else only the matching holders. It keeps a unit when its name or description matches, else only the members whose name or role matches.
- Colour only separates the cards; the name and icon identify a unit.

## Side Effects

One `GET api/organigram`; the error state retries it.

## Verification

Run `npx vitest run src/app/features/organigram` from `apps/frontend`.
