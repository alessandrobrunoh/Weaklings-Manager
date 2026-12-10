import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { EChartsOption } from 'echarts';

import type {
  AttackerStyle,
  BuildDetail,
  BuildItemSlot,
  BuildSlot,
  BuildSummary,
  CompDetail,
  CompSummary,
  OpenAlbionItem,
  OpenAlbionItemAbilities,
  PaginatedData,
  RunDetail,
  RunSummary,
  ScenarioDeclaredCast,
  ScenarioDefinition,
  ScenarioDetail,
  ScenarioSide,
  ScenarioUnitGroup,
  UpdateScenarioRequest,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { ThemeService } from '../../core/services/theme.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { CombatBackLink } from '../battles/combat-ui/combat-back-link';
import { CombatPanel } from '../battles/combat-ui/combat-panel';
import {
  type AbilitySlotView,
  abilityCatalogKey,
  abilityKeyForItem,
  abilitySlotsFor,
} from '../../shared/data/albion-abilities';
import {
  albionCombatIconUrl,
  deduplicateAlbionCombatCatalog,
} from '../../shared/data/albion-equipment-catalog';
import { AlbionAbilitiesService } from '../../shared/services/albion-abilities.service';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { Chart, type ChartTableRow } from '../../shared/components/chart/chart';
import { chartChrome, chartPalette } from '../../shared/components/chart/chart-theme';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import {
  EntityHeader,
  type EntityMenuItem,
} from '../../shared/components/entity-header/entity-header';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchDialog,
  type SearchDialogOption,
} from '../../shared/components/search-dialog/search-dialog';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { Stat, SummaryBand } from '../../shared/components/summary-band/summary-band';
import { VersionSwitcher } from '../../shared/components/version-switcher/version-switcher';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { hpOverTimeSeries } from './hp-timeline';
import { CastTable } from './timeline/cast-table';
import {
  type GroupedSpellOptions,
  groupedSpellOptions,
  matchResolvedCasts,
  normalizeCast,
  normalizeDefinition,
  snapSeconds,
  spellIdsOf,
  unitIdsOf,
} from './timeline/scenario-timeline';
import { TimelineEditor } from './timeline/timeline-editor';
import { TimelineInspector } from './timeline/timeline-inspector';
import { TimelineSpellLibrary } from './timeline/timeline-spell-library';

type EditorTab = 'setup' | 'timeline' | 'results';
/** Which face of the Timeline tab is showing: the visual editor, or the same casts as a table. */
type TimelineView = 'timeline' | 'table';

let groupSeq = 0;

function emptyDefinition(): ScenarioDefinition {
  return { groups: [], casts: [] };
}

/**
 * Maps an ability catalog entry's `slot_type` back to the `BuildSlot` `abilitySlotsFor` needs to
 * pick the right Q/W/E/D/R/F labels. Off-hands, capes and the rest carry no abilities at all
 * (`slot_type` is absent from the catalog for them), so `weapon` is a harmless default there —
 * `abilitySlotsFor` returns nothing for a slot with zero configured active/passive counts anyway.
 */
function buildSlotForAbilities(abilities: OpenAlbionItemAbilities): BuildSlot {
  switch (abilities.slot_type) {
    case 'head':
      return 'head';
    case 'armor':
      return 'armor';
    case 'shoes':
      return 'shoes';
    default:
      return 'weapon';
  }
}

/**
 * Editor for one combat test scenario version: its unit groups, its declared cast timeline, and
 * the results of running it through `POST /api/combat/tests/{id}/run`.
 *
 * Unlike a build or a comp, a test is a scratch document — edits go through `PATCH` in place
 * rather than minting a new version each time (see `combat::models::UpdateScenarioRequest`'s
 * docs). "New version" stays available for deliberately keeping a state around to compare against.
 */
