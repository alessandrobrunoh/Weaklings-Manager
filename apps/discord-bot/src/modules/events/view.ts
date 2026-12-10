import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { CopyKey, Vars } from '../../copy/index.js';
import type { Kit, NoticeKind, SelectOption, UiMessage } from '../../ui/index.js';
import type { CompSummary } from '../../api/types.js';
import {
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
import { rosterLines } from './posts.js';
import { formatWhen, type WhenError } from './time.js';

/** Private replies of the events module, in the member's language (`ctx.ui`). */

export const FIELDS = {
  title: 'title',
  when: 'when',
  comp: 'comp',
  cta: 'cta',
  description: 'description',
  battles: 'battles',
  notes: 'notes',
} as const;

/** The value of the Fill option in the role select. */
export const FILL_VALUE = 'fill';

/** Albion role names: game terms, the same in both languages. */
const ROLE_LABELS: Record<BuildRole, string> = {
  tank: '🪓 Tank',
  healer: '🛡️ Healer',
  dps: '⚔️ DPS',
  support: '✨ Support',
  battle_mount: '🐴 Battle Mount',
  brawler: '🥊 Brawler',
};
const FILL_LABEL = '🎲 Fill';

export function roleLabel(role: BuildRole): string {
  return ROLE_LABELS[role] ?? role;
}

/** A one-off notice from copy keys. */
export function note(ui: Kit, kind: NoticeKind, title: CopyKey, vars: Vars = {}, body?: CopyKey): UiMessage {
  return ui.notice(kind, { title: ui.t(title, vars), body: body ? ui.t(body, vars) : undefined });
}

// ── /event list ─────────────────────────────────────────────────────────────

export function listView(
  ui: Kit,
  input: {
    events: readonly EventView[];
    page: number;
    pages: number;
    pageId: (page: number) => string;
    openId: (event: number) => string;
  },
): UiMessage {
  const blocks = input.events.map((event) => {
    const head = [`**${ui.plain(event.title, 120)}**`];
    if (event.call_to_arms && !isFlash(event)) head.push('CTA');
    head.push(ui.ts(startTime(event), 'f'));
    const detail = isFlash(event)
      ? ui.t('events.area.flash')
      : event.comp_name
        ? ui.t('events.card.comp', { comp: ui.plain(event.comp_name, 80) })
        : ui.t('events.listView.noComp');
    return ui.section(
      `${head.join(' · ')}\n${detail} · ${ui.t('events.card.organizer', { name: ui.plain(event.created_by_username, 60) })}`,
      ui.button({ label: ui.t('events.listView.open'), customId: input.openId(event.id) }),
    );
  });
  return ui.card({
    area: ui.t('events.area.events'),
    title: ui.t('events.listView.title'),
    body: input.events.length === 0 ? ui.t('events.listView.empty') : undefined,
    blocks: blocks.length > 0 ? [...blocks, ui.separator()] : undefined,
    actions: input.pages > 1 ? [ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId })] : undefined,
  });
}

// ── Roster ──────────────────────────────────────────────────────────────────

export function rosterView(ui: Kit, event: EventDetail): UiMessage {
  const lines = isFlash(event)
    ? (event.participants ?? []).map((p) => ui.plain(p.username, 40))
    : rosterLines(ui, event);
  const text = lines.length > 0 ? lines.join('\n') : ui.t('events.card.emptyRoster');
  return ui.card({
    title: ui.t('events.rosterView.title', { title: ui.plain(event.title, 200) }),
    blocks: [ui.separator(), ui.text(text.length > 3500 ? `${text.slice(0, 3499)}…` : text)],
    actions: [ui.row(ui.openOnSite(`/events/${event.id}`))],
  });
}

// ── Manage ──────────────────────────────────────────────────────────────────

export interface ManageIds {
  edit: string;
  remind: string;
  start: string;
  stop: string;
  participants: string;
  battles: string;
  cancel: string;
  uncancel: string;
  archive: string;
}

