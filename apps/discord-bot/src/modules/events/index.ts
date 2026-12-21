import { resolveInternalUserId } from '../../api/resolve-user.js';
import {
  defineCommand,
  defineComponent,
  defineMessageMenu,
  defineModule,
  describe,
  int,
  member,
  ownerOr,
  perm,
  str,
  type AutocompleteCtx,
  type BaseCtx,
  type OwnerAnswer,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import {
  addParticipant,
  battleIdsIn,
  canBeCallToArms,
  canManage,
  createEvent,
  getEvent,
  isFlash,
  leave,
  listComps,
  massTime,
  participate,
  participationGuilds,
  removeParticipant,
  replaceBattles,
  searchEvents,
  selectableBuilds,
  signupOptions,
  startTime,
  submitVod,
  transition,
  updateEvent,
  upcomingEvents,
  type BuildRole,
  type EventDetail,
  type EventView,
  type ParticipationGuild,
  type Transition,
} from './api.js';
import { eventCard, reminderPost, type EventIds, type PostContext } from './posts.js';
import { eventSettings, eventsRuntime } from './runtime.js';
import {
  DEFAULT_TIMEZONE,
  FLASH_MAX_AHEAD_MS,
  formatWhen,
  keepMassGap,
  parseWhen,
  shortDateTime,
} from './time.js';
import {
  FIELDS,
  FILL_VALUE,
  type FlashAudience,
  MANAGE_ACTIONS,
  battlesFormView,
  buildSelectView,
  createFormView,
  createdView,
  editFormView,
  flashFormView,
  flashReadyView,
  guildSelectView,
  joinedView,
  linkedView,
  listView,
  manageView,
  note,
  participantsView,
  prefillFromMessage,
  roleSelectView,
  rosterView,
  whenErrorView,
  wrongStatusView,
  type ListEntry,
  type ManageAction,
} from './view.js';

/** How long the author of a flash mass may call it off before the role is pinged. */
export const FLASH_UNDO_WINDOW_MS = 30_000;
/** Minimum sets a new organized event starts with, as on the website; editable there. */
const DEFAULT_MIN_SETS = '1';
/** `ev:guild` build param: the signup waiting on a guild is a flash mass, or the role menu. */
const PENDING_FLASH = -1;
const PENDING_ROLE_MENU = 0;

// ── Access ──────────────────────────────────────────────────────────────────

const MEMBER = member();
const CREATE = perm('events.create');
const CALENDAR = perm('events.edit');
const VOD = perm('vod.submit');

async function authority(api: BaseCtx['api'], id: number | null | undefined): Promise<OwnerAnswer> {
  if (!id || id <= 0) return { allowed: false };
  return { allowed: await canManage(api, id) };
}

/** Organizer or `events.manage`, as the backend decides it (`management-authority`). */
const MANAGE_EVENT = ownerOr<{ event: number }>(
  'events.manage',
  async ({ api, params }) => authority(api, params.event),
  { ownerHint: ['events.create'] },
);

// ── Shared steps ────────────────────────────────────────────────────────────

function publicContext(ctx: BaseCtx, kit: BaseCtx['uiPublic'] | BaseCtx['ui'], timezone = DEFAULT_TIMEZONE): PostContext {
  return { kit, timezone, ids: EVENT_IDS, guildId: ctx.guildId };
}

/** Starts the poller's re-render without making the member wait for it. */
function refreshSoon(ctx: BaseCtx): void {
  void eventsRuntime()
    .refresh(ctx.guildId)
    .catch((error: unknown) => console.warn(`[Events] Refresh after an action failed for guild ${ctx.guildId}:`, error));
}

function open(event: EventView): boolean {
  return event.status === 'scheduled' || event.status === 'live';
}

function closed(ctx: BaseCtx): UiMessage {
  return note(ctx.ui, 'info', 'events.signup.closedTitle', {}, 'events.signup.closedBody');
}

/** A link to the event's thread, unless the member is already in it. */
function threadUrl(ctx: BaseCtx, eventId: number): string | null {
  const thread = eventsRuntime().threadFor(ctx.guildId, eventId);
  if (!thread || ctx.channel?.id === thread) return null;
  return `https://discord.com/channels/${ctx.guildId}/${thread}`;
}

type GuildChoice = { kind: 'fixed' } | { kind: 'none' } | { kind: 'one'; id: string } | { kind: 'choice'; guilds: ParticipationGuild[] };

/** Which guild an alliance signup counts for; a guild server needs no choice. */
async function guildChoice(ctx: BaseCtx, eventId: number): Promise<GuildChoice> {
  if (ctx.caps.doc.tenant?.kind !== 'alliance') return { kind: 'fixed' };
  const guilds = await participationGuilds(ctx.api, eventId);
  if (guilds.length === 0) return { kind: 'none' };
  if (guilds.length === 1) return { kind: 'one', id: guilds[0].tenant_id };
  return { kind: 'choice', guilds };
}

type PickedBuild = { build_id: number; name: string; role: BuildRole | null };

async function finishJoin(ctx: BaseCtx, event: EventDetail, build: PickedBuild | null, guild: string): Promise<UiMessage> {
  await participate(ctx.api, event.id, build?.build_id ?? null, guild, isFlash(event));
  await eventsRuntime()
    .addToThread(ctx.guildId, event.id, ctx.user.id)
    .catch((error: unknown) => console.warn(`[Events] Could not add ${ctx.user.id} to the thread of #${event.id}:`, error));
  refreshSoon(ctx);
  return joinedView(ctx.ui, {
    event,
    build: build ? { name: build.name, role: build.role } : null,
    ids: EVENT_IDS,
    threadUrl: threadUrl(ctx, event.id),
  });
}

async function roleStep(ctx: BaseCtx, event: EventDetail, guild: string): Promise<UiMessage> {
  const options = await signupOptions(ctx.api, event.id);
  return roleSelectView(ctx.ui, {
    event,
    builds: selectableBuilds(options.builds),
    again: options.is_already_registered,
    customId: evRole.encode({ event: event.id, guild }),
  });
}

/**
 * Join and Change build (card, announcement, reminder, list): a flash mass signs up at once; an
 * organized event or call to arms asks the role, then the build. An alliance event first asks
 * which guild the member counts for.
 */
async function startJoin(ctx: BaseCtx, eventId: number): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (!open(event)) return closed(ctx);
  const choice = await guildChoice(ctx, eventId);
  if (choice.kind === 'none') return note(ctx.ui, 'warning', 'events.signup.noGuildTitle', {}, 'events.signup.noGuildBody');
  const guild = choice.kind === 'one' ? choice.id : '';
  if (choice.kind === 'choice') {
    return guildSelectView(ctx.ui, {
      event,
      guilds: choice.guilds,
      customId: evGuild.encode({ event: eventId, build: isFlash(event) ? PENDING_FLASH : PENDING_ROLE_MENU }),
    });
  }
  if (isFlash(event)) return finishJoin(ctx, event, null, guild);
  return roleStep(ctx, event, guild);
}

