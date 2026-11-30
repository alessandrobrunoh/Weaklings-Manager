# Interaction handlers

## Overview

This directory routes the Discord button and modal-submit interactions the framework does not own to their legacy workflows. Event buttons, menus and forms, including the `event:*` and `events:*` ids on cards posted before the migration, belong to `modules/events/`; no legacy select menu is left, so `src/index.ts` answers an unclaimed one as expired.

## Interface

- `handleButton(interaction, api)` dispatches button custom IDs by namespace: giveaway, battle navigation, bank, application, and ticket actions.
- `handleModal(interaction, api)` accepts the application modal ID and rejects unknown forms.

## Invariants

- Each handler receives the typed Discord interaction and an `ApiClient`.
- Unknown button and modal IDs receive an ephemeral response rather than being treated as a supported action.
- Ticket and application creation require a guild and usable configured parent channel; newly created Discord resources are cleaned up if backend persistence fails.
- `src/index.ts` runs the tenant registration gate before any handler, as it does for commands; an unregistered server gets the setup link.
- Refreshing the message a component sits on (`services/source-message.ts`) is best-effort and skips ephemeral messages, which the channel endpoint cannot edit; a failed refresh never turns a completed action into an error.

## Side Effects

- Handlers reply to or update Discord interactions and call backend API endpoints.
- Ticket and application flows create private Discord threads and persist their IDs through the API; cleanup may delete a thread when persistence fails. Error and cleanup paths use best-effort Discord updates where noted in the implementation.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`. This builds the bot and runs its configured test suite.
