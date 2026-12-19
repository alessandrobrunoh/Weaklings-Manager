# Organigram

## Overview

`app-organigram` (`/organigram`, every signed-in member) shows who runs the guild and whom to ask for what. It sits in the Guild menu. Officers edit the same data on `/admin/organigram` (see the admin README).

## Interface

- The page reads `api/organigram` once and draws a tree:
  - a tally ("12 people · 1 Guild Master · 2 Council") and the title;
  - "I need help with": one chip per member duty (the same duty held by several people is one topic). Picking a chip lights the path from the leadership box to the people who handle it and names them ("Ask Aurik in Treasury"); picking it again clears it;
  - the leadership box: the staff who run no unit, each under their highest role. The top role's holders always stay there, with a gold ring and a crown;
  - one column per logistics unit, joined to the box by connector lines. The card holds the leads, or every member when the unit has none, with "role · duty" under the name. The rest of the team hangs below on a rail, with their duty (else their role).
- `organigram-shared.ts` holds the helpers:
  - the icon set, `logisticsIcon` and `suggestLogisticsIcon` (the icon guessed from a unit name), which the admin page also uses;
  - `unitTone` and `contactsOf`;
  - `helpTopics`, which turns duties into topics;
  - `busHalves`, which decides which halves of the joining line are lit for the picked topic.

## Invariants

- The server already hides blocked members and members who left. The page never shows them and has no edit controls.
- A staff member who also sits in a unit is shown once, in the unit (except the top role).
- Below 48rem the columns stack and the connector lines are hidden; the lit card and person still mark the answer.
- Colour only separates the cards; the name and icon identify a unit. The picked chip is `aria-pressed`, and the answer is a polite live region.

## Side Effects

One `GET api/organigram`; the error state retries it.

## Verification

Run `npx vitest run src/app/features/organigram` from `apps/frontend`.
