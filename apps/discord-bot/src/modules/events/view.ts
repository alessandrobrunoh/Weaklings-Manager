import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { CopyKey, Vars } from '../../copy/index.js';
import type { Kit, NoticeKind, SelectOption, UiMessage } from '../../ui/index.js';
import type { CompSummary } from '../../api/types.js';
import {
  canBeCallToArms,
  isFlash,
  massTime,
  seatBuildId,
  startTime,
  type BuildRole,
  type EventDetail,
  type EventSignupBuildOption,
  type EventView,
  type ParticipationGuild,
} from './api.js';
import { eventIcon, rosterLines, type EventIds } from './posts.js';
import { formatWhen, shortDateTime, type WhenError } from './time.js';

/** Private replies of the events module, in the member's language (`ctx.ui`). */

export const FIELDS = {
  title: 'title',
  when: 'when',
  comp: 'comp',
  cta: 'cta',
  description: 'description',
  battles: 'battles',
  notes: 'notes',
  audience: 'audience',
} as const;

/** Who a flash mass is for: the Guild role or the Community role gets pinged. */
export type FlashAudience = 'guild' | 'community';

/** The value of the Fill option in the role select. */
export const FILL_VALUE = 'fill';

/** Albion role names and icons: game terms, the same in both languages. */
const ROLES: Record<BuildRole, { icon: string; name: string }> = {
  tank: { icon: '🛡️', name: 'Tank' },
  healer: { icon: '💚', name: 'Healer' },
  dps: { icon: '⚔️', name: 'DPS' },
  support: { icon: '✨', name: 'Support' },
  battle_mount: { icon: '🐴', name: 'Battle Mount' },
  brawler: { icon: '🥊', name: 'Brawler' },
};
const FILL = { icon: '🎲', name: 'Fill' };

export function roleIcon(role: BuildRole | null | undefined): string {
  return role ? (ROLES[role]?.icon ?? '🎯') : FILL.icon;
}

export function roleName(role: BuildRole): string {
  return ROLES[role]?.name ?? role;
}

/** A one-off notice from copy keys. */
export function note(ui: Kit, kind: NoticeKind, title: CopyKey, vars: Vars = {}, body?: CopyKey): UiMessage {
  return ui.notice(kind, { title: ui.t(title, vars), body: body ? ui.t(body, vars) : undefined });
}

// ── /event view (the list) ──────────────────────────────────────────────────

export interface ListEntry {
  event: EventView;
  /** Signed up and capacity, when the detail could be read. */
  filled?: number;
  capacity?: number | null;
}

export function listView(
  ui: Kit,
  input: {
    entries: readonly ListEntry[];
    page: number;
    pages: number;
    ids: Pick<EventIds, 'join' | 'open'>;
    /** Server time zone, for the dates in the select. */
    timezone: string;
    pageId: (page: number) => string;
    /** The "Refresh calendars" button, for members who may use it. */
    calendarId?: string | null;
  },
): UiMessage {
  const blocks = input.entries.map(({ event, filled, capacity }) => {
    const facts = [`🕒 ${ui.ts(startTime(event), 'f')}`];
    if (filled !== undefined) facts.push(capacity && capacity > 0 ? `👥 ${filled}/${capacity}` : `👥 ${filled}`);
    const kind = isFlash(event)
      ? ui.t('events.area.flash')
      : event.comp_name
        ? ui.t('events.card.comp', { comp: ui.plain(event.comp_name, 80) })
        : ui.t('events.listView.noComp');
    const title = `${eventIcon(event)} **${ui.plain(event.title, 120)}**${event.call_to_arms && !isFlash(event) ? ' · CTA' : ''}`;
    return ui.section(
      `${title}\n${facts.join(' · ')}\n-# ${kind} · ${ui.t('events.card.organizer', { name: ui.plain(event.created_by_username, 60) })}`,
      ui.button({
        label: ui.t(isFlash(event) ? 'events.flashCard.join' : 'events.card.join'),
        customId: input.ids.join(event.id),
        tone: 'success',
      }),
    );
  });
  const actions = [];
  if (input.entries.length > 0) {
    actions.push(
      ui.selectRow({
        customId: input.ids.open(),
        placeholder: ui.t('events.listView.pick'),
        options: input.entries.map(({ event }) => ({
          label: ui.plain(event.title, 90),
          value: String(event.id),
          emoji: eventIcon(event),
          description: shortDateTime(startTime(event), input.timezone, ui.locale),
        })),
      }),
    );
  }
  if (input.pages > 1) actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  if (input.calendarId) actions.push(ui.row(ui.button({ label: ui.t('events.manage.calendar'), customId: input.calendarId })));
  return ui.card({
    area: ui.t('events.area.events'),
    title: ui.t('events.listView.title'),
    titleLevel: 2,
    body: input.entries.length === 0 ? ui.t('events.listView.empty') : undefined,
    blocks: blocks.length > 0 ? [ui.separator(), ...blocks, ui.separator()] : undefined,
    actions,
  });
}

