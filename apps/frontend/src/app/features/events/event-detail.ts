import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';

import type {
  BattleDetail,
  BattleLossEstimate,
  BattleSummary,
  BuildDetail,
  BuildItemSlot,
  BuildLoadout,
  BuildRole,
  BuildSlot,
  BuildSummary,
  CompBuildEntry,
  CompDetail,
  CompSummary,
  EventBattleSummary,
  EventDetailView,
  EventParticipant,
  EventParty,
  EventRosterRole,
  EventRosterSeat,
  ParticipantWeapon,
  EventRosterView,
  EventSignupOptions,
  EventSignupPartyGroup,
  OpenAlbionItemAbilities,
  OpponentPerformanceView,
  PaginatedData,
  ParticipateEventRequest,
  ParticipationGuildOption,
  RosterSuggestions,
  SignupAvailability,
  SplitSummary,
  AllianceContext,
  UpdateEventBattlesRequest,
  UpdateEventRequest,
  UserProfile,
} from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { RealtimeRosterService } from '../../core/services/realtime-roster.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AlbionAbilitiesService } from '../../shared/services/albion-abilities.service';
import {
  abilityKeyForItem,
  abilitySlotsFor,
  albionAbilityIconUrl,
  type AbilitySlotView,
} from '../../shared/data/albion-abilities';
import {
  albionEquipmentIconUrl,
  normalizeAlbionEquipmentName,
} from '../../shared/data/albion-equipment-catalog';
import {
  seatWeaponWarning,
  sortBenchForWeapon,
  weaponCertified,
  weaponFit,
  type WeaponFit,
} from '../../shared/data/user-weapons';
import { WEAPON_FIT_CHIP, type WeaponFitChip } from './detail/comp-status';
import {
  EventCompStatus,
  type CarriedMember,
  type CompStatusParty,
} from './detail/event-comp-status';
import type { TranslationKey } from '../../i18n/en';
import { AbilityBar } from '../../shared/components/ability-bar/ability-bar';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { EquipmentGrid } from '../../shared/components/equipment-grid/equipment-grid';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchDialog,
  SearchDialogOption,
} from '../../shared/components/search-dialog/search-dialog';
import { StatCard } from '../../shared/components/stat-card/stat-card';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { TooltipDirective } from '../../shared/directives/tooltip.directive';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { OwnershipScopeToggle } from '../../shared/components/ownership-scope-toggle/ownership-scope-toggle';
import { EventBattlesTab } from './detail/event-battles-tab';
import { EventGuildBadge } from './detail/event-guild-badge';
import { EventHeader } from './detail/event-header';
import { EventOverviewTab } from './detail/event-overview-tab';
import { EventMySpot } from './detail/event-my-spot';
import { EventPartyStructure } from './detail/event-party-structure';
import { EventRoleBoard } from './detail/event-role-board';
import {
  compareSeatsByRole,
  partyForBoardNumber,
  partyHeading,
  partyRoleCounts,
  roleColorVar,
  roleGlyph as lobbyRoleGlyph,
  roleLabelKey,
  seatPartyLabel,
  type PartyRoleCount,
} from './detail/roster-lobby';
import { EventSplitsTab } from './detail/event-splits-tab';
import {
  callerCandidates,
  callerPatch,
  eventCallerId,
  eventCallerName,
  RESET_CALLER,
} from './detail/event-caller';
import {
  ownershipListParams,
  ownershipOptionLabel,
  type OwnershipScope,
} from '../../shared/data/ownership-scope';

/**
 * Sentinel `<select>` value for the virtual Fill role — a participation with no build. The wire
 * format is a `null` `primary_build_id`; an empty option value already means "nothing picked".
 * Mirrors `FILL_SIGNUP_VALUE` in the Discord bot's signup menu.
 */
const FILL_BUILD_VALUE = 'fill';

type EventDetailTab = 'overview' | 'parties' | 'battles' | 'splits';

type PendingConfirm =
  | { kind: 'archive' }
  | { kind: 'stop'; eventId: number }
  | { kind: 'cancel'; eventId: number }
  | { kind: 'uncancel'; eventId: number }
  | { kind: 'unlink-split'; splitId: number }
  | { kind: 'clear-all' }
  | { kind: 'remove-participant'; userId: number; username: string };

function isEventDetailTab(value: string): value is EventDetailTab {
  return value === 'overview' || value === 'parties' || value === 'battles' || value === 'splits';
}

/**
 * Sort order for a battle segment's outcome column: best to worst. `unknown` (no linked Fight
 * yet) sorts between `draw` and `defeat` — it isn't a loss, but it isn't a confirmed result
 * either.
 */
function outcomeSortRank(outcome: EventBattleSummary['outcome']): number {
  switch (outcome) {
    case 'victory':
      return 3;
    case 'draw':
      return 2;
    case 'unknown':
      return 1;
    case 'defeat':
      return 0;
  }
}

