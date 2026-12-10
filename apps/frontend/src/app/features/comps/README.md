# Compositions and builds

## Overview

This directory groups the build/composition workspace components with helpers for loadouts, party layouts, list/filter/sort models, create-flow models, creator grouping, and version comparison.

## Interface

- `Compositions` delegates to `Comps` (`comps.ts`), a thin shell: header, a List / Categories tab toggle, and the create dialogs. `CompsList` is a dense sortable table (rows are one stretched link to the detail page, with the shared overflow `app-menu`) built on `ListFilterBar`, `list-table-styles.ts` and `ListArchiveDialog`; filtering, grouping, role mix and sorting live in `comps-list-model.ts`. It loads win rate and role mix per row (two requests each, six at a time).
- `Builds` (`builds.ts`, `/builds`) is its own page: a page header with a "New build" link and a menu (refresh, Manage categories). Manage categories swaps the grid for `CompCategories` until "Back to builds".
- `BuildsList` (`builds-list.ts`) is a card grid, one card per build lineage (the latest version), sorted by role then name. Filters: search, role chips, "Only weapons I play" (from `api/users/me/weapons`, with a play badge on each card), Mine/Everyone, category and Show archived. Armour previews come from each card's detail, fetched six at a time, 24 cards per page with "Show more". It keeps the `categories` input, `createRequested` output and `reload()` that `Comps` still uses.
- `CompBuildDetailPage` (`comp-build-detail.ts`, `/builds/:buildId`) is read-only: a hero (icon, role, category, version switcher, archived/shared pills, price and max-spec item power), Edit and Duplicate actions with the rest in an overflow menu (edit details, compare versions, new version, share, archive), then Weapon (spell chips per item), Armor, and an extras row (Also bring, Swap, In battle stats), with the item power and price breakdown in a collapsible panel.
- `BuildCreatePage` (`build-create-page.ts`, `/builds/new`, needs `comps.builds.create`) is the three-step New build page: role, main weapon (families suggested from the guild's builds of that role, or search the whole T8 catalog), then name, category and an optional template whose main loadout is copied. It creates the build and opens the editor.
- `BuildEditorPage` (`build-editor.ts`, `/builds/:buildId/edit`) edits the main loadout and swaps in a draft: slot cards plus an inspector (tier, enchantment, quality, item search, abilities) that commits on "Use this". Save sends one request per changed slot and returns to the build page. The route's leave guard calls `canLeave()`, which asks before discarding unsaved changes; closing the tab asks the browser.
- Build helpers: `build-view-model.ts` (role icons, preview slots, icon URLs, play status, spell chips, swap lines, compact silver), `build-draft.ts` (the editor's draft: overrides, changed slots, catalog item mapping, weapon check), `build-item-icon.ts` (a sized item icon with a text fallback) and `build-role-styles.ts` (role tone classes and pills shared by the build pages).
- `CompCategories` (`comp-categories.ts`) manages categories of either kind; a delete refused with 409 is explained inline.
- `CompCreateDialog` is the New composition flow; its pure rules are in `comp-create-model.ts`. `build-create-model.ts` holds the New build rules (validation, version warnings, role carry-over when copying a build). `BuildCreateDialog` is legacy: only the builds branch of `Comps` still uses it, and both can go together.
- `CompDetailPage` (`comp-detail.ts`) is the `/comps/:id` page: an `app-entity-header` summary (key numbers, one Edit/Done action, an overflow menu) over three views, Roster, Parties and Analytics. `CompAddBuildDialog` (`comp-add-build-dialog.ts`) is its single "Add build" surface (inputs `assignedIds`, `saving`; outputs `add`, `closed`).
- `build-loadouts.ts` is the single source of truth for slots: `SLOT_ORDER`, `SLOT_LABEL_KEYS`, `CORE_SLOTS`, `BUILD_ITEM_TIERS`, quality/enchantment support, item selection helpers and two-handed slot capacity (`isTwoHandedWeaponKey`, `mainSlotCapacity`, `mainSlotProgress`, `weaponKeyOfItems`); `comp-parties.ts` exposes party view types, `simulateCompParties`, `groupPartySeats` (seats of one party grouped by build) and `partyRoleMix`.
- `version-diff.ts` returns grouped added/removed/changed entries with per-token before/after (item, ability, quality, version, quantity), and matches a composition's builds by lineage so v1 to v3 is one line; `group-by-creator.ts` groups builds by creator.

## Invariants

- On the detail page build loadouts are fetched lazily, the first time a row is expanded or a party line inspected, and cached for the page's lifetime. Editing is one mode: quantity steppers save after a short pause, removal and addition refresh the composition in place, and toasts use translated text only.
- Items without a loadout are treated as `main` and sorted by the declared slot order.
- Party simulation expands quantities, sorts by role order, and chunks into parties of 20 by default.
- A variant is shown flat, with a "Variant of X" link to its parent, instead of nested in a tree.
- Copying a build copies the main loadout only (never the swap) and never overwrites a role the officer picked.
- Version comparison identifies build slots across loadouts and compares composition entries by build name and version.
- The build editor saves only slots that differ from what is stored, in slot order, main before swap, and stops at the first failure (then reloads the build and keeps the draft). Abilities always travel with their item; an empty selection clears them. A non-mount build is never saved without a main-hand weapon.

## Side Effects

Inspected helper functions build local arrays/maps/sets and perform no I/O. `Compositions` delegates its page rendering to `Comps`.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The composition detail page, add-build dialog, build page and build editor have component specs (`comp-detail.spec.ts`, `comp-add-build-dialog.spec.ts`, `comp-build-detail.spec.ts`, `build-editor.spec.ts`); the list, create and menu logic is covered by `comps-list-model.spec.ts`, `comp-create-model.spec.ts`, `build-create-model.spec.ts` (the shared menu has its own `menu.spec.ts`).
