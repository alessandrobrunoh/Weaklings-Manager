import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type { GuildSettingsView, LinkOutcome } from './api.js';
import { customText, statusRoleId } from './templates.js';

type Settings = Partial<GuildSettingsView>;

/** How an application ended. */
export type Outcome = 'accepted' | 'trial' | 'declined' | 'closed';

/** Field id of the character name in the application form (the legacy form used it too). */
export const CHARACTER_FIELD = 'ingame_name';

// ── Panel and announcement ──────────────────────────────────────────────────

export interface PanelIds {
  apply: string;
  ticket: string;
}

/** The public panel: what applications are, whether they are open, and the two buttons. */
export function panelView(ui: Kit, settings: Settings, ids: PanelIds): UiMessage {
  const { t } = ui;
  const open = settings.discord_applications_open === true;
  return ui.card({
    tone: 'brand',
    area: t('applications.panel.area'),
    title: customText(settings, 'discord_applications_panel_title') ?? t('applications.panel.title', { brand: ui.brand }),
    body: customText(settings, 'discord_applications_panel_message') ?? t('applications.panel.body'),
    blocks: [ui.separator(), ui.text(t(open ? 'applications.panel.open' : 'applications.panel.closed'))],
    actions: [
      ui.row(
        ui.button({ label: t('applications.panel.apply'), customId: ids.apply, tone: 'primary', disabled: !open }),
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
 * (`discord_applications_status_role_id`), or `@everyone` when none is set, as before.
 */
export function statusAnnouncementView(ui: Kit, settings: Settings): AnnouncementMessage {
  const { t } = ui;
  const open = settings.discord_applications_open === true;
  const roleId = statusRoleId(settings);
  const panelChannel = settings.discord_applications_channel_id ? ui.mention.channel(settings.discord_applications_channel_id) : null;
  const defaultBody = open
    ? panelChannel
      ? t('applications.status.openBody', { channel: panelChannel })
      : t('applications.status.openBodyNoChannel')
    : t('applications.status.closedBody');
  const body =
    customText(settings, open ? 'discord_applications_status_open_message' : 'discord_applications_status_closed_message', {
      channel: panelChannel ?? '',
    }) ?? defaultBody;
  const card = ui.card({
    tone: open ? 'success' : 'denied',
    ping: roleId ? ui.mention.role(roleId) : '@everyone',
    title: t(open ? 'applications.status.openTitle' : 'applications.status.closedTitle'),
    body,
    mentions: roleId ? { roles: [roleId] } : {},
  });
  return {
    ...card,
    allowedMentions: { ...card.allowedMentions, parse: roleId ? [] : ['everyone'] },
  };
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
  return ui.notice('info', {
    title: customText(settings, 'discord_applications_closed_title') ?? ui.t('applications.closedNotice.title'),
    body: customText(settings, 'discord_applications_closed_message') ?? ui.t('applications.closedNotice.body'),
  });
}

export function notSetUpView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('applications.notSetUp.title'), body: ui.t('applications.notSetUp.body') });
}

export function alreadyOpenView(ui: Kit, settings: Settings, channelId: string): UiMessage {
  const channel = ui.mention.channel(channelId);
  const custom = customText(settings, 'discord_applications_already_open_message', { channel });
  return ui.notice('info', {
    title: customText(settings, 'discord_applications_already_open_title') ?? ui.t('applications.alreadyOpen.title'),
    body: custom ? (custom.includes(channel) ? custom : `${custom}\n${channel}`) : ui.t('applications.alreadyOpen.body', { channel }),
  });
}

export function createdView(ui: Kit, channelId: string, reopened: boolean): UiMessage {
  const channel = ui.mention.channel(channelId);
  return reopened
    ? ui.notice('success', { title: ui.t('applications.reopened.title'), body: ui.t('applications.reopened.body', { channel }) })
    : ui.notice('success', { title: ui.t('applications.created.title'), body: ui.t('applications.created.body', { channel }) });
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
  const lines = [customText(input.settings, 'discord_applications_welcome_message', { user }) ?? t('applications.welcome.body')];
  if (input.reopened) lines.push(t('applications.welcome.reopened'));
  if (input.character) {
    const character = t('applications.welcome.character', { name: ui.plain(input.character, 64) });
    lines.push(input.link ? `${character} · ${t(LINK_KEY[input.link])}` : character);
  }
  return ui.card({
    tone: 'brand',
    area: t('applications.welcome.area', { id: input.applicationId }),
    ping: input.staffRoleId ? ui.mention.role(input.staffRoleId) : undefined,
    title: customText(input.settings, 'discord_applications_welcome_title', { user }) ?? t('applications.welcome.title', { user }),
    body: lines.join('\n'),
    actions: [
      ui.row(
        ui.button({ label: t('applications.welcome.manage'), customId: input.manageId }),
        ui.button({ label: t('applications.welcome.close'), customId: input.closeId }),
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
  return ui.card({
    tone: 'brand',
    title: customText(input.settings, 'discord_applications_manage_title') ?? t('applications.manage.title', { id: input.applicationId }),
    body: lines.join('\n'),
    actions: [
      ui.row(
        ui.button({ label: t('applications.manage.accept'), customId: input.acceptId, tone: 'success' }),
        ui.button({ label: t('applications.manage.trial'), customId: input.trialId, tone: 'primary' }),
        ui.button({ label: t('applications.manage.decline'), customId: input.declineId, tone: 'danger' }),
      ),
    ],
  });
}

export function declineConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('applications.declineConfirm.title', { id }),
    body: t('applications.declineConfirm.body'),
    confirmLabel: t('applications.declineConfirm.button'),
  };
}

export interface ResultInput {
  outcome: Outcome;
  applicantId: string;
  deciderId: string;
  /** Member role given on accept. */
  roleId?: string | null;
  /** End of the trial, for a trial accept. */
  trialUntil?: string | null;
  settings: Settings;
}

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
  let tone: 'success' | 'denied' | 'info';
  switch (input.outcome) {
    case 'accepted':
    case 'trial': {
      tone = 'success';
      const trial = input.outcome === 'trial' && until;
      title = customText(input.settings, 'discord_applications_accept_title', { user }) ??
        t(input.outcome === 'trial' ? 'applications.result.trialTitle' : 'applications.result.acceptedTitle');
      line = trial
        ? role
          ? t('applications.result.trialRole', { user, role, until, by })
          : t('applications.result.trial', { user, until, by })
        : role
          ? t('applications.result.acceptedRole', { user, role, by })
          : t('applications.result.accepted', { user, by });
      custom = customText(input.settings, 'discord_applications_accept_message', { user });
      break;
    }
    case 'declined':
      tone = 'denied';
      title = customText(input.settings, 'discord_applications_decline_title', { user }) ?? t('applications.result.declinedTitle');
      line = t('applications.result.declined', { by });
      custom = customText(input.settings, 'discord_applications_decline_message', { user });
      break;
    case 'closed':
      tone = 'info';
      title = customText(input.settings, 'discord_applications_close_title', { user }) ?? t('applications.result.closedTitle');
      line = t('applications.result.closed', { by });
      custom = customText(input.settings, 'discord_applications_close_message', { user });
      break;
  }
  return ui.card({
    tone,
    title,
    body: custom ? `${custom}\n${line}` : line,
    footer: customText(input.settings, 'discord_applications_result_message', { user }) ?? t('applications.result.footer'),
    mentions: { users: [input.applicantId] },
  });
}

const DECIDED_TITLE = {
  accepted: 'applications.decided.acceptedTitle',
  trial: 'applications.decided.trialTitle',
  declined: 'applications.decided.declinedTitle',
  closed: 'applications.decided.closedTitle',
} as const;

/** The private answer to whoever decided or closed. */
export function decidedView(
  ui: Kit,
  input: { outcome: Outcome; channelId: string; applicantId: string; rolesFailed: boolean },
): UiMessage {
  const lines = [ui.t('applications.decided.body', { channel: ui.mention.channel(input.channelId) })];
  if (input.rolesFailed) lines.push(ui.t('applications.decided.roleFailed', { user: ui.mention.user(input.applicantId) }));
  return ui.notice(input.rolesFailed ? 'warning' : 'success', { title: ui.t(DECIDED_TITLE[input.outcome]), body: lines.join('\n') });
}

/** A human duration: `3 hours`, `2 days`. */
export function durationText(t: Translator, ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return t.plural('applications.duration.minutes', minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t.plural('applications.duration.hours', hours);
  return t.plural('applications.duration.days', Math.round(hours / 24));
}

/** The staff note in the archive channel once an application ends. */
export function applicationArchiveView(
  ui: Kit,
  input: { applicationId: number; outcome: Outcome; applicantId: string; deciderId: string; threadUrl: string },
): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'denied',
    title: t('applications.archive.title', { id: input.applicationId, outcome: t(`applications.archive.outcome.${input.outcome}`) }),
    body: t('applications.archive.body', { author: ui.mention.user(input.applicantId), by: ui.mention.user(input.deciderId) }),
    actions: [ui.row(ui.linkButton(t('applications.archive.open'), input.threadUrl))],
  });
}

// ── Tickets ─────────────────────────────────────────────────────────────────

export function ticketWelcomeView(
  ui: Kit,
  input: { ticketId: number; authorId: string; staffRoleId: string | null; settings: Settings; closeId: string },
): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.authorId);
  return ui.card({
    tone: 'brand',
    area: t('applications.ticket.area', { id: input.ticketId }),
    ping: input.staffRoleId ? ui.mention.role(input.staffRoleId) : undefined,
    title: customText(input.settings, 'discord_tickets_welcome_title', { user }) ?? t('applications.ticket.title', { user }),
    body: customText(input.settings, 'discord_tickets_welcome_message', { user }) ?? t('applications.ticket.body'),
    actions: [ui.row(ui.button({ label: t('applications.ticket.close'), customId: input.closeId }))],
    mentions: { users: [input.authorId], roles: input.staffRoleId ? [input.staffRoleId] : [] },
  });
}