/** The Manage menu: only the actions the event's status allows, and the site's roster editor. */
export function manageView(ui: Kit, event: EventDetail, ids: ManageIds): UiMessage {
  const b = (label: CopyKey, customId: string, tone?: 'success' | 'danger') =>
    ui.button({ label: ui.t(label), customId, tone });
  const first = [];
  const second = [];
  switch (event.status) {
    case 'scheduled':
      first.push(b('events.manage.edit', ids.edit), b('events.manage.remind', ids.remind), b('events.manage.start', ids.start, 'success'));
      second.push(b('events.manage.participants', ids.participants), b('events.manage.battles', ids.battles), b('events.manage.cancel', ids.cancel, 'danger'));
      break;
    case 'live':
      first.push(b('events.manage.edit', ids.edit), b('events.manage.stop', ids.stop));
      second.push(b('events.manage.participants', ids.participants), b('events.manage.battles', ids.battles));
      break;
    case 'stopped':
    case 'auto_stopped':
      first.push(b('events.manage.participants', ids.participants), b('events.manage.battles', ids.battles));
      second.push(b('events.manage.archive', ids.archive, 'danger'));
      break;
    case 'cancelled':
      first.push(b('events.manage.uncancel', ids.uncancel, 'success'), b('events.manage.archive', ids.archive, 'danger'));
      break;
  }
  const rows = [first, second].filter((r) => r.length > 0).map((r) => ui.row(...r));
  return ui.card({
    title: ui.t('events.manage.title', { title: ui.plain(event.title, 200) }),
    body: rows.length > 0 ? ui.t('events.manage.body') : ui.t('events.manage.nothing'),
    actions: [...rows, ui.row(ui.openOnSite(`/events/${event.id}`, ui.t('events.manage.editor')))],
    footer: ui.t('events.manage.footer'),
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

function seatsLabel(ui: Kit, free: number): string {
  return free > 0 ? ui.t.plural('events.signup.free', free) : ui.t('events.signup.full');
}

export function roleSelectView(
  ui: Kit,
  input: { event: EventDetail; builds: readonly EventSignupBuildOption[]; again: boolean; customId: string },
): UiMessage {
  const free = freeSeats(input.event);
  const roles = [...new Set(input.builds.map((b) => b.role))];
  const options: SelectOption[] = [
    { label: FILL_LABEL, value: FILL_VALUE, description: ui.t('events.signup.fill') },
    ...roles.map((role) => {
      const seats = input.builds
        .filter((b) => b.role === role)
        .reduce((sum, b) => sum + (free.get(b.build_id) ?? b.quantity), 0);
      return { label: roleLabel(role), value: role, description: seatsLabel(ui, seats) };
    }),
  ];
  const title = ui.plain(input.event.title, 150);
  return ui.card({
    title: ui.t('events.signup.roleTitle'),
    body: ui.t(input.again ? 'events.signup.roleBodyAgain' : 'events.signup.roleBody', { title }),
    actions: [ui.selectRow({ customId: input.customId, placeholder: ui.t('events.signup.rolePlaceholder'), options: ui.capOptions(options).shown })],
  });
}

export function buildSelectView(
  ui: Kit,
  input: { event: EventDetail; builds: readonly EventSignupBuildOption[]; customId: string },
): UiMessage {
  const free = freeSeats(input.event);
  const { shown, hidden } = ui.capOptions(input.builds);
  const options: SelectOption[] = shown.map((build) => ({
    label: build.name,
    value: String(build.build_id),
    description: seatsLabel(ui, free.get(build.build_id) ?? build.quantity),
  }));
  const footer = [ui.t('events.signup.buildFooter')];
  if (hidden > 0) footer.unshift(ui.t('events.signup.buildMore', { count: hidden }));
  return ui.card({
    title: ui.t('events.signup.buildTitle'),
    body: ui.t('events.signup.buildBody'),
    actions: [ui.selectRow({ customId: input.customId, placeholder: ui.t('events.signup.buildPlaceholder'), options })],
    footer: footer.join(' '),
  });
}

export function guildSelectView(ui: Kit, input: { guilds: readonly ParticipationGuild[]; customId: string }): UiMessage {
  const options = ui.capOptions(input.guilds).shown.map((guild) => ({ label: guild.name, value: guild.tenant_id }));
  return ui.card({
    title: ui.t('events.signup.guildTitle'),
    body: ui.t('events.signup.guildBody'),
    actions: [ui.selectRow({ customId: input.customId, placeholder: ui.t('events.signup.guildPlaceholder'), options })],
  });
}

export function joinedView(ui: Kit, event: EventDetail | EventView, buildName: string | null): UiMessage {
  const title = ui.plain(event.title, 200);
  if (isFlash(event)) {
    return ui.notice('success', {
      title: ui.t('events.signup.joinedTitle', { title }),
      body: ui.t('events.signup.joinedFlash', { mass: ui.ts(massTime(event), 'R') }),
    });
  }
  return ui.notice('success', {
    title: ui.t('events.signup.joinedTitle', { title }),
    body: ui.t('events.signup.joinedBody', { build: ui.plain(buildName ?? 'Fill', 60), mass: ui.ts(massTime(event), 'f') }),
  });
}

/**
 * Organized events and calls to arms are signed up for, and left, on the website only: Join and
 * Leave (old card buttons, `/event join|leave`, `/join`, `/leave`) answer with the link instead.
 */
export function siteSignupView(ui: Kit, event: EventDetail | EventView, action: 'join' | 'leave'): UiMessage {
  const title = ui.plain(event.title, 200);
  return ui.notice('info', {
    title: ui.t(action === 'join' ? 'events.siteOnly.joinTitle' : 'events.siteOnly.leaveTitle', { title }),
    body: ui.t(action === 'join' ? 'events.siteOnly.joinBody' : 'events.siteOnly.leaveBody'),
    actions: [
      ui.row(
        ui.openOnSite(`/events/${event.id}`, action === 'join' ? `✅ ${ui.t('events.card.signupSite')}` : ui.t('events.siteOnly.leaveButton')),
      ),
    ],
  });
}

export function buildMatchView(ui: Kit, query: string, kind: 'none' | 'ambiguous', names: readonly string[]): UiMessage {
  const builds = names.slice(0, 25).map((n) => `**${ui.plain(n, 60)}**`).join(', ') || '—';
  const vars = { query: ui.plain(query, 60), builds };
  return kind === 'none'
    ? note(ui, 'warning', 'events.signup.noMatchTitle', vars, 'events.signup.noMatchBody')
    : note(ui, 'warning', 'events.signup.ambiguousTitle', vars, 'events.signup.ambiguousBody');
}

// ── Participants ────────────────────────────────────────────────────────────

export function participantsView(ui: Kit, event: EventDetail, customId: string): UiMessage {
  const title = ui.plain(event.title, 200);
  const participants = event.participants ?? [];
  if (participants.length === 0) {
    return ui.card({ title: ui.t('events.participants.title', { title }), body: ui.t('events.card.emptyRoster') });
  }
  const { shown, hidden } = ui.capOptions(participants);
  return ui.card({
    title: ui.t('events.participants.title', { title }),
    body: ui.t('events.participants.body'),
    actions: [
      ui.selectRow({
        customId,
        placeholder: ui.t('events.participants.placeholder'),
        options: shown.map((p) => ({
          label: p.username,
          value: String(p.user_id),
          description: p.assigned_build_name ?? p.primary_build_name ?? undefined,
        })),
      }),
    ],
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

/** The Edit button and `/event edit`: prefilled with the event as it is. */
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
    ...(isFlash(event) ? [] : [ctaField(ui, event.call_to_arms)]),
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
  return ui.notice('warning', {
    title: ui.t('events.flashFlow.readyTitle'),
    body: ui.t('events.flashFlow.readyBody', { until: ui.ts(input.until, 'R') }),
    actions: [ui.row(ui.button({ label: ui.t('events.flashFlow.undo'), customId: input.undoId, tone: 'danger' }))],
  });
}

export function wrongStatusView(ui: Kit, event: EventView): UiMessage {
  return note(ui, 'info', 'events.done.wrongStatusTitle', { status: ui.t.lookup(`events.status.${event.status}`) ?? event.status }, 'events.done.wrongStatusBody');
}