// ── Roster ──────────────────────────────────────────────────────────────────

export function rosterView(ui: Kit, event: EventDetail): UiMessage {
  const lines = isFlash(event)
    ? (event.participants ?? []).map((p) => ui.plain(p.username, 40))
    : rosterLines(ui, event);
  const text = lines.length > 0 ? lines.join('\n') : ui.t('events.card.emptyRoster');
  return ui.card({
    area: ui.plain(event.title, 100),
    compact: true,
    title: ui.t('events.rosterView.title', { title: ui.plain(event.title, 200) }),
    blocks: [ui.separator(), ui.text(text.length > 3500 ? `${text.slice(0, 3499)}…` : text)],
    actions: [ui.row(ui.openOnSite(`/events/${event.id}`))],
  });
}

// ── Manage ──────────────────────────────────────────────────────────────────

/** The actions of the Manage panel's select; each needs its status. */
export const MANAGE_ACTIONS = ['edit', 'remind', 'start', 'stop', 'uncancel'] as const;
export type ManageAction = (typeof MANAGE_ACTIONS)[number];

export interface ManageIds {
  /** The action select (edit, ping, start, stop, restore). */
  action: string;
  /** Discord's member picker that adds participants. */
  add: string;
  /** The multi select that removes participants. */
  remove: string;
  battles: string;
  cancel: string;
  archive: string;
  /** "Refresh calendars", for members with `events.edit`; `null` hides it. */
  calendar?: string | null;
}

const ACTION_LABEL: Record<ManageAction, CopyKey> = {
  edit: 'events.manage.edit',
  remind: 'events.manage.remind',
  start: 'events.manage.start',
  stop: 'events.manage.stop',
  uncancel: 'events.manage.uncancel',
};

/** What the select offers for the event's status. */
export function manageActions(event: Pick<EventView, 'status'>): ManageAction[] {
  switch (event.status) {
    case 'scheduled':
      return ['edit', 'remind', 'start'];
    case 'live':
      return ['edit', 'stop'];
    case 'cancelled':
      return ['uncancel'];
    default:
      return [];
  }
}

function participantOptions(ui: Kit, event: EventDetail): { options: SelectOption[]; hidden: number } {
  const { shown, hidden } = ui.capOptions(event.participants ?? []);
  return {
    options: shown.map((p) => ({
      label: ui.plain(p.username, 80),
      value: String(p.user_id),
      description: p.assigned_build_name ?? p.primary_build_name ?? undefined,
    })),
    hidden,
  };
}

/**
 * The Manage panel: one select for what the status allows, Discord's member picker to add
 * participants, a multi select to remove them, then battles, cancel or archive and the website's
 * roster editor. Cancel, archive and removals ask for confirmation.
 */
