import type { APIComponentInContainer, APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { CardInput, Kit, Tone, UiMessage } from '../../ui/index.js';
import type { GuildSettingsView, LinkOutcome, TrialView } from './api.js';
import { customText, statusRoleId } from './templates.js';

type Settings = Partial<GuildSettingsView>;

/** How an application ended. */
export type Outcome = 'accepted' | 'trial' | 'declined' | 'closed';

/** Field id of the character name in the application form (the legacy form used it too). */
export const CHARACTER_FIELD = 'ingame_name';

/** A private reply in the module's style: compact header, emoji title, a line or two. */
function reply(ui: Kit, tone: Tone, area: string, title: string, body?: string, extra: Partial<CardInput> = {}): UiMessage {
  return ui.card({ tone, area, compact: true, title, body, ...extra });
}

// ── Panel and announcement ──────────────────────────────────────────────────

export interface PanelIds {
  apply: string;
  ticket: string;
}

/**
 * The public panel: whether applications are open, what they are, Apply and Open a ticket. While
 * they are closed Apply stays visible, switched off.
 */
export function panelView(ui: Kit, settings: Settings, ids: PanelIds): UiMessage {
  const { t } = ui;
  const open = settings.discord_applications_open === true;
  const body = customText(settings, 'discord_applications_panel_message') ?? t(open ? 'applications.panel.body' : 'applications.panel.closedBody');
  return ui.card({
    tone: 'brand',
    area: t('applications.panel.area'),
    titleLevel: 2,
    title: customText(settings, 'discord_applications_panel_title') ?? t('applications.panel.title', { brand: ui.brand }),
    body: [t(open ? 'applications.panel.open' : 'applications.panel.closed'), body].join('\n'),
    blocks: [ui.separator()],
    actions: [
      ui.row(
        ui.button({ label: t('applications.panel.apply'), customId: ids.apply, tone: 'success', disabled: !open }),
        ui.button({ label: t('applications.panel.ticket'), customId: ids.ticket }),
      ),
    ],
  });
}

/** A public message that may ping `@everyone`, which the kit's mentions never allow. */
export type AnnouncementMessage = Omit<UiMessage, 'allowedMentions'> & {
  allowedMentions: { parse: 'everyone'[]; users: string[]; roles: string[] };
};

/**
 * "Applications open" or "closed", posted when they change. It pings the role the server chose
 * (`discord_applications_status_role_id`), or `@everyone` when none is set, as before. The open
 * announcement links to the panel when the poller knows the server.
 */
export function statusAnnouncementView(ui: Kit, settings: Settings, panelUrl: string | null = null): AnnouncementMessage {
  const { t } = ui;
  const open = settings.discord_applications_open === true;
  const roleId = statusRoleId(settings);
  const panelChannel = settings.discord_applications_channel_id ? ui.mention.channel(settings.discord_applications_channel_id) : '';
  const body =
    customText(settings, open ? 'discord_applications_status_open_message' : 'discord_applications_status_closed_message', {
      channel: panelChannel,
    }) ?? t(open ? 'applications.status.openBody' : 'applications.status.closedBody');
  const card = ui.card({
    tone: open ? 'success' : 'denied',
    area: t('applications.status.area'),
    ping: roleId ? ui.mention.role(roleId) : '@everyone',
    titleLevel: 2,
    title: t(open ? 'applications.status.openTitle' : 'applications.status.closedTitle'),
    body,
    actions: open && panelUrl ? [ui.row(ui.linkButton(t('applications.status.apply'), panelUrl))] : [],
    mentions: roleId ? { roles: [roleId] } : {},
  });
  return {
    ...card,
    allowedMentions: { ...card.allowedMentions, parse: roleId ? [] : ['everyone'] },
  };
}

// ── /admin applications ─────────────────────────────────────────────────────

export interface AdminPanelInput {
  open: boolean;
  channelId: string | null;
  /** Whether a panel message is on record. */
  posted: boolean;
  /** What the last action did, as a small line. */
  note?: string | null;
  ids: { toggle: string; post: string; channel: string };
}

/** The admin panel behind `/admin applications`: open or close, post the panel, move it. */
export function adminPanelView(ui: Kit, input: AdminPanelInput): UiMessage {
  const { t } = ui;
  const channel = input.channelId ? ui.mention.channel(input.channelId) : null;
  const where = channel
    ? t(input.posted ? 'applications.admin.panelIn' : 'applications.admin.notPosted', { channel })
    : t('applications.admin.noChannel');
  const lines = [`${t(input.open ? 'applications.admin.open' : 'applications.admin.closed')} · ${where}`];
  if (input.note) lines.push(`-# ${input.note}`);
  return ui.card({
    tone: 'brand',
    area: t('applications.admin.area'),
    compact: true,
    title: t('applications.admin.title'),
    body: lines.join('\n'),
    actions: [
      ui.row(
        input.open
          ? ui.button({ label: t('applications.admin.close'), customId: input.ids.toggle, tone: 'danger' })
          : ui.button({ label: t('applications.admin.reopen'), customId: input.ids.toggle, tone: 'success' }),
        ui.button({
          label: t(input.posted ? 'applications.admin.repost' : 'applications.admin.post'),
          customId: input.ids.post,
          disabled: !channel,
        }),
      ),
      ui.row(
        ui.channelSelect({
          customId: input.ids.channel,
          placeholder: t(channel ? 'applications.admin.move' : 'applications.admin.pick'),
          minValues: 1,
          maxValues: 1,
        }),
      ),
    ],
  });
}

// ── Opening an application ──────────────────────────────────────────────────

/** The form behind "Apply": the character name, 2–64 characters. */
export function applicationFormView(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('applications.form.title', { brand: ui.brand }), [
    ui.textField({
      customId: CHARACTER_FIELD,
      label: t('applications.form.character'),
      description: t('applications.form.characterHint'),
      minLength: 2,
      maxLength: 64,
    }),
  ]);
}

