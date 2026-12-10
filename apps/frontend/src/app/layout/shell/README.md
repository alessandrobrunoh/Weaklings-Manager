# Application shell

## Overview

`app-shell` wraps every authenticated page:

- The top nav.
- A centred 1440px content column holding the keyed router outlet.
- Guild tabs on Guild pages.
- The 260px console sidebar for the admin and platform consoles; below 64rem it becomes a drawer.
- The mobile bottom nav and the toast stack.
- When a tenant exists, the Albion link gate.
- The Christmas decorations and greetings.

## Interface

The layout comes from `shellLayoutFor(url, NavAccess.canUseAdminNav())`, recomputed on each `NavigationEnd`.

## Invariants

- The router outlet sits in one place for every layout, so changing chrome never rebuilds the page.
- The outlet is keyed on a tenant epoch. A tenant switch that lands on the same URL (`NavigationSkipped`) recreates the page.
- `main.workspace-main` is the scroll container and resets to the top on navigation. The Christmas engine relies on the `.workspace-main` / `.workspace-main__inner` class names.
- Escape closes the console drawer.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
