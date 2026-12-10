# Combat UI

## Overview

Small presentation primitives shared by the combat and discipline pages (battles, fights, tests, siphoned, warns). The design has no screens for these pages, so they borrow the kit's "Cards & rows" card and the Admin · Finance chart card; these components keep that look in one place.

## Interface

- `app-combat-panel` (`CombatPanel`): a content card (surface, panel radius, 24px padding) with an optional 18/700 title and muted hint. Inputs: `heading`, `hint`, `level` (`2 | 3`, default 2), `headingId` (otherwise generated), `flush` (no body padding, for edge-to-edge tables). Slots: `[panelActions]` beside the title, default content for the body.
- `app-combat-back-link` (`CombatBackLink`): the quiet "‹ List" link above a detail page's entity header. Inputs: required `link` (router commands) and `label` (translated).

## Invariants

- A titled panel is a `section` labelled by its heading; an untitled panel is a plain padded surface with no landmark name.
- Styling is token driven only (`--color-surface`, `--radius-panels`, `--ui-text-card`…), so the panels follow the global theme.
- Tables that are the main content of a section sit on the page background with a section title above them (like Officer · Members), not inside a panel.

## Side Effects

None.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