export function closedNoticeView(ui: Kit, settings: Settings): UiMessage {
  return reply(
    ui,
    'denied',
    ui.t('applications.panel.area'),
    customText(settings, 'discord_applications_closed_title') ?? ui.t('applications.closedNotice.title'),
    customText(settings, 'discord_applications_closed_message') ?? ui.t('applications.closedNotice.body'),
  );
}

export function notSetUpView(ui: Kit): UiMessage {
  return reply(ui, 'warning', ui.t('applications.panel.area'), ui.t('applications.notSetUp.title'), ui.t('applications.notSetUp.body'));
}

export function alreadyOpenView(ui: Kit, settings: Settings, channelId: string): UiMessage {
  const channel = ui.mention.channel(channelId);
  const custom = customText(settings, 'discord_applications_already_open_message', { channel });
  return reply(
    ui,
    'info',
    ui.t('applications.panel.area'),
    customText(settings, 'discord_applications_already_open_title') ?? ui.t('applications.alreadyOpen.title'),
    custom ? (custom.includes(channel) ? custom : `${custom}\n${channel}`) : ui.t('applications.alreadyOpen.body', { channel }),
  );
}

export function createdView(ui: Kit, channelId: string, reopened: boolean): UiMessage {
  const channel = ui.mention.channel(channelId);
  const area = ui.t('applications.panel.area');
  return reopened
    ? reply(ui, 'success', area, ui.t('applications.reopened.title'), ui.t('applications.reopened.body', { channel }))
    : reply(ui, 'success', area, ui.t('applications.created.title'), ui.t('applications.created.body', { channel }));
}

// ── The application thread ──────────────────────────────────────────────────

export interface WelcomeInput {
  applicationId: number;
  applicantId: string;
  character: string | null;
  /** What the automatic link did; `null` when it was not attempted. */
  link: LinkOutcome | null;
  reopened: boolean;
  /** Role pinged so the staff sees the thread. It grants nothing. */
  staffRoleId: string | null;
  settings: Settings;
  manageId: string;
  closeId: string;
  /** The drawn banner shown on top, when it could be drawn. */
  banner?: APIComponentInContainer | null;
  /** The staff member who opened it on the applicant's behalf. */
  openedBy?: string | null;
}

const LINK_KEY = {
  linked: 'applications.welcome.link.linked',
  'already-linked': 'applications.welcome.link.alreadyLinked',
  'not-found': 'applications.welcome.link.notFound',
  ambiguous: 'applications.welcome.link.ambiguous',
  failed: 'applications.welcome.link.failed',
} as const;

