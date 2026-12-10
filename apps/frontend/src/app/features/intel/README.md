# Intelligence

## Overview

Intel is one section with five tabs, each answering one question about the guild's fights. `IntelShell` owns the page header, the tabs and the shared period; each tab is a child route of `/intel`. The fight list itself is `/battles`.

| Route | Page | Answers | Permission |
| --- | --- | --- | --- |
| `/intel` | `IntelOverviewPage` | How are we doing, what changed since the previous period, when do we fight, and what makes us win? | `intel.view` |
| `/intel/players` | `IntelPlayersPage` | How is each member doing (combat or lifetime production)? Officers also see event operations (`GuildOperations`). | `intel.view` (members see only themselves; `intel.report.view` sees everyone) |
| `/intel/players/:userId` | `IntelPlayerDetailPage` | One member's trend, fights, weapons, roles, builds, comps, who kills them and lifetime stats | own page with `intel.view`; any member with `intel.report.view` |
| `/intel/comps` | `IntelCompsPage` | Which comps do well, against whom, and how are they built? | `intel.view` |
| `/intel/opponents` | `Opponents` | Who do we face, who kills us and whom we kill? Guilds, Players and Killers need `intel.opponents.view`; Scouted comps and Matchups need `intel.view` | see left |
| `/intel/alliance` | `IntelAlliancePage` | How much does each guild of our side weigh, and do we win more together? | `intel.view` |
| `/intel/opponents/guilds/:id`, `/intel/opponents/players/:id` | enemy dossiers | One enemy guild or player | `intel.opponents.view` |
| `/intel/opponents/scouts/:scoutId` | `IntelDetailPage` | One scouted composition: edit, similar, counters | `intel.view` |

## Layout

Intel has no screens of its own in the design; it borrows the patterns of the designed officer and admin pages so it reads like the rest of the app.

- Every tab opens with a toolbar: the period selector (segmented control, as on Admin · Finance) and, on Players, the Combat / Production switch. Opponents switches its five views with a segmented control under the shell's underline tabs.
- Key figures are stat cards (`IntelStats`, Finance / Splits style: 14px label, 28px figure, hint and an optional delta against the previous period).
- Content sits in cards with an 18px title and a quiet hint; longer lists get a 22px section title with the card below it (Recent fights, Sessions, Roster, Battle history), and an "All fights →" link beside the title where there is more elsewhere.
- Short lists are hairline rows (label left, figure right, as in Finance's Money in / Money out); long or wide ones are tables inside a card that scroll inside themselves. Member lists use `app-data-table` with avatars, role tags and weapon icons, as on Officer · Members.
- Weapons show their Albion icon (`app-weapon-icon`, render CDN) beside the name; roles use `app-role-tag` when the role is a known build role.
- Detail pages (member, enemy guild, enemy player, scout) have a back link above `app-page-header`, then stat cards and cards. Scout editing keeps one primary action (Save) beside a ghost Cancel; Edit is a soft button.

## Interface

- `intel-ui.css` is the feature's page vocabulary (`i-page`, `i-toolbar`, `i-section`, `i-card`, `i-rows`/`i-row`, `i-table`, `i-callout`, `i-weapon`, ...), loaded by each Intel component through `styleUrls` and built only from semantic tokens.
- `IntelStats` (`app-intel-stats`) renders stat cards from `IntelStatItem[]`; `dossierStats` builds the four cards shared by the enemy dossiers.
- `IntelPeriodState` (provided by the shell and by the player detail page) holds the selected period and mirrors it to the URL as `period` or `from`/`to`. `IntelPeriod` is the selector. Pages react to `IntelPeriodState.query`.
- `IntelFormat` formats numbers, dates and Albion ids; missing values render as an em dash.
- `OutcomeChip` renders a fight outcome as icon plus word. `unknown` is neutral, never a loss.
- `intel-charts.ts` builds the weekly trend chart and its table twin.
- `ScoutLibrary` and `MatchupMatrix` are the two member-visible views embedded in `Opponents`.

## Invariants

- Rates are `null` when their denominator is empty; the UI shows an em dash, not `0%`.
- Colour is never the only signal: toned stat values have their state in the label or hint, deltas carry an arrow plus a screen-reader word, and kill counts sit in columns named for their side.
- Fights with an unknown outcome are left out of the win rate.
- The estimated silver lost is withheld by the backend without `intel.report.view`, so the KPI is simply absent for members.
- Pages ignore a response that is not for the latest request, so switching the period quickly cannot show stale numbers.
- Dossier pages use route-bound string IDs. Invalid numeric IDs clear the dossier and stop loading; a 404 leaves it empty without setting the general failure state.
- Scout editing requires `intel.edit` in both edit-start and save paths.

## Side Effects

Pages call `IntelService` and `EnemiesService`, navigate to related destinations, and may show error or success toasts. Period changes rewrite the page URL in place.

## Verification

Run `npm test --prefix apps/frontend` from the repository root.