export function ticketAlreadyOpenView(ui: Kit, threadId: string): UiMessage {
  return ui.notice('info', {
    title: ui.t('applications.ticket.alreadyOpenTitle'),
    body: ui.t('applications.ticket.alreadyOpenBody', { channel: ui.mention.channel(threadId) }),
  });
}

export function ticketCreatedView(ui: Kit, threadId: string): UiMessage {
  return ui.notice('success', {
    title: ui.t('applications.ticket.createdTitle'),
    body: ui.t('applications.ticket.createdBody', { channel: ui.mention.channel(threadId) }),
  });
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
  return ui.notice('success', { title: ui.t('applications.ticket.doneTitle'), body: ui.t('applications.ticket.doneBody') });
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
    title: t('applications.ticket.archiveTitle', { id: input.ticketId }),
    body: parts.join(' · '),
    actions: [ui.row(ui.linkButton(t('applications.ticket.open'), input.threadUrl))],
  });
}

// ── /admin applications ─────────────────────────────────────────────────────

export function panelPostedView(ui: Kit, channelId: string): UiMessage {
  return ui.notice('success', {
    title: ui.t('applications.admin.postedTitle'),
    body: ui.t('applications.admin.postedBody', { channel: ui.mention.channel(channelId) }),
  });
}

export function noPanelChannelView(ui: Kit): UiMessage {
  return ui.notice('warning', {
    title: ui.t('applications.admin.noChannelTitle'),
    body: ui.t('applications.admin.noChannelBody'),
    actions: [ui.row(ui.openOnSite('/admin/applications'))],
  });
}

export function badPanelChannelView(ui: Kit): UiMessage {
  return ui.notice('warning', {
    title: ui.t('applications.admin.badChannelTitle'),
    body: ui.t('applications.admin.badChannelBody'),
    actions: [ui.row(ui.openOnSite('/admin/applications'))],
  });
}

export function toggledView(
  ui: Kit,
  input: { open: boolean; panelUpdated: boolean; statusChannelId: string | null },
): UiMessage {
  const { t } = ui;
  const lines = [
    t(input.panelUpdated ? 'applications.admin.panelUpdated' : 'applications.admin.noPanel'),
    input.statusChannelId
      ? t('applications.admin.announced', { channel: ui.mention.channel(input.statusChannelId) })
      : t('applications.admin.noAnnouncement'),
  ];
  return ui.notice('success', {
    title: t(input.open ? 'applications.admin.openedTitle' : 'applications.admin.closedTitle'),
    body: lines.join('\n'),
  });
}

export function unchangedView(ui: Kit, open: boolean): UiMessage {
  return ui.notice('info', {
    title: ui.t(open ? 'applications.admin.alreadyOpenTitle' : 'applications.admin.alreadyClosedTitle'),
    body: ui.t('applications.admin.alreadyBody'),
  });
}