/** First message of an application thread, in the server's language. */
export function welcomeView(ui: Kit, input: WelcomeInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.applicantId);
  const character = input.character
    ? [ui.plain(input.character, 64), ...(input.link ? [t(LINK_KEY[input.link])] : [])].join(' · ')
    : null;
  const custom = customText(input.settings, 'discord_applications_welcome_message', { user });
  const lines: string[] = [];
  if (input.reopened) {
    lines.push(t('applications.welcome.reopened'));
    if (character) lines.push(t('applications.welcome.characterLine', { name: character }));
    lines.push(custom ?? t('applications.welcome.reopenedBody'));
  } else {
    if (character) lines.push(t('applications.welcome.character', { name: character }));
    lines.push(custom ?? t('applications.welcome.body'));
  }
  if (input.openedBy) lines.push(t('applications.forced.openedBy', { by: ui.mention.user(input.openedBy), user }));
  return ui.card({
    tone: 'brand',
    lead: input.banner ? [input.banner] : undefined,
    area: t('applications.welcome.area'),
    headerExtra: [`#${input.applicationId}`],
    ping: input.staffRoleId ? ui.mention.role(input.staffRoleId) : undefined,
    titleLevel: 2,
    title:
      customText(input.settings, 'discord_applications_welcome_title', { user }) ??
      t(input.reopened ? 'applications.welcome.reopenedTitle' : 'applications.welcome.title', { user }),
    body: lines.join('\n'),
    blocks: [ui.separator()],
    actions: [
      ui.row(
        ui.button({ label: t('applications.welcome.manage'), customId: input.manageId, tone: 'primary' }),
        ui.button({ label: t('applications.welcome.close'), customId: input.closeId, tone: 'danger' }),
      ),
    ],
    mentions: { users: [input.applicantId], roles: input.staffRoleId ? [input.staffRoleId] : [] },
  });
}

export interface ManageInput {
  applicationId: number;
  /** When the welcome message was posted, if known. */
  sentAt: number | null;
  settings: Settings;
  acceptId: string;
  trialId: string;
  declineId: string;
}

/** The private decision menu behind "Manage". */
export function manageMenuView(ui: Kit, input: ManageInput): UiMessage {
  const { t } = ui;
  const lines = [customText(input.settings, 'discord_applications_manage_message') ?? t('applications.manage.body')];
  if (input.sentAt) lines.push(`-# ${t('applications.manage.sent', { when: ui.ts(input.sentAt, 'R') })}`);
  return reply(
    ui,
    'brand',
    t('applications.manage.area', { id: input.applicationId }),
    customText(input.settings, 'discord_applications_manage_title') ?? t('applications.manage.title'),
    lines.join('\n'),
    {
      actions: [
        ui.row(
          ui.button({ label: t('applications.manage.accept'), customId: input.acceptId, tone: 'success' }),
          ui.button({ label: t('applications.manage.trial'), customId: input.trialId, tone: 'primary' }),
          ui.button({ label: t('applications.manage.decline'), customId: input.declineId, tone: 'danger' }),
        ),
      ],
    },
  );
}

export function declineConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('applications.declineConfirm.title', { id }),
    body: t('applications.declineConfirm.body'),
    confirmLabel: t('applications.declineConfirm.button'),
  };
}

export interface ResultInput {
  applicationId: number;
  outcome: Outcome;
  applicantId: string;
  deciderId: string;
  /** Member role given on accept. */
  roleId?: string | null;
  /** End of the trial, for a trial accept. */
  trialUntil?: string | null;
  settings: Settings;
  /** The banner on top (accepts). */
  banner?: APIComponentInContainer | null;
  /** "Close thread": the staff archives the thread when the conversation is over. */
  closeThreadId?: string | null;
}

const RESULT_TONE: Record<Outcome, Tone> = { accepted: 'success', trial: 'success', declined: 'denied', closed: 'info' };

