# Buff chips

## Overview

`app-buff-chips` shows buffs and debuffs as a row of small chips: name and signed percent, optionally the end date. `app-user-buff-chips` loads one member's live buffs and renders them under an "Active buffs" label. Both are used on the profile pages, the split detail and the buffs admin page.

## Interface

- `app-buff-chips`: required `buffs: readonly BuffChipItem[]`; optional `showExpiry` (default `false`, adds "until <date>" or "until revoked") and `ariaLabel` (list name, defaults to `buffs.listLabel`).
- `app-user-buff-chips`: required `userId: number | string`. Reads `GET /api/progression/buffs/users/{id}`.
- `buff-format.ts`: `BuffChipItem`, `toPercent` (API decimal to number), `isDebuff`, `formatSignedPercent` (`+3%`, `−12.5%`), `formatSignedAmount` (`+14,229`, `−749`), `activeBuffChips` (from `ActiveBuff[]`) and `splitBuffChips` (from `SplitBuffView[]`). Both mappers put buffs before debuffs, strongest first.

## Invariants

- A debuff never relies on colour: down chevron, minus sign (U+2212), dashed border and a screen-reader "Debuff:" prefix. A buff has an up chevron and a plus sign.
- Text is 12px on the success or error container tokens, readable in both themes.
- `app-user-buff-chips` renders nothing while loading, on any error (no `progression.view`, feature off) and when the member has no live buff. A newer `userId` discards an older response.

## Side Effects

`app-user-buff-chips` issues one GET per `userId` value. `app-buff-chips` has none.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`buff-chips.spec.ts`).