export function manageView(ui: Kit, event: EventDetail, ids: ManageIds): UiMessage {
  const title = ui.plain(event.title, 200);
  const actions = manageActions(event);
  const rows = [];
  if (actions.length > 0) {
    rows.push(
      ui.selectRow({
        customId: ids.action,
        placeholder: ui.t('events.manage.action'),
        options: actions.map((action) => ({ label: ui.t(ACTION_LABEL[action]), value: action })),
      }),
    );
  }
  const open = event.status === 'scheduled' || event.status === 'live';
  if (event.status !== 'cancelled') {
    rows.push(ui.row(ui.userSelect({ customId: ids.add, placeholder: ui.t('events.manage.add'), minValues: 1, maxValues: 25 })));
  }
  const { options, hidden } = participantOptions(ui, event);
  if (options.length > 0) {
    rows.push(ui.selectRow({ customId: ids.remove, placeholder: ui.t('events.manage.remove'), options, minValues: 1, maxValues: options.length }));
  }
  const buttons = [];
  if (event.status !== 'cancelled') buttons.push(ui.button({ label: ui.t('events.manage.battles'), customId: ids.battles }));
  if (event.status === 'scheduled') buttons.push(ui.button({ label: ui.t('events.manage.cancel'), customId: ids.cancel, tone: 'danger' }));
  if (!open) buttons.push(ui.button({ label: ui.t('events.manage.archive'), customId: ids.archive, tone: 'danger' }));
  if (ids.calendar) buttons.push(ui.button({ label: ui.t('events.manage.calendar'), customId: ids.calendar }));
  buttons.push(ui.openOnSite(`/events/${event.id}`, ui.t('events.manage.editor')));
  rows.push(ui.row(...buttons));
  return ui.card({
    area: ui.t('events.area.manage'),
    headerExtra: [ui.plain(event.title, 100)],
    compact: true,
    title: ui.t('events.manage.title', { title }),
    body: `-# ${ui.t('events.manage.body')}`,
    actions: rows,
    footer: hidden > 0 ? ui.t('events.participants.more', { count: hidden }) : undefined,
  });
}

/** A link to another server's event: managed there, not here. */
export function linkedView(ui: Kit, event: EventView): UiMessage {
  return ui.notice('info', {
    title: ui.t('events.manage.linkedTitle', {
      title: ui.plain(event.title, 200),
      server: ui.plain(event.source_tenant_name ?? '?', 80),
    }),
    body: ui.t('events.manage.linkedBody'),
  });
}

// ── Signup ──────────────────────────────────────────────────────────────────

/** Seats still free per build of the active comp. */
export function freeSeats(event: EventDetail): Map<number, number> {
  const taken = new Map<number, number>();
  for (const participant of event.participants ?? []) {
    const id = seatBuildId(participant);
    if (id !== null) taken.set(id, (taken.get(id) ?? 0) + 1);
  }
  const free = new Map<number, number>();
  for (const build of event.comp_builds ?? []) free.set(build.build_id, Math.max(0, build.quantity - (taken.get(build.build_id) ?? 0)));
  return free;
}

function signupHeader(ui: Kit, event: EventView, step: 1 | 2): { area: string; headerExtra: string[]; compact: true } {
  return { area: ui.plain(event.title, 100), headerExtra: [ui.t('events.area.signup', { step })], compact: true };
}

/** Step 1 of 2: Fill or a role, with the free seats in each option. */
export function roleSelectView(
  ui: Kit,
  input: { event: EventDetail; builds: readonly EventSignupBuildOption[]; again: boolean; customId: string },
): UiMessage {
  const free = freeSeats(input.event);
  const roles = [...new Set(input.builds.map((b) => b.role))];
  const options: SelectOption[] = [
    { label: `${FILL.icon} ${FILL.name}`, value: FILL_VALUE, description: ui.t('events.signup.fill') },
    ...roles.map((role) => {
      const seats = input.builds
        .filter((b) => b.role === role)
        .reduce((sum, b) => sum + (free.get(b.build_id) ?? b.quantity), 0);
      const state = seats > 0 ? ui.t.plural('events.signup.free', seats) : ui.t('events.signup.full');
      return { label: `${roleIcon(role)} ${roleName(role)} · ${state}`, value: role };
    }),
  ];
  return ui.card({
    ...signupHeader(ui, input.event, 1),
    title: ui.t('events.signup.roleTitle'),
    body: input.again ? `-# ${ui.t('events.signup.again')}` : undefined,
    actions: [ui.selectRow({ customId: input.customId, placeholder: ui.t('events.signup.rolePlaceholder'), options: ui.capOptions(options).shown })],
  });
}