/** The outcome posted in the thread before it is archived, in the server's language. */
export function resultView(ui: Kit, input: ResultInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.applicantId);
  const by = ui.mention.user(input.deciderId);
  const role = input.roleId ? ui.mention.role(input.roleId) : null;
  const until = input.trialUntil ? ui.ts(input.trialUntil, 'D') : null;

  let title: string;
  let line: string;
  let custom: string | null;
  switch (input.outcome) {
    case 'accepted':
    case 'trial': {
      const trial = input.outcome === 'trial' && until;
      title =
        customText(input.settings, 'discord_applications_accept_title', { user }) ??
        t(input.outcome === 'trial' ? 'applications.result.trialTitle' : 'applications.result.acceptedTitle');
      line = trial
        ? role
          ? t('applications.result.trialRole', { user, role, until })
          : t('applications.result.trial', { user, until })
        : role
          ? t('applications.result.acceptedRole', { user, role })
          : t('applications.result.accepted', { user });
      custom = customText(input.settings, 'discord_applications_accept_message', { user });
      break;
    }
    case 'declined':
      title = customText(input.settings, 'discord_applications_decline_title', { user }) ?? t('applications.result.declinedTitle');
      line = t('applications.result.applicant', { user });
      custom = customText(input.settings, 'discord_applications_decline_message', { user });
      break;
    case 'closed':
      title = customText(input.settings, 'discord_applications_close_title', { user }) ?? t('applications.result.closedTitle');
      line = t('applications.result.applicant', { user });
      custom = customText(input.settings, 'discord_applications_close_message', { user });
      break;
  }
  const result = customText(input.settings, 'discord_applications_result_message', { user });
  const lines = [line, ...(custom ? [custom] : []), ...(result ? [result] : [])];
  return ui.card({
    tone: RESULT_TONE[input.outcome],
    lead: input.banner ? [input.banner] : undefined,
    area: t('applications.welcome.area'),
    headerExtra: [`#${input.applicationId}`],
    titleLevel: 2,
    title,
    body: lines.join('\n'),
    actions: input.closeThreadId
      ? [ui.row(ui.button({ label: t('applications.closeThread.button'), customId: input.closeThreadId, tone: 'secondary' }))]
      : [],
    footer: t(input.outcome === 'closed' ? 'applications.result.closedBy' : 'applications.result.decidedBy', { by }),
    mentions: { users: [input.applicantId] },
  });
}

/** "Close thread" pressed: the result card without its button, and who closed the thread. */
export function threadClosedNoteView(ui: Kit, closerId: string): UiMessage {
  return ui.card({ tone: 'denied', body: ui.t('applications.closeThread.note', { by: ui.mention.user(closerId) }) });
}

export function threadClosedView(ui: Kit, applicationId: number): UiMessage {
  const { t } = ui;
  return reply(ui, 'success', t('applications.manage.area', { id: applicationId }), t('applications.closeThread.doneTitle'), t('applications.closeThread.doneBody'));
}

const DECIDED_TITLE = {
  accepted: 'applications.decided.acceptedTitle',
  trial: 'applications.decided.trialTitle',
  declined: 'applications.decided.declinedTitle',
  closed: 'applications.decided.closedTitle',
} as const;

export interface DecidedInput {
  applicationId: number;
  outcome: Outcome;
  channelId: string;
  applicantId: string;
  rolesFailed: boolean;
  /** Link to the thread, for the "Outcome" button when the roles failed. */
  threadUrl?: string | null;
  /** "Retry" when the roles failed. */
  retryId?: string | null;
}

/** The private answer to whoever decided or closed. */
export function decidedView(ui: Kit, input: DecidedInput): UiMessage {
  const { t } = ui;
  const area = t('applications.manage.area', { id: input.applicationId });
  if (!input.rolesFailed) {
    return reply(ui, 'success', area, t(DECIDED_TITLE[input.outcome]), t('applications.decided.body', { channel: ui.mention.channel(input.channelId) }));
  }
  const buttons = [
    ...(input.retryId ? [ui.button({ label: t('applications.decided.retry'), customId: input.retryId, tone: 'primary' })] : []),
    ...(input.threadUrl ? [ui.linkButton(t('applications.decided.outcome'), input.threadUrl)] : []),
  ];
  return reply(
    ui,
    'warning',
    area,
    t('applications.decided.rolesFailedTitle'),
    [t('applications.decided.rolesFailed', { user: ui.mention.user(input.applicantId) }), `-# ${t('applications.decided.rolesHint')}`].join('\n'),
    { actions: buttons.length > 0 ? [ui.row(...buttons)] : [] },
  );
}

/** After "Retry" gave the roles. */
export function rolesFixedView(ui: Kit, applicationId: number, applicantId: string): UiMessage {
  const { t } = ui;
  return reply(
    ui,
    'success',
    t('applications.manage.area', { id: applicationId }),
    t('applications.decided.rolesFixedTitle'),
    t('applications.decided.rolesFixed', { user: ui.mention.user(applicantId) }),
  );
}

