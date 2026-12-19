# Server onboarding

## Overview

`AddServer` is the "Add a server" wizard, opened from the `+` orb in the server rail. It walks a guild leader through inviting the bot, registering a Discord server, linking the Albion guild, turning modules on and bringing members in. The Discord servers the session can still register are listed on step 2, so the walkthrough ends in one click.

## Interface

- Page header with the title and an intro line; no header actions (the invite lives on step 1).
- Drawn in the auth pages' visual language (16px-radius panels, big rounded rows, one red action, the Discord button for the invite). From 80rem the wizard sits on the left and a side column holds the requirements and the FAQ; below that they stack.
- Wizard panel: a "Setup steps" eyebrow, a progress bar with "Step n of 5" text, a numbered stepper (five 44px buttons labelled "Go to step n: title"; vertical with the step titles from 48rem, a row of dots on phones; done steps show a green check, the current one is red) and one step panel at a time with an icon, a title, an explanation and the step's action. Back (ghost) and Next (primary) move through the steps; the last step ends in "Open the dashboard".
- Step actions: 1 invite link (`btn--discord`, or an error with retry), 2 registerable guild list (loading skeleton, error with retry, empty state, or rows), 4 soft links to the admin feature, role and Discord pages. Steps 3 and 5 are explanation only.
- Requirements panel: three short checks before starting.
- FAQ panel as native disclosures with a rotating chevron.
- Text comes from translation keys in all five locales. Load failures show `addServer.guildsError` or `addServer.inviteUnavailable`, never raw API text.

## Invariants

- The wizard has five steps. The current step is an index in `[0, 4]`; `goTo` ignores out-of-range indexes.
- Only the current step's panel is rendered. Loading, error, empty and data states of the guild list never show together.
- A failed guild load is an error state with retry, not an empty list. A failed invite load is an error state with retry, and the invite link is a real anchor only once a URL exists.
- Guild rows are tracked by ID. A guild icon falls back to the guild name's initial when unavailable.
- The FAQ has three entries.

## Side Effects

- `registerableGuilds` and `botInvite` are requested once on init. Retry buttons repeat only the failed request.
- Clicking a guild navigates to `/register-tenant` with the guild ID and name as query params. Invite links open in a new tab with `noopener noreferrer`.
- The finish action and the admin links navigate within the app.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The spec covers the five dots and the current-step state, the invite anchor, moving between steps, the guild navigation, and the guild-load error with retry.

# Member tutorial

## Overview

`MemberOnboarding` (`app-member-onboarding`) is the first-login tutorial for members. The shell mounts it over everything while `profile.onboarding_pending` is true (from `users.onboarding_completed_at` being empty, recomputed by `GET api/auth/me`), in place of the Albion link gate.

## Interface

- Full-screen modal card: a header with the "Welcome to the guild" eyebrow, "Step n of m", a glowing progress bar and "Skip tutorial"; a quest rail on the left (done steps get a green check, the current one is red); the step body; Back and Continue in the footer. Below 48rem the card fills the screen and the rail is hidden.
- Steps, filtered by the guild's modules: name (Albion character search and "This is me", or the linked character), weapons (the embedded `app-what-i-play`, which saves on its own), events and splits (three explanation cards and "Try it now": the next three organized events, one tap signs up as Fill, with an undo), wallet (earn, withdraw, an officer pays), builds, and ready (shortcuts to the pages the guild uses).
- Continue stays disabled on the name step until the account is linked.

## Invariants

- Events, wallet and builds appear only when the `events`, `bank` and `comps` modules are on. Flash masses are never offered for the try, since they sign up in Discord.
- On an alliance tenant the try uses the only eligible guild; with several it points to the event page instead.

## Side Effects

- Reads `api/albion/link/me`, searches `api/albion/search`, links with `POST api/albion/link`.
- On the events step: `GET api/events` (scheduled, by mass time), `GET api/events/{id}/signup-options`, `POST api/events/{id}/participate` with `build_ids: []`, `DELETE` to undo.
- Finishing, skipping or picking a shortcut calls `POST api/users/me/onboarding` and sets `onboarding_pending: false` locally. A failed save closes it anyway with a toast; it shows again on the next session.
- Settings > Account > "Welcome tutorial" sets `onboarding_pending: true` locally to replay it.

## Verification

`member-onboarding.spec.ts` covers the step filter, the event filter, linking before continuing, the Fill sign-up, the no-event state, skipping and the last-step shortcuts.
