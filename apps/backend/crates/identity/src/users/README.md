# Users module

## Overview

The users module provides profiles, metrics, user listing, Albion identity linking, declared weapons, and Discord-role synchronization. Identity, display-name resolution, roles, and weapons have separate implementation boundaries.

## Interface

The router documents APIs under `/api/users`: caller profile/metrics; user list/create/detail; and role list/assign/remove operations. Role assignment requires `roles.manage`.

Member weapons (`GET`/`PUT /api/users/me/weapons` and `/api/users/{user_id}/weapons`) are served by `backend_combat::user_weapons` and merged into this router by the app registry, because validating a key needs the item catalog and the catalog crate depends on this one. The rows, DTOs and lookups live here in `weapons.rs`: one `user_weapons` row per member and `weapon:{BASE}` key, with a declared level (`main`, `basic`, shown as "Base") and/or an officer lock and/or an officer certification (`certified`, `certified_by_user_id`, `certified_at`). A row with none of the three is never stored. The retired `good` level was migrated to `basic` and is still accepted on input as `basic`.

`GET /api/users` filters on `username`, `roles` (comma-separated, any of them; the older single `role` still works), `status` (`in_guild`, `left`, or everyone by default), `blocked` and `trial` (members on an active trial), and sorts on `username`, `role`, `left_at`, `trial_ends_at` or, with stats, `fights`, `fight_attendance`, `event_attendance`, `kills`, `deaths`, `kd`, `kill_fame`, `avg_ip`, `last_fight` (members without a figure last). `stats=true` attaches `MemberActivity` (`activity.rs`) over `period=7d|30d|90d|all` or `from`/`to` (default 30 days): events scheduled in the window (cancelled ones excluded) and those the member signed up for; fights with a computed rollup (the Intel roster's attendance base) and those the member's linked character fought in; kills, deaths, K/D, kill fame, average item power and last fight from our side's battle lines. Identity cannot depend on the intel crate, so this is a small re-implementation of the roster's matching (linked player id, else the lowercased name). Username/role/id sorts page in SQL; the others load the filtered list, decorate and page it in memory.

Key types include `UserProfile`, `MemberActivity`, `UserMetrics`, `CreateUserRequest`, and `UserRolesView`.

## Invariants

- A member can be blocked from the manager (`POST`/`DELETE /api/users/{user_id}/block`, `roles.manage`). Blocking sets `users.blocked_at/blocked_by/blocked_reason` and is audited (`USER_BLOCK`, `USER_UNBLOCK`); enforcement lives in `auth/rbac.rs` (see the auth README). Nothing changes on Discord. Self, the tenant owner, platform admins and higher-priority roles cannot be blocked. `UserProfile.blocked*` and the `blocked` list filter are only honoured for `roles.manage` viewers.
- `UserProfile.active` is always reported; `left_at`/`left_reason` only while the member is out. `trial_started_at`/`trial_ends_at` and the `trial` filter and sort reach only `applications.manage` or `roles.manage` holders (a trial sort from anyone else is `403`). `stats=true` and every stats sort need `intel.report.view` (`403` otherwise).
- User email and optional Discord ID are unique. Discord snowflake is the stable identity: email can claim only a row without a Discord ID, only when Discord marked it verified (login drops an unverified one), and a missing, unverified or colliding address gets a generated `<discord_id>@discord.invalid` placeholder.
- `UserProfile.email` is returned only for the caller's own row and to `users.create`/`roles.manage` holders (tenant owner and platform admins included); `GET /api/users` has no email filter.
- Display names prefer the linked Albion character name, then the stored username; missing user rows resolve to `"Unknown"`.
- Members' Destiny Board levels are not stored; declared weapons (`user_weapons`) are the only member-skill data.
- A member cannot declare a weapon an officer locked for them, and replacing their own weapons never changes or deletes locked rows. Managing another member's weapons (which can clear locks) always needs `users.weapons.manage`, even for the caller's own rows.
- Certifying a weapon (`PUT /api/users/{user_id}/weapons/certification`) needs `users.weapons.certify` (granted to Officer and Admin, and to `users.weapons.manage` holders, by the migration). Only the tenant owner and platform admins may certify themselves. A locked weapon cannot be certified, locking a certified weapon withdraws the certification, and neither weapons replace deletes a certified row. An undeclared certified weapon counts as Base. Certify and withdraw are audited (`USER_WEAPON_CERTIFIED`, `USER_WEAPON_UNCERTIFIED`).
- Role assignment/removal rejects the generic staff role and roles without a Discord link. Editors who do not bypass priority (`UserContext::bypasses_priority`: platform admins and the tenant owner) cannot act on higher-priority roles than their own highest named-role priority.
- The generic staff role is derived from held, linked roles marked `grants_staff`.
- A member who is no longer in the Discord server is marked as left by `identity::mark_left` (`active=false`, `left_at`/`left_reason`, no Discord roles, the fallback role cached). Three paths reach it: the bot's leave event (`POST /api/members/left`, reason `left`), and reading or removing the roles of a member Discord reports as gone (reason `absent_on_check`). Removing a role from a departed member succeeds and clears it; adding one is refused. `UserRolesView.in_guild` says whether the member was found. `mark_left` is idempotent and respects the `member_event_at` guard, so a late leave never undoes a newer join.

## Side Effects

`create_linked_member` inserts a user and Albion link in a database transaction. Role add/remove calls the Discord API, reconciles the derived staff role, refreshes cached highest role, and attempts an audit log (`USER_ROLE_REMOVE` records `in_guild`). Role listing queries Discord for held role IDs, refreshes the cached highest role, and marks a missing member as left.

## Verification

From the repository root, run `cargo test -p backend-identity`.
