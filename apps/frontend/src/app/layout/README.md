# Application layout

## Overview

This directory defines the navigation data and composes the top-nav shell: [shell](shell/README.md), [top nav](top-nav/README.md) (bell, profile menu), `guild-tabs/`, `admin-sidebar/` (admin and platform consoles), `bottom-nav/` and `toasts/`.

## Interface

- `nav.ts` is the single source of nav targets:
  - Lists: `PRIMARY_NAV_SECTIONS` (top-nav links), `GUILD_NAV_SECTIONS` (Guild menu; its first group is also the guild tabs), `SYSTEM_NAV_SECTIONS` (Admin pill and platform console), `MOBILE_NAV_SECTIONS` (bottom nav), `PROFILE_MENU_ITEMS`, `ADMIN_NAV_SECTIONS`, `PLATFORM_NAV_SECTIONS`, `ADMIN_PANELS`.
  - Helpers: `shellLayoutFor`, `isNavItemActive` and `filterNavSections`.
- `NavAccess` applies the session's permissions, features, platform role and tenant kind.
- `NavCounts` holds the "needs action" counters (pending splits, requested withdrawals, open regears). The top nav refreshes them on navigation, throttled to 60s.

## Invariants

- URL helpers strip the query and fragment.
- Filtering applies permissions (OR), platform-admin status, tenant kind and feature keys, and drops empty sections.
- Counts are fetched only when the session holds the gating permission.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