/** Step 2 of 2: the builds of the role, free seats in each label, and a way back. */
export function buildSelectView(
  ui: Kit,
  input: { event: EventDetail; role: BuildRole; builds: readonly EventSignupBuildOption[]; customId: string; backId: string },
): UiMessage {
  const free = freeSeats(input.event);
  const { shown, hidden } = ui.capOptions(input.builds);
  const options: SelectOption[] = shown.map((build) => ({
    label: `${build.name} · ${ui.t.plural('events.signup.free', free.get(build.build_id) ?? build.quantity)}`,
    value: String(build.build_id),
  }));
  const footer = [ui.t('events.signup.buildFooter')];
  if (hidden > 0) footer.unshift(ui.t('events.signup.buildMore', { count: hidden }));
  return ui.card({
    ...signupHeader(ui, input.event, 2),
    title: ui.t('events.signup.buildTitle', { icon: roleIcon(input.role), role: roleName(input.role) }),
    actions: [
      ui.selectRow({ customId: input.customId, placeholder: ui.t('events.signup.buildPlaceholder'), options }),
      ui.row(ui.button({ label: ui.t('events.signup.back'), customId: input.backId })),
    ],
    footer: footer.join(' '),
  });
}

export function guildSelectView(ui: Kit, input: { event: EventView; guilds: readonly ParticipationGuild[]; customId: string }): UiMessage {
  const options = ui.capOptions(input.guilds).shown.map((guild) => ({ label: guild.name, value: guild.tenant_id }));
  return ui.card({
    area: ui.plain(input.event.title, 100),
    headerExtra: [ui.t('events.area.guild')],
    compact: true,
    title: ui.t('events.signup.guildTitle'),
    body: ui.t('events.signup.guildBody'),
    actions: [ui.selectRow({ customId: input.customId, placeholder: ui.t('events.signup.guildPlaceholder'), options })],
  });
}

/** After the signup: what was picked, with Change build and Leave right there. */
export function joinedView(
  ui: Kit,
  input: {
    event: EventDetail | EventView;
    build: { name: string; role: BuildRole | null } | null;
    ids: Pick<EventIds, 'change' | 'leave'>;
    threadUrl?: string | null;
  },
): UiMessage {
  const { event } = input;
  const thread = input.threadUrl ? [ui.linkButton(ui.t('events.card.thread'), input.threadUrl)] : [];
  const leave = ui.button({
    label: ui.t(isFlash(event) ? 'events.flashCard.leave' : 'events.card.leave'),
    customId: input.ids.leave(event.id),
    tone: 'danger',
  });
  if (isFlash(event)) {
    return ui.card({
      tone: 'success',
      area: ui.plain(event.title, 100),
      compact: true,
      title: ui.t('events.signup.joinedFlashTitle'),
      body: ui.t('events.signup.joinedFlash', { mass: ui.ts(massTime(event), 'R') }),
      actions: [ui.row(leave, ...thread)],
    });
  }
  return ui.card({
    tone: 'success',
    area: ui.plain(event.title, 100),
    compact: true,
    title: ui.t('events.signup.joinedTitle'),
    body: ui.t('events.signup.joinedBody', {
      icon: roleIcon(input.build?.role ?? null),
      build: ui.plain(input.build?.name ?? FILL.name, 60),
      mass: ui.ts(massTime(event), 'f'),
    }),
    actions: [ui.row(ui.button({ label: ui.t('events.card.change'), customId: input.ids.change(event.id) }), leave, ...thread)],
  });
}

// ── Participants ────────────────────────────────────────────────────────────

/** The participant list of an older Manage menu (its Participants button): a removal select. */
export function participantsView(ui: Kit, event: EventDetail, customId: string): UiMessage {
  const title = ui.plain(event.title, 200);
  const { options, hidden } = participantOptions(ui, event);
  if (options.length === 0) {
    return ui.card({ title: ui.t('events.participants.title', { title }), body: ui.t('events.card.emptyRoster') });
  }
  return ui.card({
    title: ui.t('events.participants.title', { title }),
    body: ui.t('events.participants.body'),
    actions: [ui.selectRow({ customId, placeholder: ui.t('events.manage.remove'), options, minValues: 1, maxValues: options.length })],
    footer: hidden > 0 ? ui.t('events.participants.more', { count: hidden }) : undefined,
  });
}

