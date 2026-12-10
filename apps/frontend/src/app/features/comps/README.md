# Compositions and builds

## Overview

This directory groups the build/composition workspace components with helpers for loadouts, party layouts, list/filter/sort models, create-flow models, creator grouping, and version comparison.

## Interface

- `Compositions` (`compositions.ts`) is the `/comps` page: the page header (one primary action, New composition; Manage styles and Refresh in its overflow menu), the card grid `CompsList`, the categories view (`CompCategories`, opened in place of the grid with a way back) and `CompCreateDialog`. A created composition opens in the editor at `/comps/:id?edit=1`.
- `Builds` delegates to `Comps` (`comps.ts`), now the builds-only shell: header, a List / Categories tab toggle and the New build dialog.
- `CompsList` (`comps-list.ts`) is the compositions grid: style (category) pills with counts, the shared `ListFilterBar` (search, Mine / Everyone, type, sort, archived; its category facet is off via `showCategory`), and one card per composition (newest version): name, style and player pills, a role mix bar and legend, up to six builds as weapon icons with "+N", and a footer with usage (events with battles, win rate), creation age, an Edit link and the card menu (Clone, New variant, Archive). Role mix, weapons and usage come from two requests per card, six at a time. `BuildsList` stays the dense builds table; both share `list-table-styles.ts`, `ListArchiveDialog` and the models in `comps-list-model.ts`.
- `comp-card-model.ts` holds the card helpers (category tone and icon, weapon preview, relative age); `comp-styles.ts` the pill styles (`.cp-pill[data-tone]`) and the role colour / icon helpers shared by the composition pages.
- `CompCategories` (`comp-categories.ts`) manages categories of either kind; a delete refused with 409 is explained inline.
- `CompCreateDialog` is New composition: name, style (category tiles) and Start from (Empty, a copy of one of the two newest compositions, or a copy of any other). Opened as New variant of X it keeps X's builds and shows `CompBuildPicker` plus the builds added on top (a variant must add at least one). `BuildCreateDialog` is New build. Their pure rules are in `comp-create-model.ts` and `build-create-model.ts`.
- `CompDetailPage` (`comp-detail.ts`) is `/comps/:id`, page and editor in one: back link, header (category, version and save-state pills, name, Edit/Done, overflow menu), party pills (every seat or one simulated party), a board of seats in role sections, then Analytics (role balance, weapons, battles, market price). In edit mode each seat has a remove button, each role section ends in an "Add a Tank build" tile and `CompBuildPicker` (`comp-build-picker.ts`, inputs `role`, `seatCounts`, `saving`; outputs `pick`, `roleChange`) sits beside the board.
- `build-loadouts.ts` is the single source of truth for slots: `SLOT_ORDER`, `SLOT_LABEL_KEYS`, `CORE_SLOTS`, `BUILD_ITEM_TIERS`, quality/enchantment support, item selection helpers and two-handed slot capacity (`isTwoHandedWeaponKey`, `mainSlotCapacity`, `mainSlotProgress`, `weaponKeyOfItems`); `comp-parties.ts` exposes party view types, `simulateCompParties`, `groupPartySeats`, `partyRoleMix`, `seatsByRole` (role sections of the editor) and `withPendingQuantities`.
- `version-diff.ts` returns grouped added/removed/changed entries with per-token before/after (item, ability, quality, version, quantity), and matches a composition's builds by lineage so v1 to v3 is one line; `group-by-creator.ts` groups builds by creator.

## Invariants

- On the detail page a seat opens its build's loadout; loadouts are fetched the first time and cached for the page's lifetime.
- Seats are quantities: adding a build already in the composition adds a seat (a quantity step), removing the last seat of a build removes the build. Steps show at once and save after a short pause; the header pill says Saving / All changes saved / Not saved. Toasts use translated text only.
- Items without a loadout are treated as `main` and sorted by the declared slot order.
- Party simulation expands quantities, sorts by role order, and chunks into parties of 20 by default.
- A variant is shown flat, with a "Variant of X" link to its parent, instead of nested in a tree.
- Copying a build copies the main loadout only (never the swap) and never overwrites a role the officer picked.
- Version comparison identifies build slots across loadouts and compares composition entries by build name and version.

## Side Effects

Inspected helper functions build local arrays/maps/sets and perform no I/O.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The composition detail page has a component spec (`comp-detail.spec.ts`); the list, card, party, create and menu logic is covered by `comps-list-model.spec.ts`, `comp-card-model.spec.ts`, `comp-parties.spec.ts`, `comp-create-model.spec.ts`, `build-create-model.spec.ts` (the shared menu has its own `menu.spec.ts`).
