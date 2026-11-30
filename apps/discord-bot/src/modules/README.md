# Framework modules

## Overview

Bot modules built on the [framework](../framework/README.md). Each folder holds one module:
`api.ts` (backend calls as the member), `view.ts` (pure message builders), `index.ts` (commands,
menus and components) and its tests.

## Interface

- `index.ts` exports `frameworkModules` (registration order) and `frameworkCommands()`. A slice adds its module to `featureModules`.
- `help/`: `/help`, the commands the member can use grouped by module, a "details" select and the count of hidden entries. `LEGACY_COMMANDS_REMAIN` adds a line about commands not migrated yet.
- `warn/`: `/warn issue|list|revoke|ack`, the user menu `Apps → Warn` and its form, the page buttons, the revoke select and the "Take charge" button.
- `applications/`: `/admin applications panel|open|close`, the panel (Apply, Open a ticket), the application form and private thread, the decision menu (Accept, Accept on trial, Decline), closing applications and tickets. It exports the panel and the open/closed announcement for the poller.
- `giveaways/`: `/giveaway create|list|draw|cancel`, the creation form, the card (Join, Withdraw, ⋯ with Draw and Cancel). It exports the card and the winner message for the poller; `when.ts` reads the draw time in the server time zone.

## Invariants

- A module uses only `ctx.api`; `testing/boundaries.test.ts` rejects imports of the system client and hard-coded guild names.
- Every rule matches the backend catalogue (`testing/catalogue.test.ts`) and every guarded entry is in the generated permission matrix.
- A warn is saved before its direct message. The DM is in the server's language and says that at the threshold the officers review the case; nothing happens automatically.
- `/warn revoke` and the revoke select ask for confirmation. The revoke select and "Take charge" are shown only to members who may use them.
- Applications and tickets have one rule: `applications.manage` decides (accept, trial, decline) and may close anyone's application or ticket; the applicant may close their own. The Discord manage role and Manage Server grant nothing: the role is only pinged and added to the threads. Decline asks for confirmation.
- Admin texts from Admin → Applications replace the default copy; empty fields and the old factory defaults fall back to the IT/EN copy.
- The poller stays the only announcer of the applications open/closed message, of new giveaways and of giveaway winners, so each goes out once whatever started it. Handlers only refresh the panel and the cards in place.
- Messages posted before the overhaul keep working: their ids (`application:create`, `application:manage|close|accept|accept_trial|decline:{id}`, `ticket:create`, `ticket:close:{id}`, `giveaway:join|leave:{id}`) are claimed by the components' `legacy` parsers, and edits turn embed messages into Components V2 in place.
- Giveaway Draw and Cancel ask for confirmation, from the ⋯ menu and from the slash commands.

## Side Effects

- Commands call the backend as the member and answer Discord interactions; `/warn issue` and the form provision the target with `POST api/members/ensure` and DM them.
- Applications and tickets create, reopen, lock and archive private threads, change the applicant's roles on accept and post a note in the tickets archive channel. Discord steps after a saved decision are best effort. `/admin applications panel` posts the panel and saves its message id as the member, deleting the post if that save fails.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`.
