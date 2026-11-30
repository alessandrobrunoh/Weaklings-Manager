# Audit module

## Overview

The audit module exposes an audit-log listing endpoint and service operations for listing and writing audit rows.

## Interface

- `GET /` (documented as `GET /api/audit`) requires `Permission::AuditView` and returns filtered, paginated audit items.
- `AuditService::list` accepts pagination, action/entity/user filters, action search, and sort/order parameters.
- `AuditService::log` accepts an action, optional entity type/ID, optional user ID, and optional JSON details.
- The `audit_logs` entity stores the action and timestamp with optional entity, split, user, and details fields.

## Invariants

- Blank action and entity-type filters are ignored; nonblank values are trimmed and matched exactly. Search is a case-insensitive substring of `action`; entity and user IDs match exactly.
- Sort keys are restricted to `created_at`, `action`, `entity_type`, and `user_id`; `id` is a secondary sort key in the selected direction.
- `split_id` uses integer `details.split_id` when present, otherwise `entity_id` only when `entity_type` is exactly `SPLIT`.
- The User relation uses `ON DELETE SET NULL`.
- The directory also contains a middleware source file, but the module entrypoint does not declare it; its visible implementation does not persist audit rows.

## Side Effects

Listing reads counts and the selected database page. `AuditService::log` inserts a row, then `AuditService::announce` posts it to Discord when the bot token and a channel are configured. The payloads live in `discord.rs` (Components V2, built with `crate::discord_ui`, in the server language of `guild_settings.discord_locale`):

- the audit-log channel gets one readable line per action, with the time and the action key as small text; it pings nobody;
- for a `TRANSACTION` row, the transaction channel gets a movement line, or, for `WITHDRAW_REQUESTED`, a review card whose Approve and Reject buttons carry `v1:bank:approve:{id}` and `v1:bank:reject:{id}` for the bot.

Discord failures are logged and never reach the caller.

## Verification

From the repository root, run `cargo test -p backend-identity`.