/** A short duration: `45 min`, `26 h`, `3 d`. */
export function durationText(t: Translator, ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return t('applications.duration.minutes', { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t('applications.duration.hours', { count: hours });
  return t('applications.duration.days', { count: Math.round(hours / 24) });
}

/** The staff note in the archive channel once an application ends. */
export function applicationArchiveView(
  ui: Kit,
  input: { applicationId: number; outcome: Outcome; applicantId: string; deciderId: string; threadUrl: string },
): UiMessage {
  const { t } = ui;
  const vars = { author: ui.mention.user(input.applicantId), by: ui.mention.user(input.deciderId) };
  return ui.card({
    tone: 'denied',
    area: t('applications.archive.area'),
    headerExtra: [`#${input.applicationId}`],
    title: t(`applications.archive.outcome.${input.outcome}`),
    body: t(input.outcome === 'closed' ? 'applications.archive.closed' : 'applications.archive.decided', vars),
    actions: [ui.row(ui.linkButton(t('applications.archive.open'), input.threadUrl))],
  });
}

// ── Tickets ─────────────────────────────────────────────────────────────────

export function ticketWelcomeView(
  ui: Kit,
  input: {
    ticketId: number;
    authorId: string;
    staffRoleId: string | null;
    settings: Settings;
    closeId: string;
    banner?: APIComponentInContainer | null;
    openedBy?: string | null;
  },
): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.authorId);
  const body = customText(input.settings, 'discord_tickets_welcome_message', { user }) ?? t('applications.ticket.body');
  return ui.card({
    tone: 'brand',
    lead: input.banner ? [input.banner] : undefined,
    area: t('applications.ticket.area'),
    headerExtra: [`#${input.ticketId}`],
    ping: input.staffRoleId ? ui.mention.role(input.staffRoleId) : undefined,
    titleLevel: 2,
    title: customText(input.settings, 'discord_tickets_welcome_title', { user }) ?? t('applications.ticket.title', { user }),
    body: input.openedBy ? `${body}\n${t('applications.forced.openedBy', { by: ui.mention.user(input.openedBy), user })}` : body,
    actions: [ui.row(ui.button({ label: t('applications.ticket.close'), customId: input.closeId, tone: 'danger' }))],
    mentions: { users: [input.authorId], roles: input.staffRoleId ? [input.staffRoleId] : [] },
  });
}

export function ticketAlreadyOpenView(ui: Kit, threadId: string): UiMessage {
  return reply(
    ui,
    'info',
    ui.t('applications.ticket.area'),
    ui.t('applications.ticket.alreadyOpenTitle'),
    ui.t('applications.ticket.alreadyOpenBody', { channel: ui.mention.channel(threadId) }),
  );
}

export function ticketCreatedView(ui: Kit, threadId: string): UiMessage {
  return reply(
    ui,
    'success',
    ui.t('applications.ticket.area'),
    ui.t('applications.ticket.createdTitle'),
    ui.t('applications.ticket.createdBody', { channel: ui.mention.channel(threadId) }),
  );
}

/** Posted in the ticket thread before it is archived. */
export function ticketClosedView(ui: Kit, settings: Settings, closerId: string): UiMessage {
  const by = ui.mention.user(closerId);
  const custom = customText(settings, 'discord_tickets_closed_message');
  const line = ui.t('applications.ticket.closedBody', { by });
  return ui.card({
    tone: 'denied',
    title: customText(settings, 'discord_tickets_closed_title') ?? ui.t('applications.ticket.closedTitle'),
    body: custom ? `${custom}\n${line}` : line,
  });
}

export function ticketDoneView(ui: Kit): UiMessage {
  return reply(ui, 'success', ui.t('applications.ticket.area'), ui.t('applications.ticket.doneTitle'), ui.t('applications.ticket.doneBody'));
}

/** The staff note in the archive channel: who opened it, who closed it, for how long. */
export function ticketArchiveView(
  ui: Kit,
  input: { ticketId: number; authorId: string; closerId: string; openForMs: number | null; threadUrl: string },
): UiMessage {
  const { t } = ui;
  const parts = [t('applications.ticket.archiveBody', { author: ui.mention.user(input.authorId), by: ui.mention.user(input.closerId) })];
  if (input.openForMs !== null) parts.push(t('applications.ticket.archiveDuration', { duration: durationText(t, input.openForMs) }));
  return ui.card({
    tone: 'denied',
    area: t('applications.ticket.area'),
    headerExtra: [`#${input.ticketId}`],
    title: t('applications.ticket.archiveTitle'),
    body: parts.join(' · '),
    actions: [ui.row(ui.linkButton(t('applications.ticket.open'), input.threadUrl))],
  });
}

