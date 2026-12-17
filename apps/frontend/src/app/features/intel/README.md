# Intelligence

## Overview

Intel is one section with eight tabs. Each tab answers one question about the guild's fights, and each statistic lives on exactly one tab. `IntelShell` owns the page header, the tabs and the shared period. Each tab is a child route of `/intel`. The Battles page (`/battles`) is still the place to browse battle boards. Intel's Fights tab is the analysis view of the same stored fights.

| Route | Page | Answers | Endpoint | Permission |
| --- | --- | --- | --- | --- |
| `/intel` | `IntelOverviewPage` | How are we doing and what changed since the previous period? Shows the weekly trend, the outcome split, the change list, the most-fought opponents, recent fights and data coverage. | `GET /api/intel/overview` | `intel.view` |
| `/intel/fights` | `IntelFightsPage` | What wins and loses a fight? Shows the record per week, the fame-balance histogram, the record by size, numbers, gear gap, first blood, healers lost or killed, boards and length, the win factors, kills by minute, and the full fight table. A filter bar (in the URL, see `intel-fight-filters.ts`) narrows the KPIs, charts and table: search over enemy guilds, alliances, event and comp; outcome; comp; event link; a member (sent as `participant`, so the server keeps that member's fights); and behind "More filters" our and enemy player counts, K/D and our average IP. Kills by minute and win factors stay over the whole period. | `GET /api/intel/fights` | `intel.view` (silver only with `intel.report.view`; members may pick only themselves) |
| `/intel/mass` | `IntelMassPage` | When do we play, how many come, and who? Shows the weekday × hour punchcard, fights by weekday and hour, turnout per fight and per week, session length, fights per session, sessions, presence ranking, regularity, fighting pairs, member × hour punchcard, members table and members who never showed. | `GET /api/intel/mass` | `intel.view` (members see only themselves; `intel.report.view` sees everyone) |
| `/intel/players` | `IntelPlayersPage` | How is each member doing (combat or lifetime production)? With the whole roster it adds squad charts and leaderboards, or guild production charts, and a filter row (guild rank `rank`, main role `main_role`, `min_fights`, still in the guild `active`; in the URL) that narrows both the table and the charts. Officers also see event operations (`GuildOperations`). | `GET /api/intel/roster` | `intel.view` (members see only themselves; `intel.report.view` sees everyone) |
| `/intel/players/:userId` | `IntelPlayerDetailPage` | One member's trend, weapons, gear and output per fight, record by role, weekday and hour, teammates, victims, killers, roles, builds, comps and lifetime stats. | `GET /api/intel/roster/:userId` | own page with `intel.view`; any member with `intel.report.view` |
| `/intel/comps` | `IntelCompsPage` | Which comps do well, against whom, and how are they built? Covers healer edge, tanks fielded, and role mix in wins against defeats. | `GET /api/intel/comps` | `intel.view` |
| `/intel/opponents` | `Opponents` | Who do we face and what do they field? Rivals is the default view and the only one with charts. Guilds and Players need `intel.opponents.view`; Scouted comps and Matchups need `intel.view`. | `GET /api/intel/rivals`, enemies API | see left |
| `/intel/killboard` | `IntelKillboardPage` | Who kills, who dies, with what, and at what gear gap? Officers with `intel.opponents.view` also get enemy names and the kill ledger (`IntelKillersPanel`). | `GET /api/intel/killboard` | `intel.view` |
| `/intel/alliance` | `IntelAlliancePage` | How much does each guild of our side weigh, and do we win more together? | `GET /api/intel/alliance` | `intel.view` |
| `/intel/opponents/guilds/:id`, `/intel/opponents/players/:id` | enemy dossiers | One enemy guild or player | enemies API | `intel.opponents.view` |
| `/intel/opponents/scouts/:scoutId` | `IntelDetailPage` | One scouted composition: edit, similar, counters | scouts API | `intel.view` |

`/intel/fights` used to redirect to `/battles`. It now opens the Intel Fights tab. Every endpoint is computed from stored fights, battles, kills and player rows only; nothing calls the Albion API on request.

## Layout

Intel has no screens of its own in the design. It borrows the patterns of the designed officer and admin pages so it reads like the rest of the app.

- Every tab opens with a toolbar holding the period selector: a segmented control, with a custom range picked through `app-date-input`. On Players, the toolbar also holds the Combat / Production switch. Opponents switches its five views with a segmented control under the shell's underline tabs, and its Rivals view brings its own period toolbar.
- Key figures are stat cards (`IntelStats`).
- Sections have a 22px title. Cards have an 18px title and a one-line description (`i-card__hint`) saying what the card shows. Every chart and leaderboard has one.
- Charts go through `IntelChartCard`, and rankings go through `IntelRankCard`, so titles, descriptions and empty states read the same everywhere.
- Short lists are hairline rows. Long or wide lists use `app-data-table`, with a comparator on every sortable column so numbers sort numerically.
- Weapons show their Albion icon beside the name. Roles use `app-role-tag`, or role colours in charts.
- Form controls are the shared custom components (`app-searchable-select`, `app-checkbox`, `app-date-input`). There are no native selects, checkboxes or date inputs.

## Interface

- `intel-ui.css` is the feature's page vocabulary (`i-page`, `i-toolbar`, `i-section`, `i-card`, `i-grid`, `i-rows`/`i-row`, `i-table`, `i-callout`, `i-weapon`, ...). Each Intel component loads it through `styleUrls`, and it is built only from semantic tokens.
- `IntelResource<T>` (`intel-resource.ts`) loads one endpoint for the current period. It exposes `data`, `loading` and `failed` signals and `reload()`, and it drops responses that are not for the latest request. Create it in a field initializer.
- `IntelChartCard` (`app-intel-chart-card`) is a titled card with its description and an `app-chart` (with its table twin), or a quiet empty line. `wide` spans two grid columns and `full` spans every column.
- `IntelRankCard` (`app-intel-rank-card`) is a titled leaderboard of `IntelRankRow`s. Each row has an optional weapon icon, link, second line and share bar (`sharesOf`).
- `intel-charts.ts` holds the chart builders. Each one returns an ECharts option plus a table twin:
  - `buildTrendChart`, `buildRhythmChart` and `buildRoleMixChart`.
  - The generic `buildBarChart` (grouped, stacked, horizontal, diverging), `buildRecordChart` (wins, defeats and draws stacked, win rate in the tooltip), `buildScatterChart`, `buildLineChart` and `buildPieChart`.
  - `intelColors` maps wins, defeats and draws onto the validated palette.
- `intel-insights.ts` holds the pure helpers:
  - `recordOf` and `bucketRecords` compute the record per group.
  - The bucket functions cover size, numbers, gear gap, fame, boards, losses and duration.
  - `weekKey` and `weeklyRecords` group by week. `mean`, `sumOf` and `topBy` aggregate.
  - `compareBy` builds data-table comparators.
- `IntelRhythm` and `IntelWinFactors` (`intel-patterns.ts`) are the punchcard and the win-factor table, used by Mass and Fights. The punchcard is a scatter chart: dots are sized by fight count. The runtime registers no heatmap.
- `IntelPeriodState` (provided by the shell and by the player detail page) holds the selected period and mirrors it to the URL as `period` or `from`/`to`. `IntelPeriod` is the selector. Pages react to `IntelPeriodState.query`.
- `IntelFormat` formats numbers, dates and Albion ids. Missing values render as an em dash.
- `OutcomeChip` renders a fight outcome as icon plus word. `unknown` is neutral, never a loss.
- `IntelRivalsPanel`, `ScoutLibrary` and `MatchupMatrix` are the member-visible views embedded in `Opponents`. `IntelKillersPanel` is embedded in the Kills & deaths tab.

## Invariants

- Rates are `null` when their denominator is empty, and the UI shows an em dash, not `0%`.
- Colour is never the only signal:
  - Toned stat values have their state in the label or hint.
  - Deltas carry an arrow plus a screen-reader word.
  - Kill counts sit in columns named for their side.
  - Every chart has a table twin.
- Fights with an unknown outcome are left out of the win rate.
- The estimated silver lost is withheld by the backend without `intel.report.view`, so the KPI is simply absent for members.
- Mass and Players show a member only their own row without `intel.report.view`, and the squad charts appear only with the whole roster. Kills & deaths returns enemy names only with `intel.opponents.view`.
- The Players table searches the Discord name and the linked Albion character together. The Rivals and Mass tables also search the alliance and the Albion name.
- Pages ignore a response that is not for the latest request, so switching the period quickly cannot show stale numbers.
- Opponents loads the guild and player dossiers lazily, the first time their view opens. Its guild filter searches enemy guilds on the server after a 250 ms pause and keeps the chosen guild listed.
- Dossier pages use route-bound string IDs. Invalid numeric IDs clear the dossier and stop loading. A 404 leaves it empty without setting the general failure state.
- Scout editing requires `intel.edit` in both edit-start and save paths.

## Side Effects

Pages call `IntelService` and `EnemiesService`, navigate to related destinations, and may show error or success toasts. Period changes rewrite the page URL in place.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
