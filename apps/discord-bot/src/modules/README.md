# Framework modules

## Overview

Bot modules built on the [framework](../framework/README.md). Each folder holds one module:
`api.ts` (backend calls as the member), `view.ts` (pure message builders), `index.ts` (commands,
menus and components) and its tests.

## Interface

- `index.ts` exports `frameworkModules` (registration order) and `frameworkCommands()`. A slice adds its module to `featureModules`.
- `help/`: `/help`, the commands the member can use grouped by module, a "details" select and the count of hidden entries. `LEGACY_COMMANDS_REMAIN` adds a line about commands not migrated yet.
- `warn/`: `/warn issue|list|revoke|ack`, the user menu `Apps → Warn` and its form, the page buttons, the revoke select and the "Take charge" button.
- `bank/`: `/bank balance|withdraw|history|pending|approve|reject` and `/bank tx add|edit|delete`, the withdrawal form, the Movements pages, the private review card and the staff card's `v1:bank:approve|reject:{txId}` buttons (legacy `bank:accept|reject:{id}` and `bank:request_all` included). `amount.ts` parses `2m`, `500k`, `2.000.000` and `all`/`tutto`.
- `splits/`: `/split list|view|status|participant|create`, the page buttons, the "Open a split…" select, the participants view, the status buttons and the creation form. `forum.ts` draws the forum post and its thread name (`Split #118 · ZvZ · Dec 3`) for the poller's `services/split-forum.ts`; `money.ts` computes the net value as the backend does, market tax included.
- `regear/`: `/regear request|list|approve|reject`, the death picker, the queue's `v1:regear:approve|reject:{deathId}` buttons and the rejection form.

## Invariants

- A module uses only `ctx.api`; `testing/boundaries.test.ts` rejects imports of the system client and hard-coded guild names.
- Every rule matches the backend catalogue (`testing/catalogue.test.ts`) and every guarded entry is in the generated permission matrix.
- A warn is saved before its direct message. The DM is in the server's language and says that at the threshold the officers review the case; nothing happens automatically.
- `/warn revoke` and the revoke select ask for confirmation. The revoke select and "Take charge" are shown only to members who may use them.
- A withdrawal is decided before the card changes; the card then shows who decided and when (a rejection in the denied tone) and the member's DM is best effort. The backend withdraws whole credits, so an amount requests the oldest credits that fit and the reply states the real total.
- Changing a split's status or participants is allowed to its author or `splits.edit`, as on the backend; closing a split asks for confirmation. The forum post is edited in place in the server's language, and its participant line is cut at whole names ("and 3 more").
- `/regear request` offers the member's deaths of the last 7 days. Discord cannot grey out one select option, so deaths that cannot be requested (already requested, refunded, rejected, or no request left) are listed as lines with their reason. Approve accepts at the estimate, the sum of the included slots the backend checks; a different amount is set on the website. A rejection needs a reason and a confirmation, is terminal, and the member's DM with the outcome is best effort.

## Side Effects

- Commands call the backend as the member and answer Discord interactions; `/warn issue` and the form provision the target with `POST api/members/ensure` and DM them. Withdrawal and regear decisions DM the member.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`.
