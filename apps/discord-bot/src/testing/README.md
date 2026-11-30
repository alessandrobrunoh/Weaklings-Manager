# Test harness

## Overview

Fakes and generated tests for the framework and its modules. Nothing here ships in a code path
the bot runs.

## Interface

- `testRouter({ caps, api, tenant?, publicLocale?, modules?, now? })` (`harness.ts`): a router over the real modules with a fake tenant (brand `Iron Wolves`), a fake member client and fake capabilities.
- `FakeActorApi` (`fake-api.ts`): `.on(method, path, response | fn)` with `{param}` segments or a RegExp, `.fail(method, path, status, code?, details?)`, `.calls`, `.writes()`.
- `fakeCapabilities({ permissions, userId, disabled, hidden })` (`fake-caps.ts`): a member document built from `contracts/bot-commands.json` the way the backend builds it.
- `fakeCommand`, `fakeUserMenu`, `fakeMessageMenu`, `fakeButton`, `fakeSelect`, `fakeModal` (`fake-interaction.ts`): interactions that record every answer (`.responses`, `.of(kind)`, `.last()`) and every DM (`.dms`).
- `assertGolden(import.meta.url, name, value)` (`golden.ts`): compares with `__golden__/{name}.json` next to the test's source; `UPDATE_GOLDEN=1 npm test` rewrites them.

## Invariants

- `permission-matrix.test.ts` runs every guarded command, subcommand, menu entry and component as a member without permissions: private denied notice, no writes, and no request at all for a `perm` rule.
- `catalogue.test.ts` compares every framework rule and module with the backend catalogue snapshot.
- `boundaries.test.ts` keeps modules on the member client and free of guild names and legacy embeds.

## Side Effects

- `assertGolden` writes snapshot files only with `UPDATE_GOLDEN=1`.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot`.
