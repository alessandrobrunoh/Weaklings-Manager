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