function formatDateInput(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTimeInput(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function combineLocalDateTime(date: string, time: string): Date | null {
  if (!date || !time) return null;
  const value = new Date(`${date}T${time}`);
  return Number.isNaN(value.getTime()) ? null : value;
}

export interface CompPartyGroup {
  readonly partyNumber: number;
  readonly partyName: string;
  readonly slots: readonly CompSlotRow[];
  readonly filledCount: number;
  readonly totalCount: number;
}

interface EventRosterParty {
  readonly partyNumber: number;
  /** The event party these seats belong to; several board parties can share one. */
  readonly eventParty: EventParty | null;
  readonly seats: readonly EventRosterSeat[];
}

/** One group of builds in the signup dialog; `title` is `null` when there is a single party. */
interface JoinBuildSection {
  readonly key: string;
  readonly title: string | null;
  readonly entries: readonly CompBuildEntry[];
}

/** A weapon fit chip with its label already translated. */
type FitChipView = Pick<WeaponFitChip, 'tone' | 'icon'> & { readonly label: string };

interface AddEventMemberRequest {
  user_id: number;
  primary_build_id: number | null;
  secondary_build_id?: number;
}

@Component({
  selector: 'app-event-detail-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AbilityBar,
    Avatar,
    DataTable,
    DataTableCell,
    Dialog,
    Checkbox,
    EmptyState,
    EquipmentGrid,
    ErrorState,
    Icon,
    Loading,
    PageHeader,
    PageStack,
    SearchDialog,
    StatCard,
    StatusChip,
    Select,
    TooltipDirective,
    OwnershipScopeToggle,
    RouterLink,
    EventBattlesTab,
    EventCompStatus,
    EventGuildBadge,
    EventHeader,
    EventOverviewTab,
    EventMySpot,
    EventPartyStructure,
    EventRoleBoard,
    Tabs,
    EventSplitsTab,
  ],
  template: `
    @if (loading()) {
      <app-loading [label]="t('common.loading')" />
    } @else if (event(); as detail) {
      @if (detail.event_kind === 'flash') {
        <app-page-header
          [title]="detail.title"
          [badge]="detail.is_link ? linkBadge(detail) : detail.archived_at ? t('events.archived') : t('events.flashMass')"
        >
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            (click)="backToEvents()"
            [appTooltip]="t('events.detail.back')"
            tooltipPosition="bottom"
          >
            <app-icon name="chevron-left" size="0.875rem" />
            {{ t('events.detail.back') }}
          </button>
        </app-page-header>
        <app-page-stack>
          <section class="card p-5 grid gap-4">
            @if (detail.description) {
              <p class="text-sm text-[var(--color-text-secondary)]">{{ detail.description }}</p>
            }
            <div class="grid gap-3 sm:grid-cols-2">
              <div class="surface p-3">
                <span class="event-detail__label">{{ t('events.flashMass.mass') }}</span>
                <p class="text-sm font-semibold text-[var(--color-text)] mt-0.5">
                  {{ formatDate(detail.mass_time_utc ?? detail.event_date_utc) }}
                </p>
              </div>
              <div class="surface p-3">
                <span class="event-detail__label">{{ t('events.flashMass.start') }}</span>
                <p class="text-sm font-semibold text-[var(--color-text)] mt-0.5">
                  {{ formatDate(detail.start_time_utc ?? detail.event_date_utc) }}
                </p>
              </div>
            </div>
            <section>
              <h2 class="text-sm font-semibold text-[var(--color-text)]">
                {{ t('events.detail.participants') }} ({{ detail.participants.length }})
              </h2>
              @if (detail.participants.length > 0) {
                <ul class="mt-2 grid gap-1">
                  @for (participant of detail.participants; track participant.user_id) {
                    <li class="text-sm text-[var(--color-text-secondary)]">
                      {{ participant.username }}
                    </li>
                  }
                </ul>
              } @else {
                <p class="mt-2 text-sm text-[var(--color-text-tertiary)]">
                  {{ t('events.detail.no_participants') }}
                </p>
              }
            </section>
            <p class="text-xs text-[var(--color-text-tertiary)]">
              {{ t('events.flashMass.discordOnly') }}
            </p>
          </section>
        </app-page-stack>
      } @else {
      <app-event-detail-header
        [event]="detail"
        [canEdit]="canEdit()"
        [canDelete]="canDelete()"
        [saving]="saving()"
        [tab]="tab()"
        [tabOptions]="tabOptions()"
        (back)="backToEvents()"
        (start)="start($event)"
        (cancel)="requestCancel($event)"
        (uncancel)="requestUncancel($event)"
        (stop)="stop($event)"
        (edit)="toggleEditForm()"
        (archive)="requestArchive()"
        (unarchive)="unarchiveEvent()"
        (tabChange)="onTabChange($event)"
      />

      <!-- ================= EVENT STRIP: status, times, comp, capacity, your status ================= -->
      <section class="event-strip" [attr.aria-label]="detail.title">
        <div class="event-strip__main">
          <div class="event-strip__chips">
            <app-status-chip [value]="detail.status" />
            @if (detail.call_to_arms) {
              <span class="chip chip--warning font-bold text-xs" [appTooltip]="t('events.detail.cta_active')">
                <span aria-hidden="true">★</span> CTA
              </span>
            }
            @if (detail.regear) {
              <span class="chip chip--tonal text-xs inline-flex items-center gap-1" [appTooltip]="t('events.detail.regear_active')">
                <app-icon name="shield" size="0.75rem" />
                {{ t('events.regear') }}
              </span>
            }
            @if (detail.status === 'live') {
              <span class="chip chip--success font-mono text-xs font-semibold inline-flex items-center gap-1.5">
                <span class="live-dot" aria-hidden="true"></span>
                {{ t('events.detail.countdown_live') }}
              </span>
            } @else if (detail.status === 'scheduled') {
              <span class="chip chip--info font-mono text-xs inline-flex items-center gap-1">
                <app-icon name="calendar" size="0.75rem" />
                {{ countdownText() }}
              </span>
            } @else {
              <span class="chip font-mono text-xs">{{ t('events.detail.countdown_ended') }}</span>
            }
          </div>

          <dl class="event-strip__facts">
            <div class="event-strip__fact">
              <dt>{{ t('events.lobby.date') }}</dt>
              <dd>{{ formatDay(detail.start_time_utc ?? detail.event_date_utc) }}</dd>
            </div>
            <div class="event-strip__fact">
              <dt>{{ t('events.lobby.mass') }}</dt>
              <dd>{{ formatTime(detail.mass_time_utc ?? detail.event_date_utc) }}</dd>
            </div>
            <div class="event-strip__fact">
              <dt>{{ t('events.lobby.start') }}</dt>
              <dd>{{ formatTime(detail.start_time_utc ?? detail.event_date_utc) }}</dd>
            </div>
            <div class="event-strip__fact">
              <dt>{{ t('events.lobby.comp') }}</dt>
              <dd>{{ detail.active_comp_name || detail.comp_name || t('events.detail.no_comp_linked') }}</dd>
            </div>
            <div class="event-strip__fact" data-event-caller>
              <dt>{{ t('events.caller.label') }}</dt>
              <dd [appTooltip]="t('events.caller.hint')">{{ callerLabel() }}</dd>
            </div>
            <div class="event-strip__fact">
              <dt>{{ t('events.detail.capacity') }}</dt>
              <dd class="event-strip__capacity">
                <span class="font-mono">{{ rosterFilledSeats() }}/{{ rosterSeatCount() }}</span>
                <span class="event-strip__meter" aria-hidden="true">
                  <span [style.width.%]="fillPercent(rosterFilledSeats(), rosterSeatCount())"></span>
                </span>
              </dd>
            </div>
          </dl>

          @if (detail.description) {
            <p class="event-strip__description">{{ detail.description }}</p>
          }
        </div>

        <div class="event-strip__me">
          @if (ownRosterSeat(); as seat) {
            <button
              type="button"
              class="my-status my-status--seated"
              [style.--role-accent]="roleAccent(seat.role)"
              (click)="onTabChange('overview')"
            >
              <span class="my-status__label">{{ t('events.lobby.yourSpot') }}</span>
              <span class="my-status__value">
                {{ t('events.lobby.statusSeated', { role: rosterSeatRoleLabel(seat), party: seatPartyName(seat), position: seat.position }) }}
              </span>
            </button>
          } @else if (currentParticipant()) {
            <button type="button" class="my-status my-status--waiting" (click)="onTabChange('overview')">
              <span class="my-status__label">{{ t('events.lobby.yourSpot') }}</span>
              <span class="my-status__value">{{ t('events.lobby.statusWaiting') }}</span>
            </button>
          } @else if (!detail.archived_at) {
            <button type="button" class="btn btn--primary my-status__join" (click)="toggleJoinForm()">
              <app-icon name="plus" size="1rem" />
              {{ t('events.participate') }}
            </button>
          }
        </div>
      </section>

      <app-page-stack>
        @if ((tab() === 'overview' || tab() === 'parties') && rosterSnapshotState() !== 'ready') {
          @if (rosterSnapshotState() === 'error') {
            <section class="card p-6 border-[var(--color-error)] text-center space-y-2">
              <app-icon name="alert" size="2rem" color="var(--color-danger)" />
              <h2 class="text-sm font-bold text-[var(--color-text)]">{{ t('events.roster.unavailable') }}</h2>
              <p class="text-xs text-[var(--color-text-secondary)]">{{ rosterSnapshotError() }}</p>
              <button type="button" class="btn btn--outline btn--sm mt-2" (click)="load()">
                {{ t('common.retry') }}
              </button>
            </section>
          } @else {
            <section class="card p-6 text-center">
              <app-loading [label]="t('events.roster.loading')" />
            </section>
          }
        }

        @switch (tab()) {
          <!-- ================= TAB 1: OVERVIEW — your spot and the role board ================= -->
          @case ('overview') {
            @if (rosterSnapshotState() === 'ready' && rosterSnapshot(); as roster) {
              <div class="lobby-overview">
                <app-event-my-spot
                  [participant]="currentParticipant()"
                  [seat]="ownRosterSeat()"
                  [parties]="roster.parties"
                  [canJoin]="!detail.archived_at"
                  [archived]="!!detail.archived_at"
                  [weaponIcon]="mySpotWeaponIcon()"
                  [items]="mySpotItems()"
                  [mainAbilities]="ownSeatAbilityRows()"
                  [swapAbilities]="ownSeatSwapAbilityRows()"
                  (join)="toggleJoinForm()"
                  (changeBuild)="toggleJoinForm()"
                  (leave)="leave(detail.id)"
                  (showInParty)="showOwnSeatInParty()"
                />
                <app-event-role-board
                  [seats]="roster.seats"
                  [parties]="roster.parties"
                  [bench]="roster.bench"
                  [currentUserId]="currentUserId()"
                  [buildIcons]="buildIconMap()"
                  (inspect)="onSeatWeaponClick($event)"
                />
              </div>
            }
          }

          <!-- ================= TAB 2: PARTIES — the live board ================= -->
          @case ('parties') {
            @if (rosterSnapshotState() === 'ready' && rosterSnapshot(); as roster) {
              @if (canManageParticipants()) {
                <div class="party-mode-switch">
                  <app-tabs
                    variant="segmented"
                    [options]="partiesModeOptions()"
                    [active]="partiesMode()"
                    (activeChange)="setPartiesMode($event)"
                  />
                </div>
              }
              @if (partiesMode() === 'structure' && canManageParticipants()) {
                <app-event-party-structure
                  [eventId]="detail.id"
                  [roster]="roster"
                  [extraRoles]="extraRosterRoles()"
                  (changed)="load(true)"
                  (addRole)="openRosterRoleManager($event)"
                  (removeRole)="removeRosterRole($event)"
                />
              } @else {
              <div class="party-room">
                <p class="sr-only" aria-live="polite" aria-atomic="true">{{ rosterAnnouncement() }}</p>

                <div class="party-toolbar">
                  <div class="party-toolbar__status">
                    <span class="live-dot" aria-hidden="true"></span>
                    <strong>{{ t('events.lobby.live') }}</strong>
                    <span class="party-toolbar__hint">{{ t('events.lobby.liveHint') }}</span>
                  </div>
                  <div class="party-toolbar__actions">
                    @if (canManageParticipants()) {
                      <button
                        type="button"
                        class="btn btn--primary btn--sm"
                        [disabled]="rosterCommandSaving() || roster.bench.length === 0"
                        (click)="autoFillServerRoster()"
                        [appTooltip]="t('events.detail.auto_fill_hint')"
                      >
                        <app-icon name="sparkles" size="0.875rem" />
                        {{ t('events.detail.auto_fill') }}
                      </button>
                      <button
                        type="button"
                        class="btn btn--outline btn--sm"
                        [disabled]="rosterCommandSaving() || rosterSuggestionsLoading() || roster.bench.length === 0"
                        (click)="openRosterSuggestions()"
                      >
                        <app-icon name="zap" size="0.875rem" />
                        {{ rosterSuggestionsLoading() ? t('events.roster.calculating') : t('events.roster.suggest') }}
                      </button>
                      <button
                        type="button"
                        class="btn btn--outline btn--sm"
                        [disabled]="memberSaving() || rosterCommandSaving()"
                        (click)="openMemberPicker()"
                      >
                        <app-icon name="plus" size="0.875rem" />
                        {{ t('events.lobby.addMember') }}
                      </button>
                    }
                    @if (canEdit()) {
                      <button type="button" class="btn btn--outline btn--sm" (click)="openRosterRoleManager()">
                        <app-icon name="settings" size="0.875rem" />
                        {{ t('events.lobby.extraRoles') }}
                      </button>
                    }
                    <button type="button" class="btn btn--ghost btn--sm" (click)="copyRosterForDiscord()">
                      <app-icon name="discord" size="0.875rem" />
                      {{ t('events.detail.copy_discord') }}
                    </button>
                  </div>
                </div>

                @if (rosterSwapSource(); as source) {
                  <div class="party-mode" role="status">
                    <app-icon name="refresh" size="1rem" />
                    <div class="min-w-0 flex-1">
                      <p class="party-mode__title">{{ t('events.lobby.pickedSeat', { name: source.participant?.username ?? '' }) }}</p>
                      <p class="party-mode__hint">{{ t('events.lobby.pickedHint') }}</p>
                    </div>
                    <button type="button" class="btn btn--outline btn--sm" (click)="cancelRosterCommandMode()">
                      {{ t('events.detail.cancel_swap') }}
                    </button>
                  </div>
                } @else if (rosterAssignTarget(); as target) {
                  <div class="party-mode" role="status">
                    <app-icon name="plus" size="1rem" />
                    <p class="party-mode__title min-w-0 flex-1">
                      {{ t('events.detail.pick_bench_member', { party: seatPartyName(target), position: target.position, build: target.build_name }) }}
                    </p>
                    <button type="button" class="btn btn--outline btn--sm" (click)="cancelRosterCommandMode()">
                      {{ t('events.detail.cancel_swap') }}
                    </button>
                  </div>
                } @else if (canManageParticipants()) {
                  <p class="party-room__hint">{{ t('events.lobby.manageHint') }}</p>
                }

                <div class="party-room__layout">
                  <!-- Waiting list: signed-up players without a seat -->
                  <aside
                    class="party-bench"
                    [class.party-bench--drop]="isDropTargetBench()"
                    [attr.aria-label]="t('events.lobby.waitingList')"
                    (dragover)="onBenchDragOver($event)"
                    (dragleave)="onBenchDragLeave($event)"
                    (drop)="onBenchDrop($event)"
                  >
                    <header class="party-bench__head">
                      <h3 class="party-bench__title">{{ t('events.lobby.waitingList') }}</h3>
                      <span class="party-bench__count">{{ roster.bench.length }}</span>
                    </header>
                    @if (roster.bench.length > 0) {
                      <input
                        class="input input--sm"
                        type="search"
                        [attr.aria-label]="t('events.lobby.benchSearch')"
                        [placeholder]="t('events.lobby.benchSearch')"
                        [value]="benchSearch()"
                        (input)="onBenchSearchInput($event)"
                      />
                    }
                    @if (assignWeaponKey()) {
                      <p class="party-bench__sorted" role="status">
                        {{ t('events.lobby.sortedForWeapon', { weapon: assignWeaponName() }) }}
                      </p>
                    }
                    @if (isDropTargetBench()) {
                      <p class="party-bench__drop">{{ t('events.detail.drop_to_bench') }}</p>
                    }
                    <ul class="party-bench__list">
                      @for (member of filteredRosterBench(); track member.user_id) {
                        <li
                          class="bench-card"
                          [class.bench-card--mine]="member.user_id === currentUserId()"
                          [class.bench-card--dragging]="draggedBenchMember()?.user_id === member.user_id"
                          [class.bench-card--draggable]="canManageParticipants()"
                          [attr.draggable]="canManageParticipants() && !rosterCommandSaving()"
                          (dragstart)="onBenchMemberDragStart($event, member)"
                          (dragend)="onDragEnd()"
                        >
                          <div class="bench-card__who">
                            <app-avatar [username]="member.username" size="sm" />
                            <div class="min-w-0">
                              <p class="bench-card__name">
                                {{ member.username }}
                                @if (member.user_id === currentUserId()) {
                                  <span class="seat__you">{{ t('events.lobby.you') }}</span>
                                }
                              </p>
                              <p class="bench-card__builds">
                                <span>{{ member.primary_build_id === null ? t('events.detail.fill_option') : member.primary_build_name }}</span>
                                @if (member.secondary_build_name) {
                                  <span class="bench-card__alt">· {{ member.secondary_build_name }}</span>
                                }
                              </p>
                              @if (benchFit(member); as fit) {
                                <p class="bench-card__fit">
                                  <span class="chip" [class]="'chip chip--' + fit.tone">
                                    @if (fit.icon) {
                                      <app-icon [name]="fit.icon" size="0.6875rem" />
                                    }
                                    {{ fit.label }}
                                  </span>
                                </p>
                              }
                            </div>
                            <app-event-guild-badge [guild]="member.guild" />
                          </div>
                          @if (canManageParticipants()) {
                            @if (rosterAssignTarget(); as target) {
                              <button
                                type="button"
                                class="btn btn--primary btn--sm bench-card__place"
                                [disabled]="rosterCommandSaving()"
                                (click)="assignBenchMemberToServerSeat(member.user_id)"
                              >
                                {{ t('events.lobby.placeHere', { party: seatPartyName(target), position: target.position }) }}
                              </button>
                            } @else {
                              <button
                                type="button"
                                class="icon-btn icon-btn--danger"
                                [disabled]="rosterCommandSaving()"
                                (click)="requestRemoveParticipant(member)"
                                [appTooltip]="t('events.detail.remove_participant')"
                                [attr.aria-label]="t('events.detail.remove_participant') + ': ' + member.username"
                              >
                                <app-icon name="user-x" size="0.875rem" />
                              </button>
                            }
                          }
                        </li>
                      } @empty {
                        <li class="party-bench__empty">{{ t('events.lobby.waitingEmpty') }}</li>
                      }
                    </ul>
                  </aside>

                  <!-- Parties: every party side by side so players can be moved between them -->
                  <div class="party-grid">
                    @for (party of rosterParties(); track party.partyNumber) {
                      <section class="party-card" [attr.aria-labelledby]="'party-heading-' + party.partyNumber">
                        <header class="party-card__head">
                          <div class="party-card__title-row">
                            <h3 class="party-card__title" [id]="'party-heading-' + party.partyNumber">
                              {{ rosterPartyHeading(party) }}
                            </h3>
                            @if (party.eventParty; as eventParty) {
                              <span class="party-card__comp">{{ eventParty.comp_name }}</span>
                            }
                            <span class="party-card__count">
                              {{ t('events.lobby.seatsCount', { filled: rosterPartyFilledSeats(party), total: party.seats.length }) }}
                            </span>
                          </div>
                          <div class="party-card__meter" aria-hidden="true">
                            <span [style.width.%]="fillPercent(rosterPartyFilledSeats(party), party.seats.length)"></span>
                          </div>
                          <ul class="party-card__roles">
                            @for (count of partyRoles(party); track count.role) {
                              <li class="party-card__role" [style.--role-accent]="roleAccent(count.role)">
                                <span class="party-card__role-dot" aria-hidden="true"></span>
                                {{ roleNameFor(count.role) }}
                                <span class="font-mono">{{ count.filled }}/{{ count.total }}</span>
                              </li>
                            }
                          </ul>
                        </header>

                        <ol class="party-card__seats" [attr.aria-label]="rosterPartyHeading(party)">
                          @for (seat of party.seats; track seat.key + ':' + (seat.participant?.user_id ?? 'open')) {
                            <li
                              class="seat"
                              [id]="'event-seat-' + seat.key"
                              [style.--role-accent]="roleAccent(seat.role)"
                              [class.seat--open]="seat.participant === null"
                              [class.seat--mine]="seat.participant !== null && seat.participant.user_id === currentUserId()"
                              [class.seat--picked]="rosterSwapSource()?.key === seat.key"
                              [class.seat--target]="rosterAssignTarget()?.key === seat.key"
                              [class.seat--drop]="dropTargetSeatKey() === seat.key"
                              [class.seat--dragging]="draggedSeat()?.key === seat.key"
                              [class.seat--highlight]="highlightedSeatKey() === seat.key"
                              [class.seat--blocked]="carriedFit(seat)?.fit === 'locked'"
                              [attr.draggable]="canManageParticipants() && seat.participant !== null && !rosterCommandSaving()"
                              (dragstart)="onSeatDragStart($event, seat)"
                              (dragend)="onDragEnd()"
                              (dragover)="onSeatDragOver($event, seat)"
                              (dragleave)="onSeatDragLeave($event, seat)"
                              (drop)="onSeatDrop($event, seat)"
                            >
                              <button
                                type="button"
                                class="seat__weapon"
                                (click)="onSeatWeaponClick(seat)"
                                (mouseenter)="onSeatWeaponMouseEnter(seat, $event)"
                                (mouseleave)="onSeatWeaponMouseLeave()"
                                [attr.aria-label]="t('events.lobby.buildDetails', { build: seat.build_name })"
                              >
                                @if (seatWeaponIconUrl(seat); as icon) {
                                  <img [src]="icon" alt="" loading="lazy" />
                                } @else {
                                  <span aria-hidden="true">{{ roleGlyphFor(seat.role) }}</span>
                                }
                              </button>

                              <div class="seat__body">
                                <p class="seat__build">
                                  <span class="seat__build-name">{{ seat.build_name }}</span>
                                  <span class="seat__role">{{ rosterSeatRoleLabel(seat) }}</span>
                                  @if (carriedFit(seat); as fit) {
                                    <span
                                      class="seat__carried chip"
                                      [class]="'seat__carried chip chip--' + fit.tone"
                                      [attr.aria-label]="t('events.compStatus.carriedFit', { name: fit.username, level: fit.label })"
                                    >
                                      @if (fit.icon) {
                                        <app-icon [name]="fit.icon" size="0.6875rem" />
                                      }
                                      {{ fit.label }}
                                    </span>
                                  }
                                </p>
                                @if (seat.participant; as occupant) {
                                  <p class="seat__occupant">
                                    <app-avatar [username]="occupant.username" size="xs" />
                                    <span class="seat__name">{{ occupant.username }}</span>
                                    @if (occupant.user_id === currentUserId()) {
                                      <span class="seat__you">{{ t('events.lobby.you') }}</span>
                                    }
                                    @if (seatLevel(seat); as level) {
                                      <span class="seat__level chip" [class]="'seat__level chip chip--' + level.tone">
                                        @if (level.icon) {
                                          <app-icon [name]="level.icon" size="0.6875rem" />
                                        }
                                        {{ level.label }}
                                      </span>
                                    }
                                    <app-event-guild-badge [guild]="occupant.guild" />
                                  </p>
                                  @if (seatWarning(seat); as warning) {
                                    <p class="seat__warn">
                                      <span class="chip" [class]="warning === 'locked' ? 'chip chip--error' : 'chip chip--warning'">
                                        <app-icon [name]="warning === 'locked' ? 'lock' : 'alert'" size="0.6875rem" />
                                        {{ warning === 'locked' ? t('weapons.warn.locked') : t('weapons.warn.notDeclared') }}
                                      </span>
                                    </p>
                                  }
                                } @else {
                                  <p class="seat__occupant seat__occupant--open">{{ t('events.lobby.openSeat') }}</p>
                                }
                              </div>

                              @if (canManageParticipants()) {
                                <div class="seat__actions">
                                  @if (rosterSwapSource(); as source) {
                                    @if (source.key !== seat.key) {
                                      <button
                                        type="button"
                                        class="btn btn--primary btn--sm"
                                        [disabled]="rosterCommandSaving()"
                                        (click)="swapServerRosterSeats(seat)"
                                      >
                                        {{ seat.participant ? t('events.detail.swap_here') : t('events.lobby.moveHere') }}
                                      </button>
                                    }
                                  } @else if (rosterAssignTarget()) {
                                    <!-- Waiting for a pick from the waiting list -->
                                  } @else if (seat.participant; as occupant) {
                                    <button
                                      type="button"
                                      class="icon-btn"
                                      [disabled]="rosterCommandSaving()"
                                      (click)="beginRosterSwap(seat)"
                                      [appTooltip]="t('events.detail.swap_seat')"
                                      [attr.aria-label]="t('events.detail.swap_seat') + ': ' + occupant.username"
                                    >
                                      <app-icon name="refresh" size="0.875rem" />
                                    </button>
                                    <button
                                      type="button"
                                      class="icon-btn"
                                      [disabled]="rosterCommandSaving()"
                                      (click)="clearServerRosterSeat(seat)"
                                      [appTooltip]="t('events.lobby.unseat')"
                                      [attr.aria-label]="t('events.lobby.unseat') + ': ' + occupant.username"
                                    >
                                      <app-icon name="chevron-left" size="0.875rem" />
                                    </button>
                                    <button
                                      type="button"
                                      class="icon-btn icon-btn--danger"
                                      [disabled]="rosterCommandSaving()"
                                      (click)="requestRemoveParticipant(occupant)"
                                      [appTooltip]="t('events.detail.remove_participant')"
                                      [attr.aria-label]="t('events.detail.remove_participant') + ': ' + occupant.username"
                                    >
                                      <app-icon name="user-x" size="0.875rem" />
                                    </button>
                                  } @else {
                                    <button
                                      type="button"
                                      class="btn btn--outline btn--sm"
                                      [disabled]="rosterCommandSaving() || roster.bench.length === 0"
                                      (click)="selectRosterAssignTarget(seat)"
                                    >
                                      <app-icon name="plus" size="0.75rem" />
                                      {{ t('events.detail.assign') }}
                                    </button>
                                  }
                                </div>
                              }
                            </li>
                          }
                        </ol>
                      </section>
                    } @empty {
                      <p class="party-room__hint">{{ t('events.detail.no_parties') }}</p>
                    }
                  </div>

                  <!-- Comp status: fill per role, weapon levels, parties and suggestions; stays in view -->
                  <app-event-comp-status
                    class="party-status"
                    [parties]="compStatusParties()"
                    [bench]="roster.bench"
                    [carried]="carriedMember()"
                    [canManage]="canManageParticipants()"
                    [busy]="rosterCommandSaving()"
                    (revealSeat)="revealSeat($event)"
                    (revealParty)="revealParty($event)"
                    (place)="assignBenchMemberToSeatDirect($event.userId, $event.seat)"
                  />
                </div>
              </div>
              }
            }
          }

          <!-- ================= TAB 3: BATTLES — performance, intel and linked battles ================= -->
          @case ('battles') {
            @defer (on immediate) {
              <app-event-overview-tab
                [event]="detail"
                [eventLossEstimate]="eventLossEstimate()"
                [canViewOpponents]="canViewOpponents()"
              />
              <app-event-battles-tab
                [event]="detail"
                [canEdit]="canEdit()"
                (toggleBattleLinkForm)="toggleBattleLinkForm()"
              />
            } @placeholder {
              <app-loading [label]="t('common.loading')" />
            }
          }

          <!-- ================= TAB 4: LOOT & SPLITS ================= -->
          @case ('splits') {
            @defer (on immediate) {
              <app-event-splits-tab
                [event]="detail"
                [canEdit]="canEdit()"
                (addSplit)="showSplitSearch.set(true)"
                (unlinkSplit)="unlinkSplit($event)"
              />
            } @placeholder {
              <app-loading [label]="t('common.loading')" />
            }
          }
        }
      </app-page-stack>
      }
    } @else if (loadFailed()) {
      <app-error-state
        [message]="t('common.error')"
        [retryLabel]="t('common.retry')"
        (retry)="load()"
      />
    } @else {
      <app-empty-state [message]="t('common.empty')" icon="calendar" />
    }

    <!-- ================= MODAL DIALOGS ================= -->

    <!-- 1. EDIT EVENT DIALOG -->
    @if (showEditForm()) {
      <app-dialog [title]="t('common.edit')" size="lg" (closed)="toggleEditForm()">
        <form class="grid gap-4" (submit)="onUpdateSubmit($event)">
          <p class="text-xs" style="color: var(--color-text-secondary)">{{ t('validation.requiredLegend') }}</p>
          <label>
            <span class="label">{{ t('common.name') }} <span style="color: var(--color-error)" aria-hidden="true">*</span></span>
            <input
              class="input"
              type="text"
              required
              [value]="draftTitle()"
              (input)="onTitleChange($event)"
            />
          </label>

          <label>
            <span class="label">{{ t('common.description') }}</span>
            <textarea
              class="textarea"
              rows="3"
              [value]="draftDescription()"
              (input)="onDescriptionChange($event)"
            ></textarea>
          </label>

          <div class="grid gap-4 sm:grid-cols-4">
            <div>
              <span class="label">{{ t('events.detail.comp') }}</span>
              <div class="flex items-center gap-2">
                <div
                  class="flex-1 input flex items-center bg-[var(--color-surface-2)] text-xs truncate"
                >
                  <span class="truncate">{{
                    draftCompTitle() || t('events.detail.no_comp_linked')
                  }}</span>
                </div>
                <button
                  type="button"
                  class="btn btn--outline btn--sm whitespace-nowrap"
                  (click)="showCompSearch.set(true)"
                >
                  {{ t('events.detail.link_comp') }}
                </button>
                @if (draftCompId()) {
                  <button
                    type="button"
                    class="btn btn--danger btn--sm"
                    (click)="unlinkComp()"
                    [attr.aria-label]="t('events.detail.unlink_comp')"
                  >
                    <app-icon name="close" size="0.875rem" />
                  </button>
                }
              </div>
            </div>

            <label>
              <span class="label">{{ t('common.date') }} <span style="color: var(--color-error)" aria-hidden="true">*</span></span>
              <input
                class="input"
                type="date"
                required
                [value]="draftEventDate()"
                (input)="onEventDateChange($event)"
              />
            </label>

            <label>
              <span class="label">Mass <span style="color: var(--color-error)" aria-hidden="true">*</span></span>
              <input
                class="input"
                type="time"
                required
                [value]="draftMassTime()"
                (input)="onMassTimeChange($event)"
              />
            </label>

            <label>
              <span class="label">Start <span style="color: var(--color-error)" aria-hidden="true">*</span></span>
              <input
                class="input"
                type="time"
                required
                [value]="draftStartTime()"
                (input)="onStartTimeChange($event)"
              />
            </label>
          </div>

          <label class="grid gap-1">
            <span class="label">{{ t('events.caller.label') }}</span>
            <select
              class="select"
              data-field="event-caller"
              aria-describedby="edit-event-caller-hint"
              (change)="draftCallerId.set($any($event.target).value)"
            >
              @for (choice of callerChoices(); track choice.userId) {
                <option [value]="choice.userId" [selected]="draftCallerId() === '' + choice.userId">
                  {{ choice.isCreator ? t('events.caller.creator', { name: choice.username }) : choice.username }}
                </option>
              }
              @if (callerReset(); as creator) {
                <option [value]="resetCaller" [selected]="draftCallerId() === resetCaller">
                  {{ t('events.caller.reset', { name: creator }) }}
                </option>
              }
            </select>
            <span id="edit-event-caller-hint" class="hint">{{ t('events.caller.hint') }}</span>
          </label>

          <div class="flex flex-wrap items-center gap-6 pt-2">
            <app-checkbox inputId="edit-event-call-to-arms" [label]="t('events.call_to_arms')"
              [checked]="draftCallToArms()" (checkedChange)="draftCallToArms.set($event)" />
            <app-checkbox inputId="edit-event-regear" [label]="t('events.regear')"
              [checked]="draftRegear()" (checkedChange)="draftRegear.set($event)" />
            @if (canPingAlliance()) {
              <app-checkbox inputId="edit-event-ping-alliance" [label]="t('events.pingAlliance')"
                [checked]="draftPingAlliance()" (checkedChange)="draftPingAlliance.set($event)" />
            }
          </div>

          <div class="flex justify-end gap-2 pt-3 border-t border-[var(--color-border)]">
            <button type="button" class="btn btn--ghost btn--sm" (click)="toggleEditForm()">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" class="btn btn--primary btn--sm" [disabled]="saving()">
              {{ t('common.save') }}
            </button>
          </div>
        </form>
      </app-dialog>
    }

    <!-- 2. PARTICIPATE / CHANGE BUILD DIALOG -->
    @if (showJoinForm()) {
      <app-dialog
        [title]="currentParticipant() ? t('events.detail.change_build') : t('events.participate')"
        size="xl"
        (closed)="toggleJoinForm()"
      >
        <form class="grid gap-4" (submit)="onJoinSubmit($event)">
          @if (compLoading() || participationGuildsState() === 'loading') {
            <app-loading [label]="t('common.loading')" />
          } @else {
            @if (isAllianceTenant()) {
              @switch (participationGuildsState()) {
                @case ('error') {
                  <div class="surface p-3 border border-[var(--color-danger)]" role="alert">
                    <p class="text-xs text-[var(--color-danger)] font-semibold">
                      {{ t('events.detail.join_guild_load_error') }}
                    </p>
                    <button
                      type="button"
                      class="btn btn--ghost btn--sm mt-2"
                      (click)="loadParticipationGuilds()"
                    >
                      {{ t('events.detail.join_guild_retry') }}
                    </button>
                  </div>
                }
                @case ('ready') {
                  @if (participationGuilds().length === 0) {
                    <div class="surface p-3 border border-[var(--color-danger)]" role="alert">
                      <p class="text-xs text-[var(--color-danger)] font-semibold">
                        {{ t('events.detail.join_guild_none') }}
                      </p>
                    </div>
                  } @else if (requiresGuildChoice()) {
                    <section class="build-choice-panel" aria-labelledby="join-guild-choice-title">
                      <span id="join-guild-choice-title" class="label">
                        {{ t('events.detail.join_guild_label') }}
                        <span aria-hidden="true">*</span>
                      </span>
                      <app-select
                        size="sm"
                        [options]="participationGuildSelectOptions()"
                        [value]="selectedGuildTenantId()"
                        [placeholder]="t('events.detail.join_guild_placeholder')"
                        [required]="true"
                        ariaLabelledBy="join-guild-choice-title"
                        ariaDescribedBy="join-guild-choice-hint"
                        (valueChange)="onGuildChange($event)"
                      />
                      <p
                        id="join-guild-choice-hint"
                        class="text-xs text-[var(--color-text-secondary)]"
                      >
                        {{ t('events.detail.join_guild_hint') }}
                      </p>
                    </section>
                  }
                }
              }
            }
            @if (availableBuilds().length === 0) {
              <p class="text-xs text-[var(--color-text-secondary)]">
                {{ t('events.detail.no_builds') }}
              </p>
            }
            @if (showWeaponsHint()) {
              <div class="surface flex flex-wrap items-center gap-2 p-3 border border-[var(--color-border)]" role="note">
                <app-icon name="info" size="1rem" />
                <p class="min-w-0 flex-1 text-xs text-[var(--color-text-secondary)]">
                  {{ t('events.detail.weapons_hint') }}
                </p>
                <a
                  class="btn btn--outline btn--sm"
                  routerLink="/profile"
                  [queryParams]="{ tab: 'weapons' }"
                  (click)="showJoinForm.set(false)"
                >
                  {{ t('events.detail.weapons_hint_link') }}
                </a>
              </div>
            } @else if (signupOptions()?.has_declared_weapons) {
              <p class="text-xs text-[var(--color-text-secondary)]">{{ t('events.detail.weapons_limited') }}</p>
            }
            <section class="build-choice-panel" aria-labelledby="primary-build-choice-title">
              <div class="flex items-center justify-between gap-3">
                <span id="primary-build-choice-title" class="label">{{ t('events.detail.primary_build') }} *</span>
                @if (isFillSelected()) {
                  <span class="chip chip--info">Fill</span>
                }
              </div>
              <div class="build-choice-grid">
                <button
                  type="button"
                  class="build-choice-card build-choice-card--fill"
                  [class.build-choice-card--selected]="isFillSelected()"
                  [attr.aria-pressed]="isFillSelected()"
                  (click)="selectJoinPrimary(fillValue)"
                >
                  <span class="build-choice-card__glyph">＋</span>
                  <span class="build-choice-card__copy">
                    <strong>{{ t('events.detail.fill_option') }}</strong>
                    <small>Partecipa senza build</small>
                  </span>
                </button>
                @for (section of joinBuildSections(); track section.key) {
                @if (section.title) {
                  <p class="build-choice-party">{{ section.title }}</p>
                }
                @for (entry of section.entries; track entry.build_id) {
                  <button
                    type="button"
                    class="build-choice-card"
                    [class.build-choice-card--selected]="isSelectedBuild(draftPrimaryBuildId(), entry.build_id)"
                    [attr.aria-pressed]="isSelectedBuild(draftPrimaryBuildId(), entry.build_id)"
                    [disabled]="buildBlockReason(entry.build_id) !== null"
                    (click)="selectJoinPrimary(buildIdValue(entry.build_id))"
                  >
                    @if (buildWeaponIcon(entry.build_id); as iconUrl) {
                      <img class="build-choice-card__icon" [src]="iconUrl" [alt]="entry.build.name" width="64" height="64" loading="lazy" />
                    } @else {
                      <span class="build-choice-card__glyph">{{ roleGlyph(entry.build.role) }}</span>
                    }
                    <span class="build-choice-card__copy">
                      <strong>{{ entry.build.name }}</strong>
                      <small>{{ roleLabelName(entry.build.role) }} · {{ entry.build.category_name || t('comps.noCategory') }}</small>
                      @if (buildBlockReason(entry.build_id); as reason) {
                        <small class="build-choice-card__reason">
                          <app-icon name="lock" size="0.6875rem" />
                          {{ reason }}
                        </small>
                      }
                    </span>
                  </button>
                }
                }
              </div>
            </section>

            @if (!isFillSelected()) {
              <div
                class="surface flex items-center gap-3 p-3 border border-[var(--color-border)]"
                aria-live="polite"
              >
                <app-icon name="swords" size="1rem" />
                <div class="min-w-0">
                  <p class="label mb-0.5">{{ t('events.detail.primary_build') }}</p>
                  <p class="text-sm font-semibold text-[var(--color-text)] truncate">
                    {{ selectedJoinWeapon()?.openalbion_item_name || t('events.detail.join_confirm_weapon_missing') }}
                  </p>
                </div>
              </div>

              <section class="build-choice-panel" aria-labelledby="secondary-build-choice-title">
                <div class="flex items-center justify-between gap-3">
                  <span id="secondary-build-choice-title" class="label">{{ t('events.detail.secondary_build') }}</span>
                  <span class="text-xs text-[var(--color-text-secondary)]">{{ t('events.detail.optional_label') }}</span>
                </div>
                <div class="build-choice-grid">
                  <button
                    type="button"
                    class="build-choice-card build-choice-card--none"
                    [class.build-choice-card--selected]="!draftSecondaryBuildId()"
                    [attr.aria-pressed]="!draftSecondaryBuildId()"
                    (click)="selectJoinSecondary('')"
                  >
                    <span class="build-choice-card__glyph">×</span>
                    <span class="build-choice-card__copy">
                      <strong>{{ t('events.detail.none') }}</strong>
                      <small>{{ t('events.detail.no_secondary') }}</small>
                    </span>
                  </button>
                  @for (section of joinBuildSections(); track section.key) {
                  @if (section.title) {
                    <p class="build-choice-party">{{ section.title }}</p>
                  }
                  @for (entry of section.entries; track entry.build_id) {
                    <button
                      type="button"
                      class="build-choice-card"
                      [class.build-choice-card--selected]="isSelectedBuild(draftSecondaryBuildId(), entry.build_id)"
                      [attr.aria-pressed]="isSelectedBuild(draftSecondaryBuildId(), entry.build_id)"
                      [disabled]="buildBlockReason(entry.build_id) !== null"
                      (click)="selectJoinSecondary(buildIdValue(entry.build_id))"
                    >
                      @if (buildWeaponIcon(entry.build_id); as iconUrl) {
                        <img class="build-choice-card__icon" [src]="iconUrl" [alt]="entry.build.name" width="64" height="64" loading="lazy" />
                      } @else {
                        <span class="build-choice-card__glyph">{{ roleGlyph(entry.build.role) }}</span>
                      }
                      <span class="build-choice-card__copy">
                        <strong>{{ entry.build.name }}</strong>
                        <small>{{ roleLabelName(entry.build.role) }}</small>
                        @if (buildBlockReason(entry.build_id); as reason) {
                          <small class="build-choice-card__reason">
                            <app-icon name="lock" size="0.6875rem" />
                            {{ reason }}
                          </small>
                        }
                      </span>
                    </button>
                  }
                  }
                </div>
              </section>
            }

            @if (joinError()) {
              <p class="text-xs text-[var(--color-danger)] font-semibold">{{ joinError() }}</p>
            }

            <div class="flex justify-end gap-2 pt-3 border-t border-[var(--color-border)]">
              <button type="button" class="btn btn--ghost btn--sm" (click)="toggleJoinForm()">
                {{ t('common.cancel') }}
              </button>
              <button type="submit" class="btn btn--primary btn--sm" [disabled]="joinSubmitting() || guildChoiceBlocked()">
                {{ currentParticipant() ? t('common.save') : t('events.participate') }}
              </button>
            </div>
          }
        </form>
      </app-dialog>
    }

    <!-- 3. JOIN CONFIRMATION DIALOG -->
    @if (showJoinConfirm()) {
      <app-dialog
        [title]="t('events.participate')"
        [subtitle]="t('events.detail.join_confirm_hint')"
        size="sm"
        (closed)="cancelJoinConfirm()"
      >
        <div class="space-y-3">
          @if (isFillSelected()) {
            <div class="surface p-3">
              <p class="label">{{ t('common.role') }}</p>
              <p class="text-sm font-semibold text-[var(--color-text)]">
                {{ t('events.detail.fill_option') }}
              </p>
              <p class="mt-1 text-xs text-[var(--color-text-secondary)]">
                {{ t('events.detail.join_confirm_fill') }}
              </p>
            </div>
          } @else {
            <div class="surface p-3 space-y-2">
              <div>
                <p class="label">{{ t('events.detail.join_confirm_slot') }}</p>
                <p class="text-sm font-semibold text-[var(--color-text)]">
                  {{ selectedJoinBuild()?.build?.name || t('events.detail.join_confirm_build_fallback') }}
                  @if (selectedJoinBuild()?.build?.role; as role) {
                    <span class="text-xs text-[var(--color-text-secondary)]">
                      &middot; {{ roleLabelName(role) }}
                    </span>
                  }
                </p>
              </div>
              <div class="pt-2 border-t border-[var(--color-border)]">
                <p class="label">{{ t('events.detail.join_confirm_weapon') }}</p>
                <p class="text-sm font-semibold text-[var(--color-text)]">
                  {{ selectedJoinWeapon()?.openalbion_item_name || t('events.detail.join_confirm_weapon_missing') }}
                </p>
              </div>
            </div>
          }

          @if (draftSecondaryBuildId() && !isFillSelected()) {
            <p class="text-xs text-[var(--color-text-secondary)]">
              {{ t('events.detail.join_confirm_secondary') }}
              {{ selectedJoinSecondaryBuild()?.build?.name || t('events.detail.join_confirm_secondary_fallback') }}
            </p>
          }

          @if (selectedParticipationGuild(); as guild) {
            <div class="surface p-3">
              <p class="label">{{ t('events.detail.join_guild_label') }}</p>
              <p class="text-sm font-semibold text-[var(--color-text)]">{{ guild.name }}</p>
            </div>
          }
        </div>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost btn--sm" (click)="cancelJoinConfirm()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--primary btn--sm"
            [disabled]="joinSubmitting()"
            (click)="confirmJoin()"
          >
            {{ t('common.confirm') }}
          </button>
        </div>
      </app-dialog>
    }

    <!-- 4. MANAGE BATTLES DIALOG -->
    @if (showBattleLinkForm()) {
      <app-dialog
        [title]="t('events.detail.manage_battles')"
        size="md"
        (closed)="toggleBattleLinkForm()"
      >
        <form class="grid gap-4" (submit)="onBattleLinksSubmit($event)">
          <div>
            <div class="flex justify-between items-center mb-2">
              <span class="label font-medium text-xs">{{ t('events.detail.battle_ids') }}</span>
              <button
                type="button"
                class="btn btn--outline btn--sm text-xs"
                (click)="openBattleSearch()"
              >
                <app-icon name="search" size="0.75rem" />
                {{ t('events.detail.search_battles') }}
              </button>
            </div>

            <div class="flex gap-2 mb-3">
              <input
                type="text"
                class="input flex-1 text-xs"
                placeholder="Enter or paste Battle ID (e.g. 1054231)"
                [value]="manualBattleIdInput()"
                (input)="manualBattleIdInput.set($any($event.target).value)"
                (keydown.enter)="$event.preventDefault(); addManualBattleId()"
              />
              <button
                type="button"
                class="btn btn--outline btn--sm text-xs"
                [disabled]="!canAddManualBattleId()"
                (click)="addManualBattleId()"
              >
                <app-icon name="plus" size="0.75rem" />
                {{ t('common.add') }}
              </button>
            </div>

            <div class="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
              @for (link of draftBattleLinks(); track link.id) {
                <div class="flex items-center gap-2">
                  <div
                    class="flex-1 input flex items-center bg-[var(--color-surface-2)] text-xs truncate"
                  >
                    <span class="truncate">{{ link.title }}</span>
                  </div>
                  <button
                    type="button"
                    class="btn btn--danger btn--sm"
                    (click)="removeDraftBattle(link.id)"
                    [attr.aria-label]="t('events.detail.remove_battle')"
                  >
                    <app-icon name="close" size="0.875rem" />
                  </button>
                </div>
              } @empty {
                <p class="text-xs text-[var(--color-text-secondary)] py-4 text-center">
                  {{ t('events.detail.no_battles_linked') }}
                </p>
              }
            </div>
          </div>

          <div class="flex justify-end gap-2 pt-3 border-t border-[var(--color-border)]">
            <button type="button" class="btn btn--ghost btn--sm" (click)="toggleBattleLinkForm()">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" class="btn btn--primary btn--sm" [disabled]="battleLinksSaving()">
              {{ t('common.save') }}
            </button>
          </div>
        </form>
      </app-dialog>
    }

    <!-- 4. EXTRA ROSTER ROLES DIALOG -->
    @if (rosterRoleManagerOpen()) {
      <app-dialog [title]="t('events.lobby.extraRolesTitle')" size="md" (closed)="closeRosterRoleManager()">
        <div class="grid gap-4">
          <p class="text-sm text-[var(--color-text-secondary)]">{{ t('events.lobby.extraRolesBody') }}</p>
          <section
            aria-labelledby="fill-role-heading"
            class="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3.5"
          >
            <h2
              id="fill-role-heading"
              class="text-xs font-bold uppercase tracking-wider text-[var(--color-text)]"
            >
              {{ t('events.detail.fill_role_title') }}
            </h2>
            <p class="mt-1 text-xs text-[var(--color-text-secondary)]">
              {{ t('events.detail.unlimited_role') }}
            </p>
          </section>

          <form class="grid gap-2" (submit)="addRosterRole($event)">
            @if ((rosterSnapshot()?.parties?.length ?? 0) > 1) {
              <label for="extra-roster-party" class="label">{{ t('events.parties.rolePartyLabel') }}</label>
              <select
                id="extra-roster-party"
                name="party_id"
                class="select"
                [value]="draftRosterRolePartyId()"
                (change)="onDraftRosterRolePartyChange($event)"
              >
                @for (party of rosterSnapshot()?.parties ?? []; track party.id) {
                  <option [value]="party.id">{{ eventPartyName(party) }}</option>
                }
              </select>
            }
            <label for="extra-roster-build" class="label">{{ t('events.detail.add_roster_build') }}</label>
            <app-ownership-scope-toggle
              [scope]="rosterBuildScope()"
              (scopeChange)="setRosterBuildScope($event)"
            />
            <div class="flex gap-2">
              <select
                id="extra-roster-build"
                name="build_id"
                class="select flex-1"
                required
                [value]="draftRosterRoleBuildId()"
                (change)="onDraftRosterRoleBuildChange($event)"
              >
                <option value="">{{ t('events.detail.select_build') }}</option>
                @for (build of availableExtraRoleBuilds(); track build.id) {
                  <option [value]="build.id">
                    {{ extraBuildLabel(build) }}
                  </option>
                }
              </select>
              <button
                type="submit"
                class="btn btn--primary btn--sm"
                [disabled]="rosterRoleSaving()"
              >
                {{ t('common.add') }}
              </button>
            </div>
            @if (rosterRoleError()) {
              <p class="text-xs text-[var(--color-danger)] font-medium" aria-live="polite">
                {{ rosterRoleError() }}
              </p>
            }
          </form>

          <section aria-labelledby="extra-roles-heading">
            <h2 id="extra-roles-heading" class="label">{{ t('events.detail.extra_roles') }}</h2>
            <div class="mt-2 grid gap-2">
              @for (role of extraRosterRoles(); track role.id) {
                <div class="surface flex min-h-11 items-center justify-between gap-3 px-3.5 py-2">
                  <span class="text-xs font-semibold text-[var(--color-text)]">{{
                    role.name
                  }}@if ((rosterSnapshot()?.parties?.length ?? 0) > 1) {
                    <span class="font-normal text-[var(--color-text-secondary)]"> · {{ extraRolePartyName(role) }}</span>
                  }</span>
                  <button
                    type="button"
                    class="btn btn--danger btn--sm text-xs py-0.5 px-2"
                    (click)="removeRosterRole(role)"
                    [disabled]="rosterRoleSaving()"
                  >
                    {{ t('events.detail.remove_role') }}
                  </button>
                </div>
              } @empty {
                <p class="text-xs text-[var(--color-text-secondary)] py-2">
                  {{ t('events.detail.no_extra_roles') }}
                </p>
              }
            </div>
          </section>
        </div>
      </app-dialog>
    }

    <!-- 4b. ROSTER SUGGESTIONS PREVIEW -->
    @if (rosterSuggestionsOpen()) {
      <app-dialog
        [title]="t('events.detail.suggestion_title')"
        size="lg"
        (closed)="closeRosterSuggestions()"
      >
        <div class="grid gap-4">
          <p class="text-xs text-[var(--color-text-secondary)]">
            {{ t('events.detail.suggestion_body') }}
          </p>

          @if (rosterSuggestionRows().length > 0) {
            <div class="overflow-x-auto">
              <table class="table text-xs">
                <thead>
                  <tr>
                    <th class="text-left">{{ t('events.detail.seat') }}</th>
                    <th class="text-left">{{ t('events.detail.member') }}</th>
                    <th class="text-left">{{ t('events.detail.weaponLevel') }}</th>
                    <th class="text-left">{{ t('events.detail.preference') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of rosterSuggestionRows(); track row.seatKey) {
                    <tr>
                      <td class="font-medium text-[var(--color-text)]">
                        {{ row.buildName }} · {{ row.position }}
                      </td>
                      <td>{{ row.username }}</td>
                      <td>
                        @if (row.proficiency; as level) {
                          <span class="chip" [class]="'chip chip--' + level.tone">{{ level.label }}</span>
                        } @else {
                          <span class="text-secondary">—</span>
                        }
                      </td>
                      <td class="text-secondary">{{ row.preferenceLabel }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <p class="text-xs text-disabled italic">
              {{ t('events.detail.no_free_seat') }}
            </p>
          }

          @if ((rosterSuggestions()?.unplaced_members?.length ?? 0) > 0) {
            <p class="text-xs text-warning">
              ⚠ {{ t('events.detail.unplaced', { count: rosterSuggestions()?.unplaced_members?.length ?? 0 }) }}
            </p>
          }
          @if ((rosterSuggestions()?.unfilled_seats?.length ?? 0) > 0) {
            <p class="text-xs text-warning">
              ⚠ {{ t('events.detail.unfilled', { count: rosterSuggestions()?.unfilled_seats?.length ?? 0 }) }}
            </p>
          }
        </div>

        <div dialogFooter class="flex items-center justify-end gap-2 w-full">
          <button type="button" class="btn btn--outline btn--sm" (click)="closeRosterSuggestions()">
            {{ t('events.detail.suggestion_dismiss') }}
          </button>
          <button
            type="button"
            class="btn btn--primary btn--sm"
            [disabled]="rosterCommandSaving() || rosterSuggestionRows().length === 0"
            (click)="applyRosterSuggestions()"
          >
            {{ t('events.detail.suggestion_apply') }}
          </button>
        </div>
      </app-dialog>
    }

    <!-- 5. ADD MEMBER DIALOGS -->
    @if (draftMember(); as member) {
      <app-dialog [title]="t('events.lobby.addMember')" size="md" (closed)="closeMemberForm()">
        <form class="grid gap-4" (submit)="onMemberSubmit($event)">
          <div class="surface flex items-center gap-3 p-3">
            <app-avatar [username]="member.title" size="sm" />
            <div class="min-w-0">
              <p class="label">{{ t('events.detail.member') }}</p>
              <p class="text-sm font-semibold text-[var(--color-text)] truncate">
                {{ member.title }}
              </p>
            </div>
          </div>

          @if (compLoading()) {
            <app-loading [label]="t('common.loading')" />
          } @else {
            <label>
              <span class="label">Build / slot primaria *</span>
              <select
                class="select"
                required
                [value]="draftMemberPrimaryBuildId()"
                (change)="onMemberPrimaryBuildChange($event)"
              >
                <option value="">{{ t('events.detail.select_build_slot') }}</option>
                <option [value]="fillValue">{{ t('events.detail.fill_option') }}</option>
                @for (entry of availableBuilds(); track entry.build_id) {
                  <option [value]="entry.build_id">
                    {{ entry.build.name }} &middot; {{ roleLabelName(entry.build.role) }}
                    @if (entry.build.category_name) {
                      ({{ entry.build.category_name }})
                    }
                  </option>
                }
              </select>
            </label>

            @if (draftMemberPrimaryBuildId() && draftMemberPrimaryBuildId() !== fillValue) {
              <label>
                <span class="label">Build / slot secondaria</span>
                <select
                  class="select"
                  [value]="draftMemberSecondaryBuildId()"
                  (change)="onMemberSecondaryBuildChange($event)"
                >
                  <option value="">{{ t('common.none') }} ({{ t('common.optional') }})</option>
                  @for (entry of availableBuilds(); track entry.build_id) {
                    <option [value]="entry.build_id">
                      {{ entry.build.name }} &middot; {{ roleLabelName(entry.build.role) }}
                    </option>
                  }
                </select>
              </label>
            }

            @if (memberError()) {
              <p class="text-xs font-semibold text-[var(--color-danger)]" aria-live="polite">
                {{ memberError() }}
              </p>
            }

            <div class="flex justify-end gap-2 pt-3 border-t border-[var(--color-border)]">
              <button type="button" class="btn btn--ghost btn--sm" (click)="closeMemberForm()">
                {{ t('common.cancel') }}
              </button>
              <button type="submit" class="btn btn--primary btn--sm" [disabled]="memberSaving()">
                {{ t('common.confirm') }}
              </button>
            </div>
          }
        </form>
      </app-dialog>
    }

    <!-- 6. SEARCH DIALOGS -->
    @if (showMemberSearch()) {
      <app-search-dialog
        title="Add a Member"
        [options]="memberSearchOptions()"
        [loading]="memberSearchLoading()"
        [showDateFilters]="false"
        (filterChange)="onMemberSearchFilter($event)"
        (select)="onMemberSelected($event)"
        (close)="closeMemberSearch()"
      />
    }
    @if (showCompSearch()) {
      <app-search-dialog
        [title]="t('events.detail.link_comp')"
        [options]="compSearchOptions()"
        [loading]="compSearchLoading()"
        [showDateFilters]="true"
        [showOwnershipScope]="true"
        [scope]="compSearchScope()"
        (scopeChange)="setCompSearchScope($event)"
        (filterChange)="onCompSearchFilter($event)"
        (select)="onCompSelected($event)"
        (close)="showCompSearch.set(false)"
      />
    }

    @if (showBattleSearch()) {
      <app-search-dialog
        [title]="t('events.detail.search_battles')"
        [options]="battleSearchOptions()"
        [loading]="battleSearchLoading()"
        [showDateFilters]="false"
        (filterChange)="onBattleSearchFilter($event)"
        (select)="onBattleSelected($event)"
        (close)="showBattleSearch.set(false)"
      />
    }

    @if (showSplitSearch()) {
      <app-search-dialog
        [title]="t('events.detail.link_split')"
        [options]="splitSearchOptions()"
        [loading]="splitSearchLoading()"
        [showDateFilters]="true"
        (filterChange)="onSplitSearchFilter($event)"
        (select)="onSplitSelected($event)"
        (close)="showSplitSearch.set(false)"
      />
    }

    <!-- 7. CONFIRMATION DIALOG -->
    @if (visiblePendingConfirm(); as confirm) {
      <app-dialog [title]="confirmTitle(confirm)" size="sm" (closed)="cancelConfirm()">
        <p class="text-sm text-[var(--color-text)]">{{ confirmMessage(confirm) }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost btn--sm" (click)="cancelConfirm()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--sm"
            [class.btn--danger]="confirm.kind !== 'archive' && confirm.kind !== 'uncancel'"
            [class.btn--tonal]="confirm.kind === 'archive' || confirm.kind === 'uncancel'"
            (click)="runConfirm()"
          >
            {{ confirmActionLabel(confirm) }}
          </button>
        </div>
      </app-dialog>
    }

    <!-- 8. SEAT DETAILS & ABILITIES DIALOG (on item click) -->
    @if (inspectDialogSeat(); as seat) {
      <app-dialog
        [title]="seat.build_name"
        [subtitle]="
          'Party ' +
          seat.party_number +
          ' · Pos. #' +
          seat.position +
          ' · ' +
          rosterSeatRoleLabel(seat) +
          (seat.participant ? ' (' + seat.participant.username + ')' : ' (Libero)')
        "
        size="lg"
        (closed)="inspectDialogSeat.set(null)"
      >
        <div class="space-y-4">
          <!-- Role & Player info banner -->
          <div
            class="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)]"
          >
            <div class="flex items-center gap-3">
              <span class="font-mono text-2xl font-black" [class]="roleGlyphColor(seat.role)">
                {{ roleGlyph(seat.role) }}
              </span>
              <div>
                <div class="flex items-center gap-2">
                  <span class="chip font-bold text-xs" [class]="roleChip(seat.role)">
                    {{ rosterSeatRoleLabel(seat) }}
                  </span>
                  <span class="text-sm font-bold text-white">{{ seat.build_name }}</span>
                  <span class="text-xs font-mono text-[var(--color-text-secondary)]"
                    >#{{ seat.position }}</span
                  >
                </div>
                @if (seat.participant; as p) {
                  <div
                    class="flex items-center gap-1.5 mt-1 text-xs text-[var(--color-text-secondary)]"
                  >
                    <app-avatar [username]="p.username" size="xs" />
                    <span>{{ t('events.detail.assigned_to') }} <strong class="text-white">{{ p.username }}</strong></span>
                  </div>
                } @else {
                  <span class="text-xs text-[var(--color-text-tertiary)] italic">{{ t('events.detail.seat_open') }}</span>
                }
              </div>
            </div>

            @if (rosterSeatBuildItems(seat).some((i) => i.loadout === 'swap')) {
              <div
                class="flex items-center gap-1 p-0.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]"
              >
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs rounded-md font-medium transition-all"
                  [class.bg-white/10]="dialogLoadout() === 'main'"
                  [class.text-white]="dialogLoadout() === 'main'"
                  [class.text-[var(--color-text-secondary)]]="dialogLoadout() !== 'main'"
                  (click)="dialogLoadout.set('main')"
                >
                  Main Set
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs rounded-md font-medium transition-all"
                  [class.bg-white/10]="dialogLoadout() === 'swap'"
                  [class.text-white]="dialogLoadout() === 'swap'"
                  [class.text-[var(--color-text-secondary)]]="dialogLoadout() !== 'swap'"
                  (click)="dialogLoadout.set('swap')"
                >
                  Swap Set
                </button>
              </div>
            }
          </div>

          <!-- Equipment Paper Doll & Abilità Grid -->
          <div class="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
            <div class="md:col-span-6">
              <div
                class="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
              >
                <p
                  class="text-xs font-bold uppercase tracking-wider text-[var(--color-text-secondary)] mb-3"
                >
                  Equipaggiamento {{ dialogLoadout() === 'main' ? 'Principale' : 'di Swap' }}
                </p>
                <app-equipment-grid [items]="dialogItems(seat)" />
              </div>
            </div>

            <div class="md:col-span-6 space-y-3">
              <p
                class="text-xs font-bold uppercase tracking-wider text-[var(--color-text-secondary)]"
              >
                {{ t('events.detail.abilities_and_passives') }}
              </p>

              @let rows = dialogAbilityRows(seat);
              @if (rows.length > 0) {
                <div class="space-y-2 max-h-[360px] overflow-y-auto scrollbar-thin pr-1">
                  @for (row of rows; track row.slot) {
                    <div
                      class="p-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] space-y-2"
                    >
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-bold text-white">{{ row.itemName }}</span>
                        <span class="chip chip--neutral font-mono text-xs uppercase">{{
                          row.slot
                        }}</span>
                      </div>

                      <div class="grid gap-1.5">
                        @for (slot of row.slots; track slot.label + slot.index) {
                          @let chosen = selectedChoiceInSlot(slot);
                          @if (chosen) {
                            <div
                              class="flex items-center gap-2.5 rounded-lg bg-[var(--color-surface)] px-2.5 py-1.5 border border-white/5"
                            >
                              <span
                                class="font-mono text-xs font-bold px-1.5 py-0.5 rounded bg-white/10 text-white min-w-6 text-center"
                              >
                                {{ slot.label }}
                              </span>
                              <img
                                [src]="iconUrlForSpell(chosen.id)"
                                [alt]="chosen.name"
                                class="h-6 w-6 rounded object-contain border border-white/10 bg-black/40"
                                loading="lazy"
                              />
                              <div class="min-w-0 flex-1">
                                <p class="text-xs font-semibold text-white truncate">
                                  {{ chosen.name }}
                                </p>
                              </div>
                            </div>
                          }
                        }
                      </div>
                    </div>
                  }
                </div>
              } @else {
                <p
                  class="text-xs text-[var(--color-text-secondary)] p-4 rounded-lg bg-[var(--color-surface-2)] text-center"
                >
                  {{ t('events.detail.no_abilities_selection') }}
                </p>
              }
            </div>
          </div>
        </div>

        <div dialogFooter>
          <button
            type="button"
            class="btn btn--outline btn--sm"
            (click)="inspectDialogSeat.set(null)"
          >
            {{ t('common.close') }}
          </button>
        </div>
      </app-dialog>
    }

    <!-- 9. FLOATING WEAPON SPELLS TOOLTIP (on hover) -->
    @if (activeWeaponTooltip(); as tip) {
      <div
        class="fixed z-50 pointer-events-none rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-3 shadow-2xl backdrop-blur-md max-w-xs transition-opacity duration-150"
        [style.left.px]="tip.x"
        [style.top.px]="tip.y"
      >
        <div class="flex items-center gap-2.5 pb-2 mb-2 border-b border-white/10">
          @if (tip.icon) {
            <img
              [src]="tip.icon"
              [alt]="tip.name"
              class="h-8 w-8 object-contain rounded-md border border-white/10 bg-white/5 p-0.5"
            />
          }
          <div class="min-w-0 flex-1">
            <p class="text-xs font-bold text-white truncate">{{ tip.name }}</p>
            @if (tip.tier) {
              <span class="text-xs font-mono text-[var(--color-primary)] font-semibold">{{
                tip.tier
              }}</span>
            }
          </div>
        </div>

        @if (tip.spells.length > 0) {
          <div class="space-y-1.5">
            <p
              class="text-xs uppercase font-bold tracking-wider text-[var(--color-text-tertiary)]"
            >
              {{ t('events.detail.abilities_selected') }}
            </p>
            @for (spell of tip.spells; track spell.key + spell.name) {
              <div
                class="flex items-center gap-2 rounded-md bg-white/5 px-2 py-1 border border-white/5"
              >
                <span
                  class="font-mono text-xs font-bold px-1.5 py-0.2 rounded bg-white/10 text-white min-w-5 text-center"
                >
                  {{ spell.key }}
                </span>
                @if (spell.iconUrl) {
                  <img
                    [src]="spell.iconUrl"
                    [alt]="spell.name"
                    class="h-5 w-5 rounded object-contain"
                  />
                }
                <span class="text-xs text-white font-medium truncate">{{ spell.name }}</span>
              </div>
            }
          </div>
        } @else {
          <p class="text-xs text-[var(--color-text-secondary)] italic">
            {{ t('events.detail.no_abilities_short') }}
          </p>
        }
      </div>
    }
  `,
  styles: `
    @layer components {
      :host {
        display: block;
        color: var(--color-text);
      }
      /* Resolve legacy dark-theme utility classes through semantic tokens. */
      :host ::ng-deep [class~='text-white'] {
        color: var(--color-text) !important;
      }
      :host ::ng-deep [class~='text-secondary'] {
        color: var(--color-text-secondary) !important;
      }
      :host ::ng-deep [class~='text-disabled'] {
        color: var(--color-text-disabled) !important;
      }
      :host ::ng-deep [class~='hover:text-white']:hover {
        color: var(--color-text) !important;
      }
      :host ::ng-deep [class~='bg-white/5'] {
        background-color: color-mix(in srgb, var(--color-text) 5%, transparent) !important;
      }
      :host ::ng-deep [class~='bg-white/10'] {
        background-color: color-mix(in srgb, var(--color-text) 10%, transparent) !important;
      }
      :host ::ng-deep [class~='border-white/5'],
      :host ::ng-deep [class~='border-white/10'] {
        border-color: color-mix(in srgb, var(--color-text) 16%, transparent) !important;
      }
      :host ::ng-deep [class~='bg-black/40'] {
        background-color: var(--color-surface-3) !important;
      }
      :host ::ng-deep .rounded-xl,
      :host ::ng-deep .rounded-2xl {
        border-radius: var(--radius-cards);
        box-shadow: none;
      }
      :host ::ng-deep .rounded-lg,
      :host ::ng-deep .rounded-md {
        border-radius: var(--radius-cards);
        box-shadow: none;
      }
      :host ::ng-deep .border {
        border-color: var(--color-border);
      }
      .event-detail__label {
        color: var(--color-text-secondary);
        font-family: var(--font-universalsans);
        font-size: 0.75rem;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .event-detail__value {
        color: var(--color-text);
        font-family: var(--font-geistmono, monospace);
        font-size: clamp(1.25rem, 2vw, 1.5rem);
        font-weight: 600;
        letter-spacing: -0.02em;
      }
      .event-detail__value-sm {
        color: var(--color-text);
        font-family: var(--font-geistmono, monospace);
        font-size: 1rem;
        font-weight: 600;
      }
      .build-choice-panel {
        display: grid;
        gap: 0.625rem;
        padding: 0.875rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-cards);
        background: var(--color-surface-1);
      }
      .build-choice-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
        gap: 0.625rem;
        max-height: min(38vh, 25rem);
        overflow-y: auto;
        padding: 0.125rem;
      }
      .build-choice-card {
        display: flex;
        min-width: 0;
        align-items: center;
        gap: 0.75rem;
        padding: 0.625rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-cards);
        background: var(--color-surface);
        color: var(--color-text);
        cursor: pointer;
        text-align: left;
        transition: border-color var(--motion-fast), background-color var(--motion-fast), transform var(--motion-fast);
      }
      .build-choice-card:hover,
      .build-choice-card:focus-visible,
      .build-choice-card--selected {
        border-color: var(--color-primary);
        background: var(--color-primary-container);
        transform: translateY(-1px);
      }
      .build-choice-card__icon,
      .build-choice-card__glyph {
        display: inline-flex;
        width: 4rem;
        height: 4rem;
        flex: 0 0 auto;
        align-items: center;
        justify-content: center;
        object-fit: contain;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-cards);
        background: var(--color-surface-2);
      }
      .build-choice-card__glyph {
        color: var(--color-primary);
        font-size: 1.25rem;
        font-weight: 700;
      }
      .build-choice-card__copy {
        display: grid;
        min-width: 0;
        gap: 0.2rem;
      }
      .build-choice-card__copy strong,
      .build-choice-card__copy small {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .build-choice-card__copy small {
        color: var(--color-text-secondary);
        font-size: 0.75rem;
      }
      .build-choice-card:disabled {
        cursor: not-allowed;
        transform: none;
        border-style: dashed;
        background: var(--color-surface-2);
      }
      .build-choice-card:disabled:hover {
        border-color: var(--color-border);
      }
      .build-choice-card__copy small.build-choice-card__reason {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        color: var(--color-text);
        font-weight: 600;
      }
      .event-detail__sub {
        color: var(--color-text-secondary);
        font-size: 0.75rem;
        margin-top: 0.25rem;
      }
      .event-detail__section-header {
        align-items: center;
        border-bottom: 1px solid var(--color-border);
        display: flex;
        flex-wrap: wrap;
        gap: 1rem;
        justify-content: space-between;
        padding: 0.875rem 1.25rem;
      }
      .event-detail__empty {
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        padding: 1.5rem;
      }
      .event-detail__fill-bar {
        background: var(--color-surface-2);
        border-radius: var(--radius-full);
        height: 0.375rem;
        overflow: hidden;
      }
      .event-detail__fill-bar span {
        background: var(--color-warning);
        border-radius: inherit;
        display: block;
        height: 100%;
        min-width: 0.25rem;
        transition: width 0.2s ease;
      }
      .event-detail__party-tab--active {
        border-bottom-color: var(--color-primary);
        color: var(--color-text);
      }
      .event-detail__roster-live {
        color: var(--color-text-secondary);
        font-size: 0.75rem;
        margin: 0;
        min-height: 1.125rem;
      }
      .event-detail__assignment-summary {
        align-items: flex-end;
        color: var(--color-text-secondary);
        display: flex;
        flex-direction: column;
        font-size: 0.8125rem;
        gap: 0.125rem;
        text-align: end;
      }
      .event-detail__assignment-summary strong {
        color: var(--color-text);
        font-size: 0.9375rem;
        font-weight: 600;
      }
      .event-detail__roster-seat {
        align-items: center;
        display: grid;
        gap: 0.75rem;
        grid-template-columns: minmax(0, 1fr) auto;
        padding: 0.75rem 1rem;
      }
    }
    /* The board below sits outside the layer: an unlayered global reset would otherwise win
       over its borders and padding. */
      /* ---------- Event strip ---------- */
      .event-strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;
        margin-bottom: 1.25rem;
        padding: 1rem 1.25rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-cards);
        background: var(--color-surface);
      }
      .event-strip__main {
        display: grid;
        flex: 1 1 32rem;
        min-width: 0;
        gap: 0.75rem;
      }
      .event-strip__chips {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.375rem;
      }
      .event-strip__facts {
        display: flex;
        flex-wrap: wrap;
        gap: 0.75rem 1.75rem;
      }
      .event-strip__fact dt {
        font-size: 0.75rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--color-text-secondary);
      }
      .event-strip__fact dd {
        margin-top: 0.125rem;
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--color-text);
      }
      .event-strip__capacity {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
      }
      .event-strip__meter {
        display: inline-block;
        width: 4.5rem;
        height: 0.375rem;
        overflow: hidden;
        border-radius: var(--radius-full);
        background: var(--color-surface-2, var(--color-surface-muted));
      }
      .event-strip__meter > span {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: var(--color-success);
        transition: width 300ms ease;
      }
      .event-strip__description {
        max-width: 64rem;
        font-size: 0.8125rem;
        color: var(--color-text-secondary);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .event-strip__me {
        flex: none;
      }
      .my-status {
        display: grid;
        gap: 0.125rem;
        min-width: 13rem;
        padding: 0.625rem 0.875rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-smallcards);
        background: var(--color-surface-2, var(--color-surface-muted));
        text-align: left;
        transition: border-color var(--motion-fast), background-color var(--motion-fast);
      }
      .my-status:hover {
        border-color: var(--color-border-strong);
      }
      .my-status:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .my-status--seated {
        border-color: color-mix(in oklab, var(--role-accent) 60%, var(--color-border));
        border-left: 4px solid var(--role-accent);
      }
      .my-status--waiting {
        border-left: 4px solid var(--color-warning);
      }
      .my-status__label {
        font-size: 0.75rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--color-text-secondary);
      }
      .my-status__value {
        font-size: 0.875rem;
        font-weight: 700;
        color: var(--color-text);
      }
      .my-status__join {
        min-height: 2.75rem;
        padding-inline: 1.25rem;
      }
      .live-dot {
        display: inline-block;
        width: 0.5rem;
        height: 0.5rem;
        flex: none;
        border-radius: var(--radius-full);
        background: var(--color-success);
        box-shadow: 0 0 0 0 color-mix(in oklab, var(--color-success) 60%, transparent);
        animation: live-pulse 2s ease-out infinite;
      }
      @keyframes live-pulse {
        0% {
          box-shadow: 0 0 0 0 color-mix(in oklab, var(--color-success) 55%, transparent);
        }
        70% {
          box-shadow: 0 0 0 0.375rem transparent;
        }
        100% {
          box-shadow: 0 0 0 0 transparent;
        }
      }

      /* ---------- Overview ---------- */
      .lobby-overview {
        display: grid;
        gap: 1rem;
        align-items: start;
      }
      @media (min-width: 64rem) {
        .lobby-overview {
          grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
        }
      }

      /* ---------- Parties board ---------- */
      .party-room {
        display: grid;
        gap: 0.875rem;
      }
      .party-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.75rem 1rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-cards);
        background: var(--color-surface);
      }
      .party-toolbar__status {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.8125rem;
        color: var(--color-text);
      }
      .party-toolbar__hint {
        color: var(--color-text-secondary);
      }
      .party-toolbar__actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }
      .party-mode {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.75rem 1rem;
        border: 1px solid var(--color-primary);
        border-radius: var(--radius-cards);
        background: var(--color-primary-container);
        color: var(--color-text);
      }
      .party-mode__title {
        font-size: 0.875rem;
        font-weight: 700;
      }
      .party-mode__hint,
      .party-room__hint {
        font-size: 0.8125rem;
        color: var(--color-text-secondary);
      }
      .party-room__layout {
        display: grid;
        gap: 1rem;
        align-items: start;
      }
      /* Below the three-column width the comp status sits above the board, full width. */
      .party-status {
        order: -1;
        grid-column: 1 / -1;
      }
      @media (min-width: 64rem) {
        .party-room__layout {
          grid-template-columns: 18rem minmax(0, 1fr);
        }
        .party-bench {
          position: sticky;
          top: 1rem;
          max-height: calc(100vh - 2rem);
        }
      }
      @media (min-width: 96rem) {
        .party-room__layout {
          grid-template-columns: 18rem minmax(0, 1fr) 19rem;
        }
        .party-status {
          order: 0;
          grid-column: auto;
          position: sticky;
          top: 1rem;
          max-height: calc(100vh - 2rem);
          overflow-y: auto;
          overscroll-behavior: contain;
        }
      }
      .party-bench {
        display: grid;
        grid-template-rows: auto auto auto 1fr;
        gap: 0.625rem;
        min-height: 0;
        padding: 0.875rem;
        border: 1px solid var(--color-border);
        border-top: 4px solid var(--color-warning);
        border-radius: var(--radius-cards);
        background: var(--color-surface);
        transition: border-color var(--motion-fast), background-color var(--motion-fast);
      }
      .party-bench--drop {
        border-color: var(--color-warning);
        border-style: dashed;
        background: var(--color-warning-container);
      }
      .party-bench__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }
      .party-bench__title {
        font-family: var(--font-display);
        font-size: 0.875rem;
        font-weight: 800;
        letter-spacing: 0.02em;
        text-transform: uppercase;
        color: var(--color-text);
      }
      .party-bench__count {
        min-width: 1.75rem;
        padding: 0.125rem 0.5rem;
        border-radius: var(--radius-full);
        background: var(--color-warning-container);
        color: var(--color-warning);
        font-family: var(--font-mono);
        font-size: 0.8125rem;
        font-weight: 700;
        text-align: center;
      }
      .party-bench__drop {
        padding: 0.625rem;
        border: 2px dashed var(--color-warning);
        border-radius: var(--radius-md);
        font-size: 0.8125rem;
        font-weight: 700;
        text-align: center;
        color: var(--color-warning);
      }
      .party-bench__list {
        display: grid;
        align-content: start;
        gap: 0.5rem;
        min-height: 0;
        overflow-y: auto;
      }
      .party-bench__empty {
        padding: 1.5rem 0.5rem;
        font-size: 0.8125rem;
        text-align: center;
        color: var(--color-text-secondary);
      }
      .bench-card {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: 0.5rem;
        padding: 0.625rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-smallcards);
        background: var(--color-surface-1, var(--color-bg));
        transition: border-color var(--motion-fast), opacity var(--motion-fast);
      }
      .bench-card--draggable {
        cursor: grab;
      }
      .bench-card--draggable:hover {
        border-color: var(--color-border-strong);
      }
      .bench-card--mine {
        border-color: var(--color-primary);
      }
      .bench-card--dragging {
        opacity: 0.4;
      }
      .bench-card__who {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        min-width: 0;
      }
      .bench-card__who > .min-w-0 {
        flex: 1;
      }
      .bench-card__name {
        display: flex;
        align-items: center;
        gap: 0.375rem;
        overflow: hidden;
        font-size: 0.8125rem;
        font-weight: 700;
        color: var(--color-text);
        white-space: nowrap;
      }
      .bench-card__builds {
        overflow: hidden;
        font-size: 0.75rem;
        color: var(--color-text-secondary);
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bench-card__fit {
        margin-top: 0.25rem;
      }
      .party-bench__sorted {
        font-size: 0.75rem;
        color: var(--color-text-secondary);
      }
      .seat__warn {
        margin-top: 0.25rem;
      }
      .bench-card__alt {
        color: var(--color-text-muted);
      }
      .bench-card__place {
        grid-column: 1 / -1;
        justify-self: stretch;
      }
      .party-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr));
        gap: 1rem;
        align-items: start;
      }
      .party-card {
        overflow: hidden;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-cards);
        background: var(--color-surface);
      }
      .party-card__head {
        display: grid;
        gap: 0.5rem;
        padding: 0.875rem 1rem 0.75rem;
        border-bottom: 1px solid var(--color-border);
        background: var(--color-surface-2, var(--color-surface-muted));
      }
      .party-card__title-row {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .party-card__title {
        font-family: var(--font-display);
        font-size: 1rem;
        font-weight: 800;
        letter-spacing: 0.02em;
        text-transform: uppercase;
        color: var(--color-text);
      }
      .party-card__comp {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.75rem;
        color: var(--color-text-secondary);
      }
      .build-choice-party {
        grid-column: 1 / -1;
        margin: 0.25rem 0 0;
        font-size: 0.75rem;
        font-weight: 700;
        color: var(--color-text-secondary);
      }
      .party-mode-switch {
        display: flex;
        margin-bottom: 0.75rem;
      }
      .party-card__count {
        font-family: var(--font-mono);
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--color-text-secondary);
      }
      .party-card__meter {
        height: 0.375rem;
        overflow: hidden;
        border-radius: var(--radius-full);
        background: var(--color-surface);
      }
      .party-card__meter > span {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: var(--color-success);
        transition: width 300ms ease;
      }
      .party-card__roles {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem 0.75rem;
      }
      .party-card__role {
        display: inline-flex;
        align-items: center;
        gap: 0.3125rem;
        font-size: 0.75rem;
        color: var(--color-text-secondary);
      }
      .party-card__role-dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: var(--radius-full);
        background: var(--role-accent);
      }
      .party-card__seats {
        display: grid;
      }
      .seat {
        position: relative;
        display: flex;
        min-height: 3.75rem;
        align-items: center;
        gap: 0.75rem;
        padding: 0.5rem 0.75rem 0.5rem 1rem;
        border-bottom: 1px solid var(--color-border);
        background: var(--color-surface);
        transition: background-color var(--motion-fast), box-shadow var(--motion-fast), opacity var(--motion-fast);
        animation: seat-in 320ms cubic-bezier(0.2, 0.9, 0.3, 1.3);
      }
      .seat::before {
        content: '';
        position: absolute;
        inset: 0 auto 0 0;
        width: 4px;
        background: var(--role-accent);
      }
      .seat:last-child {
        border-bottom: 0;
      }
      .seat[draggable='true'] {
        cursor: grab;
      }
      .seat:hover {
        background: var(--color-surface-hover);
      }
      .seat--open {
        background: transparent;
        animation: none;
      }
      .seat--open::before {
        opacity: 0.35;
      }
      .seat--mine {
        background: color-mix(in oklab, var(--color-primary) 12%, var(--color-surface));
      }
      .seat--picked,
      .seat--target,
      .seat--highlight {
        box-shadow: inset 0 0 0 2px var(--color-primary);
      }
      .seat--drop {
        box-shadow: inset 0 0 0 2px var(--color-success);
        background: var(--color-success-container);
      }
      .seat--dragging {
        opacity: 0.4;
      }
      .seat--blocked {
        opacity: 0.55;
      }
      .seat__carried {
        flex: none;
        margin-left: auto;
        box-shadow: 0 0 0 1px currentColor;
      }
      .seat__level {
        flex: none;
      }
      @keyframes seat-in {
        from {
          transform: scale(0.97);
          background: color-mix(in oklab, var(--role-accent) 22%, var(--color-surface));
        }
        to {
          transform: scale(1);
        }
      }
      .seat__weapon {
        display: inline-flex;
        width: 2.75rem;
        height: 2.75rem;
        flex: none;
        align-items: center;
        justify-content: center;
        padding: 0.125rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        background: var(--color-surface-2, var(--color-surface-muted));
        color: var(--role-accent);
        font-size: 0.75rem;
        font-weight: 800;
        transition: border-color var(--motion-fast), transform var(--motion-fast);
      }
      .seat__weapon:hover {
        border-color: var(--role-accent);
        transform: translateY(-1px);
      }
      .seat__weapon:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .seat__weapon img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        pointer-events: none;
      }
      .seat__body {
        display: grid;
        flex: 1;
        min-width: 0;
        gap: 0.125rem;
      }
      .seat__build {
        display: flex;
        min-width: 0;
        align-items: baseline;
        gap: 0.5rem;
      }
      .seat__build-name {
        overflow: hidden;
        font-size: 0.8125rem;
        font-weight: 700;
        color: var(--color-text);
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .seat__role {
        flex: none;
        font-size: 0.75rem;
        font-weight: 800;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--role-accent);
      }
      .seat__occupant {
        display: flex;
        min-width: 0;
        align-items: center;
        gap: 0.375rem;
        font-size: 0.8125rem;
        color: var(--color-text);
      }
      .seat__occupant--open {
        font-style: italic;
        color: var(--color-text-muted);
      }
      .seat__name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .seat__you {
        flex: none;
        padding: 0 0.375rem;
        border-radius: var(--radius-badges);
        background: var(--color-primary);
        color: var(--color-on-primary);
        font-size: 0.75rem;
        font-weight: 800;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .seat__actions {
        display: flex;
        flex: none;
        align-items: center;
        gap: 0.25rem;
      }
      .icon-btn {
        display: inline-flex;
        width: 2rem;
        height: 2rem;
        align-items: center;
        justify-content: center;
        border-radius: var(--radius-md);
        color: var(--color-text-secondary);
        transition: background-color var(--motion-fast), color var(--motion-fast);
      }
      .icon-btn:hover:not(:disabled) {
        background: var(--color-surface-active);
        color: var(--color-text);
      }
      .icon-btn--danger:hover:not(:disabled) {
        background: var(--color-error-container);
        color: var(--color-error);
      }
      .icon-btn:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .icon-btn:disabled {
        cursor: not-allowed;
        opacity: 0.5;
      }
      @media (prefers-reduced-motion: reduce) {
        .event-detail__fill-bar span,
        .event-strip__meter > span,
        .party-card__meter > span,
        .seat,
        .seat__weapon,
        .bench-card,
        .party-bench,
        .my-status {
          transition: none;
        }
        .seat,
        .live-dot {
          animation: none;
        }
      }
  `,
})
export class EventDetailPage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly realtimeRoster = inject(RealtimeRosterService);
  private readonly translate = inject(TranslateService);
  private readonly albionAbilities = inject(AlbionAbilitiesService);
  private readonly destroyRef = inject(DestroyRef);
  private eventId = 0;
  /**
   * Bumped on every `load()` call (route navigation or explicit refresh) so a
   * response from a superseded load can detect it's stale and discard itself
   * instead of overwriting newer state or rebinding the roster socket to the
   * wrong event.
   */
  private loadGeneration = 0;
  /**
   * Generation of the load that currently owns the full-page spinner. Only a non-silent load
   * raises `loading`, so only a newer non-silent load may leave it raised on its behalf.
   */
  private loadingGeneration = 0;

  protected readonly event = signal<EventDetailView | null>(null);
  protected readonly eventLossEstimate = signal<BattleLossEstimate>(emptyLossEstimate());
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  /**
   * Management authority on a link, as the owning tenant decides it (`management-authority` is
   * served by the owner). Creator ids belong to the owner's tenant, so the local checks below
   * cannot answer for a link.
   */
  protected readonly linkCanManage = signal(false);
  protected readonly canEdit = computed(() => {
    const event = this.event();
    if (event?.is_link) return this.linkCanManage();
    const userId = this.auth.profile()?.user_id;
    return (
      this.auth.hasPermission('events.manage') ||
      (userId !== undefined && event?.created_by === userId)
    );
  });
  protected readonly canDelete = computed(() => {
    const event = this.event();
    if (event?.is_link) return this.linkCanManage();
    const userId = this.auth.profile()?.user_id;
    return (
      this.auth.hasPermission('events.manage') ||
      (userId !== undefined && event?.created_by === userId)
    );
  });
  protected readonly showEditForm = signal(false);
  protected readonly tab = signal<EventDetailTab>('overview');
  protected readonly pendingConfirm = signal<PendingConfirm | null>(null);
  protected readonly saving = signal(false);

  // Live timer tick for countdown
  protected readonly currentTime = signal<number>(Date.now());

  // Roster Builder Interactive Signals
  protected readonly rosterView = signal<'parties' | 'roles' | 'table'>('parties');
  /** Parties tab mode: seat players, or edit the parties themselves (managers only). */
  protected readonly partiesMode = signal<'assign' | 'structure'>('assign');
  protected readonly partiesModeOptions = computed<TabOption[]>(() => [
    { id: 'assign', label: this.t('events.parties.modeAssign') },
    { id: 'structure', label: this.t('events.parties.modeStructure') },
  ]);
  /** Party grouping of the signup builds, from the server's signup options. */
  protected readonly signupParties = computed<readonly EventSignupPartyGroup[]>(
    () => this.signupOptions()?.parties ?? [],
  );
  protected readonly draftRosterRolePartyId = signal('');
  protected readonly benchFilter = signal<'all' | 'unassigned'>('all');
  protected readonly benchSearch = signal('');
  protected readonly swapSourceSlot = signal<CompSlotRow | null>(null);
  protected readonly quickAssignSlot = signal<CompSlotRow | null>(null);
  protected readonly autoFilling = signal(false);
  protected readonly dragOverSlotKey = signal<string | null>(null);
  protected readonly draggedMember = signal<EventParticipant | null>(null);
  protected readonly draggedSeat = signal<EventRosterSeat | null>(null);
  protected readonly draggedBenchMember = signal<EventParticipant | null>(null);
  protected readonly dropTargetSeatKey = signal<string | null>(null);
  protected readonly isDropTargetBench = signal(false);
  /** The bundled ability catalog, loaded once and keyed by tier-stripped base identifier. */
  protected readonly abilityCatalog = signal<Record<string, OpenAlbionItemAbilities>>({});

  protected readonly tabOptions = computed<TabOption[]>(() => {
    const detail = this.event();
    const battlesCount = detail?.battles.length ?? 0;
    const splitsCount = detail?.splits.length ?? 0;
    return [
      { id: 'overview', label: this.t('events.tab.overview') },
      {
        id: 'parties',
        label: `${this.t('events.tab.parties')} (${this.rosterFilledSeats()}/${this.rosterSeatCount()})`,
      },
      { id: 'battles', label: `${this.t('events.tab.battles')} (${battlesCount})` },
      { id: 'splits', label: `${this.t('events.tab.splits')} (${splitsCount})` },
    ];
  });

  protected readonly showBattleLinkForm = signal(false);
  protected readonly showCompSearch = signal(false);
  protected readonly compSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly compSearchLoading = signal(false);
  protected readonly compSearchScope = signal<OwnershipScope>('mine');
  private lastCompSearchFilter = { search: '', dateFrom: '', dateTo: '' };
  protected readonly draftCompTitle = signal('');

  protected readonly showBattleSearch = signal(false);
  protected readonly battleSearchRaw = signal<SearchDialogOption[]>([]);
  protected readonly battleSearchTerm = signal('');
  protected readonly manualBattleIdInput = signal('');
  protected readonly canAddManualBattleId = computed(() => {
    const raw = this.manualBattleIdInput().trim().replace(/^#/, '');
    const num = parseInt(raw, 10);
    return !Number.isNaN(num) && num > 0;
  });

  protected readonly battleSearchOptions = computed<SearchDialogOption[]>(() => {
    const rawTerm = this.battleSearchTerm().trim();
    const term = rawTerm.toLowerCase();
    const items = this.battleSearchRaw();
    const filtered = !term
      ? items
      : items.filter(
          (option) =>
            String(option.id).includes(term) ||
            option.title.toLowerCase().includes(term) ||
            (option.subtitle?.toLowerCase().includes(term) ?? false) ||
            (option.chip?.toLowerCase().includes(term) ?? false),
        );

    const numericId = parseInt(rawTerm.replace(/^#/, ''), 10);
    if (!Number.isNaN(numericId) && numericId > 0 && !filtered.some((opt) => opt.id === numericId)) {
      return [
        {
          id: numericId,
          title: `Battle #${numericId}`,
          subtitle: 'Direct Battle ID',
          chip: 'Custom ID',
        },
        ...filtered,
      ];
    }
    return filtered;
  });
  protected readonly battleSearchLoading = signal(false);
  protected readonly battleLinksSaving = signal(false);
  protected readonly draftBattleLinks = signal<{ id: string; title: string }[]>([]);

  protected openBattleSearch(): void {
    this.showBattleSearch.set(true);
    if (this.battleSearchRaw().length === 0) {
      void this.loadGuildBattles();
    }
  }

  protected addManualBattleId(): void {
    const raw = this.manualBattleIdInput().trim().replace(/^#/, '');
    const num = parseInt(raw, 10);
    if (Number.isNaN(num) || num <= 0) return;
    const current = this.draftBattleLinks();
    if (!current.some((b) => b.id === String(num))) {
      this.draftBattleLinks.set([...current, { id: String(num), title: `Battle #${num}` }]);
    }
    this.manualBattleIdInput.set('');
  }
  protected readonly comps = signal<CompSummary[]>([]);
  protected readonly totalSplitValue = computed(() =>
    (this.event()?.splits ?? []).reduce(
      (sum, s) => sum + Number(s.net_value ?? s.estimated_market_value),
      0,
    ),
  );

  protected readonly showSplitSearch = signal(false);
  protected readonly splitSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly splitSearchLoading = signal(false);
  protected readonly draftTitle = signal('');
  protected readonly draftDescription = signal('');
  protected readonly draftCompId = signal('');
  /** Caller select value: a user id, or `RESET_CALLER` to hand it back to the creator. */
  protected readonly draftCallerId = signal('');
  protected readonly resetCaller = RESET_CALLER;
  /** Creator first, then every signed-up member: who can be picked as the caller. */
  protected readonly callerChoices = computed(() => {
    const detail = this.event();
    return detail
      ? callerCandidates(detail, (id) => this.t('events.caller.unknown', { id }), this.translate.locale())
      : [];
  });
  /** Creator's name when someone else calls the event, for the "reset to creator" option. */
  protected readonly callerReset = computed(() => {
    const detail = this.event();
    return detail && eventCallerId(detail) !== detail.created_by ? detail.created_by_username : null;
  });
  /** Caller's display name for the event strip. */
  protected readonly callerLabel = computed(() => {
    const detail = this.event();
    if (!detail) return '';
    return eventCallerName(detail) ?? this.t('events.caller.unknown', { id: eventCallerId(detail) });
  });
  protected readonly draftCallToArms = signal(false);
  protected readonly draftRegear = signal(false);
  protected readonly draftPingAlliance = signal(false);
  protected readonly allianceId = signal<string | null>(null);
  protected readonly allianceMembershipStatus = signal<string | null>(null);
  protected readonly canPingAlliance = computed(
    () =>
      this.auth.profile()?.tenant_kind === 'guild' &&
      Boolean(this.allianceId()) &&
      this.allianceMembershipStatus() === 'active',
  );
  protected readonly draftEventDate = signal('');
  protected readonly draftMassTime = signal('19:30');
  protected readonly draftStartTime = signal('20:00');

  protected readonly showJoinForm = signal(false);
  protected readonly showJoinConfirm = signal(false);
  /** Eligible guilds for signup attribution; only fetched in an alliance tenant. */
  protected readonly participationGuilds = signal<ParticipationGuildOption[]>([]);
  protected readonly participationGuildsState = signal<'idle' | 'loading' | 'ready' | 'error'>('idle');
  protected readonly selectedGuildTenantId = signal('');
  /** A guild tenant always attributes to itself; only an alliance tenant needs a guild choice. */
  protected readonly isAllianceTenant = computed(
    () => this.auth.profile()?.tenant_kind === 'alliance',
  );
  protected readonly selectedParticipationGuild = computed(
    () => this.participationGuilds().find((guild) => guild.tenant_id === this.selectedGuildTenantId()) ?? null,
  );
  protected readonly participationGuildSelectOptions = computed<readonly SelectOption[]>(() =>
    this.participationGuilds().map((guild) => ({
      value: guild.tenant_id,
      label: guild.name,
    })),
  );
  /** Multiple eligible guilds require an explicit choice; exactly one is preselected automatically. */
  protected readonly requiresGuildChoice = computed(
    () => this.isAllianceTenant() && this.participationGuilds().length > 1,
  );
  /** Signup cannot proceed until the guild list resolves with at least one option (alliance only). */
  protected readonly guildChoiceBlocked = computed(() => {
    if (!this.isAllianceTenant()) return false;
    return this.participationGuildsState() !== 'ready' || this.participationGuilds().length === 0;
  });
  protected readonly joinFormLoading = signal(false);
  protected readonly compLoading = signal(false);
  protected readonly joinSubmitting = signal(false);
  /** Server-side view of which builds the caller may sign up with; `null` until loaded or when it failed. */
  protected readonly signupOptions = signal<EventSignupOptions | null>(null);
  protected readonly signupAvailability = computed(() => {
    const map = new Map<number, SignupAvailability>();
    for (const build of this.signupOptions()?.builds ?? []) map.set(build.build_id, build.availability);
    return map;
  });
  protected readonly hasDeclaredWeapons = computed(
    () => this.signupOptions()?.has_declared_weapons ?? true,
  );
  /** True once the options loaded and the member has declared nothing: show the "declare weapons" hint. */
  protected readonly showWeaponsHint = computed(() => {
    const options = this.signupOptions();
    return options !== null && !options.has_declared_weapons;
  });
  protected readonly joinError = signal<string | null>(null);
  protected readonly availableBuilds = signal<CompBuildEntry[]>([]);
  protected readonly allBuilds = signal<BuildSummary[]>([]);
  protected readonly rosterBuildScope = signal<OwnershipScope>('mine');
  protected readonly rosterRoleManagerOpen = signal(false);
  protected readonly rosterRoleSaving = signal(false);
  protected readonly rosterRoleError = signal<string | null>(null);
  protected readonly draftRosterRoleBuildId = signal('');
  protected readonly draftPrimaryBuildId = signal('');
  protected readonly draftSecondaryBuildId = signal('');
  /** Sentinel `<option>` value standing for the virtual, build-less Fill role. */
  protected readonly fillValue = FILL_BUILD_VALUE;
  protected readonly isFillSelected = computed(
    () => this.draftPrimaryBuildId() === FILL_BUILD_VALUE,
  );
  protected readonly selectedJoinBuild = computed<CompBuildEntry | null>(() => {
    const buildId = Number(this.draftPrimaryBuildId());
    return buildId > 0 ? (this.buildIndex().get(buildId) ?? null) : null;
  });
  protected readonly selectedJoinWeapon = computed<BuildItemSlot | null>(() => {
    const buildId = this.selectedJoinBuild()?.build_id;
    return buildId ? (this.buildWeaponByBuildId().get(buildId) ?? null) : null;
  });
  protected readonly selectedJoinSecondaryBuild = computed<CompBuildEntry | null>(() => {
    const buildId = Number(this.draftSecondaryBuildId());
    return buildId > 0 ? (this.buildIndex().get(buildId) ?? null) : null;
  });

  protected readonly canManageParticipants = computed(() => {
    return this.canEdit();
  });

  protected readonly canViewOpponents = computed(() =>
    this.auth.hasPermission('intel.opponents.view'),
  );

  protected readonly showMemberSearch = signal(false);
  protected readonly memberSearchOptions = signal<SearchDialogOption[]>([]);
  protected readonly memberSearchLoading = signal(false);
  protected readonly draftMember = signal<SearchDialogOption | null>(null);
  private readonly assignBuildsPanel = viewChild<ElementRef<HTMLElement>>('assignBuildsPanel');
  private previouslyFocusedMemberTrigger: HTMLElement | null = null;
  protected readonly draftMemberPrimaryBuildId = signal('');
  protected readonly draftMemberSecondaryBuildId = signal('');
  protected readonly memberSaving = signal(false);
  protected readonly memberError = signal<string | null>(null);

  protected readonly rosterSnapshot = signal<EventRosterView | null>(null);
  protected readonly rosterSnapshotState = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly rosterSnapshotError = signal('');
  protected readonly rosterAnnouncement = signal('');
  protected readonly selectedRosterPartyNumber = signal(1);
  protected readonly rosterCommandSaving = signal(false);
  protected readonly rosterSwapSource = signal<EventRosterSeat | null>(null);
  protected readonly rosterAssignTarget = signal<EventRosterSeat | null>(null);

  protected readonly rosterSuggestions = signal<RosterSuggestions | null>(null);
  protected readonly rosterSuggestionsOpen = signal(false);
  protected readonly rosterSuggestionsLoading = signal(false);
  /** The suggested placements, enriched with the seat/build/member names the raw
   *  `RosterPlacement[]` doesn't carry, sorted by party then position. */
  protected readonly rosterSuggestionRows = computed(() => {
    const suggestions = this.rosterSuggestions();
    const roster = this.rosterSnapshot();
    if (!suggestions || !roster) return [];

    const seatsByKey = new Map(roster.seats.map((seat) => [seat.key, seat]));
    const namesByUserId = new Map<number, string>();
    for (const member of roster.bench) namesByUserId.set(member.user_id, member.username);
    for (const seat of roster.seats) {
      if (seat.participant) namesByUserId.set(seat.participant.user_id, seat.participant.username);
    }

    return suggestions.placements
      .map((placement) => {
        const seat = seatsByKey.get(placement.seat_key);
        if (!seat) return null;
        return {
          seatKey: placement.seat_key,
          buildName: seat.build_name,
          position: seat.position,
          partyNumber: seat.party_number,
          username: namesByUserId.get(placement.user_id) ?? `#${placement.user_id}`,
          proficiency: placement.score.proficiency
            ? {
                tone: WEAPON_FIT_CHIP[placement.score.proficiency].tone,
                label: this.t(WEAPON_FIT_CHIP[placement.score.proficiency].labelKey),
              }
            : null,
          preferenceLabel:
            placement.score.preference === 'primary'
              ? this.t('events.detail.preferencePrimary')
              : placement.score.preference === 'secondary'
                ? this.t('events.detail.preferenceSecondary')
                : '—',
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
      .sort((a, b) => a.partyNumber - b.partyNumber || a.position - b.position);
  });
  /** Total paper-doll slots, for the "n/10 slot" counter on the own-seat equipment card. */
  protected readonly SLOT_COUNT = SLOT_ORDER.length;
  protected readonly activeLegacyQuickAssignSlot = computed(() =>
    this.rosterSnapshot() === null ? this.quickAssignSlot() : null,
  );
  protected readonly visiblePendingConfirm = computed(() => {
    const confirm = this.pendingConfirm();
    return this.rosterSnapshot() !== null && this.isLegacyRosterConfirm(confirm) ? null : confirm;
  });

  protected readonly slotAssignments = signal<Map<string, number | null>>(new Map());
  protected readonly slotSavingKey = signal<string | null>(null);
  protected readonly slotRemovingKey = signal<string | null>(null);
  protected readonly buildDetails = signal<Map<number, BuildDetail>>(new Map());
  protected readonly hoveredSlotKey = signal<string | null>(null);
  protected readonly pinnedSlotKey = signal<string | null>(null);

  protected readonly buildWeaponByBuildId = computed<Map<number, BuildItemSlot>>(() => {
    const map = new Map<number, BuildItemSlot>();
    for (const [buildId, detail] of this.buildDetails()) {
      const weapon =
        detail.items.find((item) => item.slot === 'weapon' && item.loadout === 'main') ??
        detail.items.find((item) => item.slot === 'weapon');
      if (weapon) {
        map.set(buildId, weapon);
      }
    }
    return map;
  });

  private readonly pendingAddSlotBuildId = signal<number | null>(null);

  protected readonly currentParticipant = computed<EventParticipant | null>(() => {
    const detail = this.event();
    const userId = this.auth.profile()?.user_id ?? null;
    if (!detail || userId === null) return null;
    return detail.participants.find((participant) => participant.user_id === userId) ?? null;
  });

  protected readonly rosterParties = computed<readonly EventRosterParty[]>(() => {
    const grouped = new Map<number, EventRosterSeat[]>();
    for (const seat of this.rosterSnapshot()?.seats ?? []) {
      const seats = grouped.get(seat.party_number);
      if (seats) {
        seats.push(seat);
      } else {
        grouped.set(seat.party_number, [seat]);
      }
    }
    return [...grouped.entries()]
      .sort(([left], [right]) => left - right)
      .map(([partyNumber, seats]) => ({
        partyNumber,
        eventParty: partyForBoardNumber(this.rosterSnapshot()?.parties ?? [], partyNumber),
        seats: [...seats].sort(compareSeatsByRole),
      }));
  });

  protected readonly activeRosterParty = computed<EventRosterParty | null>(() => {
    const parties = this.rosterParties();
    return (
      parties.find((party) => party.partyNumber === this.selectedRosterPartyNumber()) ??
      parties[0] ??
      null
    );
  });

  protected readonly ownRosterSeat = computed<EventRosterSeat | null>(() => {
    const userId = this.auth.profile()?.user_id ?? null;
    if (userId === null) return null;
    return (
      this.rosterSnapshot()?.seats.find((seat) => seat.participant?.user_id === userId) ?? null
    );
  });

  protected readonly currentUserId = computed<number | null>(
    () => this.auth.profile()?.user_id ?? null,
  );

  /** Weapon icon of every build whose details are loaded, for the role board and "your spot". */
  protected readonly buildIconMap = computed<ReadonlyMap<number, string>>(() => {
    const icons = new Map<number, string>();
    for (const [buildId, weapon] of this.buildWeaponByBuildId()) {
      const url = this.renderItemIconUrl(weapon);
      if (url) icons.set(buildId, url);
    }
    return icons;
  });

  /** Every item of the viewer's seat build, both loadouts (the spot card splits them). */
  protected readonly mySpotItems = computed<BuildItemSlot[]>(() => {
    const seat = this.ownRosterSeat();
    return seat ? this.rosterSeatBuildItems(seat) : [];
  });

  /** The seat build's weapon when placed, otherwise the first-choice build's. */
  protected readonly mySpotWeaponIcon = computed(() => {
    const seat = this.ownRosterSeat();
    if (seat) return this.seatWeaponIconUrl(seat);
    const primary = this.currentParticipant()?.primary_build_id ?? null;
    return primary === null ? '' : (this.buildIconMap().get(primary) ?? '');
  });

  /** Briefly outlined after "Show in party" so the viewer finds their seat on the board. */
  protected readonly highlightedSeatKey = signal<string | null>(null);
  private highlightTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly isCurrentUserOnRosterBench = computed(() => {
    const userId = this.auth.profile()?.user_id ?? null;
    return (
      userId !== null && this.rosterSnapshot()?.bench.some((member) => member.user_id === userId)
    );
  });

  /**
   * The current member's own seat, rendered with the build page's paper doll and ability deck.
   *
   * Splitting by loadout here (rather than in the template) keeps the two grids independent, so the
   * swap panel only appears for builds that actually carry a swap set.
   */
  protected readonly ownSeatMainItems = computed(() => this.ownSeatItems('main'));
  protected readonly ownSeatSwapItems = computed(() => this.ownSeatItems('swap'));
  protected readonly ownSeatAbilityRows = computed(() =>
    this.abilityRowsFor(this.ownSeatMainItems()),
  );
  protected readonly ownSeatSwapAbilityRows = computed(() =>
    this.abilityRowsFor(this.ownSeatSwapItems()),
  );

  /** The seat selected for inspection in the compact right sidebar */
  protected readonly selectedInspectSeat = signal<EventRosterSeat | null>(null);

  /** Active seat shown in the right sidebar (selected, or user's own seat, or first seat) */
  protected readonly activeInspectSeat = computed<EventRosterSeat | null>(() => {
    return (
      this.selectedInspectSeat() ??
      this.ownRosterSeat() ??
      this.rosterParties()[0]?.seats[0] ??
      null
    );
  });

  protected readonly inspectLoadout = signal<'main' | 'swap'>('main');

  protected readonly activeInspectItems = computed<BuildItemSlot[]>(() => {
    const seat = this.activeInspectSeat();
    if (!seat) return [];
    return this.rosterSeatBuildItems(seat).filter(
      (item) => (item.loadout ?? 'main') === this.inspectLoadout(),
    );
  });

  protected readonly activeInspectAbilityRows = computed(() => {
    return this.abilityRowsFor(this.activeInspectItems());
  });

  /** Seat inspected in the full modal dialog */
  protected readonly inspectDialogSeat = signal<EventRosterSeat | null>(null);
  protected readonly dialogLoadout = signal<'main' | 'swap'>('main');

  /** Tooltip showing weapon and selected spells on hover */
  protected readonly activeWeaponTooltip = signal<{
    name: string;
    tier?: string;
    icon?: string;
    role?: string;
    buildName: string;
    spells: { key: string; name: string; iconUrl: string }[];
    x: number;
    y: number;
  } | null>(null);

  /** Weapon of the seat an officer is filling from the waiting list, if it has one. */
  protected readonly assignWeaponKey = computed(() => this.rosterAssignTarget()?.weapon_key ?? null);
  protected readonly assignWeaponName = computed(() => {
    const key = this.assignWeaponKey();
    return key ? normalizeAlbionEquipmentName(key.replace(/^weapon:/, '')) : '';
  });

  /**
   * The waiting list. While a seat is being filled it is ordered by how well each member fits the
   * seat's weapon (main, good, basic, no declarations, not declared, locked last).
   */
  protected readonly filteredRosterBench = computed<readonly EventParticipant[]>(() => {
    const bench = this.rosterSnapshot()?.bench ?? [];
    const query = this.benchSearch().trim().toLowerCase();
    const matching = !query
      ? bench
      : bench.filter(
          (m) =>
            m.username.toLowerCase().includes(query) ||
            (m.primary_build_name?.toLowerCase().includes(query) ?? false) ||
            (m.secondary_build_name?.toLowerCase().includes(query) ?? false),
        );
    return sortBenchForWeapon(matching, this.assignWeaponKey());
  });

  /**
   * Builds the member can sign up with, one section per party when the event has several. A
   * build shows under every party that has a seat for it.
   */
  protected readonly joinBuildSections = computed<readonly JoinBuildSection[]>(() => {
    const entries = this.availableBuilds();
    const groups = this.signupParties();
    if (groups.length <= 1) return [{ key: 'all', title: null, entries }];
    const sections = groups
      .map((group) => {
        const ids = new Set(group.builds.map((build) => build.build_id));
        const label = group.name?.trim() || this.partyDefaultName(group.position);
        return {
          key: `party-${group.party_id}`,
          title: `${label} · ${group.comp_name}`,
          entries: entries.filter((entry) => ids.has(entry.build_id)),
        };
      })
      .filter((section) => section.entries.length > 0);
    return sections.length > 0 ? sections : [{ key: 'all', title: null, entries }];
  });

  protected readonly extraRosterRoles = computed<readonly EventRosterRole[]>(() =>
    (this.event()?.roster_roles ?? []).filter((role) => !role.is_fill),
  );

  /**
   * Builds that can become an extra role: anything not already one. A build the comp already has
   * is allowed — the extra role is one more seat of it.
   */
  protected readonly availableExtraRoleBuilds = computed<readonly BuildSummary[]>(() => {
    const unavailable = new Set(
      this.extraRosterRoles().flatMap((role) => (role.build_id === null ? [] : [role.build_id])),
    );
    return this.allBuilds().filter((build) => !unavailable.has(build.id));
  });

  protected readonly buildIndex = computed<Map<number, CompBuildEntry>>(() => {
    const map = new Map<number, CompBuildEntry>();
    for (const entry of this.availableBuilds()) {
      map.set(entry.build_id, entry);
    }
    return map;
  });

  protected readonly compSlots = computed<CompSlotRow[]>(() => {
    const slots: CompSlotRow[] = [];
    for (const entry of this.availableBuilds()) {
      for (let slotIndex = 0; slotIndex < entry.quantity; slotIndex++) {
        const key = `${entry.build_id}#${slotIndex}`;
        slots.push({
          key,
          buildId: entry.build_id,
          build: entry.build,
          slotIndex,
          role: entry.build.role,
        });
      }
    }
    return slots;
  });

  protected readonly compParties = computed<CompPartyGroup[]>(() => {
    const slots = this.compSlots();
    if (slots.length === 0) return [];

    const parties: CompPartyGroup[] = [];
    const partySize = 20;
    const numParties = Math.ceil(slots.length / partySize);

    for (let p = 0; p < numParties; p++) {
      const partySlots = slots.slice(p * partySize, (p + 1) * partySize);
      let filled = 0;
      for (const slot of partySlots) {
        if (this.slotAssignment(slot) !== null) {
          filled++;
        }
      }
      parties.push({
        partyNumber: p + 1,
        partyName: this.t('events.detail.party_num').replace('{number}', String(p + 1)),
        slots: partySlots,
        filledCount: filled,
        totalCount: partySlots.length,
      });
    }

    return parties;
  });

  protected readonly compSlotsByRole = computed<CompSlotGroup[]>(() => {
    const groups = new Map<BuildRole, CompSlotRow[]>();
    for (const slot of this.compSlots()) {
      let bucket = groups.get(slot.role);
      if (!bucket) {
        bucket = [];
        groups.set(slot.role, bucket);
      }
      bucket.push(slot);
    }
    return ROLE_ORDER.filter((role) => groups.has(role)).map((role) => ({
      role,
      slots: groups.get(role) ?? [],
    }));
  });

  protected readonly initialSlotAssignments = computed<Map<string, number | null>>(() => {
    const slots = this.compSlots();
    const detail = this.event();
    const assignments = new Map<string, number | null>();
    if (slots.length === 0 || !detail) return assignments;

    const byBuild = new Map<number, EventParticipant[]>();
    for (const participant of detail.participants) {
      const buildId = participant.primary_build_id;
      if (buildId === null) {
        continue;
      }
      const bucket = byBuild.get(buildId);
      if (bucket) {
        bucket.push(participant);
      } else {
        byBuild.set(buildId, [participant]);
      }
    }
    for (const slot of slots) {
      const bucket = byBuild.get(slot.buildId);
      const next = bucket?.shift();
      assignments.set(slot.key, next ? next.user_id : null);
    }
    return assignments;
  });

  protected readonly resolvedAssignments = computed<Map<string, number | null>>(() => {
    const merged = new Map<string, number | null>(this.initialSlotAssignments());
    for (const [key, value] of this.slotAssignments()) {
      merged.set(key, value);
    }
    return merged;
  });

  protected readonly filledSlotsCount = computed(() => {
    let count = 0;
    for (const value of this.resolvedAssignments().values()) {
      if (value !== null) count++;
    }
    return count;
  });

  protected readonly unassignedParticipants = computed<EventParticipant[]>(() => {
    const detail = this.event();
    if (!detail) return [];
    const assigned = new Set<number>();
    for (const value of this.resolvedAssignments().values()) {
      if (value !== null) assigned.add(value);
    }
    return detail.participants.filter((participant) => !assigned.has(participant.user_id));
  });

  protected readonly filteredBenchParticipants = computed<EventParticipant[]>(() => {
    const detail = this.event();
    if (!detail) return [];
    const filter = this.benchFilter();
    if (filter === 'unassigned') {
      return this.unassignedParticipants();
    }
    return detail.participants;
  });

  protected readonly countdownText = computed(() => {
    const detail = this.event();
    if (!detail) return '';
    this.currentTime(); // subscribe to tick
    if (detail.status === 'live') {
      return this.t('events.detail.countdown_live');
    }
    if (
      detail.status === 'stopped' ||
      detail.status === 'auto_stopped' ||
      detail.status === 'cancelled'
    ) {
      return this.t('events.detail.countdown_ended');
    }
    const diffMs = new Date(detail.event_date_utc).getTime() - Date.now();
    if (diffMs <= 0) {
      return 'Starting now';
    }
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const mins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
    const secs = Math.floor((diffMs % (1000 * 60)) / 1000);
    const timeStr = days > 0 ? `${days}d ${hours}h ${mins}m` : `${hours}h ${mins}m ${secs}s`;
    return this.t('events.detail.countdown_starts_in').replace('{time}', timeStr);
  });

  // Opponents table columns
  protected readonly opponentsColumns: readonly DataTableColumn<OpponentPerformanceView>[] = [
    {
      key: 'guild_name',
      label: 'common.name',
      sortable: true,
      searchable: true,
      accessor: (opp) => opp.guild_name || '',
      comparator: (a, b) => (a.guild_name || '').localeCompare(b.guild_name || ''),
    },
    {
      key: 'battles',
      label: 'events.detail.battles_count',
      sortable: true,
      accessor: (opp) => opp.battles,
      comparator: (a, b) => a.battles - b.battles,
      align: 'right',
    },
    {
      key: 'wins',
      label: 'events.detail.wins',
      sortable: true,
      accessor: (opp) => opp.wins,
      comparator: (a, b) => a.wins - b.wins,
      align: 'right',
    },
    {
      key: 'losses',
      label: 'events.detail.losses',
      sortable: true,
      accessor: (opp) => opp.losses,
      comparator: (a, b) => a.losses - b.losses,
      align: 'right',
    },
    {
      key: 'guild_kill_fame',
      label: 'events.detail.kill_fame',
      sortable: true,
      accessor: (opp) => opp.guild_kill_fame,
      comparator: (a, b) => a.guild_kill_fame - b.guild_kill_fame,
      align: 'right',
    },
    {
      key: 'opponent_kill_fame',
      label: 'battles.opponent',
      sortable: true,
      accessor: (opp) => opp.opponent_kill_fame,
      comparator: (a, b) => a.opponent_kill_fame - b.opponent_kill_fame,
      align: 'right',
    },
  ];

  protected readonly trackOpponent = (opponent: OpponentPerformanceView): unknown =>
    `${opponent.guild_id || opponent.guild_name}`;

  // Splits table columns
  protected readonly splitsColumns: readonly DataTableColumn<SplitSummary>[] = [
    {
      key: 'note',
      label: 'common.name',
      sortable: true,
      searchable: true,
      accessor: (split) => split.note || `Split #${split.id}`,
      comparator: (a, b) => {
        const aName = a.note || `Split #${a.id}`;
        const bName = b.note || `Split #${b.id}`;
        return aName.localeCompare(bName);
      },
    },
    {
      key: 'status',
      label: 'common.status',
      sortable: true,
      accessor: (split) => split.status,
      comparator: (a, b) => a.status.localeCompare(b.status),
    },
    {
      key: 'estimated_market_value',
      label: 'splits.estimated',
      sortable: true,
      accessor: (split) => split.estimated_market_value,
      comparator: (a, b) => a.estimated_market_value - b.estimated_market_value,
      align: 'right',
    },
    {
      key: 'net_value',
      label: 'splits.net_value',
      sortable: true,
      accessor: (split) => split.net_value ?? split.estimated_market_value,
      comparator: (a, b) => {
        const aVal = a.net_value ?? a.estimated_market_value;
        const bVal = b.net_value ?? b.estimated_market_value;
        return aVal - bVal;
      },
      align: 'right',
    },
    {
      key: 'actions',
      label: 'common.actions',
      align: 'right',
    },
  ];

  protected readonly trackSplit = (split: SplitSummary): unknown => split.id;

  // Battles table columns
  protected readonly battlesColumns: readonly DataTableColumn<EventBattleSummary>[] = [
    {
      key: 'albionbb_battle_id',
      label: 'events.detail.open_battle',
      sortable: true,
      accessor: (battle) => battle.albionbb_battle_id,
      comparator: (a, b) => a.albionbb_battle_id.localeCompare(b.albionbb_battle_id),
    },
    {
      key: 'battle_started_at',
      label: 'common.date',
      sortable: true,
      accessor: (battle) => battle.battle_started_at,
      comparator: (a, b) => a.battle_started_at.localeCompare(b.battle_started_at),
    },
    {
      key: 'outcome',
      label: 'common.status',
      sortable: true,
      accessor: (battle) => battle.outcome,
      comparator: (a, b) => outcomeSortRank(a.outcome) - outcomeSortRank(b.outcome),
    },
    {
      key: 'guild_players_count',
      label: 'battles.players',
      sortable: true,
      accessor: (battle) => battle.guild_players_count,
      comparator: (a, b) => a.guild_players_count - b.guild_players_count,
      align: 'right',
    },
    {
      key: 'guild_kills',
      label: 'battles.kills',
      sortable: true,
      accessor: (battle) => battle.guild_kills,
      comparator: (a, b) => a.guild_kills - b.guild_kills,
      align: 'right',
    },
    {
      key: 'guild_deaths',
      label: 'battles.deaths',
      sortable: true,
      accessor: (battle) => battle.guild_deaths,
      comparator: (a, b) => a.guild_deaths - b.guild_deaths,
      align: 'right',
    },
    {
      key: 'guild_kill_fame',
      label: 'battles.kill_fame',
      sortable: true,
      accessor: (battle) => battle.guild_kill_fame,
      comparator: (a, b) => a.guild_kill_fame - b.guild_kill_fame,
      align: 'right',
    },
    {
      key: 'opponent_guild_name',
      label: 'battles.opponent',
      sortable: true,
      searchable: true,
      accessor: (battle) => battle.opponent_guild_name || '',
      comparator: (a, b) => {
        const aName = a.opponent_guild_name || '';
        const bName = b.opponent_guild_name || '';
        return aName.localeCompare(bName);
      },
    },
    {
      key: 'actions',
      label: 'common.actions',
      align: 'right',
    },
  ];

  protected readonly trackBattle = (battle: EventBattleSummary): unknown => battle.id;

  // Participants table columns
  protected readonly participantsColumns: readonly DataTableColumn<EventParticipant>[] = [
    {
      key: 'username',
      label: 'common.username',
      sortable: true,
      searchable: true,
      accessor: (participant) => participant.username,
      comparator: (a, b) => a.username.localeCompare(b.username),
    },
    {
      key: 'primary_build_name',
      label: 'events.detail.primary_build',
      sortable: true,
      searchable: true,
      accessor: (participant) => participant.primary_build_name || '',
      comparator: (a, b) => {
        const aName = a.primary_build_name || '';
        const bName = b.primary_build_name || '';
        return aName.localeCompare(bName);
      },
    },
    {
      key: 'secondary_build_name',
      label: 'events.detail.secondary_build',
      sortable: true,
      searchable: true,
      accessor: (participant) => participant.secondary_build_name || '',
      comparator: (a, b) => {
        const aName = a.secondary_build_name || '';
        const bName = b.secondary_build_name || '';
        return aName.localeCompare(bName);
      },
    },
  ];

  protected readonly trackParticipant = (participant: EventParticipant): unknown =>
    participant.user_id;

  /** Chip describing how a waiting-list member fits the seat being filled; `null` outside assign mode. */
  protected benchFit(member: EventParticipant): FitChipView | null {
    const fit = weaponFit(member.weapons, this.assignWeaponKey());
    return fit === null ? null : this.fitChip(fit, member.weapons, this.assignWeaponKey());
  }

  /** Chip of a fit; a certified level reads "Main · Certified" with the certification icon. */
  private fitChip(
    fit: WeaponFit,
    weapons: readonly ParticipantWeapon[] | null | undefined,
    weaponKey: string | null | undefined,
  ): FitChipView {
    const chip = WEAPON_FIT_CHIP[fit];
    const level = this.t(chip.labelKey);
    if ((fit === 'main' || fit === 'basic') && weaponCertified(weapons, weaponKey)) {
      return {
        tone: chip.tone,
        label: this.t('weapons.levelCertified', { level }),
        icon: 'shield-check',
      };
    }
    return { tone: chip.tone, label: level, icon: chip.icon };
  }

  /** Warning for the member on a seat: danger when the weapon is locked for them, warning when undeclared. */
  protected seatWarning(seat: EventRosterSeat): 'locked' | 'not_declared' | null {
    return seat.participant ? seatWeaponWarning(seat.participant.weapons, seat.weapon_key) : null;
  }

  /** The seated member's level on the seat's weapon; warnings and "no weapons" are shown elsewhere. */
  protected seatLevel(seat: EventRosterSeat): FitChipView | null {
    if (!seat.participant) return null;
    const fit = weaponFit(seat.participant.weapons, seat.weapon_key);
    if (fit !== 'main' && fit !== 'basic') return null;
    return this.fitChip(fit, seat.participant.weapons, seat.weapon_key);
  }

  /**
   * The member being dragged (from the waiting list or a seat) or picked for a move. Every seat
   * then shows that member's level on its weapon, and the comp status panel lists their weapons.
   */
  protected readonly carriedMember = computed<(CarriedMember & { userId: number }) | null>(() => {
    const member =
      this.draggedBenchMember() ??
      this.draggedSeat()?.participant ??
      this.rosterSwapSource()?.participant ??
      null;
    return member
      ? { userId: member.user_id, username: member.username, weapons: member.weapons ?? [] }
      : null;
  });

  /** The carried member's fit for a seat; `null` on their own seat and on seats without a weapon. */
  protected carriedFit(
    seat: EventRosterSeat,
  ): (FitChipView & { fit: WeaponFit; username: string }) | null {
    const member = this.carriedMember();
    if (!member || seat.participant?.user_id === member.userId) return null;
    const fit = weaponFit(member.weapons, seat.weapon_key);
    if (fit === null) return null;
    return { fit, username: member.username, ...this.fitChip(fit, member.weapons, seat.weapon_key) };
  }

  protected readonly compStatusParties = computed<readonly CompStatusParty[]>(() =>
    this.rosterParties().map((party) => ({
      partyNumber: party.partyNumber,
      heading: this.rosterPartyHeading(party),
      seats: party.seats,
    })),
  );

  protected onBenchSearchInput(event: Event): void {
    this.benchSearch.set((event.target as HTMLInputElement).value);
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    this.route.paramMap.subscribe((params) => {
      const id = params.get('eventId');
      if (id) {
        this.realtimeRoster.close();
        this.rosterSnapshot.set(null);
        this.rosterSnapshotState.set('loading');
        this.rosterSnapshotError.set('');
        this.clearLegacyRosterInteractionState();
        this.rosterSwapSource.set(null);
        this.rosterAssignTarget.set(null);
        this.eventId = Number(id);
        this.showEditForm.set(false);
        this.showJoinForm.set(false);
        this.tab.set('overview');
        this.pendingConfirm.set(null);
        void this.load();
        void this.loadAllianceContext();
      }
    });

    const timer = setInterval(() => {
      this.currentTime.set(Date.now());
    }, 1000);

    this.destroyRef.onDestroy(() => {
      clearInterval(timer);
      if (this.highlightTimer !== null) clearTimeout(this.highlightTimer);
      this.realtimeRoster.close();
    });

    this.realtimeRoster.messages.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((message) => {
      const snapshot = this.rosterSnapshot();
      if (
        message.event_id !== this.eventId ||
        (snapshot !== null && message.roster_version < snapshot.roster_version)
      ) {
        return;
      }
      // The socket invalidates the complete event state, not only the seat snapshot:
      // signups, manager assignments, and role availability must stay synchronized.
      // `silent` keeps the current view mounted instead of flashing the full-page
      // loading state, so the update lands in real time rather than as a page refresh.
      void this.load(true);
    });

    this.onCompSearchFilter({ search: '', dateFrom: '', dateTo: '' });
    this.onBattleSearchFilter({ search: '', dateFrom: '', dateTo: '' });

    effect(() => {
      if (this.draftMember() !== null) {
        this.previouslyFocusedMemberTrigger = document.activeElement as HTMLElement | null;
        this.assignBuildsPanel()?.nativeElement.focus();
      } else if (this.previouslyFocusedMemberTrigger) {
        this.previouslyFocusedMemberTrigger.focus();
        this.previouslyFocusedMemberTrigger = null;
      }
    });
  }

  protected openRosterRoleManager(partyId?: number): void {
    this.rosterRoleError.set(null);
    this.draftRosterRoleBuildId.set('');
    const parties = this.rosterSnapshot()?.parties ?? [];
    // The server puts a role without a party on the last one; preselect the same.
    const preselected = partyId ?? parties[parties.length - 1]?.id;
    this.draftRosterRolePartyId.set(preselected === undefined ? '' : String(preselected));
    this.rosterBuildScope.set('mine');
    this.rosterRoleManagerOpen.set(true);
    void this.loadAllBuilds(true);
  }

  protected setRosterBuildScope(scope: OwnershipScope): void {
    if (this.rosterBuildScope() === scope) {
      return;
    }
    this.rosterBuildScope.set(scope);
    this.draftRosterRoleBuildId.set('');
    void this.loadAllBuilds(true);
  }

  protected extraBuildLabel(build: BuildSummary): string {
    const name = ownershipOptionLabel(build.name, build.created_by_username, this.rosterBuildScope());
    return name + ' · ' + this.roleLabelName(build.role);
  }

  protected closeRosterRoleManager(): void {
    this.rosterRoleManagerOpen.set(false);
    this.rosterRoleError.set(null);
  }

  protected onDraftRosterRoleBuildChange(event: Event): void {
    this.draftRosterRoleBuildId.set((event.target as HTMLSelectElement).value);
  }

  protected onDraftRosterRolePartyChange(event: Event): void {
    this.draftRosterRolePartyId.set((event.target as HTMLSelectElement).value);
  }

  protected async addRosterRole(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const buildId = Number(this.draftRosterRoleBuildId());
    if (!Number.isInteger(buildId) || buildId <= 0) return;
    const partyId = Number(this.draftRosterRolePartyId());

    this.rosterRoleSaving.set(true);
    this.rosterRoleError.set(null);
    try {
      await firstValueFrom(
        this.api.post(`api/events/${this.eventId}/roster-roles`, {
          build_id: buildId,
          ...(Number.isInteger(partyId) && partyId > 0 ? { party_id: partyId } : {}),
        }),
      );
      this.draftRosterRoleBuildId.set('');
      // Silent: adding a role reshapes the seats, but the page must not blink back to the top.
      await this.load(true);
      this.toasts.success(this.t('events.lobby.roleAdded'));
    } catch (error) {
      this.rosterRoleError.set(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.rosterRoleSaving.set(false);
    }
  }

  protected async removeRosterRole(role: EventRosterRole): Promise<void> {
    if (role.id === null) return;
    this.rosterRoleSaving.set(true);
    this.rosterRoleError.set(null);
    try {
      await firstValueFrom(this.api.delete(`api/events/${this.eventId}/roster-roles/${role.id}`));
      await this.load(true);
      this.toasts.success(this.t('events.lobby.roleRemoved'));
    } catch (error) {
      this.rosterRoleError.set(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.rosterRoleSaving.set(false);
    }
  }

  /** Opens the Parties tab and scrolls the viewer's own seat into view. */
  protected showOwnSeatInParty(): void {
    const seat = this.ownRosterSeat();
    this.tab.set('parties');
    if (seat) this.revealSeat(seat.key);
  }

  /** Scrolls a seat of the board into view and outlines it for a moment. */
  protected revealSeat(seatKey: string): void {
    if (typeof document === 'undefined') return;
    this.highlightedSeatKey.set(seatKey);
    if (this.highlightTimer !== null) clearTimeout(this.highlightTimer);
    this.highlightTimer = setTimeout(() => this.highlightedSeatKey.set(null), 2400);
    setTimeout(() => {
      document
        .getElementById(`event-seat-${seatKey}`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  /** Scrolls a board party's heading into view. */
  protected revealParty(partyNumber: number): void {
    if (typeof document === 'undefined') return;
    document
      .getElementById(`party-heading-${partyNumber}`)
      ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  protected roleAccent(role: string): string {
    return roleColorVar(role);
  }

  protected roleNameFor(role: string): string {
    const key = roleLabelKey(role);
    return key ? this.t(key) : role;
  }

  protected roleGlyphFor(role: string): string {
    return lobbyRoleGlyph(role);
  }

  protected partyRoles(party: EventRosterParty): PartyRoleCount[] {
    return partyRoleCounts(party.seats);
  }

  /** "Party 2" for an unnamed party. */
  protected partyDefaultName(position: number): string {
    return this.t('events.lobby.party', { number: position });
  }

  protected eventPartyName(party: EventParty): string {
    return party.name?.trim() || this.partyDefaultName(party.position);
  }

  /** Name of the party an extra role extends. */
  protected extraRolePartyName(role: EventRosterRole): string {
    const party = (this.rosterSnapshot()?.parties ?? []).find((entry) => entry.id === role.party_id);
    return party ? this.eventPartyName(party) : '';
  }

  /** Heading of a board party: the party's name, with "1/2" when its comp spans several. */
  protected rosterPartyHeading(party: EventRosterParty): string {
    return party.eventParty
      ? partyHeading(party.eventParty, party.partyNumber, (position) =>
          this.partyDefaultName(position),
        )
      : this.partyDefaultName(party.partyNumber);
  }

  /** Name of a seat's party for "your spot" style sentences. */
  protected seatPartyName(seat: EventRosterSeat): string {
    const party = partyForBoardNumber(this.rosterSnapshot()?.parties ?? [], seat.party_number);
    return party
      ? partyHeading(party, seat.party_number, (position) => this.partyDefaultName(position))
      : seatPartyLabel(seat, (position) => this.partyDefaultName(position));
  }

  protected setPartiesMode(mode: string): void {
    this.partiesMode.set(mode === 'structure' ? 'structure' : 'assign');
  }

  protected selectRosterParty(partyNumber: number): void {
    this.selectedRosterPartyNumber.set(partyNumber);
  }

  protected onRosterPartyKeydown(event: Event, partyNumber: number): void {
    if (
      event instanceof KeyboardEvent &&
      (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
    ) {
      event.preventDefault();
      const parties = this.rosterParties();
      const currentIndex = parties.findIndex((party) => party.partyNumber === partyNumber);
      if (currentIndex === -1) return;
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const next = parties[(currentIndex + offset + parties.length) % parties.length];
      this.selectRosterParty(next.partyNumber);
      (event.currentTarget as HTMLElement).parentElement
        ?.querySelector<HTMLElement>(`[aria-controls="event-party-panel-${next.partyNumber}"]`)
        ?.focus();
    }
  }

  protected rosterSeatPartyNumber(seat: EventRosterSeat): number {
    return seat.party_number;
  }

  protected rosterSeatPosition(seat: EventRosterSeat): number {
    return seat.position;
  }

  protected rosterSeatRoleLabel(seat: EventRosterSeat): string {
    return ROLE_ORDER.includes(seat.role as BuildRole)
      ? this.roleLabelName(seat.role as BuildRole)
      : seat.role;
  }

  protected rosterSeatBuildName(seat: EventRosterSeat): string {
    return seat.build_name;
  }

  protected rosterSeatBuildVersion(seat: EventRosterSeat): number {
    return seat.build_version;
  }

  protected rosterSeatBuildItems(seat: EventRosterSeat): BuildItemSlot[] {
    return this.slotTooltipItems(seat.build_id);
  }

  protected rosterSeatCount(): number {
    return this.rosterSnapshot()?.seats.length ?? 0;
  }

  protected rosterFilledSeats(): number {
    return (this.rosterSnapshot()?.seats ?? []).filter((seat) => seat.participant !== null).length;
  }

  protected rosterPartyFilledSeats(party: EventRosterParty): number {
    return party.seats.filter((seat) => seat.participant !== null).length;
  }

  protected rosterSeatKey(seat: EventRosterSeat): string {
    return seat.key;
  }

  protected beginRosterSwap(seat: EventRosterSeat): void {
    if (seat.participant === null) return;
    this.rosterAssignTarget.set(null);
    this.rosterSwapSource.set(seat);
  }

  protected selectRosterAssignTarget(seat: EventRosterSeat): void {
    if (seat.participant !== null) return;
    this.rosterSwapSource.set(null);
    this.rosterAssignTarget.set(seat);
  }

  protected cancelRosterCommandMode(): void {
    this.rosterSwapSource.set(null);
    this.rosterAssignTarget.set(null);
  }

  private isLegacyRosterConfirm(confirm: PendingConfirm | null): boolean {
    return confirm?.kind === 'clear-all';
  }

  private clearLegacyRosterInteractionState(): void {
    this.quickAssignSlot.set(null);
    this.swapSourceSlot.set(null);
    this.dragOverSlotKey.set(null);
    this.draggedMember.set(null);
    this.pendingAddSlotBuildId.set(null);
    this.showMemberSearch.set(false);
    this.closeMemberForm();
    if (this.isLegacyRosterConfirm(this.pendingConfirm())) {
      this.pendingConfirm.set(null);
    }
  }

  protected async assignBenchMemberToServerSeat(userId: number): Promise<void> {
    const target = this.rosterAssignTarget();
    const roster = this.rosterSnapshot();
    if (!target || !roster) return;

    await this.runServerRosterCommand(this.t('events.detail.member_assigned'), () =>
      firstValueFrom(
        this.api.put<EventRosterView>(
          `api/events/${this.eventId}/roster/seats/${encodeURIComponent(target.key)}`,
          { user_id: userId, expected_roster_version: roster.roster_version },
        ),
      ),
    );
  }

  protected async clearServerRosterSeat(seat: EventRosterSeat): Promise<void> {
    const roster = this.rosterSnapshot();
    const key = this.rosterSeatKey(seat);
    if (!roster) return;

    await this.runServerRosterCommand('Posto liberato.', () =>
      firstValueFrom(
        this.api.delete<EventRosterView>(
          `api/events/${this.eventId}/roster/seats/${encodeURIComponent(key)}`,
          { expected_roster_version: roster.roster_version },
        ),
      ),
    );
  }

  protected async swapServerRosterSeats(target: EventRosterSeat): Promise<void> {
    const source = this.rosterSwapSource();
    const roster = this.rosterSnapshot();
    const targetKey = this.rosterSeatKey(target);
    if (!source || !roster || source.key === targetKey) return;

    await this.runServerRosterCommand('Posti scambiati.', () =>
      firstValueFrom(
        this.api.post<EventRosterView>(`api/events/${this.eventId}/roster/swaps`, {
          source_seat_key: source.key,
          target_seat_key: targetKey,
          expected_roster_version: roster.roster_version,
        }),
      ),
    );
  }

  protected onSeatDragStart(event: DragEvent, seat: EventRosterSeat): void {
    if (!this.canManageParticipants() || !seat.participant || this.rosterCommandSaving()) return;
    this.draggedSeat.set(seat);
    this.draggedBenchMember.set(null);
    this.dropTargetSeatKey.set(null);
    this.isDropTargetBench.set(false);
    if (event.dataTransfer) {
      event.dataTransfer.setData(
        'text/plain',
        JSON.stringify({ type: 'seat', key: this.rosterSeatKey(seat) }),
      );
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  protected onSeatDragOver(event: DragEvent, seat: EventRosterSeat): void {
    if (!this.canManageParticipants() || this.rosterCommandSaving()) return;
    const isDraggingSeat = this.draggedSeat() !== null;
    const isDraggingBench = this.draggedBenchMember() !== null;
    if (!isDraggingSeat && !isDraggingBench) return;

    const seatKey = this.rosterSeatKey(seat);
    if (isDraggingSeat && this.rosterSeatKey(this.draggedSeat()!) === seatKey) {
      return;
    }

    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    if (this.dropTargetSeatKey() !== seatKey) {
      this.dropTargetSeatKey.set(seatKey);
    }
  }

  protected onSeatDragLeave(event: DragEvent, seat: EventRosterSeat): void {
    const seatKey = this.rosterSeatKey(seat);
    if (this.dropTargetSeatKey() === seatKey) {
      this.dropTargetSeatKey.set(null);
    }
  }

  protected async onSeatDrop(event: DragEvent, targetSeat: EventRosterSeat): Promise<void> {
    event.preventDefault();
    this.dropTargetSeatKey.set(null);
    const sourceSeat = this.draggedSeat();
    const benchMember = this.draggedBenchMember();
    this.draggedSeat.set(null);
    this.draggedBenchMember.set(null);
    this.isDropTargetBench.set(false);

    if (!this.canManageParticipants() || this.rosterCommandSaving()) return;

    if (sourceSeat) {
      const sourceKey = this.rosterSeatKey(sourceSeat);
      const targetKey = this.rosterSeatKey(targetSeat);
      if (sourceKey === targetKey) return;
      await this.performSeatSwap(sourceSeat, targetSeat);
    } else if (benchMember) {
      await this.assignBenchMemberToSeatDirect(benchMember.user_id, targetSeat);
    }
  }

  protected onBenchMemberDragStart(event: DragEvent, member: EventParticipant): void {
    if (!this.canManageParticipants() || this.rosterCommandSaving()) return;
    this.draggedBenchMember.set(member);
    this.draggedSeat.set(null);
    this.dropTargetSeatKey.set(null);
    this.isDropTargetBench.set(false);
    if (event.dataTransfer) {
      event.dataTransfer.setData(
        'text/plain',
        JSON.stringify({ type: 'bench', userId: member.user_id }),
      );
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  protected onBenchDragOver(event: DragEvent): void {
    if (!this.canManageParticipants() || !this.draggedSeat() || this.rosterCommandSaving()) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    if (!this.isDropTargetBench()) {
      this.isDropTargetBench.set(true);
    }
  }

  protected onBenchDragLeave(event: DragEvent): void {
    const target = event.currentTarget as HTMLElement | null;
    const related = event.relatedTarget as HTMLElement | null;
    if (target && related && target.contains(related)) {
      return;
    }
    this.isDropTargetBench.set(false);
  }

  protected async onBenchDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isDropTargetBench.set(false);
    const sourceSeat = this.draggedSeat();
    this.draggedSeat.set(null);
    this.draggedBenchMember.set(null);
    this.dropTargetSeatKey.set(null);

    if (!this.canManageParticipants() || !sourceSeat || this.rosterCommandSaving()) return;
    await this.clearServerRosterSeat(sourceSeat);
  }

  protected onDragEnd(): void {
    this.draggedSeat.set(null);
    this.draggedBenchMember.set(null);
    this.dropTargetSeatKey.set(null);
    this.isDropTargetBench.set(false);
  }

  protected async performSeatSwap(source: EventRosterSeat, target: EventRosterSeat): Promise<void> {
    const roster = this.rosterSnapshot();
    const sourceKey = this.rosterSeatKey(source);
    const targetKey = this.rosterSeatKey(target);
    if (!roster || sourceKey === targetKey) return;

    await this.runServerRosterCommand('Posti scambiati.', () =>
      firstValueFrom(
        this.api.post<EventRosterView>(`api/events/${this.eventId}/roster/swaps`, {
          source_seat_key: sourceKey,
          target_seat_key: targetKey,
          expected_roster_version: roster.roster_version,
        }),
      ),
    );
  }

  protected async assignBenchMemberToSeatDirect(
    userId: number,
    target: EventRosterSeat,
  ): Promise<void> {
    const roster = this.rosterSnapshot();
    const targetKey = this.rosterSeatKey(target);
    if (!roster) return;

    await this.runServerRosterCommand(this.t('events.detail.member_assigned'), () =>
      firstValueFrom(
        this.api.put<EventRosterView>(
          `api/events/${this.eventId}/roster/seats/${encodeURIComponent(targetKey)}`,
          { user_id: userId, expected_roster_version: roster.roster_version },
        ),
      ),
    );
  }

  protected async autoFillServerRoster(): Promise<void> {
    const roster = this.rosterSnapshot();
    if (!roster) return;

    await this.runServerRosterCommand('Roster compilato automaticamente.', () =>
      firstValueFrom(
        this.api.post<EventRosterView>(`api/events/${this.eventId}/roster/auto-fill`, {
          expected_roster_version: roster.roster_version,
        }),
      ),
    );
  }

  /** Fetches an Item-Power-optimal preview without writing anything, and opens it for review. */
  protected async openRosterSuggestions(): Promise<void> {
    this.rosterSuggestionsLoading.set(true);
    try {
      const suggestions = await firstValueFrom(
        this.api.get<RosterSuggestions>(`api/events/${this.eventId}/roster/suggestions`),
      );
      this.rosterSuggestions.set(suggestions);
      this.rosterSuggestionsOpen.set(true);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.rosterSuggestionsLoading.set(false);
    }
  }

  protected closeRosterSuggestions(): void {
    this.rosterSuggestionsOpen.set(false);
    this.rosterSuggestions.set(null);
  }

  /** Applies the same solve the preview showed, for real: only currently-empty seats change. */
  protected async applyRosterSuggestions(): Promise<void> {
    const roster = this.rosterSnapshot();
    if (!roster) return;

    await this.runServerRosterCommand(this.t('events.detail.suggestion_applied'), () =>
      firstValueFrom(
        this.api.post<EventRosterView>(`api/events/${this.eventId}/roster/auto-fill`, {
          expected_roster_version: roster.roster_version,
          strategy: 'best_fit',
        }),
      ),
    );
    this.closeRosterSuggestions();
  }

  /**
   * Runs one seat command and folds the roster it returns straight back into the view.
   *
   * Every roster endpoint answers with the freshly recomputed snapshot, so refetching would only
   * repeat the work — and going through the non-silent loader would unmount the whole roster panel
   * behind a spinner, collapsing the page and throwing the officer back to the top on every single
   * assignment. Swapping the data in place keeps the scroll position and the open panels exactly
   * where they were; the socket broadcast still carries the same change to everyone else.
   */
  private async runServerRosterCommand(
    successMessage: string,
    command: () => Promise<EventRosterView | void>,
  ): Promise<void> {
    this.rosterCommandSaving.set(true);
    try {
      const roster = await command();
      this.cancelRosterCommandMode();
      if (isEventRosterView(roster)) {
        this.applyRosterSnapshot(roster);
      } else {
        await this.loadRosterSnapshot(true);
      }
      this.toasts.success(successMessage);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        this.cancelRosterCommandMode();
        await this.loadRosterSnapshot(true);
        this.toasts.error(this.t('events.roster.stale'));
        return;
      }
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.rosterCommandSaving.set(false);
    }
  }

  protected slotAssignment(slot: CompSlotRow): number | null {
    return this.resolvedAssignments().get(slot.key) ?? null;
  }

  protected slotParticipant(slot: CompSlotRow): EventParticipant | null {
    const userId = this.slotAssignment(slot);
    if (userId === null) return null;
    return this.event()?.participants.find((p) => p.user_id === userId) ?? null;
  }

  protected roleBorderClass(role: string): string {
    switch (role) {
      case 'tank':
        return 'border border-[var(--color-info)] bg-[var(--color-info-container)]';
      case 'healer':
        return 'border border-[var(--color-success)] bg-[var(--color-success-container)]';
      case 'support':
        return 'border border-[var(--color-warning)] bg-[var(--color-warning-container)]';
      case 'dps':
        return 'border border-[var(--color-error)] bg-[var(--color-error-container)]';
      case 'battle_mount':
        return 'border border-[var(--color-primary)] bg-[var(--color-primary-container)]';
      case 'brawler':
        return 'border border-[var(--color-info)] bg-[var(--color-info-container)]';
      default:
        return 'border border-[var(--color-border)]';
    }
  }

  /** Colours for the large "my assignment" role badge — the same palette as {@link roleBorderClass}, at full strength. */
  protected roleSpotlightClass(role: string): string {
    switch (role) {
      case 'tank':
        return 'border-[var(--color-info)] bg-[var(--color-info-container)] text-[var(--color-info)]';
      case 'healer':
        return 'border-[var(--color-success)] bg-[var(--color-success)]/10 text-success';
      case 'support':
        return 'border-[var(--color-warning)]/40 bg-[var(--color-warning-container)] text-warning';
      case 'dps':
        return 'border-[var(--color-error)] bg-[var(--color-error-container)] text-error';
      case 'battle_mount':
        return 'border-[var(--color-primary)] bg-[var(--color-primary-container)] text-[var(--color-primary)]';
      case 'brawler':
        return 'border-[var(--color-info)] bg-[var(--color-info-container)] text-[var(--color-info)]';
      default:
        return 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]';
    }
  }

  protected seatWeaponIconUrl(seat: EventRosterSeat): string {
    const detail = this.buildDetails().get(seat.build_id);
    const weapon = detail?.items.find((item) => item.slot === 'weapon');
    return weapon ? this.renderItemIconUrl(weapon) : '';
  }

  protected onSeatHover(seat: EventRosterSeat): void {
    this.hoveredSlotKey.set(seat.key);
  }

  protected onSeatLeave(): void {
    this.hoveredSlotKey.set(null);
  }

  protected toggleSeatTooltip(seat: EventRosterSeat): void {
    this.pinnedSlotKey.update((current) => (current === seat.key ? null : seat.key));
    this.onSeatWeaponClick(seat);
  }

  protected itemSelectedSpells(
    item: BuildItemSlot,
  ): { key: string; name: string; iconUrl: string }[] {
    const catalog = this.abilityCatalog();
    const key = abilityKeyForItem(item);
    const slots = abilitySlotsFor(item.slot, key ? catalog[key] : undefined, item.spells);
    return slots
      .filter((s) => s.selected !== null)
      .map((s) => {
        const choice = s.choices.find((c) => c.id === s.selected);
        return {
          key: s.label,
          name: choice?.name ?? s.selected ?? '',
          iconUrl: s.selected ? albionAbilityIconUrl(s.selected) : '',
        };
      });
  }

  protected seatWeaponItem(seat: EventRosterSeat): BuildItemSlot | undefined {
    const items = this.rosterSeatBuildItems(seat);
    return items.find((i) => i.slot === 'weapon' && (i.loadout ?? 'main') === 'main');
  }

  protected seatWeaponSpells(
    seat: EventRosterSeat,
  ): { key: string; name: string; iconUrl: string }[] {
    const weapon = this.seatWeaponItem(seat);
    if (!weapon) return [];
    return this.itemSelectedSpells(weapon);
  }

  protected getSeatWeaponTooltipData(seat: EventRosterSeat) {
    const weapon = this.seatWeaponItem(seat);
    const spells = weapon ? this.itemSelectedSpells(weapon) : [];
    return {
      name: weapon?.openalbion_item_name ?? seat.build_name,
      tier: weapon?.openalbion_item_tier ?? '',
      icon: weapon?.openalbion_item_icon ?? this.seatWeaponIconUrl(seat),
      role: seat.role,
      buildName: seat.build_name,
      spells,
    };
  }

  protected onSeatWeaponMouseEnter(seat: EventRosterSeat, event: MouseEvent): void {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const data = this.getSeatWeaponTooltipData(seat);
    const x = Math.min(window.innerWidth - 300, Math.max(12, rect.right + 10));
    const y = Math.min(window.innerHeight - 240, Math.max(16, rect.top - 8));
    this.activeWeaponTooltip.set({
      ...data,
      x,
      y,
    });
  }

  protected onSeatWeaponMouseLeave(): void {
    this.activeWeaponTooltip.set(null);
  }

  protected onRosterSeatClick(seat: EventRosterSeat): void {
    if (this.draggedSeat()) {
      return;
    }
    this.selectedInspectSeat.set(seat);
  }

  protected onSeatWeaponClick(seat: EventRosterSeat): void {
    this.selectedInspectSeat.set(seat);
    this.dialogLoadout.set('main');
    this.inspectDialogSeat.set(seat);
  }

  protected dialogItems(seat: EventRosterSeat): BuildItemSlot[] {
    return this.rosterSeatBuildItems(seat).filter(
      (item) => (item.loadout ?? 'main') === this.dialogLoadout(),
    );
  }

  protected dialogAbilityRows(seat: EventRosterSeat) {
    return this.abilityRowsFor(this.dialogItems(seat));
  }

  protected selectedChoiceInSlot(slot: AbilitySlotView) {
    if (!slot.selected) return null;
    return (
      slot.choices.find((c) => c.id === slot.selected) ?? { id: slot.selected, name: slot.selected }
    );
  }

  protected iconUrlForSpell(spellId: string): string {
    return albionAbilityIconUrl(spellId);
  }

  protected roleGlyphColor(role: string): string {
    switch (role.toLowerCase()) {
      case 'tank':
        return 'text-[var(--color-info)]';
      case 'healer':
        return 'text-success';
      case 'support':
        return 'text-[var(--color-primary)]';
      case 'dps':
      default:
        return 'text-error';
    }
  }

  /**
   * Generates clean markdown formatted text of the parties & player assignments for Discord.
   */
  protected copyRosterForDiscord(): void {
    const detail = this.event();
    const roster = this.rosterSnapshot();
    if (!detail) return;

    const compName = detail.active_comp_name || detail.comp_name || 'Composition';
    const eventDate = new Date(detail.event_date_utc).toUTCString();
    const cta = detail.call_to_arms ? ' [CALL TO ARMS]' : '';

    if (roster && roster.seats.length > 0) {
      let md = `**${detail.title.toUpperCase()}${cta}**\n`;
      md += `Date: **${eventDate}** | Comp: **${compName}** (${this.rosterFilledSeats()}/${this.rosterSeatCount()})\n\n`;

      const parties = this.rosterParties();
      parties.forEach((party) => {
        const filled = this.rosterPartyFilledSeats(party);
        md += `**${this.rosterPartyHeading(party).toUpperCase()} (${filled}/${party.seats.length})**\n`;
        party.seats.forEach((seat) => {
          const roleName = this.rosterSeatRoleLabel(seat);
          if (seat.participant) {
            md += `${seat.position}. [${roleName}] **${seat.participant.username}** — ${seat.build_name}\n`;
          } else {
            md += `${seat.position}. [${roleName}] *EMPTY* — ${seat.build_name}\n`;
          }
        });
        md += `\n`;
      });

      if (roster.bench.length > 0) {
        md += `**BENCH / QUEUE (${roster.bench.length}):**\n`;
        roster.bench.forEach((u) => {
          md += `• **${u.username}** (${u.primary_build_name || 'None'}${u.secondary_build_name ? ` / ${u.secondary_build_name}` : ''})\n`;
        });
      }

      void navigator.clipboard.writeText(md).then(() => {
        this.toasts.success(this.t('events.detail.discord_copied'));
      });
      return;
    }

    // Fallback for legacy
    let md = `**${detail.title.toUpperCase()}${cta}**\n`;
    md += `Date: **${eventDate}** | Comp: **${compName}** (${this.filledSlotsCount()}/${this.compSlots().length})\n\n`;
    const parties = this.compParties();
    parties.forEach((party) => {
      md += `**PARTY ${party.partyNumber} (${party.filledCount}/${party.totalCount})**\n`;
      party.slots.forEach((slot, idx) => {
        const occupant = this.slotParticipant(slot);
        const slotNum = (party.partyNumber - 1) * 20 + idx + 1;
        const roleName = this.roleLabelName(slot.role);
        if (occupant) {
          md += `${slotNum}. [${roleName}] **${occupant.username}** — ${slot.build.name}\n`;
        } else {
          md += `${slotNum}. [${roleName}] *EMPTY* — ${slot.build.name}\n`;
        }
      });
      md += `\n`;
    });

    const unassigned = this.unassignedParticipants();
    if (unassigned.length > 0) {
      md += `**BENCH / QUEUE (${unassigned.length}):**\n`;
      unassigned.forEach((u) => {
        md += `• **${u.username}** (${u.primary_build_name || 'None'}${u.secondary_build_name ? ` / ${u.secondary_build_name}` : ''})\n`;
      });
    }

    void navigator.clipboard.writeText(md).then(() => {
      this.toasts.success(this.t('events.detail.discord_copied'));
    });
  }

  protected slotTooltipItems(buildId: number): BuildItemSlot[] {
    const detail = this.buildDetails().get(buildId);
    if (!detail) return [];
    return [...detail.items].sort(sortBySlotOrder);
  }

  protected renderItemIconUrl(item: BuildItemSlot): string {
    const icon = item.openalbion_item_icon?.trim();
    if (!icon) return '';
    const identifier = icon
      .split('/')
      .pop()
      ?.split('?')
      .shift()
      ?.split('@')
      .shift()
      ?.replace(/\.png$/i, '')
      .trim();
    if (!identifier) return icon;
    return albionEquipmentIconUrl(identifier, item.openalbion_item_quality ?? 4);
  }

  protected openMemberPicker(): void {
    this.closeMemberForm();
    this.memberSearchOptions.set([]);
    this.memberError.set(null);
    this.showMemberSearch.set(true);
    void this.loadMemberSearch('');
  }

  protected closeMemberSearch(): void {
    this.showMemberSearch.set(false);
  }

  protected async onMemberSearchFilter(filter: {
    search: string;
    dateFrom: string;
    dateTo: string;
  }): Promise<void> {
    await this.loadMemberSearch(filter.search);
  }

  private async loadMemberSearch(search: string): Promise<void> {
    this.memberSearchLoading.set(true);
    try {
      const data = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', {
          page: 1,
          limit: 50,
          username: search.trim() || undefined,
        }),
      );
      this.memberSearchOptions.set(
        data.items.map((user) => ({ id: String(user.id), title: user.username })),
      );
    } catch (error) {
      this.memberError.set(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.memberSearchLoading.set(false);
    }
  }

  protected onMemberSelected(option: SearchDialogOption): void {
    this.showMemberSearch.set(false);
    this.draftMember.set(option);
    this.draftMemberPrimaryBuildId.set('');
    this.draftMemberSecondaryBuildId.set('');
    this.memberError.set(null);
    if (this.availableBuilds().length === 0) {
      void this.loadActiveComp();
    }
  }

  protected onMemberPrimaryBuildChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.draftMemberPrimaryBuildId.set(value);
    if (value === FILL_BUILD_VALUE) {
      this.draftMemberSecondaryBuildId.set('');
    }
    this.memberError.set(null);
  }

  protected onMemberSecondaryBuildChange(event: Event): void {
    this.draftMemberSecondaryBuildId.set((event.target as HTMLSelectElement).value);
    this.memberError.set(null);
  }

  protected async onMemberSubmit(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const detail = this.event();
    const member = this.draftMember();
    if (!detail || !member) return;

    const primaryRaw = this.draftMemberPrimaryBuildId();
    const primaryBuildId = primaryRaw === FILL_BUILD_VALUE ? null : Number(primaryRaw);
    if (primaryBuildId !== null && primaryBuildId <= 0) {
      this.memberError.set('Seleziona una build o uno slot primario.');
      return;
    }

    const request: AddEventMemberRequest = {
      user_id: Number(member.id),
      primary_build_id: primaryBuildId,
    };
    const secondaryBuildId = Number(this.draftMemberSecondaryBuildId());
    if (primaryBuildId !== null && secondaryBuildId > 0 && secondaryBuildId !== primaryBuildId) {
      request.secondary_build_id = secondaryBuildId;
    }

    this.memberSaving.set(true);
    this.memberError.set(null);
    try {
      const updated = await firstValueFrom(
        this.api.post<EventDetailView>(`api/events/${detail.id}/participants`, request),
      );
      this.event.set(updated);
      await this.loadRosterSnapshot();
      this.closeMemberForm();
      this.toasts.success('Member added to the event.');
    } catch (error) {
      this.memberError.set(error instanceof Error ? error.message : this.t('common.error'));
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.memberSaving.set(false);
    }
  }

  protected closeMemberForm(): void {
    this.draftMember.set(null);
    this.draftMemberPrimaryBuildId.set('');
    this.draftMemberSecondaryBuildId.set('');
    this.memberError.set(null);
  }

  protected setCompSearchScope(scope: OwnershipScope): void {
    if (this.compSearchScope() === scope) {
      return;
    }
    this.compSearchScope.set(scope);
    void this.onCompSearchFilter(this.lastCompSearchFilter);
  }

  protected async onCompSearchFilter(filter: {
    search: string;
    dateFrom: string;
    dateTo: string;
  }): Promise<void> {
    this.lastCompSearchFilter = filter;
    this.compSearchLoading.set(true);
    try {
      const params: Record<string, string | boolean> = {
        ...ownershipListParams(this.compSearchScope()),
      };
      if (filter.search) params['search'] = filter.search;
      if (filter.dateFrom) params['date_from'] = filter.dateFrom;
      if (filter.dateTo) params['date_to'] = filter.dateTo;

      const data = await firstValueFrom(
        this.api.get<PaginatedData<CompSummary>>('api/comps', params),
      );
      this.compSearchOptions.set(
        data.items.map((c) => ({
          id: String(c.id),
          title: ownershipOptionLabel(c.name, c.created_by_username, this.compSearchScope()),
        })),
      );
    } finally {
      this.compSearchLoading.set(false);
    }
  }

  protected onCompSelected(option: SearchDialogOption): void {
    this.draftCompId.set(String(option.id));
    this.draftCompTitle.set(option.title);
    this.showCompSearch.set(false);
  }

  protected unlinkComp(): void {
    this.draftCompId.set('');
    this.draftCompTitle.set('');
  }

  protected onBattleSearchFilter(filter: { search: string; dateFrom: string; dateTo: string }) {
    this.battleSearchTerm.set(filter.search);
    void this.loadGuildBattles(filter);
  }

  private async loadGuildBattles(filter?: {
    search?: string;
    dateFrom?: string;
    dateTo?: string;
  }): Promise<void> {
    this.battleSearchLoading.set(true);
    try {
      const params: Record<string, string | number> = { limit: 50 };
      if (filter?.search) params['search'] = filter.search;
      if (filter?.dateFrom) params['date_from'] = filter.dateFrom;
      if (filter?.dateTo) params['date_to'] = filter.dateTo;
      const data = await firstValueFrom(
        this.api.get<PaginatedData<BattleSummary>>('api/battles', params),
      );
      this.battleSearchRaw.set(
        data.items.map((battle) => ({
          id: battle.battle_id,
          title: `Battle ${battle.battle_id}`,
          subtitle: `${battle.total_players} players · ${battle.total_kills} kills`,
          chip: new Date(battle.start_time).toLocaleString(),
        })),
      );
    } catch (err) {
      console.error(err);
    } finally {
      this.battleSearchLoading.set(false);
    }
  }

  protected onBattleSelected(option: SearchDialogOption): void {
    const current = this.draftBattleLinks();
    if (!current.find((b) => b.id === String(option.id))) {
      this.draftBattleLinks.set([...current, { id: String(option.id), title: option.title }]);
    }
    this.showBattleSearch.set(false);
  }

  protected removeDraftBattle(id: string): void {
    this.draftBattleLinks.update((list) => list.filter((b) => b.id !== id));
  }

  protected onSplitSearchFilter(filter: { search: string; dateFrom: string; dateTo: string }) {
    this.doSplitSearch(filter);
  }

  private async doSplitSearch(filter: {
    search: string;
    dateFrom: string;
    dateTo: string;
  }): Promise<void> {
    this.splitSearchLoading.set(true);
    try {
      const params: Record<string, string> = { status: 'pending', limit: '50' };
      if (filter.search) params['search'] = filter.search;
      if (filter.dateFrom) params['date_from'] = filter.dateFrom;
      if (filter.dateTo) params['date_to'] = filter.dateTo;

      const data = await firstValueFrom(
        this.api.get<PaginatedData<SplitSummary>>('api/splits', params),
      );
      this.splitSearchOptions.set(
        data.items.map((s) => ({
          id: String(s.id),
          title: s.note || `Split #${s.id}`,
          subtitle: `Est. ${s.estimated_market_value} · By ${s.created_by_username}`,
          chip: s.status,
        })),
      );
    } catch (err) {
      console.error(err);
    } finally {
      this.splitSearchLoading.set(false);
    }
  }

  protected async onSplitSelected(option: SearchDialogOption): Promise<void> {
    this.showSplitSearch.set(false);
    try {
      await firstValueFrom(this.api.patch(`api/splits/${option.id}`, { event_id: this.eventId }));
      this.toasts.success(this.t('events.detail.battles_saved'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  protected unlinkSplit(splitId: number): void {
    this.pendingConfirm.set({ kind: 'unlink-split', splitId });
  }

  private async performUnlinkSplit(splitId: number): Promise<void> {
    try {
      await firstValueFrom(this.api.patch(`api/splits/${splitId}`, { event_id: null }));
      this.toasts.success(this.t('events.detail.battles_saved'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  /** Asks the manager to confirm kicking a signed-up participant off the event. */
  protected requestRemoveParticipant(participant: EventParticipant): void {
    if (!this.canManageParticipants()) return;
    this.rosterSwapSource.set(null);
    this.rosterAssignTarget.set(null);
    this.pendingConfirm.set({
      kind: 'remove-participant',
      userId: participant.user_id,
      username: participant.username,
    });
  }

  private async performRemoveParticipant(userId: number): Promise<void> {
    try {
      const detail = await firstValueFrom(
        this.api.delete<EventDetailView>(`api/events/${this.eventId}/participants/${userId}`),
      );
      if (detail) {
        this.event.set(detail);
      }
      this.toasts.success(this.t('events.detail.remove_participant'));
      await this.load(true);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  protected backToEvents(): void {
    void this.router.navigate(['/events']);
  }

  protected onTabChange(value: string): void {
    if (isEventDetailTab(value)) {
      this.tab.set(value);
    }
  }

  protected requestArchive(): void {
    this.pendingConfirm.set({ kind: 'archive' });
  }

  protected requestCancel(eventId: number): void {
    this.pendingConfirm.set({ kind: 'cancel', eventId });
  }

  protected requestUncancel(eventId: number): void {
    this.pendingConfirm.set({ kind: 'uncancel', eventId });
  }

  protected cancelConfirm(): void {
    this.pendingConfirm.set(null);
  }

  protected confirmTitle(confirm: PendingConfirm): string {
    switch (confirm.kind) {
      case 'archive':
        return this.t('events.archive');
      case 'stop':
        return this.t('events.stop');
      case 'cancel':
        return this.t('events.cancel');
      case 'uncancel':
        return this.t('events.uncancel');
      case 'unlink-split':
        return this.t('events.detail.unlink_split');
      case 'clear-all':
        return this.t('events.detail.clear_all');
      case 'remove-participant':
        return this.t('events.detail.remove_participant');
    }
  }

  protected confirmMessage(confirm: PendingConfirm): string {
    switch (confirm.kind) {
      case 'archive':
        return this.t('events.detail.confirm_delete');
      case 'uncancel':
        return this.t('events.detail.confirm_uncancel');
      case 'clear-all':
        return this.t('events.detail.clear_all_confirm');
      case 'remove-participant':
        return `${this.t('events.detail.remove_participant')} — ${confirm.username}?`;
      default:
        return this.t('common.confirm');
    }
  }

  protected confirmActionLabel(confirm: PendingConfirm): string {
    if (confirm.kind === 'archive') {
      return this.t('events.archive');
    }
    if (confirm.kind === 'uncancel') {
      return this.t('events.uncancel');
    }
    return confirm.kind === 'remove-participant' || confirm.kind === 'clear-all'
      ? this.t('common.delete')
      : this.t('common.confirm');
  }

  protected async runConfirm(): Promise<void> {
    const confirm = this.pendingConfirm();
    this.pendingConfirm.set(null);
    if (!confirm) return;
    switch (confirm.kind) {
      case 'archive':
        await this.confirmArchive();
        break;
      case 'stop':
        await this.mutate(`api/events/${confirm.eventId}/stop`, 'POST', {});
        break;
      case 'cancel':
        await this.mutate(`api/events/${confirm.eventId}/cancel`, 'POST', {});
        break;
      case 'uncancel': {
        const restored = await this.mutate(`api/events/${confirm.eventId}/uncancel`, 'POST', {});
        if (restored) {
          this.toasts.success(this.t('events.uncancelSuccess'));
        }
        break;
      }
      case 'unlink-split':
        await this.performUnlinkSplit(confirm.splitId);
        break;
      case 'clear-all':
        break;
      case 'remove-participant':
        await this.performRemoveParticipant(confirm.userId);
        break;
    }
  }

  protected toggleEditForm(): void {
    const detail = this.event();
    if (detail) {
      this.draftTitle.set(detail.title);
      this.draftDescription.set(detail.description || '');
      this.draftCompId.set(String(detail.active_comp_id || detail.comp_id));
      this.draftCompTitle.set(detail.comp_name || '');
      const start = new Date(detail.start_time_utc ?? detail.event_date_utc);
      const mass = new Date(
        detail.mass_time_utc ?? new Date(start.getTime() - 30 * 60_000).toISOString(),
      );
      this.draftEventDate.set(formatDateInput(start));
      this.draftMassTime.set(formatTimeInput(mass));
      this.draftStartTime.set(formatTimeInput(start));
      this.draftCallToArms.set(detail.call_to_arms);
      this.draftRegear.set(detail.regear);
      this.draftPingAlliance.set(Boolean(detail.ping_alliance));
      this.draftCallerId.set(String(eventCallerId(detail)));
    }
    this.showEditForm.update((v) => !v);
  }

  protected onTitleChange(event: Event): void {
    this.draftTitle.set((event.target as HTMLInputElement).value);
  }

  protected onDescriptionChange(event: Event): void {
    this.draftDescription.set((event.target as HTMLTextAreaElement).value);
  }

  protected onEventDateChange(event: Event): void {
    this.draftEventDate.set((event.target as HTMLInputElement).value);
  }

  protected onMassTimeChange(event: Event): void {
    this.draftMassTime.set((event.target as HTMLInputElement).value);
  }

  protected onStartTimeChange(event: Event): void {
    this.draftStartTime.set((event.target as HTMLInputElement).value);
  }

  protected formatDay(iso: string): string {
    return new Date(iso).toLocaleDateString([], {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
  }

  protected formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  protected onCompChange(event: Event): void {
    this.draftCompId.set((event.target as HTMLSelectElement).value);
  }

  private async loadAllianceContext(): Promise<void> {
    try {
      const context = await firstValueFrom(this.api.get<AllianceContext>('api/alliances/me'));
      this.allianceId.set(context?.alliance_id ?? null);
      this.allianceMembershipStatus.set(context?.membership_status ?? null);
    } catch {
      this.allianceId.set(null);
      this.allianceMembershipStatus.set(null);
    }
  }

  protected async onUpdateSubmit(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const detail = this.event();
    if (!detail) return;

    const title = this.draftTitle().trim();
    if (!title) {
      this.toasts.error(this.t('validation.required'));
      return;
    }

    const massAt = combineLocalDateTime(this.draftEventDate(), this.draftMassTime());
    const startAt = combineLocalDateTime(this.draftEventDate(), this.draftStartTime());
    if (!massAt || !startAt) {
      this.toasts.error(this.t('validation.required'));
      return;
    }
    if (massAt > startAt) {
      this.toasts.error("Mass deve essere uguale o precedente all'orario di Start.");
      return;
    }

    const request: UpdateEventRequest = { title };
    const description = this.draftDescription().trim();
    request.description = description || undefined;
    request.call_to_arms = this.draftCallToArms();
    request.regear = this.draftRegear();
    if (this.canPingAlliance()) {
      request.ping_alliance = this.draftPingAlliance();
    }
    const compId = Number(this.draftCompId());
    if (compId > 0) {
      request.comp_id = compId;
    }
    request.event_date_utc = startAt.toISOString();
    request.mass_time_utc = massAt.toISOString();
    request.start_time_utc = startAt.toISOString();
    const caller = callerPatch(this.draftCallerId(), detail);
    if (caller !== undefined) {
      request.caller_user_id = caller;
    }

    this.saving.set(true);
    try {
      await firstValueFrom(this.api.patch(`api/events/${detail.id}`, request));
      this.showEditForm.set(false);
      await this.load();
      this.toasts.success(this.t('common.save'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected toggleBattleLinkForm(): void {
    if (this.showBattleLinkForm()) {
      this.showBattleLinkForm.set(false);
      return;
    }
    const detail = this.event();
    if (!detail) return;
    this.draftBattleLinks.set(
      detail.battles.map((b) => ({
        id: b.albionbb_battle_id,
        title: `Battle ${b.albionbb_battle_id}`,
      })),
    );
    this.showBattleLinkForm.set(true);
  }

  protected async onBattleLinksSubmit(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const detail = this.event();
    if (!detail) return;
    this.battleLinksSaving.set(true);
    try {
      const ids = this.draftBattleLinks().map((b) => b.id);
      const req: UpdateEventBattlesRequest = { battle_ids: ids };
      await firstValueFrom(this.api.put(`api/events/${detail.id}/battles`, req));
      this.toasts.success(this.t('events.detail.battles_saved'));
      this.showBattleLinkForm.set(false);
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.battleLinksSaving.set(false);
    }
  }

  protected async confirmArchive(): Promise<void> {
    const detail = this.event();
    if (!detail) return;
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/events/${detail.id}/archive`, {}));
      this.toasts.success(this.t('events.archiveSuccess'));
      void this.router.navigate(['/events']);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async unarchiveEvent(): Promise<void> {
    const detail = this.event();
    if (!detail) return;
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.post(`api/events/${detail.id}/unarchive`, {}));
      this.toasts.success(this.t('events.unarchiveSuccess'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected toggleJoinForm(): void {
    if (this.showJoinForm()) {
      this.showJoinForm.set(false);
      return;
    }
    const participation = this.currentParticipant();
    this.draftPrimaryBuildId.set(
      participation
        ? participation.primary_build_id === null
          ? FILL_BUILD_VALUE
          : String(participation.primary_build_id)
        : '',
    );
    this.draftSecondaryBuildId.set(
      participation?.secondary_build_id ? String(participation.secondary_build_id) : '',
    );
    this.joinError.set(null);
    this.showJoinForm.set(true);
    void this.loadSignupOptions();
    if (this.isAllianceTenant()) {
      void this.loadParticipationGuilds();
    }
    if (this.availableBuilds().length === 0) {
      void this.loadActiveComp();
    }
  }

  /**
   * Which builds the caller may sign up with, given the weapons they declared and the locks an
   * officer set. A failure leaves every build selectable: the server enforces the same rule on
   * submit, so this only decides how early the member hears about it.
   */
  private async loadSignupOptions(): Promise<void> {
    const detail = this.event();
    if (!detail) return;
    this.signupOptions.set(null);
    try {
      const options = await firstValueFrom(
        this.api.get<EventSignupOptions>(`api/events/${detail.id}/signup-options`),
      );
      this.signupOptions.set(options && Array.isArray(options.builds) ? options : null);
    } catch {
      this.signupOptions.set(null);
    }
  }

  /** Why the caller cannot sign up with this build, or `null` when they can. */
  protected buildBlockReason(buildId: number): string | null {
    switch (this.signupAvailability().get(buildId)) {
      case 'locked':
        return this.t('events.detail.build_locked');
      case 'not_declared':
        return this.t('events.detail.build_not_declared');
      default:
        return null;
    }
  }

  /** Resolves the caller's eligible guilds. In an alliance tenant the choice drives the
   * `guild_tenant_id` sent with the signup; a guild tenant never needs this lookup. */
  protected async loadParticipationGuilds(): Promise<void> {
    const detail = this.event();
    if (!detail) return;
    this.participationGuildsState.set('loading');
    try {
      const response = await firstValueFrom(
        this.api.get<ParticipationGuildOption[]>(
          `api/events/${detail.id}/participation-guilds`,
        ),
      );
      const guilds = response ?? [];
      this.participationGuilds.set(guilds);
      this.selectedGuildTenantId.set(guilds.length === 1 ? guilds[0].tenant_id : '');
      this.participationGuildsState.set('ready');
    } catch (error) {
      this.participationGuilds.set([]);
      this.selectedGuildTenantId.set('');
      // The backend answers 409 when the caller belongs to no active member guild: that is a
      // definite "no guild" answer, not a failure a retry could fix.
      this.participationGuildsState.set(
        error instanceof ApiError && error.status === 409 ? 'ready' : 'error',
      );
    }
  }

  protected onGuildChange(tenantId: string): void {
    this.selectedGuildTenantId.set(tenantId);
    this.joinError.set(null);
  }

  protected onPrimaryBuildChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.selectJoinPrimary(value);
  }

  protected selectJoinPrimary(value: string): void {
    this.draftPrimaryBuildId.set(value);
    if (value === FILL_BUILD_VALUE) {
      this.draftSecondaryBuildId.set('');
    }
    this.joinError.set(null);
  }

  /**
   * Build options load asynchronously, so a `[value]` binding on the `<select>` is applied while
   * the list is still empty and the browser silently resets it. Marking the matching `<option>`
   * selected instead keeps the current choice visible once the options arrive.
   */
  protected isSelectedBuild(selected: string, buildId: number): boolean {
    return selected === String(buildId);
  }

  protected buildIdValue(buildId: number): string {
    return String(buildId);
  }

  protected onSecondaryBuildChange(event: Event): void {
    this.selectJoinSecondary((event.target as HTMLSelectElement).value);
  }

  protected selectJoinSecondary(value: string): void {
    this.draftSecondaryBuildId.set(value);
    this.joinError.set(null);
  }

  protected buildWeaponIcon(buildId: number): string | null {
    return this.buildWeaponByBuildId().get(buildId)?.openalbion_item_icon ?? null;
  }

  protected async onJoinSubmit(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();

    if (this.requiresGuildChoice() && !this.selectedGuildTenantId()) {
      this.joinError.set(this.t('events.detail.join_guild_required'));
      return;
    }

    // `null` is the virtual Fill role: the backend accepts a participation without a build.
    if (!this.isFillSelected() && Number(this.draftPrimaryBuildId()) <= 0) {
      this.joinError.set(this.t('events.detail.primary_required'));
      return;
    }

    const blocked = [this.draftPrimaryBuildId(), this.draftSecondaryBuildId()]
      .map(Number)
      .filter((buildId) => buildId > 0)
      .map((buildId) => this.buildBlockReason(buildId))
      .find((reason) => reason !== null);
    if (blocked) {
      this.joinError.set(blocked);
      return;
    }

    // Keep the selection dialog open only long enough to choose a build. The API is called from the
    // explicit confirmation dialog so the selected build and its main-hand weapon can be reviewed.
    this.showJoinForm.set(false);
    this.showJoinConfirm.set(true);
  }

  protected cancelJoinConfirm(): void {
    this.showJoinConfirm.set(false);
    this.showJoinForm.set(true);
  }

  protected async confirmJoin(): Promise<void> {
    const detail = this.event();
    if (!detail) return;

    const isFill = this.isFillSelected();
    const primaryBuildId = isFill ? null : Number(this.draftPrimaryBuildId());
    if (primaryBuildId !== null && primaryBuildId <= 0) {
      this.showJoinConfirm.set(false);
      this.showJoinForm.set(true);
      this.joinError.set(this.t('events.detail.primary_required'));
      return;
    }

    const request: ParticipateEventRequest = { primary_build_id: primaryBuildId };
    const secondaryRaw = this.draftSecondaryBuildId();
    if (primaryBuildId !== null && secondaryRaw) {
      const secondaryBuildId = Number(secondaryRaw);
      if (secondaryBuildId > 0 && secondaryBuildId !== primaryBuildId) {
        request.secondary_build_id = secondaryBuildId;
      }
    }

    this.joinSubmitting.set(true);
    try {
      let path = `api/events/${detail.id}/participate`;
      if (this.isAllianceTenant() && this.selectedGuildTenantId()) {
        path += `?guild_tenant_id=${encodeURIComponent(this.selectedGuildTenantId())}`;
      }
      const updated = await firstValueFrom(
        this.api.post<EventDetailView>(path, request),
      );
      this.event.set(this.keepCopyMarkers(detail, updated));
      await this.loadRosterSnapshot();
      this.showJoinConfirm.set(false);
      this.toasts.success(this.t('events.detail.joined'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.joinSubmitting.set(false);
    }
  }

  /**
   * Keep the link markers of the detail already on screen when a participate/leave response
   * omits them, so a link does not flicker to "owned here" until the next reload.
   */
  private keepCopyMarkers(previous: EventDetailView, updated: EventDetailView): EventDetailView {
    return {
      ...updated,
      is_link: updated.is_link || previous.is_link,
      source_tenant_name: updated.source_tenant_name ?? previous.source_tenant_name,
      source_event_id: previous.source_event_id ?? updated.source_event_id,
      source_tenant_id: previous.source_tenant_id ?? updated.source_tenant_id,
    };
  }

  /** Badge of a link: which tenant owns the event. */
  protected linkBadge(detail: EventDetailView): string {
    return detail.source_tenant_name
      ? this.t('events.linkFrom', { name: detail.source_tenant_name })
      : this.t('events.linkShared');
  }

  /** Asks the owner whether the caller may manage this linked event. */
  private async loadLinkAuthority(eventId: number): Promise<void> {
    try {
      const authority = await firstValueFrom(
        this.api.get<{ can_manage: boolean }>(`api/events/${eventId}/management-authority`),
      );
      if (this.eventId === eventId) this.linkCanManage.set(authority.can_manage);
    } catch {
      if (this.eventId === eventId) this.linkCanManage.set(false);
    }
  }

  protected async leave(id: number): Promise<void> {
    try {
      const updated = await firstValueFrom(
        this.api.delete<EventDetailView>(`api/events/${id}/participate`),
      );
      if (updated) {
        const previous = this.event();
        this.event.set(previous ? this.keepCopyMarkers(previous, updated) : updated);
        await this.loadRosterSnapshot(true);
      } else {
        await this.load(true);
      }
      this.showJoinForm.set(false);
      this.toasts.success(this.t('events.detail.left'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  protected async start(id: number): Promise<void> {
    await this.mutate(`api/events/${id}/start`, 'POST', {});
  }

  protected stop(id: number): void {
    this.pendingConfirm.set({ kind: 'stop', eventId: id });
  }

  protected formatDate(value: string): string {
    return new Date(value).toLocaleString();
  }

  protected roleLabel(role: BuildRole): TranslationKey {
    return ROLE_LABELS[role];
  }

  protected roleLabelName(role: BuildRole): string {
    const key = ROLE_LABELS[role];
    return this.t(key);
  }

  protected roleChip(role: string): string {
    return (ROLE_CHIP as Record<string, string>)[role] ?? 'chip';
  }

  protected roleGlyph(role: string): string {
    return (ROLE_GLYPH as Record<string, string>)[role] ?? '•';
  }

  protected fillPercent(current: number, target: number): number {
    if (target <= 0) return 0;
    return Math.min(100, Math.round((current / target) * 100));
  }

  private async loadAbilityCatalog(): Promise<void> {
    if (Object.keys(this.abilityCatalog()).length > 0) return;
    try {
      this.abilityCatalog.set(await this.albionAbilities.load());
    } catch {
      // The roster spotlight card falls back to hiding the abilities section.
    }
  }

  /** The current member's own seat equipment for one loadout, in canonical slot order. */
  private ownSeatItems(loadout: BuildLoadout): BuildItemSlot[] {
    const seat = this.ownRosterSeat();
    if (!seat) return [];
    return this.rosterSeatBuildItems(seat).filter((item) => (item.loadout ?? 'main') === loadout);
  }

  /**
   * One ability bar per equipped item that actually offers abilities.
   *
   * Items with nothing to choose — off-hands, capes, bags, consumables, mounts — produce no row.
   */
  private abilityRowsFor(
    items: readonly BuildItemSlot[],
  ): { slot: BuildSlot; itemName: string; slots: AbilitySlotView[] }[] {
    const catalog = this.abilityCatalog();
    return items.flatMap((item) => {
      const key = abilityKeyForItem(item);
      const slots = abilitySlotsFor(item.slot, key ? catalog[key] : undefined, item.spells);
      return slots.length === 0
        ? []
        : [{ slot: item.slot, itemName: item.openalbion_item_name, slots }];
    });
  }

  protected async load(silent = false): Promise<void> {
    if (!this.eventId) return;
    const eventId = this.eventId;
    // Bump the generation for this navigation/refresh attempt so a response
    // from an already-superseded load can recognize itself as stale below.
    const generation = ++this.loadGeneration;
    // Silent reloads (e.g. a realtime roster event) keep the current view mounted
    // and refresh its data in place, instead of flashing the full-page loading state.
    if (!silent) {
      this.loadingGeneration = generation;
      this.loading.set(true);
    }
    this.loadFailed.set(false);
    try {
      const detail = await firstValueFrom(this.api.get<EventDetailView>(`api/events/${eventId}`));
      if (this.isStaleLoad(generation, eventId)) return;
      this.event.set(detail);
      if (detail.is_link) void this.loadLinkAuthority(eventId);
      else this.linkCanManage.set(false);
      this.eventLossEstimate.set(detail.estimated_losses ?? emptyLossEstimate());
      // Flash masses have no comp roster. Avoid the comp-shaped roster,
      // equipment catalog and realtime join flows; their presentation is the
      // simple participant list above and participation is managed in Discord.
      if (detail.event_kind === 'flash') {
        this.rosterSnapshotState.set('ready');
        return;
      }
      this.realtimeRoster.connect(eventId);
      void this.loadAbilityCatalog();
      await Promise.all([
        this.loadRosterSnapshot(silent, generation, eventId),
        this.loadActiveComp(),
        this.loadLinkedBattleLosses(detail),
      ]);
    } catch (error) {
      if (this.isStaleLoad(generation, eventId)) return;
      this.loadFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      // A silent reload bumps the generation without ever touching `loading` — and the roster
      // socket, which `connect()` above opens, pushes its first message while this very load is
      // still awaiting the calls below. Deferring to `isStaleLoad` here would hand the spinner to
      // a load that never lowers it, leaving the page stuck on "loading" forever. Only a newer
      // non-silent load, which raises the spinner itself, may keep it up.
      if (!silent && this.loadingGeneration === generation) {
        this.loading.set(false);
      }
    }
  }

  /** True when a newer load (a later navigation or refresh) has since started. */
  private isStaleLoad(generation: number, eventId: number): boolean {
    return generation !== this.loadGeneration || eventId !== this.eventId;
  }

  private async loadRosterSnapshot(
    silent = false,
    generation = this.loadGeneration,
    eventId = this.eventId,
  ): Promise<void> {
    // Silent reloads keep the roster panel mounted and swap the data in place,
    // instead of flashing it to a loading state on every realtime update.
    if (!silent) {
      this.rosterSnapshotState.set('loading');
      this.rosterSnapshotError.set('');
    }
    try {
      const roster = await firstValueFrom(
        this.api.get<EventRosterView>(`api/events/${eventId}/roster`),
      );
      if (this.isStaleLoad(generation, eventId)) return;
      // A silent refresh comes from someone else's action; don't clobber the
      // current user's own in-progress swap/search/drag interactions.
      this.applyRosterSnapshot(roster, { clearInteractions: !silent });
    } catch (error) {
      if (this.isStaleLoad(generation, eventId)) return;
      this.rosterSnapshot.set(null);
      this.rosterSnapshotState.set('error');
      this.rosterSnapshotError.set(
        error instanceof Error ? error.message : this.t('events.roster.loadFailed'),
      );
      this.rosterAnnouncement.set('');
    }
  }

  /**
   * Swaps a roster snapshot into the view without ever passing through the loading state.
   *
   * The missing build details are fetched in the background rather than awaited, so the seats
   * repaint on the same frame and only the equipment icons fill in a moment later.
   */
  private applyRosterSnapshot(
    roster: EventRosterView,
    options: { clearInteractions?: boolean } = {},
  ): void {
    this.rosterSnapshot.set(roster);
    this.rosterSnapshotState.set('ready');
    this.rosterSnapshotError.set('');
    if (options.clearInteractions) {
      this.clearLegacyRosterInteractionState();
    }
    void this.preloadRosterBuildDetails(roster.seats.map((seat) => seat.build_id));

    const ownSeat = this.ownRosterSeat();
    this.rosterAnnouncement.set(
      ownSeat
        ? this.t('events.detail.roster_updated_seat', {
            role: this.rosterSeatRoleLabel(ownSeat),
            party: this.seatPartyName(ownSeat),
            position: ownSeat.position,
          })
        : this.isCurrentUserOnRosterBench()
          ? this.t('events.detail.roster_updated_bench')
          : this.t('events.detail.roster_updated'),
    );
  }

  private async preloadRosterBuildDetails(buildIds: readonly number[]): Promise<void> {
    const cache = this.buildDetails();
    const missing = [...new Set(buildIds)].filter((buildId) => !cache.has(buildId));
    if (missing.length === 0) return;

    const results = await Promise.allSettled(
      missing.map((buildId) =>
        firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${buildId}`)),
      ),
    );
    const next = new Map(this.buildDetails());
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') next.set(missing[index], result.value);
    });
    this.buildDetails.set(next);
  }

  private async loadActiveComp(): Promise<void> {
    const detail = this.event();
    if (!detail) return;
    // Every party can use another comp, so the signup builds are the union of all of them.
    const compIds = [
      ...new Set(
        (detail.parties ?? []).length > 0
          ? detail.parties.map((party) => party.active_comp_id)
          : [detail.active_comp_id || detail.comp_id],
      ),
    ].filter((id): id is number => typeof id === 'number' && id > 0);
    if (compIds.length === 0) return;

    this.compLoading.set(true);
    try {
      const comps = await Promise.all(
        compIds.map((id) => firstValueFrom(this.api.get<CompDetail>(`api/comps/${id}`))),
      );
      const seenBuilds = new Set<number>();
      const comp = {
        builds: comps
          .flatMap((entry) => entry.builds ?? [])
          .filter((entry) => !seenBuilds.has(entry.build_id) && !!seenBuilds.add(entry.build_id)),
      };
      const extraBuildIds = (detail.roster_roles ?? [])
        .filter((role) => !role.is_fill && role.build_id !== null)
        .map((role) => role.build_id as number);
      const extraBuilds = await Promise.all(
        extraBuildIds.map((buildId) =>
          firstValueFrom(this.api.get<BuildSummary>(`api/comps/builds/${buildId}`)).catch(
            () => null,
          ),
        ),
      );
      const compBuildIds = new Set((comp.builds ?? []).map((entry) => entry.build_id));
      const extraEntries: CompBuildEntry[] = extraBuilds
        .filter((build): build is BuildSummary => build !== null && !compBuildIds.has(build.id))
        .map((build) => ({ build_id: build.id, build, quantity: 1 }));
      const rosterBuilds = [...(comp.builds ?? []), ...extraEntries];
      this.availableBuilds.set(rosterBuilds);
      await this.preloadBuildDetails(rosterBuilds);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.compLoading.set(false);
    }
  }

  private async loadAllBuilds(force = false): Promise<void> {
    if (!force && this.allBuilds().length > 0) return;
    try {
      const response = await firstValueFrom(
        this.api.get<PaginatedData<BuildSummary>>('api/comps/builds', {
          page: 1,
          limit: 500,
          sort: 'name',
          order: 'asc',
          ...ownershipListParams(this.rosterBuildScope()),
        }),
      );
      this.allBuilds.set(response.items);
    } catch (error) {
      this.rosterRoleError.set(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  private async preloadBuildDetails(entries: readonly CompBuildEntry[]): Promise<void> {
    const cache = this.buildDetails();
    const missing = entries.filter((entry) => !cache.has(entry.build_id));
    if (missing.length === 0) return;

    const results = await Promise.allSettled(
      missing.map((entry) =>
        firstValueFrom(this.api.get<BuildDetail>(`api/comps/builds/${entry.build_id}`)),
      ),
    );
    const next = new Map(this.buildDetails());
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        next.set(missing[index].build_id, result.value);
      }
    });
    this.buildDetails.set(next);
  }

  private async loadLinkedBattleLosses(detail: EventDetailView): Promise<void> {
    if (detail.estimated_losses != null) {
      this.eventLossEstimate.set(detail.estimated_losses);
      return;
    }
    if (detail.battles.length === 0) return;
    try {
      const battleDetails = await Promise.all(
        detail.battles.map((battle) =>
          firstValueFrom(
            this.api.get<BattleDetail>(`api/battles/${battle.albionbb_battle_id}`),
          ).catch(() => null),
        ),
      );
      const estimates = battleDetails
        .filter((battle): battle is BattleDetail => battle !== null)
        .map((battle) => battle.estimated_losses);
      if (estimates.length === 0) return;
      this.eventLossEstimate.set(mergeLossEstimates(estimates));
    } catch (error) {
      console.error(error);
    }
  }

  private async mutate(path: string, method: 'POST' | 'DELETE', body: unknown): Promise<boolean> {
    try {
      if (method === 'POST') {
        await firstValueFrom(this.api.post<EventDetailView>(path, body));
      } else {
        await firstValueFrom(this.api.delete<EventDetailView>(path));
      }
      await this.load();
      return true;
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
      return false;
    }
  }
}

/**
 * Whether a roster command's response body is a usable snapshot.
 *
 * `DELETE` may answer with an empty body, and a proxy or an older backend can return something else
 * entirely; either way the caller falls back to a silent refetch instead of blanking the roster.
 */
function isEventRosterView(value: unknown): value is EventRosterView {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<EventRosterView>;
  return (
    Array.isArray(candidate.seats) &&
    Array.isArray(candidate.bench) &&
    typeof candidate.roster_version === 'number'
  );
}

function emptyLossEstimate(): BattleLossEstimate {
  return {
    total_estimated_loss: 0,
    priced_items: 0,
    total_items: 0,
    players: [],
    guilds: [],
  };
}

function mergeLossEstimates(estimates: readonly BattleLossEstimate[]): BattleLossEstimate {
  const merged = emptyLossEstimate();
  const playerRows = new Map<string, BattleLossEstimate['players'][number]>();
  const guildRows = new Map<string, BattleLossEstimate['guilds'][number]>();

  for (const estimate of estimates) {
    merged.total_estimated_loss += estimate.total_estimated_loss;
    merged.priced_items += estimate.priced_items;
    merged.total_items += estimate.total_items;
    for (const player of estimate.players) {
      const row = playerRows.get(player.player_name) ?? {
        ...player,
        estimated_loss: 0,
        deaths: 0,
        priced_items: 0,
        total_items: 0,
      };
      row.estimated_loss += player.estimated_loss;
      row.deaths += player.deaths;
      row.priced_items += player.priced_items;
      row.total_items += player.total_items;
      playerRows.set(player.player_name, row);
    }
    for (const guild of estimate.guilds) {
      const row = guildRows.get(guild.guild_name) ?? {
        ...guild,
        estimated_loss: 0,
        deaths: 0,
        priced_items: 0,
        total_items: 0,
      };
      row.estimated_loss += guild.estimated_loss;
      row.deaths += guild.deaths;
      row.priced_items += guild.priced_items;
      row.total_items += guild.total_items;
      guildRows.set(guild.guild_name, row);
    }
  }

  merged.players = Array.from(playerRows.values()).sort(
    (left, right) => right.estimated_loss - left.estimated_loss,
  );
  merged.guilds = Array.from(guildRows.values()).sort(
    (left, right) => right.estimated_loss - left.estimated_loss,
  );
  return merged;
}

const ROLE_ORDER: readonly BuildRole[] = [
  'tank',
  'healer',
  'support',
  'dps',
  'battle_mount',
  'brawler',
];

const ROLE_LABELS: Readonly<Record<BuildRole, TranslationKey>> = {
  tank: 'events.detail.role_tank',
  healer: 'events.detail.role_healer',
  support: 'events.detail.role_support',
  dps: 'events.detail.role_dps',
  battle_mount: 'events.detail.role_battle_mount',
  brawler: 'events.detail.role_brawler',
};

const ROLE_CHIP: Readonly<Record<BuildRole, string>> = {
  tank: 'chip chip--info',
  healer: 'chip chip--success',
  support: 'chip chip--warning',
  dps: 'chip chip--error',
  battle_mount: 'chip',
  brawler: 'chip',
};

const ROLE_GLYPH: Readonly<Record<BuildRole, string>> = {
  tank: 'T',
  healer: 'H',
  support: 'S',
  dps: 'DPS',
  battle_mount: 'BM',
  brawler: 'BR',
};

interface RoleGrouping {
  readonly role: BuildRole;
  target: number;
  participants: EventParticipant[];
}

interface CompSlotRow {
  readonly key: string;
  readonly buildId: number;
  readonly build: import('../../core/models/api.models').BuildSummary;
  readonly slotIndex: number;
  readonly role: BuildRole;
}

interface CompSlotGroup {
  readonly role: BuildRole;
  readonly slots: readonly CompSlotRow[];
}

const SLOT_ORDER: BuildSlot[] = [
  'weapon',
  'off_hand',
  'head',
  'armor',
  'shoes',
  'cape',
  'bag',
  'potion',
  'food',
  'mount',
];

function sortBySlotOrder(left: BuildItemSlot, right: BuildItemSlot): number {
  return SLOT_ORDER.indexOf(left.slot) - SLOT_ORDER.indexOf(right.slot);
}
