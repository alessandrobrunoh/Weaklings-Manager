# Framework modules

## Overview

Bot modules built on the [framework](../framework/README.md). Each folder holds one module:
`api.ts` (backend calls as the member), `view.ts` (pure message builders), `index.ts` (commands,
menus and components) and its tests.

## Interface

- `index.ts` exports `frameworkModules` (registration order) and `frameworkCommands()`. A slice adds its module to `featureModules`.
- `help/`: `/help`, the commands the member can use grouped by module, a "details" select and the count of hidden entries.
- `warn/`: `/warn [user]` (`warns.view` or `warns.issue`), one panel. With a member: their warns, paged, with "⚠️ New warn" and the revoke select. Without: the members who reached the threshold (paged, "Take charge" beside each), the latest warns with the revoke select, and a member picker. Also the user menu `Apps → Warn` and the form (reason, severity, optional XP multiplier and its days), "↩ Revoke" on a warn just issued and "✏️ Fix" on a refused form value.
- `users/`: `/me profile|balance|rank|events|vod` (any member, own data), `/member view|roles add|roles remove|block|unblock` (`roles.manage`), `/member weapons certify` (`users.weapons.certify`) and the user menu `Apps → Profile` (`roles.manage`, the same card as `/member view`). The card's Roles, Weapons, Block and Unblock buttons, the role select and the two weapon selects.
- `albion/`: `/albion link|player|roster` (any member). `link [player] [user]` links a character (autocomplete id or exact name; an unknown or shared name offers a character select) or, without a character, shows the link with "🔁 Change character" and "✖ Unlink" (or "🔗 Link a character"); `user:`, and every button acting on another member, also needs `roles.manage`. `player` offers the other hits in a select; `roster` has the page buttons, an "Open a member…" select and "🔁 New search".
- `progression/`: `/xp adjust` (`progression.adjust`) and `/leaderboard` (`progression.view`). The adjust confirmation has "↩ Undo" (writes the previous value back) and "📈 XP card"; a refused value has "✏️ Fix" (the adjust form). The leaderboard has the page buttons, "📍 My position" and, for `progression.adjust` or `warns.view`, a member picker for another member's XP card. The XP card (the old `/rank`: level, position, bar, the next guild rank with the XP still missing and the next Guild Pass reward) is the `v1:progression:card:{userId}:{discordId}` button (`userId` 0 for one's own); `rankView` stays exported for `/me`. It exports `achievementAnnouncement`, the rare-unlock post the poller sends to the achievements channel.
- `battles/`: `/battle list|view|scout`, the page and "Open" buttons, the "Scout in intel" button, and `battleAnnouncement`, the report the poller posts in the battles channel.
- `intel/`: `/intel report|player`, a summary of the guild or member report with a link to the site.
- `comps/`: `/build view` (with autocomplete and the item collage, `build-image.ts`) and `/comp view`; `lookup.ts` matches "Nome Categoria Creatore".
- `notifications/`: `/notify broadcast` and its form.
- `audit/`: `/audit recent`, the latest audit entries with an optional action filter.
- `applications/`: `/admin applications panel|open|close`, the panel (Apply, Open a ticket), the application form and private thread, the decision menu (Accept, Accept on trial, Decline), closing applications and tickets. It exports the panel and the open/closed announcement for the poller.
- `giveaways/`: `/giveaway create|list|draw|cancel`, the creation form, the card (Join, Withdraw, ⋯ with Draw and Cancel). It exports the card and the winner message for the poller; `when.ts` reads the draw time in the server time zone.
- `bank/`: `/bank balance|withdraw|history|pending|approve|reject` and `/bank tx add|edit|delete`, the withdrawal form, the Movements pages, the private review card and the staff card's `v1:bank:approve|reject:{txId}` buttons (legacy `bank:accept|reject:{id}` and `bank:request_all` included). `amount.ts` parses `2m`, `500k`, `2.000.000` and `all`/`tutto`.
- `splits/`: `/split list|view|status|participant|create`, the page buttons, the "Open a split…" select, the participants view, the status buttons and the creation form. `forum.ts` draws the forum post and its thread name (`Split #118 · ZvZ · Dec 3`) for the poller's `services/split-forum.ts`; `money.ts` computes the net value as the backend does, market tax included. The participants view and the forum post show each participant's split-weight buffs (`Caller's Cut +3%`) and the silver they move (`buff_delta`, when not zero); the forum post lists only buffed participants, at most ten.
- `regear/`: `/regear request|list|approve|reject`, the death picker, the queue's `v1:regear:approve|reject:{deathId}` buttons and the rejection form.
- `events/`: `/event` (19 subcommands), `/flash`, `Apps → Flash mass`, `/join` and `/leave` in an event thread, the card buttons (View roster, Manage and the website signup link; Join, Leave and Ping on flash masses), the signup selects (role, build, guild) and the forms. Organized events and calls to arms are signed up for on the website only: Join and Leave (old buttons, open selects, `/event join|leave`, `/join`, `/leave`) answer with the website link (`siteSignupView`) and write nothing. `posts.ts` builds the public messages the poller posts (card, announcement, forum title, calendar pages, reminder, mass call, start notice, final card, VOD post); `banner.ts` draws the announcement banner (event type, date in the server zone, server icon, the tenant's brand colours with readable contrast, a gold frame and ribbon for calls to arms) as SVG and PNG; `time.ts` reads typed times in the server zone; `runtime.ts` is the port to the poller (threads, cards, voice), wired in `src/index.ts`.

## Invariants

- A module uses only `ctx.api`; `testing/boundaries.test.ts` rejects imports of the system client and hard-coded guild names.
- Every rule matches the backend catalogue (`testing/catalogue.test.ts`) and every guarded entry is in the generated permission matrix.
- A warn is saved before its direct message. The DM is in the server's language and says that at the threshold the officers review the case; nothing happens automatically.
- "↩ Revoke" and the revoke select ask for confirmation. "⚠️ New warn", the revoke select and "Take charge" are shown only to members who may use them; a member who may issue but not read warns gets "⚠️ New warn" and the member picker, nothing read. The DM's ticket button links the applications channel when it is set.
- `/me` is always private, reads only, and never imports another module: it reads the bank, progression, events and VOD routes itself and points to other modules with website links and plain command names (`/bank withdraw`). A line is left out when the member cannot read it (active warns need `warns.view`, the season needs the progression module).
- The member card reads only what the officer may see: progression with `progression.adjust` or `warns.view`, warns with `warns.view`, another member's balance with `bank.view_others`. Weapons appears with `users.weapons.certify`.
- Block and unblock, from the command or the card, ask for confirmation; the prompt names the Discord user and nothing is read or written before the click. Role changes and certifications do not ask: each pick updates the message in place and says what changed.
- Certification is a yes/no on one of the member's weapons (`PUT api/users/{id}/weapons/certification`); the declared level (None/Base/Main) is shown but stays the member's own. An officer cannot certify their own weapons (owner and platform admins can), and a locked weapon cannot be certified.
- `/albion link`, the name form and the character select answer with one format. Linking first reads the member's own link, so linking the same character again writes nothing. "🎫 Ask an officer" on a taken character is the applications module's `ticket:create` button.
- `/leaderboard` always shows the reader's own position: in place (👉) when on the page, below the page with "📍 My position" otherwise. Another member's XP card needs `progression.adjust` or `warns.view`, checked before anything is read.
- Golden snapshots of these modules live next to them (`users/__golden__/`, `albion/__golden__/`, `progression/__golden__/`).
- `/battle scout` and the "Scout in intel" button need `intel.create` (the permission the backend scout route checks) and the intel module. The poller posts the button to everyone, so the router checks the permission on click, before any backend call; `/battle view` shows the button only to members who may use it.
- `/build view` posts publicly in the server language; a miss or an ambiguous name answers privately and deletes the public reply.
- Applications and tickets have one rule: `applications.manage` decides (accept, trial, decline) and may close anyone's application or ticket; the applicant may close their own. The Discord manage role and Manage Server grant nothing: the role is only pinged and added to the threads. Decline asks for confirmation.
- Admin texts from Admin → Applications replace the default copy; empty fields and the old factory defaults fall back to the IT/EN copy.
- The poller stays the only announcer of the applications open/closed message, of new giveaways and of giveaway winners, so each goes out once whatever started it. Handlers only refresh the panel and the cards in place.
- Messages posted before the overhaul keep working: their ids (`application:create`, `application:manage|close|accept|accept_trial|decline:{id}`, `ticket:create`, `ticket:close:{id}`, `giveaway:join|leave:{id}`) are claimed by the components' `legacy` parsers, and edits turn embed messages into Components V2 in place.
- Giveaway Draw and Cancel ask for confirmation, from the ⋯ menu and from the slash commands.
- A withdrawal is decided before the card changes; the card then shows who decided and when (a rejection in the denied tone) and the member's DM is best effort. The backend withdraws whole credits, so an amount requests the oldest credits that fit and the reply states the real total.
- Changing a split's status or participants is allowed to its author or `splits.edit`, as on the backend; closing a split asks for confirmation. The forum post is edited in place in the server's language, and its participant line is cut at whole names ("and 3 more").
- `/regear request` offers the member's deaths of the last 7 days. Discord cannot grey out one select option, so deaths that cannot be requested (already requested, refunded, rejected, or no request left) are listed as lines with their reason. Approve accepts at the estimate, the sum of the included slots the backend checks; a different amount is set on the website. A rejection needs a reason and a confirmation, is terminal, and the member's DM with the outcome is best effort.
- Event management is the organizer or `events.manage`, decided by the backend (`management-authority`); cancel, archive and removing a participant ask for confirmation. Times are read in `discord_event_timezone` and anything unclear is refused, never guessed: a wrong time pings a whole role.
- Buttons and menus on event cards posted before the migration (`event:join:42`, `event:join_role:…`, `events:next:2`, …) reach the new components through their `legacy` parsers, with the same checks.
- The module writes to the backend only as the member; Discord side effects (threads, cards, voice channels, calendars) go through the poller. Settings come from `ctx.settings`.

## Side Effects

- Commands call the backend as the member and answer Discord interactions; the warn form and `/warn user:` provision the target with `POST api/members/ensure`, and the form DMs them. `/member`, Apps → Profile, `/xp adjust`, the leaderboard's member picker and the `user:` option of `/albion link` provision their target the same way, after every access check. `/battle scout` creates or merges scouted comps; `/notify broadcast` sends a site notification to every member. Withdrawal and regear decisions DM the member.
- Applications and tickets create, reopen, lock and archive private threads, change the applicant's roles on accept and post a note in the tickets archive channel. Discord steps after a saved decision are best effort. `/admin applications panel` posts the panel and saves its message id as the member, deleting the post if that save fails.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`.
