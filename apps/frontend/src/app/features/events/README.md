# Events

## Overview

This directory contains the events list and the event detail page (`event-detail.ts` with its template and styles in `event-detail.html` / `event-detail.css`; the parts live in `detail/`).

The detail page has two views of the same tabs, chosen by `canManageParticipants`:

- **Member view**: tabs Sign up (or Your spot), Parties, Details, Battles, Splits. The header (`detail/event-header.ts`) shows the tag pills, title, meta line and a "going" meter.
- **Manage view** (the creator, the caller, or `events.manage`): tabs Roster, Sign-ups, Details, Battles, Splits, Your spot. The header adds Edit event, Copy seats for Discord (clipboard text), and a menu with start / cancel / reopen / stop / archive.

- **Sign up** (`detail/event-signup.ts`) is inline, not a dialog: step 1 picks a role (open spots per role, Full, or the build count), step 2 ("Pick your build") picks up to three builds in order of preference. The role only filters the build cards, so the choices can span roles. A picked card shows a 1st / 2nd / 3rd badge; clicking it again drops it and the later choices move up. A fourth pick is refused with a hint. The "Your choices" list under the cards moves a choice up or down or removes it, and keeps focus on the moved row. Builds show "Your main" / "You can play" from `api/users/me/weapons`. Builds the member cannot play stay visible but locked, with the reason from `signup-options`. Fill is always allowed and excludes builds. A "You'll bring" strip (first choice) and a sticky bar (first choice, then the backups) with the submit button complete it. Submitting posts `{ build_ids: [first, second, third] }` (`[]` for Fill) right away; there is no confirmation step. Change build starts from the stored choices. The pure list helpers live in `detail/signup-choices.ts`. In an alliance, the guild picker is projected at the top of the form.
- **Your spot** (`detail/event-my-spot.ts`) is the "What to bring" checklist once signed up: the seat (role, party, countdown), the weapon with its spells and keys, the gear and extras with the minimum tier, the swaps, and the member's party. While waiting it lists the member's choices in order. Can't make it leaves the event; Change build reopens the sign-up. At 390px the gear and extras merge into one list and the spells form a grid.
- **Roster / Parties** is the live board: the waiting chips above one card per party, with seats grouped by role (`groupConsecutiveByRole` in `detail/roster-lobby.ts`). Officers drag players between seats and the waiting list, or use each seat's menu (Swap, Move to waiting, Remove). An empty seat opens a picker listing who can play that build (waiting first, then seated, with their level), with a search; the socket keeps every viewer in sync. Fill empty seats, Suggest, Add member and Extra roles sit in the roster menu.
- Each seated player shows their level (Main / Base / Certified) on the seat, or the "not declared" / "locked" warning. While an officer drags a player, or picks one with Swap, every other seat shows that player's level and seats with a locked weapon dim.
- **Comp status** (`detail/event-comp-status.ts`, helpers in `detail/comp-status.ts`) sits below the board for managers: seats filled per role, weapon levels, each party's fill and warnings, and suggestions (players on a locked or undeclared weapon, waiting players at Main or certified for an open seat, parties missing a whole role, open seats with nobody waiting).
- **Sign-ups** (`detail/event-signups-tab.ts`, managers) lists every participant with search (name or any choice) and an All / Waiting / Seated filter, their up to three choices numbered in order, their seat, and a remove button. The waiting chips, the empty-seat picker, the comp-status suggestions (a 3rd choice ranks after a 2nd) and the Copy seats for Discord text use the same ordered choices.
- **Details** (`detail/event-details-tab.ts`) shows the description and the facts (date, mass, start, comp, caller, status, regear, player cap, signed-up count). For managers it also holds the party structure (`detail/event-party-structure.ts`): one card per party (label, comp, role counts, extra roles, move up/down, Remove with a confirm, never the last party) plus "Add party". Each write sends the roster version, then the page reloads.
- Every event party has its own comp, and a comp over 20 seats spans several board parties: headings read "Brawl 1/2". Seat keys are `party:{party_id}:build:{build_id}:{n}`; the UI treats them as opaque. Sign-up offers the union of the parties' builds from `GET /api/events/{id}/signup-options`.
- `detail/event-glyph.ts` draws the few icons the shared icon set lacks (role glyphs, star, crown…).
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

