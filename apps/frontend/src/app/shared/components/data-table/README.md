# Data table

## Overview

`DataTable<T>` is a reusable Angular table with loading, error, empty, search, filter, sort, and pagination states. It supports projected action content and custom cell templates.

## Interface

- Required inputs: `columns`, `rows`, and `trackBy`. Optional inputs configure query synchronization, paging, server mode, search/filter state, loading/errors, and control visibility.
- Layout inputs: `bordered` (frame; leave off inside a `.card`), `stickyFirstColumn` (pins the first column while the table scrolls sideways), `mobileLayout: 'scroll' | 'stack'` (default `scroll`; `stack` renders each row as a labelled block below 40rem), `maxHeight` (CSS length; scrolls rows under a sticky header), `ariaLabel` (name of the scroll region), `footerLabel`.
- Totals row: register cells with `<ng-template dataTableFooterCell="key">` (`DataTableFooterCell`); the first column falls back to `footerLabel` or "Total". The table only sees one page, so the host computes totals.
- `pageChange` emits page, size, search, sort, and column-filter state; `rowClick` emits row selections.
- `DataTableColumn<T>` describes column access, sorting, searching, filtering, and alignment. `dataTableCell` associates projected templates with column keys.
- `data-table-query.ts` exports query parsing/serialization helpers and query-key constants.

## Sorting

- A `sortable` column sorts client-side by its `comparator` when it has one, otherwise by its `accessor` (falling back to `filterValue`): numbers numerically, ISO date strings chronologically, other strings with a case-insensitive, numeric-aware collator. Empty values (`null`, `undefined`, `''`, `NaN`) stay last in both directions.
- Give an accessor a sort-friendly value (a number, not a formatted amount; `null`, not a `-1` sentinel) or add a `comparator`. A formatted string such as `"1,234"` does not sort numerically.
- In `serverMode` the table only emits `sort.columnKey`; the host sends it to the API. Mark a column `sortable` only when its key (or the key the host maps it to) is in the endpoint's sort whitelist, and send the direction as well (`order=asc|desc`). Otherwise the header toggles a chevron while the rows do not move, or the API answers 400.

## Search and filters

- Pages with an `app-filter-bar` own search and facets (DESIGN.md, Filter bar): set `hideSearch` and do not also give the table a search box. Two patterns keep the bar and the table in step through the URL:
  - The page writes `search` (or `<urlKey>.search`) to the URL; the URL-synced table reads it, searches (client mode) or reports it in `pageChange` (server mode), and restarts at page 1.
  - A facet the table should apply or report goes in `urlFilterKeys`: the page writes `<key>` (or `<urlKey>.<key>`) and the table reads it like a column filter, without rendering a dropdown.
- Column `filterOptions` render dropdowns in the table toolbar; use them on pages without a filter bar.
- The toolbar's "Clear filters" counts only the controls the table renders (its search box and dropdowns).

## URL state

- With `syncUrl` (default `true`) search, page, size, sort and column filters are mirrored to the query string.
- When more than one URL-synced table can be on a page, or on tabs of the same page, give each its own `urlKey` (params become `<urlKey>.page`, `<urlKey>.sort`, ...), and parse host-side queries with the same `prefix`. In dev mode the table warns in the console when two live URL-synced tables share a `urlKey`. Set `[syncUrl]="false"` for tables whose state is not worth sharing.
- A URL change to the search or a filter without a `page` param restarts paging at 1.

## Invariants

- Data-table density (`data-table.css`): 12px/600 sentence-case headers in secondary text on a muted band (`--color-surface-2`), 13px cells, hairline rows, tabular numerals. This differs from the global `.table` kit class (11px/700 uppercase tertiary headers on a transparent band, see DESIGN.md), which is for small static tables. `align: 'right'` columns right-align header and cell. Sortable headers are buttons inside `th` with `aria-sort`; the active column shows a chevron.
- All visible strings are i18n (`ui.table.*`, `common.*`): range text, page size labels, page buttons (`aria-current="page"`), empty hint. The page buttons render only when there is more than one page. Loading shows a table skeleton and errors the shared error state; an empty result uses the compact empty state.
- Rows are tracked by the required `trackBy` input. Client-mode rows are filtered, sorted, then paginated; server mode uses `totalItems`.
- The default page size is 10. Query parsing accepts positive integer page/size values and encodes descending sort keys with a leading `-`.
- Reserved query keys are namespaced for column filters; an optional prefix namespaces all query keys.

## Side Effects

When route synchronization is enabled, the component reads query parameters and emits `pageChange` when resolved query state changes. It clears its search timer on destruction.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
