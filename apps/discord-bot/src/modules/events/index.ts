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
  type CommandCtx,
  type CommandEntrySpec,
  type OwnerAnswer,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import {
  addParticipant,
  battleIdsIn,
  canManage,
  createEvent,
  getEvent,
  isFlash,
  leave,
  listComps,
  massTime,
  matchBuild,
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
  battlesFormView,
  buildMatchView,
  buildSelectView,
  createFormView,
  createdView,
  editFormView,
  flashFormView,
  flashReadyView,
  guildSelectView,
  joinedView,
  siteSignupView,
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
} from './view.js';

/** How long the author of a flash mass may call it off before the role is pinged. */
export const FLASH_UNDO_WINDOW_MS = 30_000;
/** Mass of a flash is its start minus this. */
const FLASH_MASS_TO_START_MS = 30 * 60 * 1000;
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
const MANAGE = ownerOr(
  'events.manage',
  async ({ api, options }) => authority(api, options?.getInteger('id')),
  { ownerHint: ['events.create'] },
);
const MANAGE_EVENT = ownerOr<{ event: number }>(
  'events.manage',
  async ({ api, params }) => authority(api, params.event),
  { ownerHint: ['events.create'] },
);

// ── Shared steps ────────────────────────────────────────────────────────────

function publicContext(kit: BaseCtx['uiPublic'] | BaseCtx['ui'], timezone = DEFAULT_TIMEZONE): PostContext {
  return { kit, timezone, ids: EVENT_IDS };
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

type GuildChoice = { kind: 'fixed' } | { kind: 'none' } | { kind: 'one'; id: string } | { kind: 'choice'; guilds: ParticipationGuild[] };

/** Which guild an alliance signup counts for; a guild server needs no choice. */
async function guildChoice(ctx: BaseCtx, eventId: number): Promise<GuildChoice> {
  if (ctx.caps.doc.tenant?.kind !== 'alliance') return { kind: 'fixed' };
  const guilds = await participationGuilds(ctx.api, eventId);
  if (guilds.length === 0) return { kind: 'none' };
  if (guilds.length === 1) return { kind: 'one', id: guilds[0].tenant_id };
  return { kind: 'choice', guilds };
}

async function finishJoin(
  ctx: BaseCtx,
  event: EventDetail,
  build: { build_id: number; name: string } | null,
  guild: string,
): Promise<UiMessage> {
  // A role/build select still open from before the website-only signup must not sign up either.
  if (!isFlash(event)) return siteSignupView(ctx.ui, event, 'join');
  await participate(ctx.api, event.id, build?.build_id ?? null, guild, isFlash(event));
  await eventsRuntime()
    .addToThread(ctx.guildId, event.id, ctx.user.id)
    .catch((error: unknown) => console.warn(`[Events] Could not add ${ctx.user.id} to the thread of #${event.id}:`, error));
  refreshSoon(ctx);
  return joinedView(ctx.ui, event, build?.name ?? null);
}

/**
 * Join (button, `/event join`, `/join`): a flash mass signs up at once; an organized event or call
 * to arms is signed up for on the website only, so the member gets the link.
 */
async function startJoin(ctx: BaseCtx, eventId: number, buildQuery: string | null): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (!isFlash(event)) return siteSignupView(ctx.ui, event, 'join');
  if (!open(event)) return note(ctx.ui, 'info', 'events.signup.closedTitle', {}, 'events.signup.closedBody');
  const choice = await guildChoice(ctx, eventId);
  if (choice.kind === 'none') return note(ctx.ui, 'warning', 'events.signup.noGuildTitle', {}, 'events.signup.noGuildBody');
  const guild = choice.kind === 'one' ? choice.id : '';
  const askGuild = (build: number): UiMessage =>
    guildSelectView(ctx.ui, { guilds: choice.kind === 'choice' ? choice.guilds : [], customId: evGuild.encode({ event: eventId, build }) });

  if (isFlash(event)) {
    return choice.kind === 'choice' ? askGuild(PENDING_FLASH) : finishJoin(ctx, event, null, guild);
  }
  const options = await signupOptions(ctx.api, eventId);
  const builds = selectableBuilds(options.builds);
  if (buildQuery) {
    const match = matchBuild(builds, buildQuery);
    if (match.kind === 'none') return buildMatchView(ctx.ui, buildQuery, 'none', builds.map((b) => b.name));
    if (match.kind === 'ambiguous') return buildMatchView(ctx.ui, buildQuery, 'ambiguous', match.matches.map((b) => b.name));
    return choice.kind === 'choice' ? askGuild(match.build.build_id) : finishJoin(ctx, event, match.build, guild);
  }
  if (choice.kind === 'choice') return askGuild(PENDING_ROLE_MENU);
  return roleSelectView(ctx.ui, {
    event,
    builds,
    again: options.is_already_registered,
    customId: evRole.encode({ event: eventId, guild }),
  });
}

