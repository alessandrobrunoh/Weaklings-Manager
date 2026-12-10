# Users

## Overview

This directory contains the server-paged guild member directory, the member detail page and the block/unblock dialog.

## Interface

- `users.ts` (`Users`, route `/users`) is the member directory in two designs from one component, picked by the `variant` input (`'officer' | 'admin'`, bindable from route data). Without the input, holders of `roles.manage` or `admin.settings.manage` (the gate of the admin "Members & users" panel) get the admin design and everyone else the officer one.
  - Officer design ("Members", Guild menu): avatar, bold name and the role as a plain rank text.
  - Admin design ("Members & users", Admin area): name and tinted role chip (SuperAdmin red, Admin violet, Officer blue, others neutral) in the table card.
  - Both: page header with "New member" (soft button, `users.create` only) and a menu with Refresh; a search box (`search` URL param, debounced) and one row of exclusive filter pills: All, one per role (`role`), and Blocked (`status=blocked`, `roles.manage` only). Each pill shows its server total, read with one `limit=1` request per pill. The table (`app-data-table`, server mode, page size 10, page and sort in the URL) has member, role, status (only for `roles.manage`) and a row "more actions" menu. Emails ride under the name when the API returns them (own row, `users.create`/`roles.manage` holders).
- `UserDetailPage` (`/users/:userId`) takes a required `userId` input. It opens with a profile-style hero: avatar, name (the page's h1), role / status / level tags, email and id, the season XP figures (XP, multiplier, rank) and an overflow menu with adjust progression, unlink, and block or unblock as the last, danger entry. The member's live buffs and debuffs follow (`app-user-buff-chips`). Sections are `app-tabs`: overview (Albion link, Discord roles, achievements via `app-profile-achievements`), combat intel (or the own-standing panel), weapons, progression adjustment (only with `progression.adjust`) and warns (only with `warns.view`, an `app-data-table`). A 404 renders the not-found state; other load failures render the error state with retry.
- `BlockUserDialog` (`block-user-dialog.ts`) confirms a block or unblock. Blocking lists what the member loses (web app, bot) and keeps (Discord), each with a glyph and text, and takes an optional reason (max 500 characters); it calls `POST` / `DELETE api/users/{id}/block`. Nobody sees the action on their own row.

## Invariants

- Variant changes layout only: data and actions stay gated by permission.
- Detail loading rejects non-finite or nonpositive IDs. Progression adjustment requires a reason and at least one adjustment, followed by confirmation.
- The API has no linked-character, join date, attendance, last-seen or warn-count fields on the user list, so the directory does not show them.

## Side Effects

The directory reads `api/users` (list and pill totals), and the create dialog reads `api/admin/discord/members`, `api/albion/guild/roster` and `api/albion/search` before `POST api/users`. The detail page reads the profile, progression, roles, warns, Albion link and intel, and writes progression adjustments, Albion links and Discord role changes.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