// ── Forms ───────────────────────────────────────────────────────────────────

function ctaField(ui: Kit, current: boolean) {
  return ui.selectField(ui.t('events.form.cta'), {
    customId: FIELDS.cta,
    placeholder: ui.t('events.form.cta'),
    options: [
      { label: ui.t('events.form.ctaNo'), value: 'no', default: !current },
      { label: ui.t('events.form.ctaYes'), value: 'yes', default: current },
    ],
  });
}

/** `/event create`: title, when (server time), comp, call to arms, description. */
export function createFormView(
  ui: Kit,
  input: { customId: string; timezone: string; comps: readonly CompSummary[]; moreComps: boolean },
): APIModalInteractionResponseCallbackData {
  return ui.modal(input.customId, ui.t('events.form.createTitle'), [
    ui.textField({ customId: FIELDS.title, label: ui.t('events.form.title'), maxLength: 100 }),
    ui.textField({
      customId: FIELDS.when,
      label: ui.t('events.form.when'),
      description: ui.t('events.form.whenHint', { timezone: input.timezone }),
      maxLength: 40,
    }),
    ui.selectField(
      ui.t('events.form.comp'),
      {
        customId: FIELDS.comp,
        placeholder: ui.t('events.form.compPlaceholder'),
        options: input.comps.slice(0, 25).map((comp) => ({ label: comp.name, value: String(comp.id) })),
      },
      input.moreComps ? ui.t('events.form.compMore') : undefined,
    ),
    ctaField(ui, false),
    ui.textField({
      customId: FIELDS.description,
      label: ui.t('events.form.description'),
      paragraph: true,
      required: false,
      maxLength: 1000,
      placeholder: ui.t('events.form.optional'),
    }),
  ]);
}

/** Edit (Manage panel): prefilled with the event as it is. */
export function editFormView(ui: Kit, input: { customId: string; timezone: string; event: EventView }): APIModalInteractionResponseCallbackData {
  const { event } = input;
  return ui.modal(input.customId, ui.t('events.form.editTitle'), [
    ui.textField({ customId: FIELDS.title, label: ui.t('events.form.title'), maxLength: 100, value: event.title.slice(0, 100) }),
    ui.textField({
      customId: FIELDS.when,
      label: ui.t('events.form.when'),
      description: ui.t('events.form.whenHint', { timezone: input.timezone }),
      maxLength: 40,
      value: formatWhen(startTime(event), input.timezone),
    }),
    ...(canBeCallToArms(event) ? [ctaField(ui, event.call_to_arms)] : []),
    ui.textField({
      customId: FIELDS.description,
      label: ui.t('events.form.description'),
      paragraph: true,
      required: false,
      maxLength: 1000,
      placeholder: ui.t('events.form.optional'),
      ...(event.description ? { value: event.description.slice(0, 1000) } : {}),
    }),
  ]);
}

export function battlesFormView(ui: Kit, input: { customId: string; current: readonly string[] }): APIModalInteractionResponseCallbackData {
  const value = input.current.join('\n').slice(0, 1000);
  return ui.modal(input.customId, ui.t('events.form.battlesTitle'), [
    ui.textField({
      customId: FIELDS.battles,
      label: ui.t('events.form.battlesLabel'),
      description: ui.t('events.form.battlesHint'),
      paragraph: true,
      required: false,
      maxLength: 1000,
      ...(value ? { value } : {}),
    }),
  ]);
}

export interface FlashPrefill {
  what?: string;
  when?: string;
  notes?: string;
}