/** Leave: always offered; someone not on the roster gets a short private notice. */
async function doLeave(ctx: BaseCtx, eventId: number): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  const title = ctx.ui.plain(event.title, 200);
  if (!(event.participants ?? []).some((p) => p.discord_id === ctx.user.id)) {
    return note(ctx.ui, 'info', 'events.signup.notSignedTitle', { title }, 'events.signup.notSignedBody');
  }
  await leave(ctx.api, eventId);
  refreshSoon(ctx);
  return note(ctx.ui, 'success', 'events.signup.leftTitle', { title });
}

const TRANSITION_STATUS: Partial<Record<Transition, readonly string[]>> = {
  start: ['scheduled'],
  stop: ['live'],
  uncancel: ['cancelled'],
  remind: ['scheduled'],
};

/** Start, stop, cancel, restore, archive or remind, then the Discord side of it. */
async function runTransition(ctx: BaseCtx, eventId: number, action: Transition): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (event.is_link) return linkedView(ctx.ui, event);
  const allowed = TRANSITION_STATUS[action];
  if (allowed && !allowed.includes(event.status)) return wrongStatusView(ctx.ui, event);
  const updated = { ...event, ...(await transition(ctx.api, eventId, action)) };
  const title = ctx.ui.plain(event.title, 200);
  const runtime = eventsRuntime();
  const background = (work: Promise<void>, what: string): void => {
    void work.catch((error: unknown) => console.warn(`[Events] ${what} for event #${eventId} failed:`, error));
  };
  switch (action) {
    case 'start':
      background(runtime.started(ctx.guildId, eventId), 'Start follow-up');
      return note(ctx.ui, 'success', 'events.done.startedTitle', { title }, 'events.done.startedBody');
    case 'stop':
      background(runtime.stopped(ctx.guildId, eventId), 'Stop follow-up');
      return note(ctx.ui, 'success', 'events.done.stoppedTitle', { title }, 'events.done.stoppedBody');
    case 'cancel':
      refreshSoon(ctx);
      return note(ctx.ui, 'success', 'events.done.cancelledTitle', { title }, 'events.done.cancelledBody');
    case 'uncancel':
      refreshSoon(ctx);
      return note(ctx.ui, 'success', 'events.done.uncancelledTitle', { title }, 'events.done.uncancelledBody');
    case 'archive':
      refreshSoon(ctx);
      return note(ctx.ui, 'success', 'events.done.archivedTitle', { title }, 'events.done.archivedBody');
    case 'remind': {
      const fallback = ctx.channel?.isThread ? ctx.channel.id : null;
      const posted = await runtime.postInThread(ctx.guildId, eventId, reminderPost(publicContext(ctx, ctx.uiPublic), updated, false), fallback);
      return posted
        ? note(ctx.ui, 'success', 'events.done.remindedTitle', { title }, 'events.done.remindedBody')
        : note(ctx.ui, 'warning', 'events.done.remindedTitle', { title }, 'events.done.remindedNoThread');
    }
  }
}

