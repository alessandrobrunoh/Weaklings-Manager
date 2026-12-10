# Shared components

## Overview

This intermediate directory groups reusable presentation components; each child directory owns its own Angular selector and component contract.

## Interface

Child boundaries: [ability bar](ability-bar/README.md), [Albion log preview](albion-log-preview/README.md), [Albion link gate](albion-link-gate/README.md), [avatar](avatar/README.md), [buff chips](buff-chips/README.md), [chart](chart/README.md), [choice group](choice-group/README.md), [data table](data-table/README.md), [dialog](dialog/README.md), [empty state](empty-state/README.md), [entity header](entity-header/README.md), [filter bar](filter-bar/README.md), [equipment grid](equipment-grid/README.md), [error state](error-state/README.md), [icon](icon/README.md), [loading](loading/README.md), [loadout editor](loadout-editor/README.md), [loadout view](loadout-view/README.md), [menu](menu/README.md), [meter](meter/README.md), [ownership scope toggle](ownership-scope-toggle/README.md), [page header](page-header/README.md), [page stack](page-stack/README.md), [profile achievements](profile-achievements/README.md), [role tag](role-tag/README.md), [search dialog](search-dialog/README.md), [searchable select](searchable-select/README.md), [stat card](stat-card/README.md), [status chip](status-chip/README.md), [summary band](summary-band/README.md), [version diff list](version-diff-list/README.md), [version switcher](version-switcher/README.md), [tabs](tabs/README.md), [weapon icon](weapon-icon/README.md), [weapon roster](weapon-roster/README.md), and [Weaklings logo](weaklings-logo/README.md).

## Kit primitives

Visual rules and the class vocabulary live in the repository `DESIGN.md`; styles are global in `src/styles.css`. Additive APIs from the redesign:

- `app-tabs` `variant="pill"`: rounded track with a filled active pill (guild-style sub-page tabs); counts render amber.
- `app-dialog` `tone="neutral|danger|success|info"`: tints the 44px header icon box; use `danger` for destructive confirmations.
- `app-icon`: lucide set extended (house, wallet, layers, landmark, heart-pulse, hourglass, timer, backpack, map-pin, building, warehouse, image, user-search, lock-open, badge-check, triangle-alert, arrow-down-to-line, arrow-up-right, send, lightbulb, and more; see `IconName`).
- CSS-only primitives (no component): `.switch`, `.segmented`, `.filter-chip`, `.count-badge`, `.banner`, `.menu-panel` / `.menu-item`, `.nav-link`, `.nav-pill`, `.role-pill--*`, `.table-card`, `.btn--loading`.

## Invariants

No direct source or symbols are defined at this directory level. Component inputs, outputs, accessibility behavior, and rendering rules are owned by the child boundaries.

## Side Effects

This directory contains no direct implementation. Runtime effects, where present, belong to individual components.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
