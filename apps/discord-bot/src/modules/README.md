# Framework modules

## Overview

Bot modules built on the [framework](../framework/README.md). Each folder holds one module:
`api.ts` (backend calls as the member), `view.ts` (pure message builders), `index.ts` (commands,
menus and components) and its tests.

## Interface

- `index.ts` exports `frameworkModules` (registration order) and `frameworkCommands()`. A slice adds its module to `featureModules`.
- `help/`: `/help`, the commands the member can use grouped by module, a "details" select and the count of hidden entries. `LEGACY_COMMANDS_REMAIN` adds a line about commands not migrated yet.
- `warn/`: `/warn issue|list|revoke|ack`, the user menu `Apps → Warn` and its form, the page buttons, the revoke select and the "Take charge" button.
- `battles/`: `/battle list|view|scout`, the page and "Open" buttons, the "Scout in intel" button, and `battleAnnouncement`, the report the poller posts in the battles channel.
- `intel/`: `/intel report|player`, a summary of the guild or member report with a link to the site.
- `comps/`: `/build view` (with autocomplete and the item collage, `build-image.ts`) and `/comp view`; `lookup.ts` matches "Nome Categoria Creatore".
- `notifications/`: `/notify broadcast` and its form.
- `audit/`: `/audit recent`, the latest audit entries with an optional action filter.

## Invariants

- A module uses only `ctx.api`; `testing/boundaries.test.ts` rejects imports of the system client and hard-coded guild names.
- Every rule matches the backend catalogue (`testing/catalogue.test.ts`) and every guarded entry is in the generated permission matrix.
- A warn is saved before its direct message. The DM is in the server's language and says that at the threshold the officers review the case; nothing happens automatically.
- `/warn revoke` and the revoke select ask for confirmation. The revoke select and "Take charge" are shown only to members who may use them.
- `/battle scout` and the "Scout in intel" button need `intel.manage` and the intel module. The poller posts the button to everyone, so the router checks the permission on click, before any backend call; `/battle view` shows the button only to members who may use it.
- `/build view` posts publicly in the server language; a miss or an ambiguous name answers privately and deletes the public reply.

## Side Effects

- Commands call the backend as the member and answer Discord interactions; `/warn issue` and the form provision the target with `POST api/members/ensure` and DM them. `/battle scout` creates or merges scouted comps; `/notify broadcast` sends a site notification to every member.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`.