async function confirmCopy(ctx: BaseCtx, eventId: number, kind: 'cancel' | 'archive') {
  const event = await getEvent(ctx.api, eventId);
  const title = ctx.ui.plain(event.title, 200);
  return kind === 'cancel'
    ? { title: ctx.t('events.confirm.cancelTitle', { title }), body: ctx.t('events.confirm.cancelBody'), confirmLabel: ctx.t('events.manage.cancel') }
    : { title: ctx.t('events.confirm.archiveTitle', { title }), body: ctx.t('events.confirm.archiveBody'), confirmLabel: ctx.t('events.manage.archive') };
}

async function openEditForm(ctx: BaseCtx, eventId: number): Promise<UiMessage | void> {
  const event = await getEvent(ctx.api, eventId);
  if (event.is_link) return linkedView(ctx.ui, event);
  const { timezone } = await eventSettings(ctx);
  await ctx.showModal(editFormView(ctx.ui, { customId: evEditForm.encode({ event: eventId }), timezone, event }));
}

async function openBattlesForm(ctx: BaseCtx, eventId: number): Promise<UiMessage | void> {
  const event = await getEvent(ctx.api, eventId);
  if (event.is_link) return linkedView(ctx.ui, event);
  const current = (event.battles ?? []).map((b) => b.albionbb_battle_id);
  await ctx.showModal(battlesFormView(ctx.ui, { customId: evBattlesForm.encode({ event: eventId }), current }));
}

async function saveBattles(ctx: BaseCtx, eventId: number, ids: readonly string[]): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (event.is_link) return linkedView(ctx.ui, event);
  const saved = await replaceBattles(ctx.api, eventId, ids);
  const count = saved?.battles?.length ?? ids.length;
  return ctx.ui.notice('success', {
    title: ctx.t('events.done.battlesTitle', { title: ctx.ui.plain(event.title, 200) }),
    body: ctx.t.plural('events.final.battles', count),
  });
}

/** The names of the participants picked in a removal select, for the prompt and the answer. */
function pickedNames(ctx: BaseCtx & { values: readonly string[] }, event: EventDetail): string {
  return ctx.values
    .map((value) => event.participants?.find((p) => p.user_id === Number(value))?.username ?? value)
    .map((name) => ctx.ui.plain(name, 40))
    .join(', ');
}

/** A member picked in Discord's member picker: their username, or `null` when not a member here. */
async function pickedMember(ctx: BaseCtx, discordId: string): Promise<{ id: string; username: string } | null> {
  try {
    const found = await ctx.guild?.members.fetch(discordId);
    if (!found || found.user.bot) return null;
    return { id: discordId, username: found.user.username };
  } catch {
    return null;
  }
}

async function addPicked(ctx: BaseCtx & { values: readonly string[] }, eventId: number): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (event.is_link) return linkedView(ctx.ui, event);
  const onRoster = new Set((event.participants ?? []).flatMap((p) => (p.discord_id ? [p.discord_id] : [])));
  const added: string[] = [];
  const already: string[] = [];
  const skipped: string[] = [];
  for (const discordId of ctx.values) {
    const label = ctx.ui.mention.user(discordId);
    if (onRoster.has(discordId)) {
      already.push(label);
      continue;
    }
    const target = await pickedMember(ctx, discordId);
    const userId = target ? await resolveInternalUserId(ctx.api, target, true) : null;
    if (userId === null) {
      skipped.push(label);
      continue;
    }
    await addParticipant(ctx.api, eventId, userId, null);
    await eventsRuntime().addToThread(ctx.guildId, eventId, discordId).catch(() => undefined);
    added.push(label);
  }
  if (added.length > 0) refreshSoon(ctx);
  const lines = [
    added.length > 0 ? ctx.t('events.done.added', { users: added.join(', ') }) : ctx.t('events.done.nobodyAdded'),
    ...(already.length > 0 ? [ctx.t('events.done.alreadyIn', { users: already.join(', ') })] : []),
    ...(skipped.length > 0 ? [ctx.t('events.done.notMembers', { users: skipped.join(', ') })] : []),
  ];
  return ctx.ui.notice(added.length > 0 ? 'success' : 'warning', {
    title: ctx.t('events.done.addedTitle', { title: ctx.ui.plain(event.title, 200) }),
    body: lines.join('\n'),
  });
}

async function eventCardView(ctx: BaseCtx, eventId: number): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  return eventCard(publicContext(ctx, ctx.ui), event);
}

async function listPage(ctx: BaseCtx, page: number): Promise<UiMessage> {
  const result = await upcomingEvents(ctx.api, Math.max(1, page));
  // The list feed has no participants: the five details give the signup counts.
  const [details, timezone] = await Promise.all([
    Promise.all(result.items.map((event) => getEvent(ctx.api, event.id).catch(() => null))),
    eventSettings(ctx).then((s) => s.timezone).catch(() => DEFAULT_TIMEZONE),
  ]);
  const entries: ListEntry[] = result.items.map((event, index) => {
    const detail = details[index];
    return detail ? { event, filled: detail.participants?.length ?? 0, capacity: detail.active_comp_capacity } : { event };
  });
  return listView(ctx.ui, {
    entries,
    page: result.page,
    pages: result.pages,
    ids: EVENT_IDS,
    timezone,
    pageId: (p) => evPage.encode({ page: p }),
    calendarId: (await ctx.can(CALENDAR)) ? evCalendar.encode({}) : null,
  });
}

