# Regear requests

## Overview

`regears.ts` (`/regears`) is the officer queue plus the history and personal lists. `regear-detail.ts` (`/regears/:deathId`) is one death's page. `regear-new-request.ts` (`/regears/new`) is the self-service request page. `regear-items.ts` holds the shared slot labels, item icon URL (Albion render service) and the "lost gear" selection used by the list cards and the detail page.

## Regears list (`regears.ts`)

- Header: title, subtitle, "New regear request" (primary on Mine, soft elsewhere so the queue's Pay back stays the single primary), overflow menu (refresh, settings for `regear.settings.manage`). Officers get section tabs Queue / History / Mine in the header (`?tab=`); officers land on Queue when no tab is given, members only have Mine.
- Queue (design z8GX4): "Waiting for you · N", one card per pending death: initial avatar, member (links to the detail page), "event · build · day", lost gear icons (weapon, off-hand, head, armor, shoes, cape, mount), a proof tag ("Death verified" for killboard-extracted deaths, "Self-reported" otherwise), the estimate, Reject (outline, reason dialog) and Pay back (primary on the first card, soft on the rest; confirmation dialog, then posts accept with the auto-estimate breakdown). "Show more" loads 20 more cards. Below: "Paid back recently" (5 newest approved, re-sorted by decision time) with "All →" switching to History.
- History and Mine: summary band (budget and pending count on Mine; approved and rejected counts on History; total credited), filter bar (debounced server search, segmented status switch with counts) and the server-mode `app-data-table` (rows open the detail page; Request on own available rows, Pay back and a Reject menu entry on pending rows for officers).
- Errors toast a translated message only; the API text is never shown.

## Detail page (`regear-detail.ts`)

Entity header with the status chip and the proof tag, one primary action (Request for the member who died, Pay back for an officer on a pending request) and Reject in the menu. Then: key figures band, "Lost items" panel (large item tiles, excluded slots dimmed), the items table (unit price, line value, included state), the death and battle context, and the history (killed, requested, decided with the officer note, bank credited). Pay back opens the editable accept dialog (prices, included slots, note); reject requires a reason. Sections are surface panels (radius 20).

## Self-service request page (`regear-new-request.ts`)

Four numbered steps, each a surface panel, single column at every width: 1 event (radio cards, first event preselected), 2 build (radio cards when the comp has several builds, sign-up build preselected), 3 item overrides (`app-equipment-grid`), 4 review (`app-summary-band` with the requests used and the budget left after, then submit). Submit opens a confirmation dialog because the request cannot be undone. Steps 3 and 4 appear once the build has loaded; a failed load shows an inline error with retry. Bonus requests are spent before weekly ones in the review figures.

## Side Effects

- List: `GET api/regear/deaths` (section-scoped; `global`, `status`, `history`, `search`, `sort`), `GET api/regear/me/summary`, `POST api/regear/deaths/{id}/request`, `POST api/regear/requests/{id}/accept|reject`.
- New request: `api/regear/self-service/events`, `api/regear/me/summary`, `api/comps/builds/{id}`, `POST api/regear/self-service`.

## Verification

`npx vitest run src/app/features/regears` from `apps/frontend`.