A full page behind `permissionGuardTo('/events', 'events.create')`, with a back link to Events. Numbered steps on the left (four for a flash, five otherwise), a sticky preview on the right (stacked under the form on narrow screens). Radio cards are buttons with `role="radio"`; arrow keys move the choice and skip disabled cards.

1. **What are you posting?** Event (organized), Call to Arms or Flash. It decides every step after it: a Call to Arms forces the Guild audience and turns regear on (it can be turned off); a flash drops the comp step, the Mass time, the loot split, regear and minimum sets, and starts on the next quarter hour at least 15 minutes away (`flashDefaultStart`).
2. **Who is it for?** Guild or Community cards. Community is disabled for a Call to Arms and when the server has no Community role. A Community event lists the roles it always pings (the event, alliance and Community roles from `GET /api/events/discord-roles`, which the backend adds itself) and the picker offers only other roles ("Also ping"); a Guild event starts with the event role picked. The picker never offers the Community role: the audience decides it. Alliance sync sits here, for Guild events of a guild in an active alliance.
3. **When and where?** (**When does it start?** for a flash) Today / Tomorrow chips, then the custom date picker (`app-date-input`) and the Mass and Start time pickers (`app-time-input`; Start only for a flash, which must be in the future), with a note stating the local timezone and the UTC equivalent. Below, the loot split location ("No loot split" by default, `app-select`); picking one reveals its required tab and sends `create_split`. Only free tabs are offered (`freeIslandTabs`: the server's `occupied` flag is false), and a location without a free tab is left out. When locations exist but no tab is free, an empty state says so and links to Tabs. The server refuses an occupied tab with 409, and the event's split marks its tab occupied.
4. **Who do you need?** (not for a flash) Mine / Everyone toggle, comp category chips ("Anything" plus the categories in the list), a search box above six comps, comp radio cards ("40 players · 2 parties", parties = seats / 20), then the optional player cap with a − / + stepper.
5. **Anything else?** name, notes, minimum sets (1 by default; `1+2` and up to four numbers joined by `+`, normalized by `normalizeMinSets` as the server does; empty sends none), the regear switch, and the VOD forum post switch (off by default).

The preview shows the date/time, kind (Call to Arms or Flash) and audience chips, the name, "comp · by me", "0 of N going", the minimum sets, the regear, every role that will be pinged and an inert Sign up; under it sit Post event (Post flash) and a hint. The request always names `event_kind` and `audience`. Validation is inline and tied to fields (`aria-invalid`, `aria-describedby`); errors show once a field was left and all of them after the first submit, which focuses a summary whose entries focus their field. On success the page opens the new event. Date helpers live in `event-create-schedule.ts`.

## Interface

- The list component loads its view, the roster digests, and handles archive / unarchive / reopen; the posting page loads comps, islands, alliance context and Discord roles and posts `CreateEventRequest`.
- The detail page uses the selected event, roster operations, compositions, linked battles, and realtime roster service.
- `CompPartyGroup` describes party number/name, slots, and filled/total counts.

## Invariants

- Event creation requires a nonblank title, positive composition ID, valid optional player cap, a date that is not in the past, valid combined date/time values, and mass time no later than start time. A correlated split also requires an island and a free tab.
- A sign-up carries at most three distinct builds, first choice first; the server enforces the same rule.
- No native form controls in this feature: selects, date/time pickers and radio cards are the shared custom components (`app-select`, `app-date-input`, `app-time-input`) or buttons with ARIA roles.
- The VOD forum post is opt-in: the posting page and the API both default it to off.
- Detail loads discard stale responses by generation and event ID. Roster mutations include the current `roster_version`.
- Event actions use permission or ownership checks in the UI.

## Side Effects

The list loads events and their roster snapshots and archives/restores/reopens events; the posting page creates an event and navigates to it. Both show toasts. The detail page loads event/roster/composition data, connects realtime roster updates, and posts or deletes mutations.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. Source inspection used bounded excerpts within the per-file and directory byte caps.
