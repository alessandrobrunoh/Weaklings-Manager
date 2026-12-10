# Weapon roster

## Overview

`app-weapon-roster` is the "My weapons" card: the whole weapon catalog at once, grouped by family, where a member marks each weapon None / Base / Main with one click (`basic` on the wire is labelled "Base"). Officers can additionally certify a weapon ("I vouch this member plays it") and lock one ("this member must not play it"). It loads and saves through the API itself so the profile (Weapons tab, `/profile?tab=weapons`) and the admin member page share one implementation. It is the only member-skill system. There is no "add weapon" step: a weapon is declared by giving it a level and removed by choosing None.

## Interface

- Inputs: `mode` (`self` | `manage`, default `self`), `userId` (member to load in `manage` mode), `editable` (default `true`), `canCertify` (default `false`, `manage` mode only). There are no outputs.
- `self` talks to `api/users/me/weapons`; `manage` talks to `api/users/{id}/weapons` and, with `editable`, adds a per-weapon Lock toggle (also for a weapon the member never declared).
- `canCertify` adds a per-weapon Certify toggle that calls `PUT api/users/{id}/weapons/certification` at once. The member page passes it for holders of `users.weapons.certify`, never for an officer's own profile; the guild owner and platform admins may certify themselves.
- The catalog comes from `AlbionCatalogService` (`api/openalbion/catalog`). Pure helpers (request bodies, catalog/declaration merge, certification merge, filtering, family grouping, level summary, unsaved-change count, seat fit, bench ordering, build grouping) live in `shared/data/user-weapons.ts`; the family classifier is `shared/data/albion-weapon-families.ts`.

## Layout

- Header with the Main / Base / Certified counts (always shown, zeros included) and a locked count, as chips using the same tones as the event bench.
- A legend under the header explains None, Base, Main, Certified and Locked in one line each, with the same swatches the rows use.
- Filter bar: name search, family and level `app-select`s (level:all, declared, main, base, certified, not declared, plus locked for officers or when something is locked) and a "Declared only" toggle (`aria-pressed`). A result count ("Showing 12 of 140 weapons", polite live region), "Clear filters", and "Collapse all" / "Expand all" sit under it.
- Weapons grouped by family (collapsible, each header shows declared/total; a certified weapon counts as declared), alphabetical inside a group so changing a level never moves a row. One row per weapon: icon tile (generic icon if the render is missing), name, "Certified by {officer}" when certified, a radio group None / Base / Main, and in manage mode a Certify toggle and a lock icon button. Rows are one column on a phone and auto-fill into columns on wide screens; below 30rem of group width the radio group takes its own full-width line.
- Empty states: catalog unavailable, a read-only view with nothing declared, and "no weapons match" with a Clear filters button.
- A sticky bar at the bottom of the card appears while there are unsaved changes: "Unsaved changes: N", Discard and Save.

## Invariants

- Save model: the list API only replaces the whole list (`PUT`), so there is no per-weapon save for levels and locks. Clicks edit a draft; the sticky bar saves or discards all changes. Only declared or locked weapons are sent; a weapon set to None without a lock is dropped from the request.
- Certification is server-owned and never part of a list save. The Certify toggle saves at once and takes only that weapon's certification from the answer, so unsaved level and lock edits survive it. A certified weapon stays in the list even when its level is None.
- A locked weapon cannot be certified (the toggle is disabled); locking a certified weapon and saving withdraws the certification on the server.
- A read-only view (`editable` false and `canCertify` false) starts filtered to declared weapons, because the rest are all "none". A certifier sees every weapon, since any weapon can be certified.
- Changing a filter expands every group, so a collapsed group never hides results.
- A weapon locked by an officer shows a lock icon and "Locked by an officer" on a tinted row with a dashed border; a member cannot change it and never sends it.
- Levels are a `role="radiogroup"` (labelled "Level for {weapon}") of `role="radio"` buttons with `aria-checked` and a roving tabindex: Tab reaches the checked level, arrow keys, Home and End move and select. A locked or read-only row sets `aria-disabled` on the group and disables its buttons. No native radio inputs; a declared weapon is marked by a check mark, a bold name and a tinted row as well as the level tone, and a certified one by a shield icon and text, never colour alone. Targets are at least 32px (36px on a phone). Focus is shown with a 2px primary outline.
- The lock and certify toggles are buttons with `aria-pressed` and an `aria-label` naming the weapon.
- Saving, discarding and certifying are announced through a polite live region.
- Only design tokens (`--color-*`, `--radius-*`, `--motion-fast`) are used, so light and dark themes follow the app.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
