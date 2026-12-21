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
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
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
  UserWeapon,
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
import { Avatar } from '../../shared/components/avatar/avatar';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { DateInput } from '../../shared/components/date-input/date-input';
import type { DataTableColumn } from '../../shared/components/data-table/data-table';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { EquipmentGrid } from '../../shared/components/equipment-grid/equipment-grid';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchDialog,
  SearchDialogOption,
} from '../../shared/components/search-dialog/search-dialog';
import { Select, type SelectOption } from '../../shared/components/select/select';
import type { TabOption } from '../../shared/components/tabs/tabs';
import { TimeInput } from '../../shared/components/time-input/time-input';
import { OwnershipScopeToggle } from '../../shared/components/ownership-scope-toggle/ownership-scope-toggle';
import { albionTierLabel } from '../../shared/data/albion-item-enchantment';
import { EventBattlesTab } from './detail/event-battles-tab';
import { EventDetailsTab } from './detail/event-details-tab';
import { normalizeMinSets } from './event-create-schedule';
import { EventGlyph, roleGlyphName } from './detail/event-glyph';
import { EventGuildBadge } from './detail/event-guild-badge';
import { EventHeader } from './detail/event-header';
import { EventOverviewTab } from './detail/event-overview-tab';
import {
  EventMySpot,
  type BringItem,
  type BringList,
  type PartyMate,
  type PartyRoleTotal,
} from './detail/event-my-spot';
import { EventPartyStructure } from './detail/event-party-structure';
import {
  EventSignup,
  type SignupBuildOption,
  type SignupChoiceMove,
  type SignupItem,
  type SignupRoleOption,
} from './detail/event-signup';
import { EventSignupsTab } from './detail/event-signups-tab';
import {
  MAX_SIGNUP_CHOICES,
  moveSignupChoice,
  participantChoiceIds,
  participantChoices,
  removeSignupChoice,
  toggleSignupChoice,
  type ParticipantChoices,
} from './detail/signup-choices';
import {
  compareSeatsByRole,
  groupConsecutiveByRole,
  LOBBY_ROLE_ORDER,
  partyForBoardNumber,
  partyHeading,
  partyRoleCounts,
  roleColorVar,
  roleGlyph as lobbyRoleGlyph,
  roleLabelKey,
  seatPartyLabel,
  type PartyRoleCount,
  type SeatRoleGroup,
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

/** A member's builds for the Discord roster text: `Tank / Healer / Support`, `Fill` or `None`. */
function discordChoices(member: ParticipantChoices): string {
  if (member.primary_build_id === null) return member.primary_build_name || 'Fill';
  const names = participantChoices(member).map((choice) => choice.name);
  return names.length > 0 ? names.join(' / ') : 'None';
}

/**
 * `overview` is the viewer's own spot (sign-up flow, then what to bring), `parties` the roster
 * board; `signups` is for managers only.
 */
type EventDetailTab = 'overview' | 'parties' | 'signups' | 'details' | 'battles' | 'splits';

const EVENT_DETAIL_TABS: readonly EventDetailTab[] = [
  'overview',
  'parties',
  'signups',
  'details',
  'battles',
  'splits',
];

/** One row of the empty-seat picker: a waiting member, or a seated one who can move there. */
interface SeatCandidate {
  readonly userId: number;
  readonly username: string;
  /** "Waiting · Healer" or "In Party 1 · Fallen Staff". */
  readonly detail: string;
  readonly fit: WeaponFit | null;
  /** The seat a seated candidate leaves; `null` for a waiting member. */
  readonly seat: EventRosterSeat | null;
}

type PendingConfirm =
  | { kind: 'archive' }
  | { kind: 'stop'; eventId: number }
  | { kind: 'cancel'; eventId: number }
  | { kind: 'uncancel'; eventId: number }
  | { kind: 'unlink-split'; splitId: number }
  | { kind: 'clear-all' }
  | { kind: 'remove-participant'; userId: number; username: string };

function isEventDetailTab(value: string): value is EventDetailTab {
  return (EVENT_DETAIL_TABS as readonly string[]).includes(value);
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
    Avatar,
    Checkbox,
    DateInput,
    Dialog,
    EmptyState,
    EquipmentGrid,
    ErrorState,
    EventBattlesTab,
    EventCompStatus,
    EventDetailsTab,
    EventGlyph,
    EventGuildBadge,
    EventHeader,
    EventMySpot,
    EventOverviewTab,
    EventPartyStructure,
    EventSignup,
    EventSignupsTab,
    EventSplitsTab,
    Icon,
    Loading,
    Menu,
    NgTemplateOutlet,
    OwnershipScopeToggle,
    PageHeader,
    PageStack,
    SearchDialog,
    Select,
    TimeInput,
  ],
  templateUrl: './event-detail.html',
  styleUrl: './event-detail.css',
  host: {
    '(document:keydown.escape)': 'closeSeatPicker()',
  },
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
  /** Tab the viewer picked; `null` shows the default of their view (see `activeTab`). */
  protected readonly tab = signal<EventDetailTab | null>(null);
  protected readonly pendingConfirm = signal<PendingConfirm | null>(null);
  protected readonly saving = signal(false);

  // Live timer tick for countdown
  protected readonly currentTime = signal<number>(Date.now());

  // Roster Builder Interactive Signals
  protected readonly rosterView = signal<'parties' | 'roles' | 'table'>('parties');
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

  /**
   * Managers (the creator, the caller's officers with `events.manage`, or a link's owner) get the
   * manage view: roster board first. Everyone else gets the member view: their own spot first.
   */
  protected readonly manageView = computed(() => this.canManageParticipants());

  /** The tab on screen: the one picked, or the default of the view. */
  protected readonly activeTab = computed<EventDetailTab>(() => {
    const picked = this.tab();
    if (picked && (picked !== 'signups' || this.manageView())) return picked;
    return this.manageView() ? 'parties' : 'overview';
  });

  protected readonly tabOptions = computed<TabOption[]>(() => {
    const detail = this.event();
    const battlesCount = detail?.battles.length ?? 0;
    const splitsCount = detail?.splits.length ?? 0;
    const spot: TabOption = {
      id: 'overview',
      label: this.currentParticipant() ? this.t('events.lobby.yourSpot') : this.t('events.page.tabSignUp'),
    };
    const battles: TabOption = { id: 'battles', label: this.t('events.tab.battles'), count: battlesCount };
    const splits: TabOption = { id: 'splits', label: this.t('events.tab.splits'), count: splitsCount };
    const details: TabOption = { id: 'details', label: this.t('events.page.tabDetails') };
    if (this.manageView()) {
      return [
        { id: 'parties', label: this.t('events.tab.roster') },
        {
          id: 'signups',
          label: this.t('events.page.tabSignups'),
          count: detail?.participants.length ?? 0,
        },
        details,
        battles,
        splits,
        spot,
      ];
    }
    return [
      spot,
      {
        id: 'parties',
        label: this.t('events.tab.parties'),
        count: `${this.rosterFilledSeats()}/${this.rosterSeatCount()}`,
      },
      details,
      battles,
      splits,
    ];
  });

  /** The viewer created the event ("Your event" pill). */
  protected readonly isOwner = computed(() => {
    const userId = this.auth.profile()?.user_id;
    return userId !== undefined && this.event()?.created_by === userId;
  });

  /** "Sat 12 Dec · 20:00" for the header's date pill. */
  protected readonly headerDateLabel = computed(() => {
    const detail = this.event();
    if (!detail) return '';
    const start = detail.start_time_utc ?? detail.event_date_utc;
    return `${this.formatDay(start)} · ${this.formatTime(start)}`;
  });

  /** "Mass 19:30 · Start 20:00 · Called by Kraviz". */
  protected readonly headerMeta = computed(() => {
    const detail = this.event();
    if (!detail) return '';
    return this.t('events.page.metaLine', {
      mass: this.formatTime(detail.mass_time_utc ?? detail.event_date_utc),
      start: this.formatTime(detail.start_time_utc ?? detail.event_date_utc),
      caller: this.callerLabel(),
    });
  });

  /** Countdown for the Details tab while the event is still ahead. */
  protected readonly detailsCountdown = computed(() =>
    this.event()?.status === 'scheduled' ? this.countdownText() : '',
  );

  // ---------------- Sign-up flow (role → build) ----------------

  /** The sign-up flow replaces "your spot" for a non-member, or while a member changes build. */
  protected readonly showSignup = computed(() => {
    const detail = this.event();
    if (!detail || detail.archived_at) return false;
    return this.currentParticipant() === null || this.showJoinForm();
  });

  /** Role picked in step 1; `null` follows the role of the drafted build. */
  protected readonly signupRole = signal<string | null>(null);

  /** Weapons the viewer declared, for "Your main" / "You can play" on the build cards. */
  protected readonly myWeapons = signal<ParticipantWeapon[]>([]);
  private signupPreparedFor = 0;

  protected readonly effectiveSignupRole = computed<string | null>(() => {
    const picked = this.signupRole();
    if (picked) return picked;
    const buildId = Number(this.draftPrimaryBuildId());
    return buildId > 0 ? (this.buildIndex().get(buildId)?.build.role ?? null) : null;
  });

  /** Every role of the signup builds, with the seats still open for it on the roster. */
  protected readonly signupRoles = computed<SignupRoleOption[]>(() => {
    const roster = this.rosterSnapshot();
    const buildsPerRole = new Map<string, number>();
    for (const entry of this.availableBuilds()) {
      buildsPerRole.set(entry.build.role, (buildsPerRole.get(entry.build.role) ?? 0) + 1);
    }
    const rank = (role: string) => {
      const index = LOBBY_ROLE_ORDER.indexOf(role);
      return index === -1 ? LOBBY_ROLE_ORDER.length : index;
    };
    return [...buildsPerRole.entries()]
      .sort(([left], [right]) => rank(left) - rank(right) || left.localeCompare(right))
      .map(([role, builds]) => {
        const seats = roster?.seats.filter((seat) => seat.role === role) ?? null;
        return {
          role,
          label: this.roleNameFor(role),
          builds,
          total: seats ? seats.length : null,
          open: seats ? seats.filter((seat) => seat.participant === null).length : null,
        };
      });
  });

  /** The weapons used to judge the viewer's fit: their declarations, else their signup's. */
  private readonly viewerWeapons = computed<readonly ParticipantWeapon[]>(() => {
    const declared = this.myWeapons();
    return declared.length > 0 ? declared : (this.currentParticipant()?.weapons ?? []);
  });

  protected readonly signupBuilds = computed<SignupBuildOption[]>(() =>
    this.availableBuilds().map((entry) => {
      const fit = weaponFit(this.viewerWeapons(), entry.build.weapon_key);
      return {
        buildId: entry.build_id,
        name: entry.build.name,
        role: entry.build.role,
        iconUrl: this.buildIconMap().get(entry.build_id) ?? '',
        fit: fit === 'main' || fit === 'basic' ? fit : null,
        blockReason: this.buildBlockReason(entry.build_id),
      };
    }),
  );

  /** Main-loadout items of the drafted build, for the "You'll bring" strip. */
  protected readonly signupBringItems = computed<SignupItem[]>(() => {
    const buildId = Number(this.draftPrimaryBuildId());
    if (!(buildId > 0)) return [];
    const detail = this.buildDetails().get(buildId);
    if (!detail) return [];
    return [...detail.items]
      .filter((item) => (item.loadout ?? 'main') === 'main')
      .sort(sortBySlotOrder)
      .map((item) => ({ name: item.openalbion_item_name, iconUrl: this.renderItemIconUrl(item) }))
      .filter((item) => item.iconUrl !== '');
  });

  protected readonly signupTier = computed(() => {
    const weapon = this.selectedJoinWeapon();
    return weapon ? albionTierLabel(weapon.openalbion_item_tier, weapon.openalbion_item_enchantment) : '';
  });

  protected readonly canSubmitSignup = computed(
    () =>
      !this.joinSubmitting() &&
      !this.guildChoiceBlocked() &&
      (this.isFillSelected() || this.draftChoices().length > 0),
  );

  /**
   * The build ids a sign-up sends, first choice first. Once the comp's builds are loaded, a stored
   * choice that is no longer offered (the comp changed) is left out instead of failing the save.
   */
  protected readonly joinBuildIds = computed<number[]>(() => {
    if (this.draftFill()) return [];
    const offered = this.buildIndex();
    const choices = [...this.draftChoices()];
    return offered.size > 0 ? choices.filter((buildId) => offered.has(buildId)) : choices;
  });

  /** Step 1 only filters the build cards: the drafted choices may span several roles. */
  protected selectSignupRole(role: string): void {
    this.signupRole.set(role);
    this.joinError.set(null);
  }

  // ---------------- Your spot ----------------

  /** The build the member brings: their seat's, else their first choice. */
  private readonly mySpotBuildId = computed<number | null>(
    () => this.ownRosterSeat()?.build_id ?? this.currentParticipant()?.primary_build_id ?? null,
  );

  protected readonly mySpotRole = computed(() => {
    const seat = this.ownRosterSeat();
    if (seat) return seat.role;
    const buildId = this.mySpotBuildId();
    return buildId === null ? '' : (this.buildDetails().get(buildId)?.role ?? '');
  });

  protected readonly mySpotRoleLabel = computed(() => {
    const seat = this.ownRosterSeat();
    return seat ? this.rosterSeatRoleLabel(seat) : this.roleNameFor(this.mySpotRole());
  });

  protected readonly mySpotPartyName = computed(() => {
    const seat = this.ownRosterSeat();
    return seat ? this.seatPartyName(seat) : '';
  });

  /** "Sat 12 Dec · Mass 19:30". */
  protected readonly mySpotSchedule = computed(() => {
    const detail = this.event();
    if (!detail) return '';
    const mass = detail.mass_time_utc ?? detail.event_date_utc;
    return this.t('events.page.schedule', { day: this.formatDay(mass), time: this.formatTime(mass) });
  });

  protected readonly mySpotCountdown = computed(() => {
    const status = this.event()?.status;
    return status === 'scheduled' || status === 'live' ? this.countdownText() : '';
  });

  /** The "What to bring" checklist of the member's build. */
  protected readonly mySpotBring = computed<BringList | null>(() => {
    const buildId = this.mySpotBuildId();
    if (buildId === null) return null;
    const detail = this.buildDetails().get(buildId);
    if (!detail) return null;
    const toItem = (item: BuildItemSlot): BringItem => ({
      slot: item.slot,
      name: item.openalbion_item_name,
      iconUrl: this.renderItemIconUrl(item),
      tier: albionTierLabel(item.openalbion_item_tier, item.openalbion_item_enchantment),
      spells: this.itemSelectedSpells(item),
    });
    const sorted = [...detail.items].sort(sortBySlotOrder);
    const main = sorted.filter((item) => (item.loadout ?? 'main') === 'main');
    const weapon = main.find((item) => item.slot === 'weapon');
    return {
      buildName: detail.name,
      weapon: weapon ? toItem(weapon) : null,
      gear: main.filter((item) => GEAR_SLOTS.includes(item.slot)).map(toItem),
      extras: main.filter((item) => EXTRA_SLOTS.includes(item.slot)).map(toItem),
      swaps: sorted.filter((item) => item.loadout === 'swap').map(toItem),
    };
  });

  /** The board party the member sits in. */
  private readonly mySpotParty = computed<EventRosterParty | null>(() => {
    const seat = this.ownRosterSeat();
    return seat ? (this.rosterParties().find((party) => party.partyNumber === seat.party_number) ?? null) : null;
  });

  protected readonly mySpotPartyLabel = computed(() => {
    const party = this.mySpotParty();
    return party
      ? this.t('events.page.partyFill', {
          party: this.rosterPartyHeading(party),
          filled: this.rosterPartyFilledSeats(party),
          total: party.seats.length,
        })
      : '';
  });

  protected readonly mySpotPartySeats = computed<PartyMate[]>(() => {
    const userId = this.currentUserId();
    return (this.mySpotParty()?.seats ?? []).map((seat) => ({
      key: seat.key,
      username: seat.participant?.username ?? null,
      buildName: seat.build_name,
      iconUrl: this.seatWeaponIconUrl(seat),
      role: seat.role,
      isMe: seat.participant !== null && seat.participant.user_id === userId,
    }));
  });

  protected readonly mySpotRoleTotals = computed<PartyRoleTotal[]>(() => {
    const party = this.mySpotParty();
    return party
      ? partyRoleCounts(party.seats).map((count) => ({
          role: count.role,
          label: this.roleNameFor(count.role),
          count: count.total,
        }))
      : [];
  });

  // ---------------- Roster board ----------------

  protected readonly roleGlyphName = roleGlyphName;

  /** Seats of a board party under one label per role. */
  protected partyRoleGroups(party: EventRosterParty): SeatRoleGroup[] {
    return groupConsecutiveByRole(party.seats);
  }

  protected readonly rosterMenuItems = computed<MenuItem[]>(() => {
    const benchEmpty = (this.rosterSnapshot()?.bench.length ?? 0) === 0;
    const items: MenuItem[] = [
      {
        id: 'suggest',
        label: this.rosterSuggestionsLoading()
          ? this.t('events.roster.calculating')
          : this.t('events.roster.suggest'),
        icon: 'zap',
        disabled: benchEmpty || this.rosterSuggestionsLoading() || this.rosterCommandSaving(),
      },
      {
        id: 'add-member',
        label: this.t('events.lobby.addMember'),
        icon: 'plus',
        disabled: this.memberSaving() || this.rosterCommandSaving(),
      },
    ];
    if (this.canEdit()) {
      items.push({ id: 'extra-roles', label: this.t('events.lobby.extraRoles'), icon: 'settings' });
    }
    items.push({ id: 'structure', label: this.t('events.page.editStructure'), icon: 'list' });
    return items;
  });

  protected onRosterMenu(id: string): void {
    switch (id) {
      case 'suggest':
        void this.openRosterSuggestions();
        break;
      case 'add-member':
        this.openMemberPicker();
        break;
      case 'extra-roles':
        this.openRosterRoleManager();
        break;
      case 'structure':
        this.tab.set('details');
        break;
    }
  }

  protected readonly partyMenuItems = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [
      { id: 'structure', label: this.t('events.page.editStructure'), icon: 'list' },
    ];
    if (this.canEdit()) {
      items.push({ id: 'extra-role', label: this.t('events.page.addExtraRole'), icon: 'plus' });
    }
    return items;
  });

  protected onPartyMenu(id: string, party: EventRosterParty): void {
    if (id === 'extra-role') {
      this.openRosterRoleManager(party.eventParty?.id);
    } else {
      this.tab.set('details');
    }
  }

  protected readonly seatMenuItems = computed<MenuItem[]>(() => [
    {
      id: 'swap',
      label: this.t('events.detail.swap_seat'),
      icon: 'refresh',
      disabled: this.rosterCommandSaving(),
    },
    {
      id: 'unseat',
      label: this.t('events.lobby.unseat'),
      icon: 'chevron-left',
      disabled: this.rosterCommandSaving(),
    },
    {
      id: 'remove',
      label: this.t('events.detail.remove_participant'),
      icon: 'user-x',
      danger: true,
      separatorBefore: true,
      disabled: this.rosterCommandSaving(),
    },
  ]);

  protected onSeatMenu(id: string, seat: EventRosterSeat): void {
    const occupant = seat.participant;
    if (!occupant) return;
    switch (id) {
      case 'swap':
        this.beginRosterSwap(seat);
        break;
      case 'unseat':
        void this.clearServerRosterSeat(seat);
        break;
      case 'remove':
        this.requestRemoveParticipant(occupant);
        break;
    }
  }

  /** Key of the empty seat whose "who plays this" picker is open. */
  protected readonly seatPickerKey = signal<string | null>(null);
  protected readonly seatPickerQuery = signal('');
  private readonly pickerSearch = viewChild<ElementRef<HTMLInputElement>>('pickerSearch');

  /** Waiting members who play the seat's weapon at Main or Basic (all of them for a weapon-less seat). */
  protected canPlayCount(seat: EventRosterSeat): number {
    const bench = this.rosterSnapshot()?.bench ?? [];
    if (!seat.weapon_key) return bench.length;
    return bench.filter((member) => {
      const fit = weaponFit(member.weapons, seat.weapon_key);
      return fit === 'main' || fit === 'basic';
    }).length;
  }

  /**
   * The picker's rows: waiting members first (best fit first), then seated members who play the
   * weapon. A search widens it to every member of the event whose name matches.
   */
  protected readonly seatPickerCandidates = computed<SeatCandidate[]>(() => {
    const target = this.rosterAssignTarget();
    const roster = this.rosterSnapshot();
    if (!target || !roster || this.seatPickerKey() !== target.key) return [];
    const query = this.seatPickerQuery().trim().toLowerCase();
    const weaponKey = target.weapon_key;
    const matches = (name: string) => !query || name.toLowerCase().includes(query);
    const plays = (fit: WeaponFit | null) => fit === 'main' || fit === 'basic';

    const waiting = sortBenchForWeapon(roster.bench, weaponKey)
      .filter((member) => matches(member.username))
      .map((member) => ({
        userId: member.user_id,
        username: member.username,
        detail: this.t('events.page.candidateWaiting', { build: this.choicesLine(member) }),
        fit: weaponFit(member.weapons, weaponKey),
        seat: null,
      }));

    const seated = roster.seats
      .filter((seat) => seat.participant !== null && seat.key !== target.key)
      .map((seat) => ({ seat, fit: weaponFit(seat.participant!.weapons, weaponKey) }))
      .filter(({ seat, fit }) => matches(seat.participant!.username) && (query !== '' || plays(fit)))
      .map(({ seat, fit }) => ({
        userId: seat.participant!.user_id,
        username: seat.participant!.username,
        detail: this.t('events.page.candidateSeated', {
          party: this.seatPartyName(seat),
          build: seat.build_name,
        }),
        fit,
        seat,
      }));

    return [...waiting, ...seated];
  });

  protected toggleSeatPicker(seat: EventRosterSeat): void {
    if (this.seatPickerKey() === seat.key) {
      this.closeSeatPicker();
      return;
    }
    this.rosterSwapSource.set(null);
    this.rosterAssignTarget.set(seat);
    this.seatPickerQuery.set('');
    this.seatPickerKey.set(seat.key);
  }

  protected closeSeatPicker(): void {
    if (this.seatPickerKey() === null) return;
    this.seatPickerKey.set(null);
    this.seatPickerQuery.set('');
    this.rosterAssignTarget.set(null);
  }

  protected async pickCandidate(candidate: SeatCandidate, target: EventRosterSeat): Promise<void> {
    this.seatPickerKey.set(null);
    if (candidate.seat) {
      await this.performSeatSwap(candidate.seat, target);
    } else {
      await this.assignBenchMemberToSeatDirect(candidate.userId, target);
    }
    this.rosterAssignTarget.set(null);
  }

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
  /** The caller picker's options: every candidate, then "reset to the creator" when it applies. */
  protected readonly callerSelectOptions = computed<readonly SelectOption[]>(() => {
    const options: SelectOption[] = this.callerChoices().map((choice) => ({
      value: String(choice.userId),
      label: choice.isCreator
        ? this.t('events.caller.creator', { name: choice.username })
        : choice.username,
    }));
    const creator = this.callerReset();
    if (creator) {
      options.push({ value: RESET_CALLER, label: this.t('events.caller.reset', { name: creator }) });
    }
    return options;
  });
  /** Caller's display name for the event strip. */
  protected readonly callerLabel = computed(() => {
    const detail = this.event();
    if (!detail) return '';
    return eventCallerName(detail) ?? this.t('events.caller.unknown', { id: eventCallerId(detail) });
  });
  protected readonly draftCallToArms = signal(false);
  protected readonly draftRegear = signal(false);
  protected readonly draftMinSets = signal('');
  protected readonly draftMinSetsInvalid = computed(() => normalizeMinSets(this.draftMinSets()) === null);
  /** A Community event can never become a Call to Arms: those are for the guild only. */
  protected readonly isCommunityEvent = computed(() => this.event()?.audience === 'community');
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

  /** A signed-up member is changing their pick: the sign-up flow replaces "your spot". */
  protected readonly showJoinForm = signal(false);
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
  /** The member's drafted builds, first choice first (at most `MAX_SIGNUP_CHOICES`). */
  protected readonly draftChoices = signal<readonly number[]>([]);
  /** The member drafted the virtual, build-less Fill role; it excludes any build choice. */
  protected readonly draftFill = signal(false);
  protected readonly isFillSelected = this.draftFill.asReadonly();
  /** Sentinel select value standing for the virtual, build-less Fill role. */
  protected readonly fillValue = FILL_BUILD_VALUE;
  /** First choice as a select value: a build id, the Fill sentinel, or `''`. */
  protected readonly draftPrimaryBuildId = computed(() => {
    if (this.draftFill()) return FILL_BUILD_VALUE;
    const first = this.draftChoices()[0];
    return first === undefined ? '' : String(first);
  });
  protected readonly selectedJoinBuild = computed<CompBuildEntry | null>(() => {
    const buildId = Number(this.draftPrimaryBuildId());
    return buildId > 0 ? (this.buildIndex().get(buildId) ?? null) : null;
  });
  protected readonly selectedJoinWeapon = computed<BuildItemSlot | null>(() => {
    const buildId = this.selectedJoinBuild()?.build_id;
    return buildId ? (this.buildWeaponByBuildId().get(buildId) ?? null) : null;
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
            participantChoices(m).some((choice) => choice.name.toLowerCase().includes(query)),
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

  protected readonly extraRoleBuildOptions = computed<readonly SelectOption[]>(() =>
    this.availableExtraRoleBuilds().map((build) => ({
      value: String(build.id),
      label: this.extraBuildLabel(build),
    })),
  );

  protected readonly rosterRolePartyOptions = computed<readonly SelectOption[]>(() =>
    (this.rosterSnapshot()?.parties ?? []).map((party) => ({
      value: String(party.id),
      label: this.eventPartyName(party),
    })),
  );

  /** Officer "Add member": Fill first, then every build of the comp with its role (and category). */
  protected readonly memberPrimaryBuildOptions = computed<readonly SelectOption[]>(() => [
    { value: FILL_BUILD_VALUE, label: this.t('events.detail.fill_option') },
    ...this.availableBuilds().map((entry) => {
      const label = `${entry.build.name} · ${this.roleLabelName(entry.build.role)}`;
      return {
        value: String(entry.build_id),
        label: entry.build.category_name ? `${label} (${entry.build.category_name})` : label,
      };
    }),
  ]);

  /** "None" first, then every build other than the drafted first choice. */
  protected readonly memberSecondaryBuildOptions = computed<readonly SelectOption[]>(() => [
    { value: '', label: `${this.t('common.none')} (${this.t('common.optional')})` },
    ...this.availableBuilds()
      .filter((entry) => String(entry.build_id) !== this.draftMemberPrimaryBuildId())
      .map((entry) => ({
        value: String(entry.build_id),
        label: `${entry.build.name} · ${this.roleLabelName(entry.build.role)}`,
      })),
  ]);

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

  /** A waiting member's choices in order, `1. Tank · 2. Healer · 3. Support`, or Fill. */
  protected choicesLine(member: ParticipantChoices): string {
    if (member.primary_build_id === null) return this.t('events.page.fillTitle');
    const choices = participantChoices(member);
    return choices.length > 0
      ? choices.map((choice) => `${choice.rank}. ${choice.name}`).join(' · ')
      : member.primary_build_name;
  }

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
        this.signupRole.set(null);
        this.seatPickerKey.set(null);
        this.tab.set(null);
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

    // The empty-seat picker opens with its search focused, so a keyboard user lands inside it.
    effect(() => {
      this.pickerSearch()?.nativeElement.focus();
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

    await this.runServerRosterCommand(this.t('events.page.toastUnseated'), () =>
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

    await this.runServerRosterCommand(this.t('events.page.toastSwapped'), () =>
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

    await this.runServerRosterCommand(this.t('events.page.toastSwapped'), () =>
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

    await this.runServerRosterCommand(this.t('events.page.toastAutoFilled'), () =>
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
          md += `• **${u.username}** (${discordChoices(u)})\n`;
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
        md += `• **${u.username}** (${discordChoices(u)})\n`;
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

  protected selectMemberPrimaryBuild(value: string): void {
    this.draftMemberPrimaryBuildId.set(value);
    if (value === FILL_BUILD_VALUE || value === this.draftMemberSecondaryBuildId()) {
      this.draftMemberSecondaryBuildId.set('');
    }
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
      this.closeSeatPicker();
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
      this.draftMinSets.set(detail.min_sets ?? '');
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

  protected onMinSetsChange(event: Event): void {
    this.draftMinSets.set((event.target as HTMLInputElement).value);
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

    const minSets = normalizeMinSets(this.draftMinSets());
    if (minSets === null) {
      this.toasts.error(this.t('events.create.minSetsInvalid'));
      return;
    }

    const request: UpdateEventRequest = { title };
    const description = this.draftDescription().trim();
    request.description = description || undefined;
    if (!this.isCommunityEvent()) request.call_to_arms = this.draftCallToArms();
    request.regear = this.draftRegear();
    if (detail.event_kind !== 'flash') request.min_sets = minSets;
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
    this.draftFill.set(participation !== null && participation.primary_build_id === null);
    this.draftChoices.set(participation ? participantChoiceIds(participation) : []);
    this.joinError.set(null);
    this.signupRole.set(null);
    this.showJoinForm.set(true);
    this.tab.set('overview');
    this.loadSignupData();
  }

  /** Loads what the sign-up flow needs: availability, the guild list (alliance) and the builds. */
  private loadSignupData(): void {
    void this.loadSignupOptions();
    void this.loadMyWeapons();
    if (this.isAllianceTenant()) {
      void this.loadParticipationGuilds();
    }
    if (this.availableBuilds().length === 0) {
      void this.loadActiveComp();
    }
  }

  /**
   * A viewer who is not signed up sees the sign-up flow straight away, so its data loads with
   * the event, once per event.
   */
  private prepareSignupOnce(detail: EventDetailView): void {
    if (this.signupPreparedFor === detail.id || detail.archived_at) return;
    const userId = this.auth.profile()?.user_id ?? null;
    if (userId !== null && detail.participants.some((member) => member.user_id === userId)) return;
    this.signupPreparedFor = detail.id;
    void this.loadSignupOptions();
    void this.loadMyWeapons();
    if (this.isAllianceTenant()) void this.loadParticipationGuilds();
  }

  /** The viewer's declared weapons; without them the build cards just show no level. */
  private async loadMyWeapons(): Promise<void> {
    try {
      const rows = await firstValueFrom(this.api.get<UserWeapon[]>('api/users/me/weapons'));
      this.myWeapons.set(
        Array.isArray(rows)
          ? rows.map((row) => ({
              weapon_key: row.weapon_key,
              proficiency: row.proficiency,
              locked: row.locked,
              certified: row.certified,
            }))
          : [],
      );
    } catch {
      this.myWeapons.set([]);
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

  /**
   * A build card was clicked: it becomes the next choice, or, when already picked, is dropped and
   * the later choices move up. Picking a build leaves Fill. A fourth build is refused with a hint
   * so the order the member built never changes behind their back.
   */
  protected toggleJoinChoice(buildId: number): void {
    const current = this.draftFill() ? [] : this.draftChoices();
    if (!current.includes(buildId) && current.length >= MAX_SIGNUP_CHOICES) {
      this.joinError.set(this.t('events.signup.maxReached', { max: MAX_SIGNUP_CHOICES }));
      return;
    }
    this.draftFill.set(false);
    this.draftChoices.set(toggleSignupChoice(current, buildId));
    this.joinError.set(null);
  }

  /** Fill excludes builds: picking it clears the choices, picking it again leaves it. */
  protected toggleJoinFill(): void {
    const fill = !this.draftFill();
    this.draftFill.set(fill);
    if (fill) this.draftChoices.set([]);
    this.joinError.set(null);
  }

  protected moveJoinChoice(move: SignupChoiceMove): void {
    this.draftChoices.set(moveSignupChoice(this.draftChoices(), move.index, move.delta));
    this.joinError.set(null);
  }

  protected removeJoinChoice(buildId: number): void {
    this.draftChoices.set(removeSignupChoice(this.draftChoices(), buildId));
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

    // Fill is the virtual role: the backend accepts a participation without a build.
    if (!this.isFillSelected() && this.draftChoices().length === 0) {
      this.joinError.set(this.t('events.detail.primary_required'));
      return;
    }

    const blocked = this.joinBuildIds()
      .map((buildId) => this.buildBlockReason(buildId))
      .find((reason) => reason !== null);
    if (blocked) {
      this.joinError.set(blocked);
      return;
    }

    // The sign-up bar already shows the role and build being confirmed, so it sends right away.
    await this.confirmJoin();
  }

  protected async confirmJoin(): Promise<void> {
    const detail = this.event();
    if (!detail) return;

    const buildIds = this.joinBuildIds();
    if (!this.isFillSelected() && buildIds.length === 0) {
      this.joinError.set(this.t('events.detail.primary_required'));
      return;
    }

    // Ordered choices, first choice first; `[]` signs up as Fill.
    const request: ParticipateEventRequest = { build_ids: buildIds };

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
      this.showJoinForm.set(false);
      this.signupRole.set(null);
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
      this.prepareSignupOnce(detail);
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

/** Main-loadout slots listed as gear cards under the weapon in "What to bring". */
const GEAR_SLOTS: readonly BuildSlot[] = ['off_hand', 'head', 'armor', 'shoes', 'cape'];
/** Main-loadout slots listed under "Also bring". */
const EXTRA_SLOTS: readonly BuildSlot[] = ['food', 'potion', 'bag', 'mount'];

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