// ── Opened on a member's behalf ─────────────────────────────────────────────

export type ForcedKind = 'application' | 'ticket';

export function forcedRefusedView(ui: Kit, reason: 'bot' | 'notMember', userId: string): UiMessage {
  return reply(ui, 'warning', ui.t('applications.panel.area'), ui.t(`applications.forced.${reason}`, { user: ui.mention.user(userId) }));
}

export function forcedAlreadyOpenView(ui: Kit, kind: ForcedKind, userId: string, channelId: string): UiMessage {
  const key = kind === 'application' ? 'applications.forced.alreadyApplication' : 'applications.forced.alreadyTicket';
  return reply(ui, 'info', ui.t('applications.panel.area'), ui.t(key, { user: ui.mention.user(userId), channel: ui.mention.channel(channelId) }));
}

export function forcedOpenedView(ui: Kit, kind: ForcedKind, userId: string, channelId: string): UiMessage {
  const user = ui.mention.user(userId);
  const channel = ui.mention.channel(channelId);
  return kind === 'application'
    ? reply(ui, 'success', ui.t('applications.panel.area'), ui.t('applications.forced.applicationTitle', { user }), ui.t('applications.forced.applicationBody', { channel }))
    : reply(ui, 'success', ui.t('applications.ticket.area'), ui.t('applications.forced.ticketTitle', { user }), ui.t('applications.forced.ticketBody', { channel }));
}

// ── Trials ──────────────────────────────────────────────────────────────────

/** Kill/death ratio with one decimal; with no deaths, the kills. */
function kd(kills: number, deaths: number): string {
  return (deaths > 0 ? kills / deaths : kills).toFixed(1);
}

/** The member's record during the trial, as lines. */
export function trialRecordLines(ui: Kit, trial: TrialView): string[] {
  const { t } = ui;
  const s = trial.stats;
  const lines = [
    t('applications.trials.record'),
    t('applications.trials.attendance', { attended: s.events_attended, events: s.events_total, rate: ui.num(s.attendance_rate, 0) }),
  ];
  if (s.fights > 0) {
    lines.push(t('applications.trials.fights', { fights: s.fights, kills: s.kills, deaths: s.deaths, kd: kd(s.kills, s.deaths) }));
    lines.push(t('applications.trials.fame', { kill: ui.num(s.kill_fame), death: ui.num(s.death_fame) }));
    if (s.avg_item_power) lines.push(t('applications.trials.ip', { ip: ui.num(s.avg_item_power, 0) }));
    if (s.last_fight_at) lines.push(t('applications.trials.lastFight', { when: ui.ts(s.last_fight_at, 'R') }));
  } else if (s.character) {
    lines.push(t('applications.trials.noFights', { character: ui.plain(s.character, 64) }));
  } else {
    lines.push(t('applications.trials.noCharacterFights'));
  }
  return lines;
}

export interface TrialCardIds {
  keep: string;
  /** The extension select; its values are day counts. */
  extend: string;
  remove: string;
}

/** Day counts offered by the extension select. */
export const EXTENSION_DAYS = [3, 7, 14, 30] as const;

/**
 * A trial with its record and the decision: Keep, Do not keep, and a select of extensions.
 * `notice` is the "trial over" post in the trials channel; otherwise the private card.
 */