async function doLeave(ctx: BaseCtx, eventId: number): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (!isFlash(event)) return siteSignupView(ctx.ui, event, 'leave');
  const title = ctx.ui.plain(event.title, 200);
  if (!(event.participants ?? []).some((p) => p.discord_id === ctx.user.id)) {
    return note(ctx.ui, 'info', 'events.signup.notSignedTitle', { title }, 'events.signup.notSignedBody');
  }
  await leave(ctx.api, eventId);
  refreshSoon(ctx);
  return note(ctx.ui, 'success', 'events.signup.leftTitle', { title });
}

/** The event a member command acts on: the `id` option, else the thread it was typed in. */
function eventFrom(ctx: CommandCtx): number | null {
  const id = ctx.options?.getInteger('id');
  if (id) return id;
  if (!ctx.channel) return null;
  return eventsRuntime().eventForThread(ctx.guildId, ctx.channel.id);
}

function whichEvent(ctx: BaseCtx): UiMessage {
  return note(ctx.ui, 'info', 'events.thread.whichTitle', {}, 'events.thread.whichBody');
}

function threadOnly(ctx: BaseCtx): UiMessage {
  return note(ctx.ui, 'info', 'events.thread.wrongPlaceTitle', {}, 'events.thread.wrongPlaceBody');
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
      const posted = await runtime.postInThread(ctx.guildId, eventId, reminderPost(publicContext(ctx.uiPublic), updated, false), fallback);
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

async function saveBattles(ctx: BaseCtx, eventId: number, ids: readonly string[], merge: boolean): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (event.is_link) return linkedView(ctx.ui, event);
  const current = (event.battles ?? []).map((b) => b.albionbb_battle_id);
  const next = merge ? [...new Set([...current, ...ids])] : [...ids];
  const saved = await replaceBattles(ctx.api, eventId, next);
  const count = saved?.battles?.length ?? next.length;
  return ctx.ui.notice('success', {
    title: ctx.t('events.done.battlesTitle', { title: ctx.ui.plain(event.title, 200) }),
    body: ctx.t.plural('events.final.battles', count),
  });
}

async function removeMember(ctx: BaseCtx, eventId: number, userId: number, label: string): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  if (event.is_link) return linkedView(ctx.ui, event);
  await removeParticipant(ctx.api, eventId, userId);
  refreshSoon(ctx);
  return note(ctx.ui, 'success', 'events.done.removedTitle', { user: label, title: ctx.ui.plain(event.title, 200) });
}

async function eventCardView(ctx: BaseCtx, eventId: number): Promise<UiMessage> {
  const event = await getEvent(ctx.api, eventId);
  return eventCard(publicContext(ctx.ui), event);
}

