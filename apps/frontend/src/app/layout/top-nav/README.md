# Top nav, profile menu and notifications

## Overview

- `TopNav` (`app-top-nav`):
  - Contains the brand, the primary links, the Guild ▾ menu, the Admin pill, the bell and the profile pill.
  - Below 64rem it collapses to logo + bell + avatar.
  - Inputs: `url` and `layout`, both supplied by the shell.
- `ProfileMenu` (`app-profile-menu`):
  - Profile links, server switching, Add server, the platform console, theme, language and sign out.
  - `extraSections` takes the Guild / Admin groups shown below 64rem.
- `NotificationsPanel` (`app-notifications-panel`): the bell with an unread dot, the inbox dropdown and the permission-gated broadcast dialog.

## Invariants

- Every component uses `OnPush`. Menus close on outside pointerdown and on Escape.
- A tenant switch calls `auth.switchTenant`, then `notifications.reset()`, then navigates to `/dashboard`. It is guarded while busy.
- Sign out reports a failed logout as an error toast; on success it navigates to `/login`.
- Broadcast requires `notifications.broadcast`. The trimmed title and body must be non-empty and at most 120 / 2,000 characters.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