async function refreshCalendars(ctx: BaseCtx): Promise<UiMessage> {
  const result = await eventsRuntime().refreshCalendars(ctx.guildId, ctx.user.id);
  if (!result) return note(ctx.ui, 'info', 'events.calendarFlow.offlineTitle', {}, 'events.calendarFlow.offlineBody');
  if (result.configuredChannels === 0) {
    return note(ctx.ui, 'warning', 'events.calendarFlow.noChannelTitle', {}, 'events.calendarFlow.noChannelBody');
  }
  if (result.failedChannels.length > 0) {
    const channels = result.failedChannels.map((f) => `${ctx.ui.mention.channel(f.channelId)} (${f.reason})`).join('; ');
    return note(ctx.ui, 'warning', 'events.calendarFlow.failedTitle', { channels }, 'events.calendarFlow.failedBody');
  }
  return ctx.ui.notice('success', {
    title: ctx.t('events.calendarFlow.doneTitle'),
    body: ctx.t.plural('events.calendarFlow.doneBody', result.updatedChannels.length, { events: result.eventCount }),
  });
}

// ── Legacy custom ids ───────────────────────────────────────────────────────
//
// Buttons and menus on messages posted before the migration. The poller re-renders the cards
// with the new ids, but older copies (and private menus still open) keep the old ones.

/** `{prefix}:{eventId}`: `event:join:42`, `event:ping:42`, … */
function legacyEventId(prefix: string): (customId: string) => { event: number } | undefined {
  const pattern = new RegExp(`^${prefix}:(\\d{1,16})$`);
  return (customId) => {
    const match = pattern.exec(customId);
    return match ? { event: Number(match[1]) } : undefined;
  };
}

/** `event:join_role|join_build:{eventId}:{messageId}:{guildTenantId}` (select menus). */
function legacySignupStep(step: 'role' | 'build'): (customId: string) => { event: number; guild: string } | undefined {
  const pattern = new RegExp(`^event:join_${step}:(\\d{1,16}):[^:]*:([^:]*)$`);
  return (customId) => {
    const match = pattern.exec(customId);
    return match ? { event: Number(match[1]), guild: match[2] } : undefined;
  };
}

/** `event:join_guild:{eventId}:{messageId}:{pending}`, pending `flash`, a build id or empty. */
function legacyGuildStep(customId: string): { event: number; build: number } | undefined {
  const match = /^event:join_guild:(\d{1,16}):[^:]*:([^:]*)$/.exec(customId);
  if (!match) return undefined;
  const pending = match[2];
  const build = pending === 'flash' ? PENDING_FLASH : /^\d{1,16}$/.test(pending) ? Number(pending) : PENDING_ROLE_MENU;
  return { event: Number(match[1]), build };
}

/** `events:prev|next:{currentPage}` on the old `/events` list. */
function legacyPage(customId: string): { page: number } | undefined {
  const match = /^events:(prev|next):(\d{1,6})$/.exec(customId);
  if (!match) return undefined;
  const page = Number(match[2]);
  return { page: match[1] === 'next' ? page + 1 : Math.max(1, page - 1) };
}

// ── Components ──────────────────────────────────────────────────────────────

const EVENT = { event: int() };

/** Join on the signup card (the poller finds the card in its thread by this id). */
export const evJoin = defineComponent({
  id: 'ev:join',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  legacy: legacyEventId('event:join'),
  run: (ctx, { event }) => startJoin(ctx, event),
});

/** Join on the announcement, the reminder and the start notice. */
export const evSignup = defineComponent({
  id: 'ev:signup',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  run: (ctx, { event }) => startJoin(ctx, event),
});

/** Change build: the role and build steps again, for someone already on the roster. */
export const evChange = defineComponent({
  id: 'ev:change',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  run: (ctx, { event }) => startJoin(ctx, event),
});

export const evLeave = defineComponent({
  id: 'ev:leave',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  legacy: legacyEventId('event:leave'),
  run: (ctx, { event }) => doLeave(ctx, event),
});

export const evRoster = defineComponent({
  id: 'ev:roster',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx, { event }) => rosterView(ctx.ui, await getEvent(ctx.api, event)),
});

/** "Open" on lists posted before the redesign: the card, privately. */
export const evView = defineComponent({
  id: 'ev:view',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  run: (ctx, { event }) => eventCardView(ctx, event),
});

/** "Open an event…" on the list and the calendar: the card, privately. */
export const evOpen = defineComponent({
  id: 'ev:open',
  module: 'events',
  kind: 'select',
  params: {},
  access: MEMBER,
  ackMode: 'reply',
  run: (ctx) => eventCardView(ctx, Number(ctx.values[0])),
});

export const evPage = defineComponent({
  id: 'ev:page',
  module: 'events',
  kind: 'button',
  params: { page: int() },
  access: MEMBER,
  ackMode: 'update',
  legacy: legacyPage,
  run: (ctx, { page }) => listPage(ctx, page),
});

