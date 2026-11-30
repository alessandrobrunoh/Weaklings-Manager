# Framework modules

## Overview

Bot modules built on the [framework](../framework/README.md). Each folder holds one module:
`api.ts` (backend calls as the member), `view.ts` (pure message builders), `index.ts` (commands,
menus and components) and its tests.

## Interface

- `index.ts` exports `frameworkModules` (registration order) and `frameworkCommands()`. A slice adds its module to `featureModules`.
- `help/`: `/help`, the commands the member can use grouped by module, a "details" select and the count of hidden entries. `LEGACY_COMMANDS_REMAIN` adds a line about commands not migrated yet.
- `warn/`: `/warn issue|list|revoke|ack`, the user menu `Apps → Warn` and its form, the page buttons, the revoke select and the "Take charge" button.
- `events/`: `/event` (19 subcommands), `/flash`, `Apps → Flash mass`, `/join` and `/leave` in an event thread, the card buttons (Join, Leave, View roster, Manage, Ping), the signup selects (role, build, guild) and the forms. `posts.ts` builds the public messages the poller posts (card, announcement, forum title, calendar pages, reminder, mass call, start notice, final card, VOD post); `time.ts` reads typed times in the server zone; `runtime.ts` is the port to the poller (threads, cards, voice), wired in `src/index.ts`.

## Invariants

- A module uses only `ctx.api`; `testing/boundaries.test.ts` rejects imports of the system client and hard-coded guild names.
- Every rule matches the backend catalogue (`testing/catalogue.test.ts`) and every guarded entry is in the generated permission matrix.
- A warn is saved before its direct message. The DM is in the server's language and says that at the threshold the officers review the case; nothing happens automatically.
- `/warn revoke` and the revoke select ask for confirmation. The revoke select and "Take charge" are shown only to members who may use them.
- Event management is the organizer or `events.manage`, decided by the backend (`management-authority`); cancel, archive and removing a participant ask for confirmation. Times are read in `discord_event_timezone` and anything unclear is refused, never guessed: a wrong time pings a whole role.
- Buttons and menus on event cards posted before the migration (`event:join:42`, `event:join_role:…`, `events:next:2`, …) reach the new components through their `legacy` parsers, with the same checks.
- The module writes to the backend only as the member; Discord side effects (threads, cards, voice channels, calendars) go through the poller. Settings come from `ctx.settings`.

## Side Effects

- Commands call the backend as the member and answer Discord interactions; `/warn issue` and the form provision the target with `POST api/members/ensure` and DM them.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`.
