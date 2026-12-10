# Events

## Overview

This directory contains the events list and an event detail page with Overview, Parties, Battles, and Splits tabs.

- **Overview** is the member view: "your spot" (`detail/event-my-spot.ts`: join, waiting for a seat, or party/seat/role with the build's equipment and abilities) and the role board (`detail/event-role-board.ts`: every role and build, who holds each seat, how many are open, and who is waiting).
- **Parties** is the live board: the waiting list beside every party side by side. Officers drag players between seats, parties and the waiting list, or use Assign / Swap / Move to bench; the socket keeps every viewer in sync.
- Each seated player shows their level (Main / Base, with "· Certified" and a shield when an officer certified it) on the seat's weapon, or the "not declared" / "locked" warning. While an officer drags a player, or picks one with Swap, every other seat shows that player's level on its weapon and seats with a locked weapon dim.
- **Comp status** (`detail/event-comp-status.ts`, helpers in `detail/comp-status.ts`) sits beside the board: seats filled per role, the weapon levels of the seated players, each party's fill and warning count (click to scroll to it), and suggestions. Suggestions list players on a locked or undeclared weapon, waiting players at Main or certified for an open seat (one per seat, with a Place button for officers), parties in use that miss a whole role, and open seats with nobody waiting. While a player is carried, the panel opens with their weapons by level. From 96rem wide it is a sticky right column; narrower, it sits above the board.
- **Parties** has a manager-only "Assign players" / "Structure" switch. Structure (`detail/event-party-structure.ts`) is one card per party (label, comp, role counts, its extra roles, move up/down, Remove with a confirm, never the last party) plus an "Add party" card; each write sends the roster version, then the page reloads, and a comp change or removal toasts how many members went back to the waiting list.
- Every event party has its own comp, and a comp over 20 seats spans several board parties: headings read "Brawl 1/2". Seat keys are `party:{party_id}:build:{build_id}:{n}`; the UI treats them as opaque. The signup dialog offers the union of the parties' builds, grouped per party using `GET /api/events/{id}/signup-options`.
- **Battles** shows the performance and intel cards above the linked battles.
- **Caller**: the event strip shows who calls the event; that member gets Caller's Cut (+3%) on the event's split. It is the creator unless an officer picks another member in the edit dialog's "Caller" select (the creator first, then every signed-up member; a caller who left the roster stays listed). "Reset to the creator" sends `caller_user_id: 0`; the field is only sent when it changes. The pure helpers live in `detail/event-caller.ts`.
- `detail/roster-lobby.ts` holds the pure seat grouping (by role, then build), role colours/labels, and the party heading / reorder helpers shared by the views.

## Events list (`/events`, `events.ts`)

An agenda, not a table. The header holds the title, the "New event" link (the one primary action, only with `events.create`) and an Upcoming / My events / Past segmented control; its overflow menu has Refresh, Show archived and Export CSV. The view (`?view=mine|past|archived`) and the Past/archive search (`?search=`) live in the URL.

- **Upcoming** loads every live, scheduled and still-ahead cancelled event (`status` + `date_from`, all pages) soonest first, grouped by local day ("Today", "Tomorrow", then weekday and day). Each row: start time, a stripe coloured by kind (call to arms, live, flash, default, muted for cancelled), title link, tags (Live, Call to arms, Flash Mass, Shared by…, Archived), "comp · by creator", a status column and one action.
- The status column comes from each open event's roster snapshot (`GET /api/events/{id}/roster`, 4 at a time; helpers in `events-agenda.ts`): "You're in" with role · build (or "On the waiting list") and a "What to bring" action, otherwise the open seats per role in role colours with "N of M going" and "Sign up", or "Full" with "Waitlist". Flash masses say sign-up happens in Discord and load no roster. Every action opens the event detail, where signing up happens.
- **My events** is Upcoming filtered to events the member is seated/waiting in or posted.
- **Past** pages through events whose start has passed (`date_to`, newest first, 20 per page, "Load more"), dropping the still-open ones that Upcoming shows; it has a search box. **Archived** (from the header menu) does the same with `archived=true`.
- Rows the member can manage (creator or `events.manage`; links need `events.manage`) get a row menu with Archive (confirm dialog) or Unarchive; a cancelled one gets Reopen (confirm) as its action.

## Post an event (`/events/new`, `event-create.ts`)

A full page behind `permissionGuardTo('/events', 'events.create')`, with a back link to Events. Four numbered steps on the left, a sticky preview on the right (stacked under the form on narrow screens):

1. **What are you planning?** radio cards of the comp categories found in the comp list, plus "Anything"; picking one narrows step 3. Icons are guessed from the category name (`categoryIcon`).
2. **When and where?** Today / Tomorrow chips and a date input chip, then Mass and Start time chips, with a note stating the local timezone and the UTC equivalent. Below, the loot split location ("No loot split" by default); picking one reveals its required tab and sends `create_split`.
3. **Who do you need?** Mine / Everyone toggle, a search box above six comps, comp radio cards ("40 players · 2 parties", parties = seats / 20), then the optional player cap with a − / + stepper.
4. **Anything else?** name (proposed as "comp · category" until the member types one), notes, the Call to arms card with a switch, the Discord roles to ping as removable chips plus an "Add role" select, and switches for regear, alliance sync (only for a guild in an active alliance) and the VOD forum post (off by default).

The preview shows the date/time and call-to-arms chips, the name, "comp · by me", "0 of N going" and an inert Sign up; under it sit Post event and a hint. Validation is inline and tied to fields (`aria-invalid`, `aria-describedby`); errors show once a field was left and all of them after the first submit, which focuses a summary whose entries focus their field. On success the page opens the new event. Date helpers live in `event-create-schedule.ts`.

## Interface

- The list component loads its view, the roster digests, and handles archive / unarchive / reopen; the posting page loads comps, islands, alliance context and Discord roles and posts `CreateEventRequest`.
- The detail page uses the selected event, roster operations, compositions, linked battles, and realtime roster service.
- `CompPartyGroup` describes party number/name, slots, and filled/total counts.

## Invariants

- Event creation requires a nonblank title, positive composition ID, valid optional player cap, a date that is not in the past, valid combined date/time values, and mass time no later than start time. A correlated split also requires an island and tab.
- The VOD forum post is opt-in: the posting page and the API both default it to off.
- Detail loads discard stale responses by generation and event ID. Roster mutations include the current `roster_version`.
- Event actions use permission or ownership checks in the UI.

## Side Effects

The list loads events and their roster snapshots and archives/restores/reopens events; the posting page creates an event and navigates to it. Both show toasts. The detail page loads event/roster/composition data, connects realtime roster updates, and posts or deletes mutations.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. Source inspection used bounded excerpts within the per-file and directory byte caps.