/** Role step of the signup. `guild` is the alliance guild already chosen, or empty. */
export const evRole = defineComponent({
  id: 'ev:role',
  module: 'events',
  kind: 'select',
  params: { event: int(), guild: str() },
  access: MEMBER,
  ackMode: 'update',
  legacy: legacySignupStep('role'),
  run: async (ctx, { event: eventId, guild }) => {
    const event = await getEvent(ctx.api, eventId);
    if (!open(event)) return closed(ctx);
    const role = ctx.values[0];
    if (role === FILL_VALUE) return finishJoin(ctx, event, null, guild);
    const options = await signupOptions(ctx.api, eventId);
    const builds = selectableBuilds(options.builds).filter((b) => b.role === (role as BuildRole));
    if (builds.length === 0) return note(ctx.ui, 'warning', 'events.signup.noBuildTitle', {}, 'events.signup.noBuildBody');
    return buildSelectView(ctx.ui, {
      event,
      role: role as BuildRole,
      builds,
      customId: evBuild.encode({ event: eventId, guild }),
      backId: evRoleBack.encode({ event: eventId, guild }),
    });
  },
});

/** "◀ Change role" on the build step: back to step 1. */
export const evRoleBack = defineComponent({
  id: 'ev:role-back',
  module: 'events',
  kind: 'button',
  params: { event: int(), guild: str() },
  access: MEMBER,
  ackMode: 'update',
  run: async (ctx, { event: eventId, guild }) => {
    const event = await getEvent(ctx.api, eventId);
    if (!open(event)) return closed(ctx);
    return roleStep(ctx, event, guild);
  },
});

export const evBuild = defineComponent({
  id: 'ev:build',
  module: 'events',
  kind: 'select',
  params: { event: int(), guild: str() },
  access: MEMBER,
  ackMode: 'update',
  legacy: legacySignupStep('build'),
  run: async (ctx, { event: eventId, guild }) => {
    const event = await getEvent(ctx.api, eventId);
    if (!open(event)) return closed(ctx);
    const buildId = Number(ctx.values[0]);
    const options = await signupOptions(ctx.api, eventId);
    const build = options.builds.find((b) => b.build_id === buildId);
    return finishJoin(ctx, event, { build_id: buildId, name: build?.name ?? String(buildId), role: build?.role ?? null }, guild);
  },
});

/**
 * Guild step of an alliance signup. `build` is what waits for it: a flash mass (-1), the role
 * menu (0), or a build picked on a menu posted before the redesign.
 */
export const evGuild = defineComponent({
  id: 'ev:guild',
  module: 'events',
  kind: 'select',
  params: { event: int(), build: int() },
  access: MEMBER,
  ackMode: 'update',
  legacy: legacyGuildStep,
  run: async (ctx, { event: eventId, build }) => {
    const guild = ctx.values[0] ?? '';
    const event = await getEvent(ctx.api, eventId);
    if (!open(event)) return closed(ctx);
    if (build === PENDING_FLASH || isFlash(event)) return finishJoin(ctx, event, null, guild);
    if (build > 0) {
      const options = await signupOptions(ctx.api, eventId);
      const picked = options.builds.find((b) => b.build_id === build);
      return finishJoin(ctx, event, { build_id: build, name: picked?.name ?? String(build), role: picked?.role ?? null }, guild);
    }
    return roleStep(ctx, event, guild);
  },
});

/** "⋯ Manage" on the card: a private panel of what this member may do now. */
export const evManage = defineComponent({
  id: 'ev:manage',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  run: async (ctx, { event: eventId }) => {
    const event = await getEvent(ctx.api, eventId);
    if (event.is_link) return linkedView(ctx.ui, event);
    const e = { event: eventId };
    return manageView(ctx.ui, event, {
      action: evAction.encode(e),
      add: evAdd.encode(e),
      remove: evRemove.encode(e),
      battles: evBattles.encode(e),
      cancel: evCancel.encode(e),
      archive: evArchive.encode(e),
      calendar: (await ctx.can(CALENDAR)) ? evCalendar.encode({}) : null,
    });
  },
});

/**
 * The action select of the Manage panel: Edit opens the form, the others run at once. Cancel and
 * archive are buttons beside it, so their confirmation stays the framework's.
 */
export const evAction = defineComponent({
  id: 'ev:action',
  module: 'events',
  kind: 'select',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'modal',
  run: async (ctx, { event }) => {
    const action = ctx.values[0] as ManageAction;
    if (!MANAGE_ACTIONS.includes(action)) return undefined;
    if (action === 'edit') return openEditForm(ctx, event);
    return runTransition(ctx, event, action);
  },
});

/** Discord's member picker in the Manage panel: adds the picked members as Fill. */
export const evAdd = defineComponent({
  id: 'ev:add',
  module: 'events',
  kind: 'select',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  run: (ctx, { event }) => addPicked(ctx, event),
});

