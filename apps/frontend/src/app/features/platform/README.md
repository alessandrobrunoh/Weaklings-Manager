# Platform administration

## Overview

This directory contains the control-plane pages (platform console) for the platform hub, platform admins, tenant feature flags, tenants, ranks and tenant details. The shell renders them inside the admin sidebar layout, so no page draws its own navigation. They follow the admin screens of the design: Overview (nsGmS) for the hub, Members & users (RmQh0) for tables, Modules (RJK74) for feature switches and Roles (A6r4H5) for ranks.

## Interface

- `platform.styles.ts` exports `PLATFORM_STYLES`, the shared local classes: stat cards (`pf-stat`), link tiles (`pf-tile`), panels (`pf-panel`), the search + pill filter row (`pf-search`, `pf-chip` with `aria-pressed`), table cell text (`pf-cell-*`, `pf-tag`) and module cards (`pf-module`). Colours, radii and sizes come from the semantic tokens.
- `PlatformSwitch` (`app-platform-switch`) is the kit's on/off switch: a native checkbox with `role="switch"`, a visible or screen-reader-only label, and `checkedChange`.
- `featureIcon(key)` (`platform-feature-icon.ts`) picks a module-card icon by feature key prefix, with a generic fallback.
- `PlatformHub` is the operator landing page: four stat cards (tenants with the guild/alliance split, active, suspended, platform admins) derived from the two list requests it already makes (`—` when a list failed), then three groups of link tiles (Tenants, Access, Configuration), then the `PlatformChristmas` panel. Feature flags are stored per tenant, so their tile opens the tenant list.
- `PlatformChristmas` edits the platform-wide Christmas decoration defaults: a switch to turn them on, preset and intensity selects, and ornament pills to combine. Edits stay local until saved. Ornament, preset and intensity names come from `layout/christmas-settings.ts`.
- `PlatformTenants` lists guild and alliance tenants in a data table (tenant, kind, rank, status, created, row menu). A search box and one row of pills (All, Guilds, Alliances, Suspended, and Provisioning while any tenant is provisioning) filter the rows; each pill shows its count. Tenants are created from a dialog; the row menu suspends or resumes.
- `PlatformTenantDetail` shows one tenant: status and the next action in the entity header (resume when suspended; suspend sits in the overflow menu behind a confirmation), then tabs for the record and display name (two panels), SuperAdmin and rank, the Albion guild link, and feature flags as module cards with switches (loaded the first time that tab opens, with a link to the full flag editor).
- `PlatformFeatureFlags` is the full flag editor for one tenant: one module card per catalog feature with chips for what the rank allows, whether the tenant has its own value and unsaved changes, and a switch. Search, All/Enabled/Disabled pills and a "Changed only" pill filter the cards. Save sits in the header, discard in the overflow menu, and turning any feature off asks for confirmation.
- `PlatformRanks` lists ranks in a table with the modules each unlocks and the default marker; creating a rank and editing its modules (a list of switches) happen in dialogs, and deleting asks for confirmation.
- `PlatformAdmins` lists admins in a data table with their role chip. Access is granted from a dialog opened by the header action; each row menu removes access after a confirmation dialog. The page closes with a panel on what platform admin access allows.

## Invariants

- Hub counts load independently; a failed list leaves its counts unavailable. The stat cards show a skeleton until both requests settle.
- Hub entries only link to routes that exist under `/platform`; the guard is unchanged. Navigation groups carry `data-hub-group`; the seasonal panel sits outside them.
- Tenant pill counts cover every loaded tenant and show an em dash while loading; search and the selected pill filter only the rows.
- Admin assignment trims IDs, avoids duplicate rows, and blocks self-revocation.
- Feature display uses local override, API value, then `false`; tenant state changes are limited to `active` and `suspended`.
- Feature saves send every flag. Save stays disabled until a flag differs from the saved value, and a save that turns a feature off waits for confirmation. A failed save keeps the edits.
- Each tenant detail section saves only its own fields in one PATCH; suspending always asks for confirmation first.

## Side Effects

The pages issue platform tenant/admin/feature/rank/Christmas API requests and show success/error toasts. Initial page loads begin from component constructors.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