@Component({
  selector: 'app-test-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Chart,
    CombatBackLink,
    CombatPanel,
    Dialog,
    EmptyState,
    ErrorState,
    Icon,
    Loading,
    EntityHeader,
    PageStack,
    SearchDialog,
    Select,
    Stat,
    StatusChip,
    SummaryBand,
    VersionSwitcher,
    Tabs,
    CastTable,
    TimelineEditor,
    TimelineInspector,
    TimelineSpellLibrary,
  ],
  template: `
    @if (loading()) {
      <app-loading [label]="t('common.loading')" />
    } @else if (loadFailed()) {
      <app-error-state
        [message]="t('tests.notFound')"
        [retryLabel]="t('common.retry')"
        (retry)="load(testId())"
      />
    } @else if (scenario(); as current) {
      <app-combat-back-link link="/tests" [label]="t('tests.title')" />
      <app-entity-header
        [title]="current.name"
        [menuItems]="menuItems()"
        [menuLabel]="t('entityHeader.moreActions')"
        (menuSelect)="onMenu($event)"
      >
        @if (current.archived_at) {
          <span entityBadges class="chip chip--neutral">{{ t('tests.archived') }}</span>
        }

        <div entityMeta class="flex flex-wrap items-center gap-x-4 gap-y-1">
          @if (current.versions.length > 1) {
            <app-version-switcher
              [versions]="current.versions"
              [currentId]="current.id"
              [canManage]="canManage()"
              [busy]="saving() || creatingVersion()"
              [label]="t('tests.version')"
              [createLabel]="t('tests.newVersion')"
              [compact]="true"
              (select)="openVersion($event)"
              (create)="createVersion()"
            />
          } @else {
            <span class="mono">v{{ current.version }}</span>
          }
          <span>{{ t('tests.groupsCount', { count: draft().groups.length }) }}</span>
          <span>{{ t('tests.castsCount', { count: draft().casts.length }) }}</span>
        </div>

        <button
          entityPrimary
          type="button"
          class="btn btn--primary"
          [disabled]="running()"
          (click)="runNow()"
        >
          <app-icon name="activity" size="0.875rem" />
          {{ running() ? t('tests.running') : t('tests.run') }}
        </button>
      </app-entity-header>

      <app-page-stack>
        <app-tabs
          [ariaLabel]="t('tests.title')"
          [options]="tabOptions()"
          [active]="activeTab()"
          (activeChange)="switchTab($event)"
        />

        @if (dirty()) {
          <div class="td-banner" role="status">
            <app-icon name="alert" size="1rem" />
            <span class="td-banner__text">{{ t('tests.unsavedChanges') }}</span>
            @if (canManage()) {
              <button type="button" class="btn btn--soft btn--sm" [disabled]="saving()" (click)="saveDefinition()">
                {{ t('tests.saveChanges') }}
              </button>
            }
          </div>
        }

        @switch (activeTab()) {
          @case ('setup') {
            <app-combat-panel [heading]="t('tests.groups')">
              @if (canManage()) {
                <ng-container ngProjectAs="[panelActions]">
                  <button type="button" class="btn btn--soft btn--sm" (click)="openBuildImport()">
                    <app-icon name="search" size="0.75rem" />
                    {{ t('tests.importBuild') }}
                  </button>
                  <button type="button" class="btn btn--soft btn--sm" (click)="openCompImport()">
                    <app-icon name="search" size="0.75rem" />
                    {{ t('tests.importComp') }}
                  </button>
                  <button type="button" class="btn btn--soft btn--sm" (click)="openScoutImport()">
                    <app-icon name="search" size="0.75rem" />
                    {{ t('tests.importScout') }}
                  </button>
                  <button type="button" class="btn btn--soft btn--sm" (click)="addGroup()">
                    <app-icon name="plus" size="0.75rem" />
                    {{ t('tests.addGroup') }}
                  </button>
                </ng-container>
              }
              @if (draft().groups.length === 0) {
                <app-empty-state [message]="t('tests.noGroups')" icon="activity" />
              } @else {
                <div class="overflow-x-auto">
                  <table class="table">
                    <thead>
                      <tr>
                        <th class="text-left">{{ t('tests.weapon') }}</th>
                        <th class="text-left">{{ t('tests.groupId') }}</th>
                        <th class="text-left">{{ t('tests.side') }}</th>
                        <th class="text-left">{{ t('tests.label') }}</th>
                        <th class="text-right">{{ t('tests.count') }}</th>
                        <th class="text-right">{{ t('tests.hitPoints') }}</th>
                        <th class="text-center">{{ t('common.actions') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (group of draft().groups; track group.id + '#' + $index; let i = $index) {
                        <tr>
                          <td>
                            <div class="flex items-center gap-2">
                              @if (group.item_id) {
                                <img
                                  [src]="combatIconFor(group.item_id)"
                                  alt=""
                                  class="td-item-icon"
                                />
                              }
                              <button
                                type="button"
                                class="btn btn--soft btn--sm whitespace-nowrap"
                                [disabled]="!canManage()"
                                (click)="openWeaponPicker(i)"
                              >
                                {{ group.item_id ? t('tests.changeWeapon') : t('tests.pickWeapon') }}
                              </button>
                              @if (group.item_id) {
                                <button
                                  type="button"
                                  class="btn btn--ghost btn--sm whitespace-nowrap"
                                  [disabled]="!canManage()"
                                  (click)="autoFillQwe(i)"
                                >
                                  {{ t('tests.autoFillQwe') }}
                                </button>
                              }
                            </div>
                          </td>
                          <td>
                            <input
                              class="input input--sm font-mono"
                              type="text"
                              [attr.aria-label]="t('tests.groupId')"
                              [value]="group.id"
                              [disabled]="!canManage()"
                              (change)="onGroupIdChange(i, $event)"
                            />
                          </td>
                          <td>
                            <app-select
                              size="sm"
                              [ariaLabel]="t('tests.side')"
                              [options]="sideOptions()"
                              [value]="group.side"
                              [disabled]="!canManage()"
                              (valueChange)="onGroupSideChange(i, $event)"
                            />
                          </td>
                          <td>
                            <input
                              class="input input--sm"
                              type="text"
                              [attr.aria-label]="t('tests.label')"
                              [value]="group.label"
                              [disabled]="!canManage()"
                              (change)="onGroupLabelChange(i, $event)"
                            />
                          </td>
                          <td class="text-right">
                            <input
                              class="input input--sm text-right"
                              type="number"
                              min="1"
                              [attr.aria-label]="t('tests.count')"
                              [value]="group.count ?? 1"
                              [disabled]="!canManage()"
                              (change)="onGroupCountChange(i, $event)"
                            />
                          </td>
                          <td class="text-right">
                            <input
                              class="input input--sm text-right"
                              type="number"
                              min="0"
                              [attr.aria-label]="t('tests.hitPoints')"
                              [value]="group.hit_points ?? 1200"
                              [disabled]="!canManage()"
                              (change)="onGroupHitPointsChange(i, $event)"
                            />
                          </td>
                          <td class="text-center">
                            @if (canManage()) {
                              <button
                                type="button"
                                class="btn btn--ghost btn--sm"
                                [attr.aria-label]="t('common.delete')"
                                (click)="removeGroup(i)"
                              >
                                <app-icon name="close" size="0.75rem" />
                              </button>
                            }
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            </app-combat-panel>
          }

          @case ('timeline') {
            <app-combat-panel [heading]="t('tests.casts')">
              <ng-container ngProjectAs="[panelActions]">
                <app-tabs
                  variant="segmented"
                  [ariaLabel]="t('tests.timeline')"
                  [options]="timelineViewOptions()"
                  [active]="timelineView()"
                  (activeChange)="switchTimelineView($event)"
                />
                @if (canManage()) {
                  <button
                    type="button"
                    class="btn btn--soft btn--sm"
                    [disabled]="draft().groups.length === 0"
                    (click)="addCast()"
                  >
                    <app-icon name="plus" size="0.75rem" />
                    {{ t('tests.addCast') }}
                  </button>
                }
              </ng-container>

              @if (timelineView() === 'table') {
                @if (draft().casts.length === 0) {
                  <app-empty-state [message]="t('tests.noCasts')" icon="activity" />
                } @else {
                  <p class="hint">{{ t('tests.targetsHint') }}</p>
                  <app-cast-table
                    [definition]="draft()"
                    [spellOptionsByGroup]="spellOptionsByGroup()"
                    [unitOptions]="unitOptionsGrouped()"
                    [canManage]="canManage()"
                    [selectedIndex]="selectedCastIndex()"
                    (patched)="onCastPatched($event)"
                    (removed)="removeCast($event)"
                    (selected)="selectedCastIndex.set($event)"
                  />
                }
              } @else {
                <div class="timeline-layout">
                  <app-timeline-spell-library
                    [groups]="draft().groups"
                    [slotsByGroup]="abilitySlotsByGroup()"
                    [canManage]="canManage()"
                    (addRequested)="onLibraryAdd($event)"
                    (dragStarted)="timelineEditor.onLibraryDragStart($event)"
                    (dragEnded)="timelineEditor.onLibraryDragEnd()"
                  />
                  <app-timeline-editor
                    #timelineEditor
                    [definition]="draft()"
                    [knownSpellIdsByGroup]="knownSpellIdsByGroup()"
                    [cooldownsBySpell]="cooldownsBySpell()"
                    [result]="latestRun()?.result ?? null"
                    [staleResult]="resultStale()"
                    [selectedCastIndex]="selectedCastIndex()"
                    [canManage]="canManage()"
                    (castCreated)="onTimelineCastCreated($event)"
                    (castMoved)="onTimelineCastMoved($event)"
                    (castRemoved)="removeCast($event)"
                    (castSelected)="selectedCastIndex.set($event)"
                    (runRequested)="runNow()"
                  />
                  <app-timeline-inspector
                    [cast]="selectedCast()"
                    [castIndex]="selectedCastIndex() ?? 0"
                    [groups]="draft().groups"
                    [casterGroup]="selectedCasterGroup()"
                    [casterBuildName]="selectedCasterBuildName()"
                    [spellOptions]="selectedSpellOptions()"
                    [knownSpellIds]="selectedKnownSpellIds()"
                    [landAt]="selectedLandAt()"
                    [resolved]="selectedResolvedCast()"
                    [canManage]="canManage()"
                    (patched)="onCastPatched($event)"
                    (removed)="removeCast($event)"
                    (buildRequested)="openBuildPickerForCaster()"
                    (weaponRequested)="openWeaponPickerForCaster()"
                    (closed)="selectedCastIndex.set(null)"
                  />
                </div>
              }

              <p class="td-footnote">
                <app-icon name="info" size="0.875rem" />
                {{ t('tests.noGeometryWarning') }}
              </p>
            </app-combat-panel>
          }

          @case ('results') {
            @if (latestRun(); as run) {
              <app-summary-band [ariaLabel]="t('tests.resultsSummary')">
                <app-stat
                  [label]="t('tests.deaths')"
                  [value]="run.result.deaths"
                  [hint]="t('tests.deathsHint')"
                  [tone]="run.result.deaths > 0 ? 'danger' : 'default'"
                />
                <app-stat [label]="t('tests.totalDamage')" [value]="formatAmount(run.result.total_damage_dealt)" />
                <app-stat [label]="t('tests.totalHealing')" [value]="formatAmount(run.result.total_healing_done)" />
                <app-stat
                  [label]="t('tests.avgTimeToKill')"
                  [value]="run.result.average_time_to_kill !== null ? formatSeconds(run.result.average_time_to_kill!) : '—'"
                />
                <app-stat [label]="t('tests.overkillRatio')" [value]="formatPercent(run.result.overkill_ratio)" />
              </app-summary-band>

              @if (run.result.unknown_spells.length > 0 || run.result.casts_with_no_targets.length > 0) {
                <div class="td-banner td-banner--block" role="status">
                  <app-icon name="alert" size="1rem" />
                  <div class="td-banner__text">
                    @if (run.result.unknown_spells.length > 0) {
                      <p>
                        <strong>{{ t('tests.unknownSpells') }}:</strong>
                        <span class="mono">{{ run.result.unknown_spells.join(', ') }}</span>
                      </p>
                    }
                    @if (run.result.casts_with_no_targets.length > 0) {
                      <p>
                        <strong>{{ t('tests.castsWithNoTargets') }}:</strong>
                        <span class="mono">{{ run.result.casts_with_no_targets.join(', ') }}</span>
                      </p>
                    }
                  </div>
                </div>
              }

              <app-combat-panel [heading]="t('tests.hpOverTime')">
                <app-chart
                  [option]="hpOverTimeOption()"
                  height="16rem"
                  [label]="t('tests.hpOverTime')"
                  [tableHead]="hpOverTimeTableHead()"
                  [tableRows]="hpOverTimeTableRows()"
                />
              </app-combat-panel>

              <app-combat-panel [heading]="t('tests.unitOutcomes')">
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th class="text-left">{{ common('common.name') }}</th>
                        <th class="text-left">{{ t('tests.side') }}</th>
                        <th class="text-right">{{ t('tests.startingHp') }}</th>
                        <th class="text-right">{{ t('tests.damageTaken') }}</th>
                        <th class="text-right">{{ t('tests.healingReceived') }}</th>
                        <th class="text-right">{{ t('tests.remainingHp') }}</th>
                        <th class="text-center">{{ common('common.status') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (unit of run.result.units; track unit.id) {
                        <tr>
                          <td class="font-mono text-xs">{{ unit.id }}</td>
                          <td>
                            <span class="chip chip--sm" [class.chip--info]="unit.side === 'ally'">
                              {{ unit.side === 'ally' ? t('tests.ally') : t('tests.enemy') }}
                            </span>
                          </td>
                          <td class="num text-right text-xs">{{ formatAmount(unit.starting_hp) }}</td>
                          <td class="num text-right text-xs">{{ formatAmount(unit.damage_taken) }}</td>
                          <td class="num text-right text-xs">{{ formatAmount(unit.healing_received) }}</td>
                          <td class="num text-right text-xs">{{ formatAmount(unit.remaining_hp) }}</td>
                          <td class="text-center">
                            @if (unit.died_at !== null) {
                              <app-status-chip
                                value="died"
                                toneOverride="error"
                                [label]="t('tests.died') + ' · ' + formatSeconds(unit.died_at!)"
                              />
                            } @else {
                              <app-status-chip value="alive" toneOverride="neutral" [label]="t('tests.alive')" />
                            }
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </app-combat-panel>

              <app-combat-panel [heading]="t('tests.castLog')">
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th class="text-right">{{ t('tests.landAt') }}</th>
                        <th class="text-left">{{ t('tests.caster') }}</th>
                        <th class="text-left">{{ t('tests.spellId') }}</th>
                        <th class="text-left">{{ t('tests.targets') }}</th>
                        <th class="text-right">{{ t('tests.concurrentAttackers') }}</th>
                        <th class="text-right">{{ t('tests.escalation') }}</th>
                        <th class="text-right">{{ t('tests.focusFireReduction') }}</th>
                        <th class="text-right">{{ t('tests.perTargetChange') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (log of run.result.casts; track $index) {
                        <tr>
                          <td class="num text-right text-xs">{{ formatSeconds(log.land_at) }}</td>
                          <td class="font-mono text-xs">{{ log.caster_group_id }}</td>
                          <td class="font-mono text-xs">{{ log.spell_id }}</td>
                          <td class="font-mono text-xs">{{ log.target_ids.join(', ') }}</td>
                          <td class="num text-right text-xs">{{ log.concurrent_attackers }}</td>
                          <td class="num text-right text-xs">{{ formatMultiplier(log.escalation_multiplier) }}</td>
                          <td class="num text-right text-xs">{{ formatPercent(log.focus_fire_reduction) }}</td>
                          <td class="num text-right text-xs">{{ formatAmount(log.per_target_health_change) }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </app-combat-panel>

              <app-combat-panel [heading]="t('tests.pastRuns')">
                @if (runs().length === 0) {
                  <p class="hint">{{ t('tests.noPastRuns') }}</p>
                } @else {
                  <div class="table-scroll">
                    <table class="table">
                      <thead>
                        <tr>
                          <th class="text-left">{{ t('tests.ranBy') }}</th>
                          <th class="text-left">{{ t('tests.ranAt') }}</th>
                          <th class="text-center">{{ common('common.actions') }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        @for (past of runs(); track past.id) {
                          <tr>
                            <td class="text-xs">{{ past.ran_by_username }}</td>
                            <td class="text-xs">{{ formatDate(past.ran_at) }}</td>
                            <td class="text-center">
                              <button type="button" class="btn btn--ghost btn--sm" (click)="viewRun(past.id)">
                                {{ t('tests.viewRun') }}
                              </button>
                            </td>
                          </tr>
                        }
                      </tbody>
                    </table>
                  </div>
                }
              </app-combat-panel>
            } @else {
              <app-empty-state [message]="t('tests.noRunsYet')" icon="activity">
                @if (!running()) {
                  <button type="button" class="btn btn--soft btn--sm" (click)="runNow()">
                    {{ t('tests.run') }}
                  </button>
                }
              </app-empty-state>
            }
          }
        }
      </app-page-stack>
    }

    @if (weaponPickerGroupIndex() !== null) {
      <app-search-dialog
        [title]="t('tests.pickWeapon')"
        [placeholder]="t('tests.searchWeaponPlaceholder')"
        [options]="weaponPickerOptions()"
        (filterChange)="onWeaponPickerFilter($event)"
        (select)="onWeaponSelected($event)"
        (close)="closeWeaponPicker()"
      />
    }

    @if (buildSearchOpen()) {
      <app-search-dialog
        [title]="t('tests.importBuild')"
        [placeholder]="t('tests.searchBuildPlaceholder')"
        [options]="buildSearchOptions()"
        [loading]="buildSearchLoading()"
        (filterChange)="onBuildSearchFilter($event)"
        (select)="onBuildSelected($event)"
        (close)="closeBuildImport()"
      />
    }

    @if (compSearchOpen()) {
      <app-search-dialog
        [title]="t('tests.importComp')"
        [placeholder]="t('tests.searchCompPlaceholder')"
        [options]="compSearchOptions()"
        [loading]="compSearchLoading()"
        (filterChange)="onCompSearchFilter($event)"
        (select)="onCompSelected($event)"
        (close)="closeCompImport()"
      />
    }

    @if (scoutSearchOpen()) {
      <app-search-dialog
        [title]="t('tests.importScout')"
        [placeholder]="t('tests.searchScoutPlaceholder')"
        [options]="scoutSearchOptions()"
        [loading]="scoutSearchLoading()"
        (filterChange)="onScoutSearchFilter($event)"
        (select)="onScoutSelected($event)"
        (close)="closeScoutImport()"
      />
    }

    @if (renameOpen()) {
      <app-dialog [title]="t('tests.renameTitle')" size="sm" (closed)="closeRename()">
        <form id="test-rename-form" class="grid gap-4" (submit)="onRenameSubmit($event)">
          <label>
            <span class="label">{{ t('common.name') }}</span>
            <input
              class="input"
              type="text"
              autofocus
              [value]="renameDraft()"
              (input)="renameDraft.set($any($event.target).value)"
            />
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeRename()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            [attr.form]="'test-rename-form'"
            [disabled]="saving() || !renameDraft().trim()"
          >
            {{ t('common.save') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    /* Inline banner (Kit · Feedback), warning tone. */
    .td-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem 1rem;
      padding: 0.875rem 1.25rem;
      border: 1px solid color-mix(in oklab, var(--color-warning) 40%, transparent);
      border-radius: var(--radius-cards);
      background: color-mix(in oklab, var(--color-warning) 10%, var(--color-surface));
      color: var(--color-text);
      font-size: var(--ui-text-sm);
      font-weight: 600;
    }
    .td-banner--block {
      flex-wrap: nowrap;
      align-items: flex-start;
    }
    .td-banner > app-icon {
      flex: none;
      color: var(--color-warning);
    }
    .td-banner__text {
      display: flex;
      flex: 1 1 12rem;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .td-banner__text p {
      margin: 0;
    }
    .td-item-icon {
      width: 2rem;
      height: 2rem;
      flex-shrink: 0;
      object-fit: contain;
      border-radius: var(--radius-md);
    }
    .td-footnote {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      margin: 0;
      color: var(--color-text-tertiary);
      font-size: var(--ui-text-xs);
    }
    .td-footnote app-icon {
      flex: none;
      margin-top: 0.0625rem;
    }
    .timeline-layout {
      display: grid;
      gap: 1rem;
      grid-template-columns: minmax(0, 1fr);
    }
    @media (min-width: 1024px) {
      /* Library and inspector flank the track; only the track scrolls sideways, so the page never
         picks up a horizontal scrollbar of its own. */
      .timeline-layout {
        grid-template-columns: 14rem minmax(0, 1fr) 17rem;
        align-items: start;
      }
    }
  `,
})
export class TestDetailPage {
  private readonly albionAbilities = inject(AlbionAbilitiesService);
  private readonly albionCatalog = inject(AlbionCatalogService);
  private readonly api = inject(ApiService);
  private readonly theme = inject(ThemeService);
  private readonly auth = inject(AuthService);
  private readonly intel = inject(IntelService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly testId = signal(Number(this.route.snapshot.paramMap.get('testId')));

  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly scenario = signal<ScenarioDetail | null>(null);
  protected readonly savedDefinition = signal<ScenarioDefinition>(emptyDefinition());
  protected readonly draft = signal<ScenarioDefinition>(emptyDefinition());
  protected readonly activeTab = signal<EditorTab>('setup');
  protected readonly saving = signal(false);
  protected readonly creatingVersion = signal(false);
  protected readonly running = signal(false);
  protected readonly runs = signal<RunSummary[]>([]);
  protected readonly latestRun = signal<RunDetail | null>(null);
  protected readonly renameOpen = signal(false);
  protected readonly renameDraft = signal('');

  /** Every weapon/armor identifier the Setup tab can offer, one entry per base identifier. */
  protected readonly combatCatalog = signal<OpenAlbionItem[]>([]);
  /** `base_identifier -> abilities`, for scoping the Timeline tab's spell picker per group. */
  protected readonly abilitiesCatalog = signal<Record<string, OpenAlbionItemAbilities>>({});

  protected readonly weaponPickerGroupIndex = signal<number | null>(null);
  protected readonly weaponSearchText = signal('');
  protected readonly weaponPickerOptions = computed<SearchDialogOption[]>(() => {
    const query = this.weaponSearchText().trim().toLowerCase();
    return this.combatCatalog()
      .filter((item) => !query || item.name.toLowerCase().includes(query))
      .slice(0, 100)
      .map((item) => ({
        id: item.identifier ?? String(item.id),
        title: item.name,
        subtitle: item.identifier ?? undefined,
        chip: item.type ?? undefined,
      }));
  });

  /** Which of the two Timeline views is showing. The visual editor is the default. */
  protected readonly timelineView = signal<TimelineView>('timeline');
  /** Position of the cast the inspector is editing. Positional, so removals must re-clamp it. */
  protected readonly selectedCastIndex = signal<number | null>(null);

  /**
   * `build id -> name`, for the groups whose weapon came from a build.
   *
   * A group persists only the build's id, so the name has to be looked up to be shown at all. Only
   * the ids actually present are fetched, once per load, and a build that has since been deleted
   * simply stays nameless rather than failing the page.
   */
  protected readonly buildNames = signal<Record<number, string>>({});

  protected readonly buildSearchOpen = signal(false);
  /**
   * When set, the build search assigns that group's weapon instead of importing a new group.
   *
   * Same dialog, two jobs: Setup imports a build as a new unit group, while the Timeline's cast
   * inspector uses it to give the caster it already has a weapon — without that, a spell could only
   * be typed by hand until someone went back to the Setup tab.
   */
  protected readonly buildAssignGroupIndex = signal<number | null>(null);
  protected readonly buildSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly buildSearchLoading = signal(false);

  protected readonly compSearchOpen = signal(false);
  protected readonly compSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly compSearchLoading = signal(false);

  protected readonly scoutSearchOpen = signal(false);
  protected readonly scoutSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly scoutSearchLoading = signal(false);

  protected readonly canManage = computed(() => this.auth.hasPermission('combat.tests.manage'));

  protected readonly sideOptions = computed<SelectOption[]>(() => [
    { value: 'ally', label: this.t('tests.ally') },
    { value: 'enemy', label: this.t('tests.enemy') },
  ]);

  protected readonly dirty = computed(
    () => JSON.stringify(this.draft()) !== JSON.stringify(this.savedDefinition()),
  );

  /** Every unit instance a cast can target, grouped by the group it belongs to. */
  protected readonly unitOptionsGrouped = computed(() =>
    this.draft().groups.map((group) => ({
      groupLabel: `${group.label} (${group.side === 'ally' ? this.t('tests.ally') : this.t('tests.enemy')})`,
      ids: unitIdsOf({ groups: [group], casts: [] }),
    })),
  );

  protected readonly timelineViewOptions = computed<TabOption[]>(() => [
    { id: 'timeline', label: this.t('tests.timeline.viewTimeline') },
    { id: 'table', label: this.t('tests.timeline.viewTable') },
  ]);

  /**
   * Each group's weapon abilities, once per change rather than once per rendered row.
   *
   * The timeline, the table and the inspector all ask for these; deriving them per call meant
   * walking the ability catalog for every cast row on every change detection pass.
   */
  protected readonly abilitySlotsByGroup = computed(() => {
    const catalog = this.abilitiesCatalog();
    const out: Record<string, AbilitySlotView[]> = {};
    for (const group of this.draft().groups) {
      if (!group.item_id) continue;
      const abilities = catalog[abilityCatalogKey(group.item_id)];
      if (!abilities) continue;
      out[group.id] = abilitySlotsFor(buildSlotForAbilities(abilities), abilities, undefined);
    }
    return out;
  });

  protected readonly spellOptionsByGroup = computed(() => {
    const out: Record<string, GroupedSpellOptions[]> = {};
    for (const [groupId, slots] of Object.entries(this.abilitySlotsByGroup())) {
      out[groupId] = groupedSpellOptions(slots);
    }
    return out;
  });

  /** Every spell id each group's weapon can cast, for flagging a cast that names something else. */
  protected readonly knownSpellIdsByGroup = computed(() => {
    const catalog = this.abilitiesCatalog();
    const out: Record<string, ReadonlySet<string>> = {};
    for (const group of this.draft().groups) {
      if (!group.item_id) continue;
      out[group.id] = spellIdsOf(catalog[abilityCatalogKey(group.item_id)]);
    }
    return out;
  });

  /** `spell id -> cooldown`, the only per-spell timing the frontend has, for the recharge shadow. */
  protected readonly cooldownsBySpell = computed(() => {
    const out: Record<string, string | null | undefined> = {};
    for (const slots of Object.values(this.abilitySlotsByGroup())) {
      for (const slot of slots) {
        for (const choice of slot.choices) out[choice.id] = choice.cooldown;
      }
    }
    return out;
  });

  protected readonly selectedCast = computed(() => {
    const index = this.selectedCastIndex();
    return index === null ? null : (this.draft().casts[index] ?? null);
  });

  /** The group the selected cast belongs to, so the inspector can show and change its weapon. */
  protected readonly selectedCasterGroup = computed(() => {
    const cast = this.selectedCast();
    if (!cast) return null;
    return this.draft().groups.find((group) => group.id === cast.caster_group_id) ?? null;
  });

  /** The name of the build the selected cast's caster came from, once it has been resolved. */
  protected readonly selectedCasterBuildName = computed(() => {
    const buildId = this.selectedCasterGroup()?.build_id;
    return buildId ? (this.buildNames()[buildId] ?? null) : null;
  });

  protected readonly selectedSpellOptions = computed(() => {
    const cast = this.selectedCast();
    return cast ? (this.spellOptionsByGroup()[cast.caster_group_id] ?? []) : [];
  });

  protected readonly selectedKnownSpellIds = computed<ReadonlySet<string>>(() => {
    const cast = this.selectedCast();
    return cast ? (this.knownSpellIdsByGroup()[cast.caster_group_id] ?? new Set()) : new Set();
  });

  /** How the latest run resolved the selected cast, if that run could be matched to it. */
  protected readonly selectedResolvedCast = computed(() => {
    const index = this.selectedCastIndex();
    const run = this.latestRun();
    if (index === null || !run) return null;
    return matchResolvedCasts(this.draft(), run.result)[index] ?? null;
  });

  /** When the selected cast landed in the latest run. */
  protected readonly selectedLandAt = computed(
    () => this.selectedResolvedCast()?.land_at ?? null,
  );

  /**
   * Whether the shown run predates the definition it is drawn over.
   *
   * `RunDetail` does not carry the definition it ran against, so an unsaved edit or a save newer
   * than the run is the only evidence available — enough to mark the overlay as history rather
   * than let stale numbers read as an answer.
   */
  protected readonly resultStale = computed(() => {
    const run = this.latestRun();
    if (!run) return false;
    const scenario = this.scenario();
    return (
      this.dirty() ||
      (!!scenario && Date.parse(run.ran_at) < Date.parse(scenario.updated_at))
    );
  });

  protected readonly tabOptions = computed<TabOption[]>(() => [
    { id: 'setup', label: this.t('tests.setup'), count: this.draft().groups.length },
    { id: 'timeline', label: this.t('tests.timeline'), count: this.draft().casts.length },
    { id: 'results', label: this.t('tests.results') },
  ]);

  /**
   * Secondary actions for the header's overflow menu. Run stays as the header's one primary action
   * and saving stays in the unsaved bar, so neither is hidden behind the menu.
   */
  protected readonly menuItems = computed<EntityMenuItem[]>(() => {
    const current = this.scenario();
    if (!current || !this.canManage()) return [];
    return [
      { id: 'rename', label: this.t('tests.rename'), disabled: this.saving() },
      { id: 'newVersion', label: this.t('tests.newVersion'), disabled: this.creatingVersion() },
      {
        id: 'archive',
        label: current.archived_at ? this.t('tests.unarchive') : this.t('tests.archive'),
        disabled: this.saving(),
        separatorBefore: true,
      },
    ];
  });

  protected onMenu(id: string): void {
    switch (id) {
      case 'rename':
        this.openRename();
        break;
      case 'newVersion':
        void this.createVersion();
        break;
      case 'archive':
        void this.toggleArchive();
        break;
    }
  }

  /** Total HP remaining per side over the burst window, reconstructed from the latest run. */
  private readonly hpOverTimePoints = computed(() => {
    const run = this.latestRun();
    return run ? hpOverTimeSeries(run.result) : [];
  });

  protected readonly hpOverTimeOption = computed<EChartsOption>(() => {
    const points = this.hpOverTimePoints();
    // Side is identity, not state: the ally line takes the chart theme's "us" colour and the enemy
    // line is neutral and dashed, which keeps the two apart without relying on hue alone.
    const isDark = this.theme.isDark();
    const allyColor = chartPalette(isDark).ally;
    const enemyColor = chartChrome(isDark).textMuted;
    return {
      aria: { enabled: true },
      grid: { left: 56, right: 16, top: 40, bottom: 40 },
      legend: { top: 0, right: 0 },
      tooltip: { trigger: 'axis' },
      xAxis: {
        type: 'value',
        name: this.t('tests.landAt'),
        nameLocation: 'middle',
        nameGap: 28,
        axisLabel: { formatter: (value: number) => `${value}s` },
      },
      yAxis: { type: 'value', name: this.t('tests.hpOverTime') },
      series: [
        {
          name: this.t('tests.ally'),
          type: 'line',
          data: points.map((point) => [point.time, point.allyHp]),
          symbol: 'none',
          step: 'end',
          lineStyle: { width: 2, color: allyColor },
          itemStyle: { color: allyColor },
        },
        {
          name: this.t('tests.enemy'),
          type: 'line',
          data: points.map((point) => [point.time, point.enemyHp]),
          symbol: 'none',
          step: 'end',
          lineStyle: { width: 2, color: enemyColor, type: 'dashed' },
          itemStyle: { color: enemyColor },
        },
      ],
    };
  });

  protected readonly hpOverTimeTableHead = computed(() => [
    this.t('tests.landAt'),
    this.t('tests.ally'),
    this.t('tests.enemy'),
  ]);

  protected readonly hpOverTimeTableRows = computed<ChartTableRow[]>(() =>
    this.hpOverTimePoints().map((point) => [
      this.formatSeconds(point.time),
      this.formatAmount(point.allyHp),
      this.formatAmount(point.enemyHp),
    ]),
  );

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
  protected common = (key: TranslationKey) => this.translate.t(key);

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const id = Number(params.get('testId'));
      if (id === this.testId() && this.scenario()) return;
      this.testId.set(id);
      this.activeTab.set('setup');
      void this.load(id);
    });

    // Static application data shared with the comp/build editor; one fetch serves every test page.
    void this.albionCatalog
      .load()
      .then((items) => this.combatCatalog.set(deduplicateAlbionCombatCatalog(items)))
      .catch(() => this.combatCatalog.set([]));
    void this.albionAbilities
      .load()
      .then((abilities) => this.abilitiesCatalog.set(abilities))
      .catch(() => this.abilitiesCatalog.set({}));
  }

  protected switchTab(tab: string): void {
    if (tab === 'setup' || tab === 'timeline' || tab === 'results') {
      this.activeTab.set(tab);
    }
  }

  protected switchTimelineView(view: string): void {
    if (view === 'timeline' || view === 'table') {
      this.timelineView.set(view);
    }
  }

  // ---- Groups ----

  protected addGroup(): void {
    groupSeq += 1;
    const group: ScenarioUnitGroup = {
      id: `group-${groupSeq}`,
      side: 'ally',
      label: this.t('tests.newGroupLabel'),
      item_id: null,
      count: 1,
      hit_points: 1200,
    };
    this.draft.update((def) => ({ ...def, groups: [...def.groups, group] }));
  }

  protected removeGroup(index: number): void {
    this.draft.update((def) => ({ ...def, groups: def.groups.filter((_, i) => i !== index) }));
  }

  protected updateGroup(index: number, patch: Partial<ScenarioUnitGroup>): void {
    this.draft.update((def) => ({
      ...def,
      groups: def.groups.map((group, i) => (i === index ? { ...group, ...patch } : group)),
    }));
  }

  protected onGroupIdChange(index: number, event: Event): void {
    this.updateGroup(index, { id: (event.target as HTMLInputElement).value.trim() });
  }

  protected onGroupSideChange(index: number, side: string): void {
    this.updateGroup(index, { side: side as ScenarioSide });
  }

  protected onGroupLabelChange(index: number, event: Event): void {
    this.updateGroup(index, { label: (event.target as HTMLInputElement).value });
  }

  protected onGroupCountChange(index: number, event: Event): void {
    this.updateGroup(index, {
      count: Math.max(1, Math.round(Number((event.target as HTMLInputElement).value)) || 1),
    });
  }

  protected onGroupHitPointsChange(index: number, event: Event): void {
    this.updateGroup(index, {
      hit_points: Math.max(0, Number((event.target as HTMLInputElement).value) || 0),
    });
  }

  protected combatIconFor(itemId: string): string {
    return albionCombatIconUrl(itemId);
  }

  protected openWeaponPicker(index: number): void {
    this.weaponPickerGroupIndex.set(index);
    this.weaponSearchText.set('');
  }

  protected closeWeaponPicker(): void {
    this.weaponPickerGroupIndex.set(null);
  }

  protected onWeaponPickerFilter(filter: { search: string }): void {
    this.weaponSearchText.set(filter.search);
  }

  protected onWeaponSelected(option: SearchDialogOption): void {
    const index = this.weaponPickerGroupIndex();
    if (index === null) return;
    this.assignWeaponToGroup(index, String(option.id), option.title, null);
    this.weaponPickerGroupIndex.set(null);
  }

  /**
   * Points a group at a weapon, which is what unlocks its ability pickers everywhere.
   *
   * The label follows the weapon only while the group is still carrying the name it was born with:
   * a group someone deliberately called "Frontline" keeps that name when its weapon changes, which
   * matters now that the weapon can be changed from the cast inspector rather than only from the
   * Setup table where the label is visible.
   *
   * A `spell_id` the new weapon does not offer is left alone; the timeline already draws it as
   * foreign, and clearing it would throw away a deliberate choice on a mis-pick.
   */
  private assignWeaponToGroup(
    index: number,
    itemId: string | null,
    name: string,
    buildId: number | null,
  ): void {
    const group = this.draft().groups[index];
    if (!group) return;
    const keepsDefaultLabel = !group.label.trim() || group.label === this.t('tests.newGroupLabel');
    // `build_id` is cleared, not left behind, when a bare weapon is picked: the group is no longer
    // "that build", and a stale link would keep claiming it was.
    this.updateGroup(index, {
      item_id: itemId,
      build_id: buildId,
      ...(keepsDefaultLabel ? { label: name } : {}),
    });
  }

  private rememberBuildName(buildId: number, name: string): void {
    this.buildNames.update((names) => ({ ...names, [buildId]: name }));
  }

  /**
   * Fetches the names of the builds this definition's groups point at.
   *
   * Deliberately best-effort and per distinct id: a scenario names a handful of builds at most, and
   * one that has been deleted since must cost a missing label, not a failed load.
   */
  private async loadBuildNames(definition: ScenarioDefinition): Promise<void> {
    const known = this.buildNames();
    const missing = [
      ...new Set(
        definition.groups
          .map((group) => group.build_id)
          .filter((id): id is number => typeof id === 'number' && !(id in known)),
      ),
    ];
    if (missing.length === 0) return;
    await Promise.all(
      missing.map(async (buildId) => {
        try {
          const build = await firstValueFrom(
            this.api.get<BuildDetail>(`api/comps/builds/${buildId}`),
          );
          this.rememberBuildName(buildId, build.name);
        } catch {
          // A renamed or deleted build costs the label and nothing else.
        }
      }),
    );
  }

  /** Index of the group the selected cast is cast by, or `null` when nothing is selected. */
  private selectedCasterIndex(): number | null {
    const cast = this.selectedCast();
    if (!cast) return null;
    const index = this.draft().groups.findIndex((group) => group.id === cast.caster_group_id);
    return index === -1 ? null : index;
  }

  protected openWeaponPickerForCaster(): void {
    const index = this.selectedCasterIndex();
    if (index !== null) this.openWeaponPicker(index);
  }

  protected openBuildPickerForCaster(): void {
    const index = this.selectedCasterIndex();
    if (index === null) return;
    this.buildAssignGroupIndex.set(index);
    this.buildSearchOpen.set(true);
    this.buildSearchOptions.set([]);
  }

  /** Imports a unit group from an existing build: weapon and label prefilled, ready to run. */
  protected openBuildImport(): void {
    this.buildAssignGroupIndex.set(null);
    this.buildSearchOpen.set(true);
    this.buildSearchOptions.set([]);
  }

  protected closeBuildImport(): void {
    this.buildSearchOpen.set(false);
    this.buildAssignGroupIndex.set(null);
  }

  protected async onBuildSearchFilter(filter: { search: string }): Promise<void> {
    this.buildSearchLoading.set(true);
    try {
      const params: Record<string, string | number> = { limit: 20 };
      if (filter.search) params['search'] = filter.search;
      const data = await firstValueFrom(
        this.api.get<PaginatedData<BuildSummary>>('api/comps/builds', params),
      );
      this.buildSearchOptions.set(
        data.items.map((build) => ({
          id: build.id,
          title: build.name,
          subtitle: build.category_name ?? undefined,
        })),
      );
    } finally {
      this.buildSearchLoading.set(false);
    }
  }

  protected async onBuildSelected(option: SearchDialogOption): Promise<void> {
    this.buildSearchOpen.set(false);
    const assignTo = this.buildAssignGroupIndex();
    this.buildAssignGroupIndex.set(null);
    try {
      const build = await firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${option.id}`));
      const weapon = build.items.find((item): item is BuildItemSlot => item.slot === 'weapon');
      if (assignTo !== null) {
        this.rememberBuildName(build.id, build.name);
        this.assignWeaponToGroup(
          assignTo,
          weapon ? abilityKeyForItem(weapon) : null,
          weapon?.openalbion_item_name ?? build.name,
          build.id,
        );
        return;
      }
      groupSeq += 1;
      this.rememberBuildName(build.id, build.name);
      const group: ScenarioUnitGroup = {
        id: `group-${groupSeq}`,
        side: 'ally',
        label: weapon?.openalbion_item_name ?? build.name,
        item_id: weapon ? abilityKeyForItem(weapon) : null,
        build_id: build.id,
        count: 1,
        hit_points: 1200,
      };
      this.draft.update((def) => ({ ...def, groups: [...def.groups, group] }));
      this.toasts.success(this.t('tests.importedFromBuild', { name: build.name }));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  /** Imports one ally group per build in an existing comp, quantity and weapon prefilled. */
  protected openCompImport(): void {
    this.compSearchOpen.set(true);
    this.compSearchOptions.set([]);
  }

  protected closeCompImport(): void {
    this.compSearchOpen.set(false);
  }

  protected async onCompSearchFilter(filter: { search: string }): Promise<void> {
    this.compSearchLoading.set(true);
    try {
      const params: Record<string, string | number> = { limit: 20 };
      if (filter.search) params['search'] = filter.search;
      const data = await firstValueFrom(this.api.get<PaginatedData<CompSummary>>('api/comps', params));
      this.compSearchOptions.set(
        data.items.map((comp) => ({
          id: comp.id,
          title: comp.name,
          subtitle: comp.category_name ?? undefined,
        })),
      );
    } finally {
      this.compSearchLoading.set(false);
    }
  }

  protected async onCompSelected(option: SearchDialogOption): Promise<void> {
    this.compSearchOpen.set(false);
    try {
      const comp = await firstValueFrom(this.api.get<CompDetail>(`api/comps/${option.id}`));
      const builds = await Promise.all(
        comp.builds.map((entry) =>
          firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${entry.build_id}`)),
        ),
      );
      const groups: ScenarioUnitGroup[] = builds.map((build, index) => {
        const weapon = build.items.find((item): item is BuildItemSlot => item.slot === 'weapon');
        groupSeq += 1;
        return {
          id: `group-${groupSeq}`,
          side: 'ally',
          label: weapon?.openalbion_item_name ?? build.name,
          item_id: weapon ? abilityKeyForItem(weapon) : null,
          count: comp.builds[index].quantity,
          hit_points: 1200,
        };
      });
      this.draft.update((def) => ({ ...def, groups: [...def.groups, ...groups] }));
      this.toasts.success(this.t('tests.importedFromComp', { count: groups.length, name: comp.name }));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  /**
   * Imports one enemy group per weapon observed in a scout — a hypothesis, not observed fact:
   * scout data has no armor or ability information, only a weapon histogram and an aggregate IP.
   */
  protected openScoutImport(): void {
    this.scoutSearchOpen.set(true);
    this.scoutSearchOptions.set([]);
  }

  protected closeScoutImport(): void {
    this.scoutSearchOpen.set(false);
  }

  protected async onScoutSearchFilter(filter: { search: string }): Promise<void> {
    this.scoutSearchLoading.set(true);
    try {
      const data = await firstValueFrom(this.intel.listScouts({ q: filter.search || undefined, limit: 20 }));
      this.scoutSearchOptions.set(
        data.items.map((scout) => ({
          id: scout.id,
          title: scout.name,
          subtitle: scout.opponent_guild_name,
        })),
      );
    } finally {
      this.scoutSearchLoading.set(false);
    }
  }

  protected async onScoutSelected(option: SearchDialogOption): Promise<void> {
    this.scoutSearchOpen.set(false);
    try {
      const scout = await firstValueFrom(this.intel.getScout(Number(option.id)));
      const catalog = this.combatCatalog();
      const groups: ScenarioUnitGroup[] = Object.entries(scout.weapons).map(([rawIdentifier, count]) => {
        const baseIdentifier = abilityCatalogKey(rawIdentifier);
        const known = catalog.find((item) => item.identifier === baseIdentifier);
        groupSeq += 1;
        return {
          id: `group-${groupSeq}`,
          side: 'enemy',
          label: known?.name ?? baseIdentifier,
          item_id: baseIdentifier,
          count: Math.max(1, count),
          hit_points: 1200,
        };
      });
      this.draft.update((def) => ({ ...def, groups: [...def.groups, ...groups] }));
      this.toasts.success(this.t('tests.importedFromScout', { count: groups.length, name: scout.name }));
      this.toasts.info(this.t('tests.scoutImportWarning'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  /** This group's weapon's abilities, grouped by slot (Q/W/E/Passive) — empty until one is picked. */
  protected groupedSpellOptionsFor(casterGroupId: string): GroupedSpellOptions[] {
    const group = this.draft().groups.find((candidate) => candidate.id === casterGroupId);
    const itemId = group?.item_id;
    if (!itemId) return [];
    const abilities = this.abilitiesCatalog()[abilityCatalogKey(itemId)];
    if (!abilities) return [];
    const slots = abilitySlotsFor(buildSlotForAbilities(abilities), abilities, undefined);
    return slots
      .filter((slot) => slot.choices.length > 0)
      .map((slot) => ({
        group: slot.label,
        options: slot.choices.map((choice) => ({ value: choice.id, label: choice.name })),
      }));
  }

  /**
   * Adds one cast per active ability (Q/W/E) this group's weapon offers, staggered a second apart
   * so they don't all land at once. Passives are skipped — nothing to "cast". Targets are left
   * empty on purpose: which units a cast hits is not something this tool can guess.
   */
  protected autoFillQwe(groupIndex: number): void {
    const group = this.draft().groups[groupIndex];
    if (!group) return;
    const activeSlots = this.groupedSpellOptionsFor(group.id).filter(
      (slot) => !slot.group.startsWith('Passive'),
    );
    const newCasts: ScenarioDeclaredCast[] = activeSlots
      .map((slot) => slot.options[0])
      .filter((option): option is { value: string; label: string } => option !== undefined)
      .map((option, index) => ({
        caster_group_id: group.id,
        spell_id: option.value,
        cast_at: index,
        target_ids: [],
        attacker_style: 'melee',
      }));
    if (newCasts.length === 0) return;
    this.draft.update((def) => ({ ...def, casts: [...def.casts, ...newCasts] }));
    this.activeTab.set('timeline');
    this.toasts.success(this.t('tests.autoFilledCasts', { count: newCasts.length }));
  }

  // ---- Casts ----

  protected addCast(): void {
    const firstGroup = this.draft().groups[0];
    if (!firstGroup) return;
    this.appendCast(firstGroup.id, '', 0);
  }

  /**
   * Adds a cast and selects it.
   *
   * Every cast the page creates goes through `normalizeCast`, so a freshly built one serialises
   * identically to one that came back from the server — which is what keeps `dirty()`, a
   * `JSON.stringify` comparison, honest.
   */
  private appendCast(casterGroupId: string, spellId: string, castAt: number): void {
    const cast = normalizeCast({
      caster_group_id: casterGroupId,
      spell_id: spellId,
      cast_at: castAt,
      target_ids: [],
      attacker_style: 'melee',
    });
    this.draft.update((def) => ({ ...def, casts: [...def.casts, cast] }));
    this.selectedCastIndex.set(this.draft().casts.length - 1);
  }

  protected removeCast(index: number): void {
    this.draft.update((def) => ({ ...def, casts: def.casts.filter((_, i) => i !== index) }));
    // The selection is a position, so everything after the removed cast shifted under it.
    this.selectedCastIndex.update((selected) => {
      if (selected === null) return null;
      if (selected === index) return null;
      return selected > index ? selected - 1 : selected;
    });
  }

  protected updateCast(index: number, patch: Partial<ScenarioDeclaredCast>): void {
    this.draft.update((def) => ({
      ...def,
      casts: def.casts.map((cast, i) => (i === index ? normalizeCast({ ...cast, ...patch }) : cast)),
    }));
  }

  protected onCastPatched(event: { index: number; patch: Partial<ScenarioDeclaredCast> }): void {
    this.updateCast(event.index, event.patch);
  }

  protected onTimelineCastCreated(event: {
    casterGroupId: string;
    spellId: string;
    castAt: number;
  }): void {
    this.appendCast(event.casterGroupId, event.spellId, snapSeconds(event.castAt));
  }

  /**
   * Moves a cast in time, and possibly onto another group.
   *
   * A spell the destination's weapon does not list is kept as-is rather than cleared: `item_id` is
   * a UI hint the engine never reads, so the id may well still resolve — and silently emptying a
   * mis-dropped cast would destroy the only thing the user typed. The editor draws it as foreign.
   */
  protected onTimelineCastMoved(event: {
    index: number;
    castAt: number;
    casterGroupId: string;
  }): void {
    this.updateCast(event.index, {
      cast_at: snapSeconds(event.castAt),
      caster_group_id: event.casterGroupId,
    });
  }

  /** The keyboard equivalent of dragging a spell out of the library: land it after the last cast. */
  protected onLibraryAdd(event: { casterGroupId: string; spellId: string }): void {
    const latest = this.draft()
      .casts.filter((cast) => cast.caster_group_id === event.casterGroupId)
      .reduce((max, cast) => Math.max(max, cast.cast_at), -0.5);
    this.appendCast(event.casterGroupId, event.spellId, snapSeconds(latest + 0.5));
  }

  // ---- Persistence ----

  protected async saveDefinition(): Promise<void> {
    const id = this.testId();
    this.saving.set(true);
    try {
      const request: UpdateScenarioRequest = { definition: this.draft() };
      const updated = await firstValueFrom(
        this.api.patch<ScenarioDetail>(`api/combat/tests/${id}`, request),
      );
      this.applyScenario(updated);
      this.toasts.success(this.t('tests.saved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async openVersion(id: number): Promise<void> {
    if (id === this.scenario()?.id) return;
    await this.router.navigate(['/tests', id]);
  }

  protected async createVersion(): Promise<void> {
    const current = this.scenario();
    if (!current) return;
    this.creatingVersion.set(true);
    try {
      const created = await firstValueFrom(
        this.api.post<ScenarioDetail>(`api/combat/tests/${current.id}/versions`),
      );
      this.toasts.success(this.t('tests.versionCreated'));
      await this.router.navigate(['/tests', created.id]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.creatingVersion.set(false);
    }
  }

  protected openRename(): void {
    this.renameDraft.set(this.scenario()?.name ?? '');
    this.renameOpen.set(true);
  }

  protected closeRename(): void {
    this.renameOpen.set(false);
  }

  protected async onRenameSubmit(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.renameDraft().trim();
    if (!name) return;
    this.saving.set(true);
    try {
      const request: UpdateScenarioRequest = { name };
      const updated = await firstValueFrom(
        this.api.patch<ScenarioDetail>(`api/combat/tests/${this.testId()}`, request),
      );
      this.applyScenario(updated);
      this.renameOpen.set(false);
      this.toasts.success(this.t('tests.renameSuccess'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async toggleArchive(): Promise<void> {
    const current = this.scenario();
    if (!current) return;
    try {
      const action = current.archived_at ? 'unarchive' : 'archive';
      const updated = await firstValueFrom(
        this.api.post<ScenarioDetail>(`api/combat/tests/${current.id}/${action}`),
      );
      this.applyScenario(updated);
      this.toasts.success(current.archived_at ? this.t('tests.unarchiveSuccess') : this.t('tests.archiveSuccess'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  // ---- Runs ----

  /**
   * Saves any pending edit, then runs.
   *
   * The engine runs the *stored* scenario: `POST /tests/{id}/run` reads `definition_json` straight
   * back out of the row and never sees the draft. Running without saving first therefore reported
   * results for the definition as it was before the edits — casts that had just been dragged in
   * simply were not there, which reads as "it did no damage" rather than as "you have not saved".
   */
  protected async runNow(): Promise<void> {
    const id = this.testId();
    if (this.dirty()) {
      await this.saveDefinition();
      // A failed save leaves the draft dirty; running anyway would report the stale definition.
      if (this.dirty()) return;
    }
    this.running.set(true);
    try {
      const run = await firstValueFrom(this.api.post<RunDetail>(`api/combat/tests/${id}/run`));
      this.latestRun.set(run);
      this.activeTab.set('results');
      await this.loadRuns(id);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.running.set(false);
    }
  }

  protected async viewRun(runId: number): Promise<void> {
    try {
      const run = await firstValueFrom(this.api.get<RunDetail>(`api/combat/runs/${runId}`));
      this.latestRun.set(run);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  // ---- Loading ----

  protected async load(id: number): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const scenario = await firstValueFrom(this.api.get<ScenarioDetail>(`api/combat/tests/${id}`));
      this.applyScenario(scenario);
      await this.loadRuns(id);
      const latest = this.runs()[0];
      if (latest) {
        await this.viewRun(latest.id);
      } else {
        this.latestRun.set(null);
      }
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  private async loadRuns(id: number): Promise<void> {
    try {
      const runs = await firstValueFrom(this.api.get<RunSummary[]>(`api/combat/tests/${id}/runs`));
      this.runs.set(runs);
    } catch {
      this.runs.set([]);
    }
  }

  private applyScenario(scenario: ScenarioDetail): void {
    // Both sides go through the same normalisation so `dirty()` — a `JSON.stringify` comparison —
    // compares meaning rather than the key order the server happened to serialise with.
    const definition = normalizeDefinition(scenario.definition);
    this.scenario.set(scenario);
    this.savedDefinition.set(definition);
    this.draft.set(definition);
    this.selectedCastIndex.set(null);
    void this.loadBuildNames(definition);
  }

  // ---- Formatting ----

  protected formatDate(isoDate: string): string {
    return new Date(isoDate).toLocaleString();
  }

  protected formatAmount(value: number): string {
    return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  }

  protected formatSeconds(value: number): string {
    return `${value.toFixed(1)}s`;
  }

  protected formatPercent(value: number): string {
    return `${(value * 100).toFixed(1)}%`;
  }

  protected formatMultiplier(value: number): string {
    return `×${value.toFixed(2)}`;
  }
}