function transitionButton(id: string, action: Transition, legacyPrefix?: string) {
  return defineComponent({
    id,
    module: 'events',
    kind: 'button',
    params: EVENT,
    access: MANAGE_EVENT,
    ackMode: 'reply',
    legacy: legacyPrefix ? legacyEventId(legacyPrefix) : undefined,
    run: (ctx, { event }) => runTransition(ctx, event, action),
  });
}

/** Ping: on the flash card, and the legacy `event:ping:{id}` button. */
export const evRemind = transitionButton('ev:remind', 'remind', 'event:ping');
/** Start, Stop and Restore of Manage menus opened before the redesign. */
export const evStart = transitionButton('ev:start', 'start');
export const evStop = transitionButton('ev:stop', 'stop');
export const evUncancel = transitionButton('ev:uncancel', 'uncancel');

export const evCancel = defineComponent({
  id: 'ev:cancel',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  confirm: { render: (ctx, { event }) => confirmCopy(ctx, event, 'cancel') },
  run: (ctx, { event }) => runTransition(ctx, event, 'cancel'),
});

export const evArchive = defineComponent({
  id: 'ev:archive',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  confirm: { render: (ctx, { event }) => confirmCopy(ctx, event, 'archive') },
  run: (ctx, { event }) => runTransition(ctx, event, 'archive'),
});

/** Edit of Manage menus opened before the redesign. */
export const evEdit = defineComponent({
  id: 'ev:edit',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'modal',
  run: (ctx, { event }) => openEditForm(ctx, event),
});

export const evEditForm = defineComponent({
  id: 'ev:edit-form',
  module: 'events',
  kind: 'modal',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  run: async (ctx, { event: eventId }) => {
    const event = await getEvent(ctx.api, eventId);
    if (event.is_link) return linkedView(ctx.ui, event);
    const fields = ctx.fields!;
    const { timezone } = await eventSettings(ctx);
    const body: Record<string, unknown> = {};
    const title = fields.getTextInputValue(FIELDS.title).trim();
    if (title && title !== event.title) body.title = title;
    const description = fields.getTextInputValue(FIELDS.description).trim();
    if (description !== (event.description ?? '').trim()) body.description = description;
    const [cta] = canBeCallToArms(event) ? fields.getStringSelectValues(FIELDS.cta) : [];
    if (cta && (cta === 'yes') !== event.call_to_arms) body.call_to_arms = cta === 'yes';
    const whenRaw = fields.getTextInputValue(FIELDS.when).trim();
    const oldStart = startTime(event);
    if (whenRaw !== formatWhen(oldStart, timezone)) {
      const parsed = parseWhen(whenRaw, { timeZone: timezone });
      if ('error' in parsed) return whenErrorView(ctx.ui, { when: whenRaw, error: parsed.error, flash: false, timezone });
      const mass = keepMassGap(oldStart, event.mass_time_utc ? massTime(event) : null, parsed.at);
      body.start_time_utc = parsed.at.toISOString();
      body.event_date_utc = parsed.at.toISOString();
      if (mass) body.mass_time_utc = mass.toISOString();
    }
    const saved = Object.keys(body).length > 0 ? await updateEvent(ctx.api, eventId, body) : event;
    if (Object.keys(body).length > 0) refreshSoon(ctx);
    return note(ctx.ui, 'success', 'events.done.editedTitle', { title: ctx.ui.plain(saved.title ?? event.title, 200) }, 'events.done.editedBody');
  },
});

/** Participants of Manage menus opened before the redesign: the removal select. */
export const evParticipants = defineComponent({
  id: 'ev:participants',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  run: async (ctx, { event: eventId }) => {
    const event = await getEvent(ctx.api, eventId);
    if (event.is_link) return linkedView(ctx.ui, event);
    return participantsView(ctx.ui, event, evRemove.encode({ event: eventId }));
  },
});

/** Removes the picked participants (one or several), after a confirmation. */
export const evRemove = defineComponent({
  id: 'ev:remove',
  module: 'events',
  kind: 'select',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  confirm: {
    render: async (ctx, { event: eventId }) => {
      const event = await getEvent(ctx.api, eventId);
      return {
        title: ctx.t('events.confirm.removeTitle', { users: pickedNames(ctx, event), title: ctx.ui.plain(event.title, 150) }),
        body: ctx.t('events.confirm.removeBody'),
        confirmLabel: ctx.t('events.confirm.removeButton'),
      };
    },
  },
  run: async (ctx, { event: eventId }) => {
    const event = await getEvent(ctx.api, eventId);
    if (event.is_link) return linkedView(ctx.ui, event);
    const names = pickedNames(ctx, event);
    for (const value of ctx.values) await removeParticipant(ctx.api, eventId, Number(value));
    refreshSoon(ctx);
    return note(ctx.ui, 'success', 'events.done.removedTitle', { users: names, title: ctx.ui.plain(event.title, 200) });
  },
});

export const evBattles = defineComponent({
  id: 'ev:battles',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'modal',
  run: (ctx, { event }) => openBattlesForm(ctx, event),
});

