# Combat test timelines

## Overview

This submodule contains pure timeline calculation helpers and the editor, cast table, spell library, and selected-cast inspector for combat-test scenarios.

## Interface

- `TimelineEditor` accepts scenario/timing metadata and emits cast create/move/remove/select and run-requested events.
- `TimelineEditor` draws a text legend above the lanes (foreign spell, unknown spell, no targets, HP bands, damage, healing, death, cooldown). Each clip carries its cast time and a tooltip with its full label.
- `CastTable`, `TimelineSpellLibrary`, and `TimelineInspector` accept scenario or selection data and emit edits, selections, drag events, close, and build/weapon requests. The library and inspector are raised side blocks (`surface-2`) inside the Timeline card; the inspector's delete is a danger button.
- Every field uses the shared custom controls, never native form controls: `app-select` for caster and attacker style (a choice group in the inspector), `app-searchable-select` for the slot-grouped spell list and the multi-target picker, `app-checkbox` for per-unit targets and the "show results" toggle. The selected spell and caster live in the cast, so fetched ability options arriving later never drop the selection.
- `scenario-timeline.ts` exports unit expansion, snapping, coordinate conversion, lane construction, result lookup, HP replay, and cast/land-time helpers.

## Invariants

- Cast times are clamped to zero and snapped to tenths; normalized casts sort target IDs and default attacker style to melee.
- Timeline duration is at least 10 seconds and extends beyond relevant cast/landing/death/drag times.
- HP replay floors displayed HP at zero and flags a mismatch when replayed final HP differs from reported remaining HP by more than one.

## Side Effects

Components communicate edits through outputs. The editor maintains local UI/drag state and handles document pointer events; spell drag-and-drop transfers a JSON payload as `text/plain`.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The source scan stayed within 50 KB; several larger files were read in selected excerpts under the 300-line cap.
