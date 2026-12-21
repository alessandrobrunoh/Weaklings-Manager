# Albion Guild Manager — Discord Bot

A Discord bot built with **discord.js v14** and **TypeScript** that mirrors the Albion Guild Manager web app functionality 1:1 directly in Discord.

## Features

| Feature | Slash Command / Trigger |
|---|---|
| List your commands | `/help`: one row per panel command your role can use, a details select, and a count of the hidden ones |
| Warns | `/warn [user]` (`warns.view` or `warns.issue`): one panel. With a member their warns, New warn and the revoke select; without one the members at the threshold with Take charge (`warns.issue` or `progression.settings.manage`). New warn and Revoke need `warns.issue`; Revoke asks for confirmation. User `Apps → Warn` (`warns.issue`) |
| Events | `/event view` (anyone): without `event` the paginated list (Join on each row, an "Open an event…" select), with `event` (autocomplete) that event's card, privately. Join, Change build and Leave on the card, the announcement, the reminder and the start notice: role, then build (free seats in the options, "◀ Change role" back), then the guild on alliance events; a flash mass signs up at once |
| Create Event | `/event create` (`events.create`), a form with title, time in server time, comp and Call to Arms |
| Manage Event | "⋯ Manage" on the card (the organizer or `events.manage`): an action select (edit, ping, start, stop, restore), Discord's member picker to add participants, a multi select to remove them, link battles, cancel or archive (both confirmed) and the website's roster editor |
| Create Flash Mass | `/flash` or message `Apps → Flash mass` (`events.create`); a private 30-second undo window prevents accidental public pings |
| Refresh event calendars | "🔄 Refresh calendars" on the `/event view` list and the Manage panel (`events.edit`) |
| Submit a VOD | `/event vod url` inside your VOD forum post (`vod.submit`) |
| Your profile | `/me`: a private panel with Bank, XP, Events and VOD buttons (Submit a VOD from your VOD forum post) |
| Member card | `/member user` (`roles.manage` or `users.weapons.certify`) or user `Apps → Profile`, "Membro" in Italian (`roles.manage`): the card with Roles, Weapons, Block and Unblock buttons |
| Site roles, block | Roles on the card: one multi-select that adds and removes; Block (with an optional reason) and Unblock ask for confirmation (`roles.manage`) |
| Weapon certification | Weapons on the card: pick a weapon, then Certified or Not certified (`users.weapons.certify`) |
| Albion character | `/albion link [player]` (autocomplete; `user:` needs `roles.manage`): links a character, or without one opens the panel with Change character and Unlink |
| Albion lookup | `/albion player [name]` (intel link with `intel.report.view`), `/albion roster [search]` |
| Season XP | `/leaderboard` (`progression.view`) with your own position and, for officers, a member picker that opens their XP card; your XP card from `/me` → XP; `/xp adjust` (`progression.adjust`) with Undo |
| Battles | `/battle [id]` (`fights.view`): without an id the list (outcome filter, pages, Open), with one the report; the report's Scout button needs `intel.create` |
| Intel | `/intel [user]` (`intel.report.view`): the guild report, or a member's with a user; a period select (7, 30, 90 days) |
| Builds and comps | `/build` (`comps.builds.view`): `Nome Categoria Creatore` or an autocomplete pick, posted publicly in the server language with one item-collage image; `/comp` (`comps.comps.view`): private, edited on the site. An ambiguous or unknown name answers with a select of matches |
| Notify every member | `/notify` (`notifications.broadcast`): a form, then a site notification for every member |
| Audit log | `/audit` (`audit.view`): a private panel, paginated, with an area select and a text search |
| Bank | `/bank [user]` (someone else's needs `bank.view_others`): the balance panel with Withdraw (All, Half or another amount such as `2m`, `500k`) and Movements (pages and a status filter); the staff see To approve (`bank.withdraw.accept`: the queue, Review, Approve, Reject, Next) and add, edit or delete movements (`bank.transactions.create|edit|delete`). Approve and Reject on the staff card update it in place and DM the member |
| Loot splits | `/split view [split]` (`splits.view`): the list or one split; `/split create` (`splits.create`). Status, participants (Discord's member picker) and weights change from the split's card, for its author or `splits.edit`. Each split's forum post is kept up to date by the poller |
| Regears | `/regear` (`regear.request` or `regear.adjudicate`): your deaths of the last 7 days to request; staff get the queue with Approve, Reject (a reason select, confirmed, sent by DM) and Next. Approve pays the estimate |
| Applications and tickets | `/admin applications` (`admin.settings.manage`): a private panel to open or close applications, post or repost the Apply / Open a ticket panel and pick its channel. Accept, Accept on trial and Decline in the private thread (`applications.manage`); the applicant may close their own. A decision posts the outcome (with a banner on accept) and leaves the thread open: "Close thread" on the outcome archives it as a second step. The welcome of an application or ticket carries a banner drawn like the event ones, with the member's avatar |
| Open for a member | `/application force user [character]` and `/application ticket user` (`applications.manage`): the member's own application or ticket thread, as if they had pressed the panel button (also while applications are closed); the welcome says who opened it |
| Trials | `/application trials` (`applications.manage`): who is on trial, their attendance and fights, a select to open one with Keep, Do not keep (confirmed) and an extension select. When a trial ends the poller posts the same card in the trials channel (Admin → Applications), pinging the applications staff role; extending announces the new deadline again |
| Giveaways | `/giveaway` (`giveaways.view`): the open giveaways, New (`giveaways.create`) and a manage select for Draw and Cancel (`giveaways.manage`; both ask for confirmation); the card's Join and Withdraw buttons for every member |
| Temporary voice channels | Joining a hub's trigger voice channel (Admin → Discord integration → Temporary voice channels): the bot creates a voice channel named after the member in the hub's category, moves them into it and lets them manage it; it is deleted when no human is left |
| Auto-announce Guild events | Polling → guild events channel (Admin → Discord integration in the web app): organized events, calls to arms and Guild flash masses |
| Auto-announce Community events | Polling → Community events channel, always as a message: every Community event or flash mass, pinging the event, alliance and Community roles |
| Auto-announce Battles | Polling → battles channel (Admin → Discord integration in the web app): a Components V2 report in the server language with a site link and a "Scout in intel" button checked on click |

## Setup

### 1. Create Discord Application & Bot

1. Go to [Discord Developer Portal](https://discord.com/developers/applications)
2. Create a new Application → add a Bot
3. Enable **Message Content Intent** under Privileged Gateway Intents
4. Copy the **Token** and the **Client ID**
5. Invite the bot to your server with: `applications.commands` + `bot` scopes, `Send Messages`, `Embed Links` permissions

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in:

```env
DISCORD_BOT_TOKEN=your_bot_token
DISCORD_CLIENT_ID=your_application_client_id
BACKEND_URL=http://localhost:3000
BOT_API_SECRET=choose_a_strong_random_secret
GUILD_NAME=YourInGameGuildName
```

> **Backend setup**: The backend must also have `BOT_API_SECRET` set and must support the `X-Bot-Secret` / `X-Discord-Id` authentication headers.

> **Channels, timezone, roles, and voice**: set the guild events channel, the Community events
> channel and role, the default event-ping role, the guild timezone, and the Guild and Community
> voice categories under **Admin → Discord integration**.
> Guild events (organized, CTA and flash) share the guild channel and its calendar; Community
> events have their own channel and no calendar. The bot refreshes settings periodically, so
> changes take effect without a restart.
> Give the bot permission to create/delete voice channels in both voice categories. An event's
> voice channel copies its category's permissions, so set who can see Community and Guild voice
> on the categories themselves.
>
> **Temporary voice channels**: each hub's category needs the bot to have View Channel, Connect,
> Manage Channels and Move Members, plus Manage Roles so the owner can also edit their channel's
> permissions (without it the owner gets every other right). The new channel copies the
> category's permissions: a category only the guild role can see gives private guild channels,
> an open one gives community channels.

`/flash` accepts relative times such as `30m` and `1h30m`, or a guild-local wall time such as
`21:00`. A clock time that has already passed means the next day. The message action opens the
same form with the message text prefilled for review. The flash modal, calendar, thread card,
Join/Leave/Ping and Undo copy use Italian or English based on the Discord locale.

> **Multi-server**: one bot process serves every Discord server it is invited to. There is no
> "the" server: slash commands are registered per guild, and each registered tenant gets its own
> settings cache, poller, and checkpoint file. A server that has not completed onboarding on the
> website gets a registration link instead of command output.

### 3. Install & Run

```bash
cd apps/discord-bot
npm install
npm run dev      # Development with hot reload
npm run build    # TypeScript compile
npm start        # Production
```

## Overview

The bot is a long-running Discord.js v14 process. One process can serve multiple Discord guilds; registered guilds are treated as tenants with guild-scoped API clients, pollers, and checkpoint state.

## Interface

- Startup requires non-empty `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, and `BOT_API_SECRET`. `BACKEND_URL` and `FRONTEND_URL` are URL-validated; `POLL_INTERVAL_MS`, `POLLER_STATE_DIR`, and `GUILD_NAME` have defaults documented in the [source overview](src/README.md).
- Slash commands and component interactions form the Discord interface; the existing feature list and setup instructions above describe user-facing commands and deployment configuration.
- Backend requests use `X-Bot-Secret` and may include `X-Discord-Id`, `X-Guild-Id`, and actor-bound role IDs.

## Invariants

- Environment configuration is validated at startup; invalid configuration logs validation issues and exits.
- The bot is driven only by slash commands, message context actions and the components they post. It does not read `!` prefix commands; message content is used only for message XP.
- Pollers are reconciled per registered guild and use guild-scoped API clients. Guild state and settings are isolated rather than shared across Discord servers.
- Discord role claims are sent only when the requested Discord actor matches the client actor.
- Every member-triggered request carries the member (`X-Discord-Id`); a request without it reaches the backend as the superadmin `bot_system`. Framework modules can only use the member client.
- Ephemeral replies of framework commands follow the member's Discord language; their public messages and DMs follow the server's. Only Italian and English are written.
- `audience` decides event routing: a `community` event (picked on the site or in `/flash`, or derived from pinging the Community role; the backend decides once, at creation) goes only to the Community channel, every other event to the guild events channel. `event_kind` and `call_to_arms` never change the destination.
- A Community event pings the event role, the alliance role and the Community role: the backend adds them to its `discord_role_ids`, so the bot only renders what it gets. A Call to Arms is always a Guild event, so the Edit form offers the Call to Arms choice only on Guild events.
- `/event create` regears a Call to Arms by default and starts every organized event at 1 minimum set (`min_sets`), as the site does; the card shows the minimum sets and the regear.
- A flash mass has one timer, its start (`mass_time_utc = start_time_utc`): at that time the bot opens the voice channel, posts the rally and starts the event, with no separate started post. Nothing happens while its 30-second undo window is open.
- Organized events and calls to arms are signed up for on Discord (role, then build) or on the website. The bot opens the signup thread and keeps its card current with the roster grouped by build; the announcement, the reminder and the start notice carry Join under their own custom id (`ev:signup`), so the poller only ever recognises the card (`ev:join`) as the card.
- Event announcements carry a banner drawn by the bot in the tenant's brand colours (`GET api/admin/branding`, website defaults when unset) with the Discord server icon (static PNG, also for animated icons); a call to arms adds a gold frame, corner ornaments and a ribbon.
- Flash masses are binary Join/Leave events with no composition or build selection. The poller waits 30 seconds before the public ping; the creator gets a private Undo button during that window.

## Side Effects

- The process communicates with Discord and the backend API, registers slash commands, and runs recurring guild polling. It creates an event's voice channel at Mass (a flash's at its start) in the voice category of the event's audience, with no fallback to the other one.
- Voice channels go when nobody needs them. A live event whose channel has been empty for an hour stops on its own. Stop and Cancel delete an empty channel right away; a channel people are still in stays until it has been empty for an hour, and anyone joining restarts that hour. A sweep every 5 minutes over both categories enforces this, and also removes channels of deleted events. The empty hour is counted in memory, so a restart makes a channel go later, never earlier.
- When a member leaves a registered guild (`GuildMemberRemove`, with the `GuildMember` partial so uncached members count too), the bot drops their cached capabilities and posts `api/members/left`, which marks them as left and clears their cached roles, so a departed officer no longer shows as staff.
- Temporary voice channels (`src/services/temp-voice.ts`): on `VoiceStateUpdate` a member who joins a hub's trigger channel gets a voice channel in the hub's category (the category's overwrites plus Manage Channels, Manage Permissions, Move, Mute and Deafen for them) and is moved into it; an owner who joins the trigger again goes back to their own. When the last human leaves, the bot deletes it. The channels it created are listed in `temp-voice-<guildId>.json` beneath `POLLER_STATE_DIR`, so it never deletes a channel it did not create; at startup and on `GuildCreate` it deletes the empty ones and serves members already waiting in a trigger.
- Poller checkpoints are stored per guild beneath `POLLER_STATE_DIR` (default `/app/data`). The provided Compose file mounts a persistent `discord_bot_data` volume there; other launch configurations must provide equivalent persistence.
- The container runs `node dist/index.js` as a non-root user and exposes no inbound port.

## Verification

Run the configured check from the repository root:

```bash
npm test --prefix apps/discord-bot
```

This runs the TypeScript build and the bot's configured Node test suite.

## Architecture

The runtime entrypoint is `src/index.ts`; its child-module boundaries are summarized in the [source README](src/README.md):

- `src/framework/` runs every command and component: tenant, module and access checks before any side effect, the member-only backend client, confirmations and error notices. Its [README](src/framework/README.md) is the guide for migrating a module.
- `src/modules/` holds every command, on the framework: `/help`, `/warn`, `/event`, `/flash`, `/me`, `/member`, `/albion`, `/xp`, `/leaderboard`, `/battle`, `/intel`, `/build`, `/comp`, `/notify`, `/audit`, `/bank`, `/split`, `/regear`, applications and tickets with `/admin applications`, giveaways with `/giveaway`.
- `src/ui/` builds Components V2 messages; `src/copy/` holds the English and Italian copy.
- `src/testing/` provides the fakes, the generated permission matrix and the catalogue check.
- `src/api/` owns backend HTTP access and shared API types.
- `src/embeds/` keeps the shared brand name and legacy embed theme.
- `src/services/` contains poller, tenant, event lifecycle, and other reusable workflows.

## Button Custom ID Format

Framework components use `v1:{namespace}:{action}[:{param}…]`, at most 100 characters, with
typed params (`v1:warn:page:41:222222222222222222:2`). The router owns every `v1:` id; one this
build does not know answers "this button no longer works". A component may also accept a
legacy id still on old messages (`bank:accept:482` runs `v1:bank:approve:482`).

Messages posted before a module moved to the framework keep their old
`{namespace}:{action}[:{entityId}[:{extra}]]` ids. The module claims them with a `legacy` parser,
so `event:join:42`, `event:undo-flash:42`, `bank:accept:482`, `ticket:create`, `ticket:close:42`,
`application:manage:42` or `giveaway:join:7` still work on panels, threads and cards already in
Discord. An id nobody claims gets a private "no longer active" notice.

## Polling State

The poller stores separate checkpoint state for each numeric guild ID beneath `POLLER_STATE_DIR` (default `/app/data`). Checkpoints include event and battle cursors, pending announcement retries, Discord parent/thread/signup-card IDs, calendar fingerprints, split-sync cursors, the voice channels last seen occupied and the sweep time, application state, and giveaway state. An uninitialized checkpoint is seeded so existing records are not treated as new announcements on startup. Persist `/app/data` across bot replacement so retries and message IDs survive restarts.
