# Filter bar

## Overview

`app-filter-bar` is the one filter bar of the product, generalized from the comps list filter bar (which is now a thin wrapper around it: `features/comps/list-filter-bar.ts`). A labelled search box and an always-visible primary slot sit on one row; the facets live in a panel that is inline on a wide screen and behind a "Filters (n)" button on a phone.

## Interface

- Selector `app-filter-bar`. Inputs: required `searchLabel` (accessible name of the search box and the `role="search"` region), `searchPlaceholder`, `query`, `activeCount` (facets in force, for the phone badge and the clear button), `hasMore` (show the "More filters" toggle) and `moreCount` (facets in force in the advanced row).
- Outputs: `queryChange: string` (also `''` from the inline clear-search button) and `clear: void` (drop every filter; the page resets its own state).
- Slots: `[filterPrimary]` for one or two always-visible controls next to the search (Mine/Everyone, a segmented status switch); default content for the facets; `[filterMore]` for advanced facets (ranges, rarely used switches) on a full-width row behind the "More filters" toggle. Wrap a select as `<div class="filter-field"><span class="filter-field__label" id="role-label">Role</span><app-select size="sm" ariaLabelledBy="role-label" ...>` and use `app-checkbox` (or a `.switch`) for a toggle; no native selects or checkboxes. `.filter-field` and `.filter-check` are global.

## Invariants

- The bar holds no filter state; pages own it. The clear button renders only when `activeCount > 0`.
- The advanced row starts open while `moreCount > 0`, so a shared link never hides a filter in force; once the officer toggles it, their choice wins. `activeCount` should include the advanced facets too.
- At 40rem and below the facet panel is collapsed behind a toggle with `aria-expanded` and `aria-controls`; above that the facets render inline and the toggle is hidden.
- All strings come from `ui.filters.*` i18n keys; labels of facets are the caller's.

## Side Effects

None. No network or storage access.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