export const evBattlesForm = defineComponent({
  id: 'ev:battles-form',
  module: 'events',
  kind: 'modal',
  params: EVENT,
  access: MANAGE_EVENT,
  ackMode: 'reply',
  run: (ctx, { event }) => saveBattles(ctx, event, battleIdsIn(ctx.fields?.getTextInputValue(FIELDS.battles) ?? '')),
});

/** "Refresh calendars" (list and Manage panel), for members with `events.edit`. */
export const evCalendar = defineComponent({
  id: 'ev:calendar',
  module: 'events',
  kind: 'button',
  params: {},
  access: CALENDAR,
  ackMode: 'reply',
  run: (ctx) => refreshCalendars(ctx),
});

export const evCreateForm = defineComponent({
  id: 'ev:create-form',
  module: 'events',
  kind: 'modal',
  params: {},
  access: CREATE,
  ackMode: 'reply',
  run: async (ctx) => {
    const fields = ctx.fields!;
    const { timezone } = await eventSettings(ctx);
    const whenRaw = fields.getTextInputValue(FIELDS.when).trim();
    const parsed = parseWhen(whenRaw, { timeZone: timezone });
    if ('error' in parsed) return whenErrorView(ctx.ui, { when: whenRaw, error: parsed.error, flash: false, timezone });
    const [comp] = fields.getStringSelectValues(FIELDS.comp);
    const [cta] = fields.getStringSelectValues(FIELDS.cta);
    const description = fields.getTextInputValue(FIELDS.description).trim();
    const start = parsed.at.toISOString();
    const callToArms = cta === 'yes';
    const event = await createEvent(ctx.api, {
      title: fields.getTextInputValue(FIELDS.title).trim(),
      comp_id: Number(comp),
      call_to_arms: callToArms,
      // A Call to Arms regears by default (it can be turned off on the website), as on the site.
      regear: callToArms,
      min_sets: DEFAULT_MIN_SETS,
      start_time_utc: start,
      event_date_utc: start,
      ...(description ? { description } : {}),
    });
    refreshSoon(ctx);
    return createdView(ctx.ui, event);
  },
});

export const flashForm = defineComponent({
  id: 'flash:form',
  module: 'events',
  kind: 'modal',
  params: {},
  access: CREATE,
  ackMode: 'reply',
  run: async (ctx) => {
    const fields = ctx.fields!;
    const settings = await eventSettings(ctx);
    const [picked] = fields.getStringSelectValues(FIELDS.audience);
    const audience: FlashAudience = picked === 'community' ? 'community' : 'guild';
    // The pinged role is what makes a flash Community (the backend derives the audience from
    // it); each audience needs its own channel and role, with no fallback to the other.
    const [channelId, roleId] = audience === 'community'
      ? [settings.communityChannelId, settings.communityRoleId]
      : [settings.guildChannelId, settings.eventRoleId];
    if (!channelId) return note(ctx.ui, 'warning', `events.flashFlow.${audience}.noChannelTitle`, {}, 'events.flashFlow.noChannelBody');
    if (!roleId) return note(ctx.ui, 'warning', `events.flashFlow.${audience}.noRoleTitle`, {}, 'events.flashFlow.noRoleBody');
    const whenRaw = fields.getTextInputValue(FIELDS.when).trim();
    const parsed = parseWhen(whenRaw, { timeZone: settings.timezone, relative: true, maxAheadMs: FLASH_MAX_AHEAD_MS });
    if ('error' in parsed) {
      return whenErrorView(ctx.ui, { when: whenRaw, error: parsed.error, flash: true, timezone: settings.timezone });
    }
    const notes = fields.getTextInputValue(FIELDS.notes).trim();
    const event = await createEvent(ctx.api, {
      title: fields.getTextInputValue(FIELDS.title).trim(),
      ...(notes ? { description: notes } : {}),
      event_kind: 'flash',
      // A Community flash also pings the Guild and Alliance roles: the backend adds them.
      audience,
      discord_role_ids: [roleId],
      // A flash has one timer, its start: the voice channel and the rally call come with it.
      mass_time_utc: parsed.at.toISOString(),
      start_time_utc: parsed.at.toISOString(),
    });
    // The poller holds the announcement for the undo window, then pings.
    refreshSoon(ctx);
    const created = Date.parse(event.created_at);
    const until = new Date((Number.isFinite(created) ? created : Date.now()) + FLASH_UNDO_WINDOW_MS);
    return flashReadyView(ctx.ui, { until, undoId: flashUndo.encode({ event: event.id }) });
  },
});

export const flashUndo = defineComponent({
  id: 'flash:undo',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: CREATE,
  ackMode: 'update',
  legacy: legacyEventId('event:undo-flash'),
  run: async (ctx, { event: eventId }) => {
    const event = await getEvent(ctx.api, eventId);
    const created = Date.parse(event.created_at);
    const late =
      !isFlash(event) ||
      event.status !== 'scheduled' ||
      !Number.isFinite(created) ||
      Date.now() >= created + FLASH_UNDO_WINDOW_MS;
    if (late) return note(ctx.ui, 'info', 'events.flashFlow.lateTitle', {}, 'events.flashFlow.lateBody');
    await transition(ctx.api, eventId, 'cancel');
    refreshSoon(ctx);
    return note(ctx.ui, 'success', 'events.flashFlow.undoneTitle', {}, 'events.flashFlow.undoneBody');
  },
});

