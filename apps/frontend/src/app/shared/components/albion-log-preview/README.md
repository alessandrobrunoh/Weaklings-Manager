# Albion log preview

## Overview

`app-albion-log-preview` shows, under an import textarea, what a pasted Albion log will import: the detected format, the number of rows ready, every row error and a sample of the parsed rows. The bank log and siphoned imports use it.

## Interface

- Required input: `result: AlbionLogParseResult`, from `parseAlbionLog` in `shared/utils/albion-log-import.ts`.
- Optional inputs: `statusId` (id of the status line, for the textarea's `aria-describedby`), `sampleSize` (default 5) and `errorLimit` (default 20).

## Invariants

- Renders nothing while `result.format` is `null` (empty text).
- Errors are numbered by line for pasted rows and by item for JSON, matching `AlbionLogRow.position`.
- The status line turns red whenever the result cannot be imported (fatal problem, row errors or no rows).

## Side Effects

None; it only renders its input.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`albion-log-preview.spec.ts`, and `shared/utils/albion-log-import.spec.ts` for the parser).