async function listPage(ctx: BaseCtx, page: number): Promise<UiMessage> {
  const result = await upcomingEvents(ctx.api, Math.max(1, page));
  return listView(ctx.ui, {
    events: result.items,
    page: result.page,
    pages: result.pages,
    pageId: (p) => evPage.encode({ page: Math.max(1, p) }),
    openId: (event) => evView.encode({ event }),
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

export const evJoin = defineComponent({
  id: 'ev:join',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  legacy: legacyEventId('event:join'),
  run: (ctx, { event }) => startJoin(ctx, event, null),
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

export const evView = defineComponent({
  id: 'ev:view',
  module: 'events',
  kind: 'button',
  params: EVENT,
  access: MEMBER,
  ackMode: 'reply',
  run: (ctx, { event }) => eventCardView(ctx, event),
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
    if (!open(event)) return note(ctx.ui, 'info', 'events.signup.closedTitle', {}, 'events.signup.closedBody');
    const role = ctx.values[0];
    if (role === FILL_VALUE) return finishJoin(ctx, event, null, guild);
    const options = await signupOptions(ctx.api, eventId);
    const builds = selectableBuilds(options.builds).filter((b) => b.role === (role as BuildRole));
    if (builds.length === 0) return note(ctx.ui, 'warning', 'events.signup.noBuildTitle', {}, 'events.signup.noBuildBody');
    return buildSelectView(ctx.ui, { event, builds, customId: evBuild.encode({ event: eventId, guild }) });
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
    if (!open(event)) return note(ctx.ui, 'info', 'events.signup.closedTitle', {}, 'events.signup.closedBody');
    const buildId = Number(ctx.values[0]);
    const options = await signupOptions(ctx.api, eventId);
    const build = options.builds.find((b) => b.build_id === buildId);
    return finishJoin(ctx, event, { build_id: buildId, name: build?.name ?? String(buildId) }, guild);
  },
});

/**
 * Guild step of an alliance signup. `build` is what waits for it: a flash mass (-1), the role
 * menu (0), or the build already picked (`/join build:`).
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
    if (!open(event)) return note(ctx.ui, 'info', 'events.signup.closedTitle', {}, 'events.signup.closedBody');
    if (build === PENDING_FLASH || isFlash(event)) return finishJoin(ctx, event, null, guild);
    const options = await signupOptions(ctx.api, eventId);
    if (build > 0) {
      const picked = options.builds.find((b) => b.build_id === build);
      return finishJoin(ctx, event, { build_id: build, name: picked?.name ?? String(build) }, guild);
    }
    return roleSelectView(ctx.ui, {
      event,
      builds: selectableBuilds(options.builds),
      again: options.is_already_registered,
      customId: evRole.encode({ event: eventId, guild }),
    });
  },
});

/** "⋯ Manage" on the card: a private menu of what this member may do now. */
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
      edit: evEdit.encode(e),
      remind: evRemind.encode(e),
      start: evStart.encode(e),
      stop: evStop.encode(e),
      participants: evParticipants.encode(e),
      battles: evBattles.encode(e),
      cancel: evCancel.encode(e),
      uncancel: evUncancel.encode(e),
      archive: evArchive.encode(e),
    });
  },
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

/** Ping: on the flash card, in the Manage menu, and the legacy `event:ping:{id}` button. */
export const evRemind = transitionButton('ev:remind', 'remind', 'event:ping');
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
    const [cta] = isFlash(event) ? [] : fields.getStringSelectValues(FIELDS.cta);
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
      const userId = Number(ctx.values[0]);
      const name = event.participants?.find((p) => p.user_id === userId)?.username ?? String(userId);
      return {
        title: ctx.t('events.confirm.removeTitle', { user: ctx.ui.plain(name, 60), title: ctx.ui.plain(event.title, 150) }),
        body: ctx.t('events.confirm.removeBody'),
        confirmLabel: ctx.t('events.confirm.removeButton'),
      };
    },
  },
  run: async (ctx, { event: eventId }) => {
    const userId = Number(ctx.values[0]);
    const event = await getEvent(ctx.api, eventId);
    const name = event.participants?.find((p) => p.user_id === userId)?.username ?? String(userId);
    return removeMember(ctx, eventId, userId, ctx.ui.plain(name, 60));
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
  run: (ctx, { event }) => saveBattles(ctx, event, battleIdsIn(ctx.fields?.getTextInputValue(FIELDS.battles) ?? ''), false),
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
    const event = await createEvent(ctx.api, {
      title: fields.getTextInputValue(FIELDS.title).trim(),
      comp_id: Number(comp),
      call_to_arms: cta === 'yes',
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
    if (!settings.flashChannelId) return note(ctx.ui, 'warning', 'events.flashFlow.noChannelTitle', {}, 'events.flashFlow.noChannelBody');
    if (!settings.eventRoleId) return note(ctx.ui, 'warning', 'events.flashFlow.noRoleTitle', {}, 'events.flashFlow.noRoleBody');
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
      discord_role_ids: [settings.eventRoleId],
      mass_time_utc: parsed.at.toISOString(),
      start_time_utc: new Date(parsed.at.getTime() + FLASH_MASS_TO_START_MS).toISOString(),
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
  leave: (event) => evLeave.encode({ event }),
  roster: (event) => evRoster.encode({ event }),
  manage: (event) => evManage.encode({ event }),
  remind: (event) => evRemind.encode({ event }),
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

type Builder = Parameters<NonNullable<CommandEntrySpec['options']>>[0];

const idOption = (required: boolean) => (b: Builder) =>
  b.addIntegerOption((o) => describe(o.setName('id').setRequired(required).setMinValue(1).setAutocomplete(true), 'events.options.id'));

function required(ctx: CommandCtx): number {
  return ctx.options!.getInteger('id', true);
}

/** A management subcommand on `/event`: organizer or `events.manage`, the event id required. */
function manageEntry(
  description: CommandEntrySpec['description'],
  run: (ctx: CommandCtx, eventId: number) => Promise<UiMessage | void>,
  extra: Partial<CommandEntrySpec> = {},
): CommandEntrySpec {
  return {
    description,
    access: MANAGE,
    options: idOption(true),
    autocomplete: autocompleteEvents,
    run: (ctx) => run(ctx, required(ctx)),
    ...extra,
  };
}

export const eventCommand = defineCommand({
  name: 'event',
  module: 'events',
  description: 'events.command.description',
  groups: { participant: 'events.participant.description', battles: 'events.battles.description' },
  subcommands: {
    list: {
      description: 'events.list.description',
      access: MEMBER,
      options: (b) => b.addIntegerOption((o) => describe(o.setName('page').setMinValue(1), 'events.options.page')),
      run: (ctx) => listPage(ctx, ctx.options!.getInteger('page') ?? 1),
    },
    view: {
      description: 'events.view.description',
      access: MEMBER,
      options: idOption(false),
      autocomplete: autocompleteEvents,
      run: async (ctx) => {
        const id = eventFrom(ctx);
        return id ? eventCardView(ctx, id) : whichEvent(ctx);
      },
    },
    roster: {
      description: 'events.roster.description',
      access: MEMBER,
      options: idOption(false),
      autocomplete: autocompleteEvents,
      run: async (ctx) => {
        const id = eventFrom(ctx);
        return id ? rosterView(ctx.ui, await getEvent(ctx.api, id)) : whichEvent(ctx);
      },
    },
    join: {
      description: 'events.join.description',
      access: MEMBER,
      options: (b) =>
        idOption(false)(b).addStringOption((o) => describe(o.setName('build').setMaxLength(100), 'events.options.build')),
      autocomplete: autocompleteEvents,
      run: async (ctx) => {
        const id = eventFrom(ctx);
        return id ? startJoin(ctx, id, ctx.options!.getString('build')) : whichEvent(ctx);
      },
    },
    leave: {
      description: 'events.leave.description',
      access: MEMBER,
      options: idOption(false),
      autocomplete: autocompleteEvents,
      run: async (ctx) => {
        const id = eventFrom(ctx);
        return id ? doLeave(ctx, id) : whichEvent(ctx);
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
    edit: manageEntry('events.edit.description', (ctx, id) => openEditForm(ctx, id), { ack: 'modal' }),
    cancel: manageEntry('events.cancel.description', (ctx, id) => runTransition(ctx, id, 'cancel'), {
      confirm: { render: (ctx) => confirmCopy(ctx, required(ctx), 'cancel') },
    }),
    uncancel: manageEntry('events.uncancel.description', (ctx, id) => runTransition(ctx, id, 'uncancel')),
    start: manageEntry('events.start.description', (ctx, id) => runTransition(ctx, id, 'start')),
    stop: manageEntry('events.stop.description', (ctx, id) => runTransition(ctx, id, 'stop')),
    archive: manageEntry('events.archive.description', (ctx, id) => runTransition(ctx, id, 'archive'), {
      confirm: { render: (ctx) => confirmCopy(ctx, required(ctx), 'archive') },
    }),
    remind: manageEntry('events.remind.description', (ctx, id) => runTransition(ctx, id, 'remind')),
    'participant add': manageEntry(
      'events.participant.add.description',
      async (ctx, eventId) => {
        const options = ctx.options!;
        const target = options.getUser('user', true);
        const event = await getEvent(ctx.api, eventId);
        if (event.is_link) return linkedView(ctx.ui, event);
        const query = options.getString('build');
        let build: { build_id: number; name: string } | null = null;
        if (query && !isFlash(event)) {
          const builds = event.comp_builds ?? [];
          const match = matchBuild(builds, query);
          if (match.kind === 'none') return buildMatchView(ctx.ui, query, 'none', builds.map((b) => b.name));
          if (match.kind === 'ambiguous') return buildMatchView(ctx.ui, query, 'ambiguous', match.matches.map((b) => b.name));
          build = match.build;
        }
        const label = ctx.ui.mention.user(target.id);
        const userId = await resolveInternalUserId(ctx.api, target, options.getMember('user') !== null && !target.bot);
        if (userId === null) return note(ctx.ui, 'warning', 'events.done.notMemberTitle', { user: label }, 'events.done.notMemberBody');
        await addParticipant(ctx.api, eventId, userId, build?.build_id ?? null);
        await eventsRuntime().addToThread(ctx.guildId, eventId, target.id).catch(() => undefined);
        refreshSoon(ctx);
        return note(ctx.ui, 'success', 'events.done.addedTitle', { user: label, title: ctx.ui.plain(event.title, 200) });
      },
      {
        options: (b) =>
          idOption(true)(b)
            .addUserOption((o) => describe(o.setName('user').setRequired(true), 'events.options.user'))
            .addStringOption((o) => describe(o.setName('build').setMaxLength(100), 'events.options.build')),
      },
    ),
    'participant remove': manageEntry(
      'events.participant.remove.description',
      async (ctx, eventId) => {
        const target = ctx.options!.getUser('user', true);
        const event = await getEvent(ctx.api, eventId);
        const label = ctx.ui.mention.user(target.id);
        const participant = event.participants?.find((p) => p.discord_id === target.id);
        if (!participant) {
          return note(ctx.ui, 'info', 'events.done.notParticipantTitle', { user: label, title: ctx.ui.plain(event.title, 200) });
        }
        return removeMember(ctx, eventId, participant.user_id, label);
      },
      {
        options: (b) => idOption(true)(b).addUserOption((o) => describe(o.setName('user').setRequired(true), 'events.options.user')),
        confirm: {
          render: async (ctx) => {
            const event = await getEvent(ctx.api, required(ctx));
            const target = ctx.options!.getUser('user', true);
            return {
              title: ctx.t('events.confirm.removeTitle', { user: target.username, title: ctx.ui.plain(event.title, 150) }),
              body: ctx.t('events.confirm.removeBody'),
              confirmLabel: ctx.t('events.confirm.removeButton'),
            };
          },
        },
      },
    ),
    'battles link': manageEntry(
      'events.battles.link.description',
      async (ctx, eventId) => {
        const ids = battleIdsIn(ctx.options!.getString('battles', true));
        if (ids.length === 0) return note(ctx.ui, 'warning', 'events.done.noBattleIdsTitle', {}, 'events.done.noBattleIdsBody');
        return saveBattles(ctx, eventId, ids, true);
      },
      {
        options: (b) =>
          idOption(true)(b).addStringOption((o) => describe(o.setName('battles').setRequired(true).setMaxLength(1000), 'events.options.battles')),
      },
    ),
    'calendar-refresh': {
      description: 'events.calendarRefresh.description',
      access: CALENDAR,
      run: async (ctx) => {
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

/** `/join` typed inside an event thread. */
export const joinCommand = defineCommand({
  name: 'join',
  module: 'events',
  description: 'events.threadJoin.description',
  access: MEMBER,
  options: (b) => b.addStringOption((o) => describe(o.setName('build').setMaxLength(100), 'events.options.build')),
  run: async (ctx) => {
    const id = ctx.channel ? eventsRuntime().eventForThread(ctx.guildId, ctx.channel.id) : null;
    return id ? startJoin(ctx, id, ctx.options!.getString('build')) : threadOnly(ctx);
  },
});

/** `/leave` typed inside an event thread. */
export const leaveCommand = defineCommand({
  name: 'leave',
  module: 'events',
  description: 'events.threadLeave.description',
  access: MEMBER,
  run: async (ctx) => {
    const id = ctx.channel ? eventsRuntime().eventForThread(ctx.guildId, ctx.channel.id) : null;
    return id ? doLeave(ctx, id) : threadOnly(ctx);
  },
});

export const eventsModule = defineModule({
  key: 'events',
  commands: [eventCommand, flashCommand, flashMenu, joinCommand, leaveCommand],
  components: [
    evJoin,
    evLeave,
    evRoster,
    evView,
    evPage,
    evRole,
    evBuild,
    evGuild,
    evManage,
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
    evCreateForm,
    flashForm,
    flashUndo,
  ],
});