export function trialCardView(
  ui: Kit,
  trial: TrialView,
  ids: TrialCardIds | null,
  options: { notice?: boolean; staffRoleId?: string | null } = {},
): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(trial.discord_id);
  const ends = ui.ts(trial.ends_at, 'R');
  const head = options.notice
    ? t('applications.trials.noticeBody', { user, ends })
    : t('applications.trials.cardBody', { started: ui.ts(trial.started_at, 'D'), ends });
  const ping = options.notice && options.staffRoleId ? options.staffRoleId : null;
  const actions =
    ids && trial.status === 'active'
      ? [
          ui.row(
            ui.button({ label: t('applications.trials.keep'), customId: ids.keep, tone: 'success' }),
            ui.button({ label: t('applications.trials.remove'), customId: ids.remove, tone: 'danger' }),
            ui.linkButton(t('applications.trials.site'), ui.deepLink('/admin/trials')),
          ),
          ui.selectRow({
            customId: ids.extend,
            placeholder: t('applications.trials.extend'),
            options: EXTENSION_DAYS.map((days) => ({ label: t('applications.trials.extendDays', { days }), value: String(days) })),
          }),
        ]
      : [];
  return ui.card({
    tone: options.notice ? 'warning' : 'brand',
    area: t('applications.trials.area'),
    headerExtra: [`#${trial.id}`],
    ping: ping ? ui.mention.role(ping) : undefined,
    titleLevel: options.notice ? 2 : 3,
    title: t(options.notice ? 'applications.trials.noticeTitle' : 'applications.trials.cardTitle', { user: ui.plain(trial.username, 64) }),
    body: [head, ...trialRecordLines(ui, trial)].join('\n'),
    blocks: [ui.separator()],
    actions,
    mentions: { users: [trial.discord_id], roles: ping ? [ping] : [] },
  });
}

/** `/application trials`: who is on trial, the soonest deadline first, and a select to open one. */
export function trialsListView(ui: Kit, trials: readonly TrialView[], pickId: string): UiMessage {
  const { t } = ui;
  const { shown, hidden } = ui.capOptions(trials, 10);
  const lines = shown.flatMap((trial) => [
    t(trial.overdue ? 'applications.trials.rowOverdue' : 'applications.trials.row', {
      user: ui.mention.user(trial.discord_id),
      character: trial.stats.character ? ui.plain(trial.stats.character, 64) : t('applications.trials.noCharacter'),
      ends: ui.ts(trial.ends_at, 'R'),
    }),
    t('applications.trials.stats', {
      attended: trial.stats.events_attended,
      events: trial.stats.events_total,
      rate: ui.num(trial.stats.attendance_rate, 0),
      fights: trial.stats.fights,
      kills: trial.stats.kills,
      deaths: trial.stats.deaths,
    }),
  ]);
  if (hidden > 0) lines.push(t('applications.trials.more', { count: hidden }));
  const options = ui.capOptions(trials).shown.map((trial) => ({
    label: trial.username,
    value: String(trial.id),
    ...(trial.stats.character ? { description: trial.stats.character } : {}),
  }));
  return ui.card({
    tone: 'brand',
    area: t('applications.trials.area'),
    compact: true,
    title: t('applications.trials.listTitle'),
    body: lines.length > 0 ? lines.join('\n') : t('applications.trials.empty'),
    actions: [
      ...(options.length > 0 ? [ui.selectRow({ customId: pickId, placeholder: t('applications.trials.pick'), options })] : []),
      ui.row(ui.linkButton(t('applications.trials.site'), ui.deepLink('/admin/trials'))),
    ],
  });
}

export type TrialOutcome = 'kept' | 'removed' | 'extended';

const TRIAL_OUTCOME_TITLE = {
  kept: 'applications.trials.keptTitle',
  removed: 'applications.trials.removedTitle',
  extended: 'applications.trials.extendedTitle',
} as const;

/** The card after a decision, in place of the buttons: who decided and what changed. */
export function trialDecidedView(ui: Kit, trial: TrialView, outcome: TrialOutcome, deciderId: string, rolesFailed: boolean): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(trial.discord_id);
  const by = ui.mention.user(deciderId);
  const body =
    outcome === 'extended'
      ? t('applications.trials.extendedBody', { ends: ui.ts(trial.ends_at, 'D'), by })
      : t(outcome === 'kept' ? 'applications.trials.keptBody' : 'applications.trials.removedBody', { by });
  return ui.card({
    tone: outcome === 'removed' ? 'denied' : 'success',
    area: t('applications.trials.area'),
    headerExtra: [`#${trial.id}`],
    title: t(TRIAL_OUTCOME_TITLE[outcome], { user: ui.plain(trial.username, 64) }),
    body: [body, ...trialRecordLines(ui, trial), ...(rolesFailed ? [t('applications.trials.rolesFailed', { user })] : [])].join('\n'),
  });
}

export function trialRemoveConfirmCopy(t: Translator, username: string): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('applications.trials.removeConfirm.title', { user: username }),
    body: t('applications.trials.removeConfirm.body'),
    confirmLabel: t('applications.trials.removeConfirm.button'),
  };
}