export function flashFormView(ui: Kit, input: { customId: string; prefill?: FlashPrefill }): APIModalInteractionResponseCallbackData {
  const what = input.prefill?.what?.trim().slice(0, 100);
  const when = input.prefill?.when?.trim().slice(0, 20);
  const notes = input.prefill?.notes?.trim().slice(0, 500);
  return ui.modal(input.customId, ui.t('events.flashFlow.formTitle'), [
    ui.textField({ customId: FIELDS.title, label: ui.t('events.form.title'), maxLength: 100, ...(what ? { value: what } : {}) }),
    ui.textField({
      customId: FIELDS.when,
      label: ui.t('events.form.when'),
      description: ui.t('events.flashFlow.whenHint'),
      maxLength: 20,
      ...(when ? { value: when } : {}),
    }),
    ui.selectField(ui.t('events.flashFlow.audience'), {
      customId: FIELDS.audience,
      placeholder: ui.t('events.flashFlow.audience'),
      options: [
        { label: ui.t('events.flashFlow.audienceGuild'), value: 'guild', default: true },
        { label: ui.t('events.flashFlow.audienceCommunity'), value: 'community' },
      ],
    }),
    ui.textField({
      customId: FIELDS.notes,
      label: ui.t('events.flashFlow.notes'),
      paragraph: true,
      required: false,
      maxLength: 500,
      placeholder: ui.t('events.flashFlow.notesPlaceholder'),
      ...(notes ? { value: notes } : {}),
    }),
  ]);
}

/**
 * Prefills the flash form from a message ("Apps → Flash mass") without deciding what it meant:
 * the author reviews title, time and notes before sending.
 */
export function prefillFromMessage(content: string): FlashPrefill {
  const lines = content.split(/\r?\n/);
  const firstLine = lines[0]?.trim() ?? '';
  const timePattern = /\b(?:\d{1,2}h(?:\d{1,2}m)?|\d{1,3}m|(?:[01]?\d|2[0-3])[:.]?[0-5]\d)\b/i;
  const match = timePattern.exec(content);
  const title = match
    ? firstLine
        .replace(match[0], '')
        .replace(/\b(?:in|at|tra|alle|a)\s*$/i, '')
        .replace(/[\s,;:–-]+$/, '')
        .trim()
    : firstLine;
  const notes = [
    match && lines.length === 1 ? firstLine.slice((match.index ?? 0) + match[0].length).trim() : '',
    lines.slice(1).join('\n').trim(),
  ]
    .filter(Boolean)
    .join('\n');
  return { what: title || firstLine, when: match?.[0] ?? '', notes };
}

export function whenErrorView(ui: Kit, input: { when: string; error: WhenError; flash: boolean; timezone: string }): UiMessage {
  const body: Record<WhenError, CopyKey> = {
    empty: input.flash ? 'events.when.flashUnrecognized' : 'events.when.unrecognized',
    unrecognized: input.flash ? 'events.when.flashUnrecognized' : 'events.when.unrecognized',
    invalidTime: 'events.when.invalidTime',
    tooFar: 'events.when.tooFar',
    past: 'events.when.past',
    timezone: 'events.when.timezone',
  };
  return ui.notice('warning', {
    title: ui.t('events.when.title', { when: ui.plain(input.when || '…', 40) }),
    body: ui.t(body[input.error], { timezone: input.timezone }),
  });
}

export function createdView(ui: Kit, event: EventView): UiMessage {
  return ui.notice('success', {
    title: ui.t('events.form.createdTitle', { title: ui.plain(event.title, 200) }),
    body: ui.t('events.form.createdBody', { start: ui.ts(startTime(event), 'f') }),
    actions: [ui.row(ui.openOnSite(`/events/${event.id}`))],
  });
}

export function flashReadyView(ui: Kit, input: { until: Date; undoId: string }): UiMessage {
  return ui.card({
    tone: 'warning',
    area: ui.t('events.area.flash'),
    compact: true,
    title: ui.t('events.flashFlow.readyTitle'),
    body: ui.t('events.flashFlow.readyBody', { until: ui.ts(input.until, 'R') }),
    actions: [ui.row(ui.button({ label: ui.t('events.flashFlow.undo'), customId: input.undoId, tone: 'danger' }))],
  });
}

export function wrongStatusView(ui: Kit, event: EventView): UiMessage {
  return note(ui, 'info', 'events.done.wrongStatusTitle', { status: ui.t.lookup(`events.status.${event.status}`) ?? event.status }, 'events.done.wrongStatusBody');
}
