# Dashboard

## Overview

The member home (`/dashboard`, design "Member · Home"). Top to bottom:

1. **Banner**: guild logo (`/brand/logo-full.png`, hidden if it fails to load), the greeting as the page's only `h1`, a one-sentence subtitle (playing today and/or silver ready to withdraw, otherwise the linked Albion character or "not linked"), and a stats list: season name with days left (guild tenants only), upcoming events in the next 7 days, and personal attendance.
2. **Notices**: pills only for personal items the cards below do not show: pending regears and an unlinked Albion character.
3. **Next event card**: the first live or scheduled event. Pills show the day and mass time ("Today · 19:30") and "Mass in 2h" (or "Live now"); the title links to the event; the meta line holds comp, cap and caller. "Your spot" reads the event roster: seated (role, party, build, weapon icon, plus a large weapon render on wide screens), waiting for a seat (first choice), or not signed up. Signed-up members get "See what to bring" (the event page) and "Can't make it" (confirm dialog, then `DELETE api/events/{id}/participate`); others get "Sign up", which links to the event page where the build is picked.
4. **Coming up**: up to four following events as rows with a date tile, time · comp, "x/y going" (or "You're in"), the open seats per role ("Needs 2 Healer") and a "Sign up" link or a "You're in" pill.
5. **Side cards**: "Your silver" (exact `pending_total`, split earnings, withdrawals awaiting payout, "Withdraw" to `/bank`) and the season card (rank, level and XP, level progress bar, pace-based "Next level in about N days" or the XP still missing), which links to the Guild Pass (`/pass`).

## Interface

`Dashboard` (`dashboard.ts`) is the routed page. It reads only the signed-in member's data:

- `api/bank/balance`, `api/users/me/metrics`, `api/albion/link/me`, `api/progression/pass` (skipped for alliance tenants, which have no season pass)
- `api/events` twice (scheduled and live), then `api/events/{id}/roster` for the next event and each "Coming up" row

Pure helpers live in `dashboard.data.ts`: `selectUpcomingEvents`, `selectNextMass`, `countEventsWithin`, `summarizeRoster` (going count, seat total, the viewer's spot, open seats per role), `eventMassAt`, `formatMassEta`, `etaDays`, `levelProgressPercent`, `weaponArtUrl`, `formatCompactSilver`, and the role label/colour/icon maps.

## Invariants

- Every section follows loading, then error (with retry), then empty, then data; a failed source never renders as an empty list.
- A roster that fails or is still loading leaves out the seat, going and needs details; it never claims the member is not signed up.
- Figures the API does not provide are not shown (guild member count, mass location, voice channel).
- A clock signal ticks every minute in the browser so the next event and "Mass in …" stay current.
- At 390px the banner, hero and rows wrap to one column; the weapon render is hidden below 900px.

## Side Effects

Reads the endpoints above. "Can't make it" withdraws the member's signup after confirmation, toasts the result and reloads that event's roster.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