/** The custom ids public cards carry; the poller renders cards with them. */
export const EVENT_IDS: EventIds = {
  join: (event) => evJoin.encode({ event }),
  signup: (event) => evSignup.encode({ event }),
  change: (event) => evChange.encode({ event }),
  leave: (event) => evLeave.encode({ event }),
  roster: (event) => evRoster.encode({ event }),
  manage: (event) => evManage.encode({ event }),
  remind: (event) => evRemind.encode({ event }),
  open: () => evOpen.encode({}),
};

// ── Commands ────────────────────────────────────────────────────────────────

async function autocompleteEvents(ctx: AutocompleteCtx) {
  const events = await searchEvents(ctx.api, String(ctx.focused.value ?? '').trim());
  const { timezone } = await eventSettings(ctx);
  return events.slice(0, 25).map((event) => ({
    name: `#${event.id} ${event.title} · ${shortDateTime(startTime(event), timezone, ctx.locale)}`.slice(0, 100),
    value: event.id,
  }));
}

export const eventCommand = defineCommand({
  name: 'event',
  module: 'events',
  description: 'events.command.description',
  subcommands: {
    view: {
      description: 'events.view.description',
      access: MEMBER,
      options: (b) =>
        b.addIntegerOption((o) => describe(o.setName('event').setMinValue(1).setAutocomplete(true), 'events.options.event')),
      autocomplete: autocompleteEvents,
      run: async (ctx) => {
        const id = ctx.options!.getInteger('event');
        return id ? eventCardView(ctx, id) : listPage(ctx, 1);
      },
    },
    vod: {
      description: 'events.vod.description',
      access: VOD,
      options: (b) => b.addStringOption((o) => describe(o.setName('url').setRequired(true).setMaxLength(500), 'events.options.url')),
      run: async (ctx) => {
        const channel = ctx.channel;
        if (!channel?.isThread || !channel.parentId || !channel.ownerId) {
          return note(ctx.ui, 'info', 'events.vodFlow.wrongPlaceTitle', {}, 'events.vodFlow.wrongPlaceBody');
        }
        const url = ctx.options!.getString('url', true).trim();
        await submitVod(ctx.api, {
          url,
          discord_thread_id: channel.id,
          // The reply is private, so there is no public message to point at.
          discord_message_id: '',
          forum_channel_id: channel.parentId,
          thread_owner_discord_id: channel.ownerId,
        });
        return ctx.ui.notice('success', {
          title: ctx.t('events.vodFlow.doneTitle'),
          body: ctx.t('events.vodFlow.doneBody', { url: `<${url}>` }),
        });
      },
    },
    create: {
      description: 'events.create.description',
      access: CREATE,
      ack: 'modal',
      run: async (ctx) => {
        const [comps, settings] = await Promise.all([
          listComps(ctx.api).catch(() => ({ items: [], total: 0 })),
          eventSettings(ctx),
        ]);
        if (comps.items.length === 0) {
          return ctx.ui.notice('info', {
            title: ctx.t('events.form.noCompsTitle'),
            body: ctx.t('events.form.noCompsBody'),
            actions: [ctx.ui.row(ctx.ui.openOnSite('/comps'))],
          });
        }
        await ctx.showModal(
          createFormView(ctx.ui, {
            customId: evCreateForm.encode({}),
            timezone: settings.timezone,
            comps: comps.items,
            moreComps: comps.total > comps.items.length,
          }),
        );
      },
    },
  },
});

export const flashCommand = defineCommand({
  name: 'flash',
  module: 'events',
  description: 'events.flash.description',
  access: CREATE,
  ack: 'modal',
  run: async (ctx) => {
    await ctx.showModal(flashFormView(ctx.ui, { customId: flashForm.encode({}) }));
  },
});

/** Apps → Flash mass on a message: the form, prefilled from the message. */
export const flashMenu = defineMessageMenu({
  name: 'Flash mass',
  nameKey: 'events.flash.menu',
  module: 'events',
  access: CREATE,
  ack: 'modal',
  run: async (ctx) => {
    await ctx.showModal(
      flashFormView(ctx.ui, {
        customId: flashForm.encode({}),
        prefill: prefillFromMessage(ctx.targetMessage?.content ?? ''),
      }),
    );
  },
});

export const eventsModule = defineModule({
  key: 'events',
  commands: [eventCommand, flashCommand, flashMenu],
  components: [
    evJoin,
    evSignup,
    evChange,
    evLeave,
    evRoster,
    evView,
    evOpen,
    evPage,
    evRole,
    evRoleBack,
    evBuild,
    evGuild,
    evManage,
    evAction,
    evAdd,
    evRemind,
    evStart,
    evStop,
    evUncancel,
    evCancel,
    evArchive,
    evEdit,
    evEditForm,
    evParticipants,
    evRemove,
    evBattles,
    evBattlesForm,
    evCalendar,
    evCreateForm,
    flashForm,
    flashUndo,
  ],
});
