import type { Guild, Message } from 'discord.js';
import {
  bool,
  defineCommand,
  defineComponent,
  defineModule,
  int,
  member,
  ownerOr,
  perm,
  type BaseCtx,
  type ComponentCtx,
} from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import {
  activeApplication,
  activeTicket,
  closeApplication,
  closeTicket,
  createApplication,
  createTicket,
  decideApplication,
  latestApplication,
  linkCharacter,
  reopenApplication,
  settingsAsMember,
  updateSettingsAsMember,
  type ApplicationView,
  type GuildSettingsView,
} from './api.js';
import {
  applyAcceptRoles,
  archiveThread,
  channelUrl,
  createPrivateThread,
  disableButtons,
  fetchChannel,
  inPlace,
  isThread,
  parentChannel,
  postIn,
  reopenThread,
  threadName,
} from './discord.js';
import {
  CHARACTER_FIELD,
  alreadyOpenView,
  applicationArchiveView,
  applicationFormView,
  badPanelChannelView,
  closedNoticeView,
  createdView,
  decidedView,
  declineConfirmCopy,
  manageMenuView,
  noPanelChannelView,
  notSetUpView,
  panelPostedView,
  panelView,
  resultView,
  statusAnnouncementView,
  ticketAlreadyOpenView,
  ticketArchiveView,
  ticketClosedView,
  ticketCreatedView,
  ticketDoneView,
  ticketWelcomeView,
  toggledView,
  unchangedView,
  welcomeView,
  type AnnouncementMessage,
  type Outcome,
} from './view.js';

/**
 * The only permission that decides applications: accept, accept on trial, decline, and closing
 * someone else's application or ticket. The Discord staff role and Manage Server grant nothing.
 */
const MANAGE = perm('applications.manage');
/** Posting the panel and opening or closing applications write the server settings. */
const ADMIN = perm('admin.settings.manage');

/** The legacy id `{prefix}:{id}` (`application:manage:73`) as params. */
function legacyId(prefix: string): (customId: string) => { id: number } | undefined {
  const pattern = new RegExp(`^${prefix}:(\\d{1,15})$`);
  return (customId) => {
    const match = pattern.exec(customId);
    const id = match ? Number(match[1]) : 0;
    return id > 0 ? { id } : undefined;
  };
}

function serverOnly(ui: Kit): UiMessage {
  return ui.notice('info', { title: ui.t('common.serverOnly.title'), body: ui.t('common.serverOnly.body') });
}

/** The settings, or nothing when they cannot be read: only templates and optional ids come from it. */
async function settingsOrEmpty(ctx: BaseCtx): Promise<Partial<GuildSettingsView>> {
  return ctx.settings.read().catch(() => ({}));
}

/** The staff role to ping, when it still exists. */
async function staffRole(guild: Guild, roleId: string | null | undefined): Promise<string | null> {
  if (!roleId) return null;
  const role = await guild.roles.fetch(roleId).catch(() => null);
  return role ? role.id : null;
}

// ── Applications ────────────────────────────────────────────────────────────

/** The application form (legacy form id `application:create`). */
export const applicationForm = defineComponent({
  id: 'application:form',
  module: 'applications',
  kind: 'modal',
  params: {},
  access: member(),
  ackMode: 'reply',
  legacy: (customId) => (customId === 'application:create' ? {} : undefined),
  run: async (ctx) => submitApplication(ctx),
});

/** "Apply" on the panel (legacy `application:create`): opens the form while applications are open. */
export const applicationOpen = defineComponent({
  id: 'application:open',
  module: 'applications',
  kind: 'button',
  params: {},
  access: member(),
  ackMode: 'modal',
  legacy: (customId) => (customId === 'application:create' ? {} : undefined),
  run: async (ctx) => {
    const settings = await ctx.settings.read();
    if (settings.discord_applications_open !== true) return closedNoticeView(ctx.ui, settings);
    await ctx.showModal(applicationFormView(ctx.ui, applicationForm.encode({})));
  },
});

/** Accept, or accept on trial, from the decision menu (legacy `application:accept|accept_trial:{id}`). */
export const applicationAccept = defineComponent({
  id: 'application:accept',
  module: 'applications',
  kind: 'button',
  params: { id: int(), trial: bool() },
  access: MANAGE,
  ackMode: 'update',
  legacy: (customId) => {
    const plain = legacyId('application:accept')(customId);
    if (plain) return { id: plain.id, trial: false };
    const trial = legacyId('application:accept_trial')(customId);
    return trial ? { id: trial.id, trial: true } : undefined;
  },
  run: async (ctx, { id, trial }) => finish(ctx, await decideApplication(ctx.api, id, trial ? 'trial' : 'accept'), trial ? 'trial' : 'accepted'),
});

/** Decline from the decision menu, after a confirmation (legacy `application:decline:{id}`). */
export const applicationDecline = defineComponent({
  id: 'application:decline',
  module: 'applications',
  kind: 'button',
  params: { id: int() },
  access: MANAGE,
  ackMode: 'update',
  confirm: { render: (ctx, { id }) => declineConfirmCopy(ctx.t, id) },
  legacy: legacyId('application:decline'),
  run: async (ctx, { id }) => finish(ctx, await decideApplication(ctx.api, id, 'decline'), 'declined'),
});

/** "Manage" in the thread: the private decision menu (legacy `application:manage:{id}`). */
export const applicationManage = defineComponent({
  id: 'application:manage',
  module: 'applications',
  kind: 'button',
  params: { id: int() },
  access: MANAGE,
  ackMode: 'reply',
  legacy: legacyId('application:manage'),
  run: async (ctx, { id }) =>
    manageMenuView(ctx.ui, {
      applicationId: id,
      sentAt: ctx.message?.createdTimestamp ?? null,
      settings: await settingsOrEmpty(ctx),
      acceptId: applicationAccept.encode({ id, trial: false }),
      trialId: applicationAccept.encode({ id, trial: true }),
      declineId: applicationDecline.encode({ id }),
    }),
});

/** "Close" in the thread: the applicant, or `applications.manage` (legacy `application:close:{id}`). */
export const applicationClose = defineComponent({
  id: 'application:close',
  module: 'applications',
  kind: 'button',
  params: { id: int() },
  access: ownerOr<{ id: number }>('applications.manage', async ({ api, params }) => {
    const active = await activeApplication(api).catch(() => null);
    return { allowed: Boolean(active && active.id === params.id) };
  }),
  ackMode: 'reply',
  legacy: legacyId('application:close'),
  run: async (ctx, { id }) => finish(ctx, await closeApplication(ctx.api, id), 'closed'),
});

/** Button ids of an application's thread messages, legacy and current. */
function applicationButtonIds(id: number): Set<string> {
  return new Set([
    `application:manage:${id}`,
    `application:close:${id}`,
    applicationManage.encode({ id }),
    applicationClose.encode({ id }),
  ]);
}

/**
 * Opens the applicant's thread, or brings their archived one back. A returning member gets the
 * same thread, so the staff reading it still has every earlier message and decision.
 */
async function submitApplication(ctx: ComponentCtx): Promise<UiMessage> {
  const guild = ctx.guild;
  if (!guild) return serverOnly(ctx.ui);
  const settings = await ctx.settings.read();
  if (settings.discord_applications_open !== true) return closedNoticeView(ctx.ui, settings);
  const parent = await parentChannel(guild, settings.discord_applications_channel_id);
  if (!parent) return notSetUpView(ctx.ui);
  const staffRoleId = await staffRole(guild, settings.discord_applications_manage_role_id);

  const active = await activeApplication(ctx.api);
  if (active) {
    if (await fetchChannel(guild, active.channel_id)) return alreadyOpenView(ctx.ui, settings, active.channel_id);
    // The thread was deleted by hand: release the row so the member can apply again.
    await closeApplication(ctx.api, active.id).catch(() => undefined);
  }

  const character = ctx.fields?.getTextInputValue(CHARACTER_FIELD).trim() || null;
  const latest = await latestApplication(ctx.api);
  const previous = latest && latest.status !== 'open' ? await fetchChannel(guild, latest.channel_id) : null;

  let application: ApplicationView;
  let thread;
  const reopened = Boolean(latest && isThread(previous));
  if (latest && isThread(previous)) {
    application = await reopenApplication(ctx.api, latest.id, character);
    thread = previous;
    await reopenThread(thread, guild, ctx.user.id, staffRoleId);
  } else {
    thread = await createPrivateThread(parent, guild, {
      name: threadName(ctx.tPublic('applications.threadName'), ctx.user.username, ctx.user.id),
      memberId: ctx.user.id,
      staffRoleId,
      reason: `Application opened by ${ctx.user.username}`,
    });
    try {
      application = await createApplication(ctx.api, { channel_id: thread.id, username: ctx.user.username, ingame_name: character });
    } catch (error) {
      await thread.delete('The application could not be saved').catch(() => undefined);
      throw error;
    }
  }

  // Linking comes after the application exists: a character that cannot be found must not cost
  // the member their application. The welcome message says what happened.
  const link = character ? await linkCharacter(ctx.api, character) : null;
  await thread.send(
    welcomeView(ctx.uiPublic, {
      applicationId: application.id,
      applicantId: ctx.user.id,
      character: application.ingame_name ?? character,
      link,
      reopened,
      staffRoleId,
      settings,
      manageId: applicationManage.encode({ id: application.id }),
      closeId: applicationClose.encode({ id: application.id }),
    }),
  );
  return createdView(ctx.ui, thread.id, reopened);
}

/**
 * After the backend recorded the outcome: roles on accept, the outcome in the thread, the thread's
 * buttons disabled, a note in the archive channel, the thread archived. The Discord steps are
 * best effort; the decision is already saved.
 */
async function finish(ctx: ComponentCtx, application: ApplicationView, outcome: Outcome): Promise<UiMessage> {
  const guild = ctx.guild;
  const settings = await settingsOrEmpty(ctx);
  let rolesFailed = false;
  if (guild && (outcome === 'accepted' || outcome === 'trial')) {
    rolesFailed = !(await applyAcceptRoles(guild, application.user_discord_id, {
      remove: settings.discord_auto_role_id ?? null,
      add: [application.default_role_discord_id, application.trial_role_discord_id],
    }));
  }
  if (guild) {
    const channel = await fetchChannel(guild, application.channel_id);
    if (channel && channel.isTextBased() && 'send' in channel) {
      // Posting first also wakes a thread Discord auto-archived, so its messages can be edited.
      await channel
        .send(
          resultView(ctx.uiPublic, {
            outcome,
            applicantId: application.user_discord_id,
            deciderId: ctx.user.id,
            roleId: application.default_role_discord_id,
            trialUntil: application.trial_ends_at,
            settings,
          }),
        )
        .catch(() => undefined);
      const ids = applicationButtonIds(application.id);
      await disableButtons(channel, (customId) => ids.has(customId));
      if (isThread(channel)) {
        await archiveThread(channel, 'Application resolved');
      } else if ('permissionOverwrites' in channel) {
        // Applications opened before threads live in their own channel: hide it from the
        // applicant and move it to the archive category.
        await channel.permissionOverwrites.edit(application.user_discord_id, { ViewChannel: false }).catch(() => undefined);
        const archiveCategory = settings.discord_applications_archive_category_id;
        if (archiveCategory && 'setParent' in channel) {
          await channel.setParent(archiveCategory, { lockPermissions: false }).catch(() => undefined);
        }
      }
    }
    await postIn(
      guild,
      settings.discord_tickets_archive_channel_id,
      applicationArchiveView(ctx.uiPublic, {
        applicationId: application.id,
        outcome,
        applicantId: application.user_discord_id,
        deciderId: ctx.user.id,
        threadUrl: channelUrl(guild.id, application.channel_id),
      }),
    );
  }
  return decidedView(ctx.ui, { outcome, channelId: application.channel_id, applicantId: application.user_discord_id, rolesFailed });
}

// ── Tickets ─────────────────────────────────────────────────────────────────

/** "Close ticket": its author, or `applications.manage` (legacy `ticket:close:{id}`). */
export const ticketClose = defineComponent({
  id: 'ticket:close',
  module: 'applications',
  kind: 'button',
  params: { id: int() },
  access: ownerOr<{ id: number }>('applications.manage', async ({ api, params }) => {
    const active = await activeTicket(api).catch(() => null);
    return { allowed: Boolean(active && active.id === params.id) };
  }),
  ackMode: 'reply',
  legacy: legacyId('ticket:close'),
  run: async (ctx, { id }) => {
    const ticket = await closeTicket(ctx.api, id);
    const guild = ctx.guild;
    if (guild) {
      const settings = await settingsOrEmpty(ctx);
      const thread = await fetchChannel(guild, ticket.thread_id);
      if (isThread(thread)) {
        await thread.send(ticketClosedView(ctx.uiPublic, settings, ctx.user.id)).catch(() => undefined);
        const ids = new Set([`ticket:close:${id}`, ticketClose.encode({ id })]);
        await disableButtons(thread, (customId) => ids.has(customId));
      }
      await postIn(
        guild,
        settings.discord_tickets_archive_channel_id,
        ticketArchiveView(ctx.uiPublic, {
          ticketId: ticket.id,
          authorId: ticket.user_discord_id,
          closerId: ctx.user.id,
          openForMs: isThread(thread) && thread.createdTimestamp ? Date.now() - thread.createdTimestamp : null,
          threadUrl: channelUrl(guild.id, ticket.thread_id),
        }),
      );
      if (isThread(thread)) await archiveThread(thread, 'Ticket closed');
    }
    return ticketDoneView(ctx.ui);
  },
});

/** "Open a ticket" on the panel (legacy `ticket:create`). */
export const ticketOpen = defineComponent({
  id: 'ticket:open',
  module: 'applications',
  kind: 'button',
  params: {},
  access: member(),
  ackMode: 'reply',
  legacy: (customId) => (customId === 'ticket:create' ? {} : undefined),
  run: async (ctx) => {
    const guild = ctx.guild;
    if (!guild) return serverOnly(ctx.ui);
    const settings = await ctx.settings.read();
    const parent = await parentChannel(guild, settings.discord_applications_channel_id);
    if (!parent) return notSetUpView(ctx.ui);

    const active = await activeTicket(ctx.api);
    if (active) {
      if (isThread(await fetchChannel(guild, active.thread_id))) return ticketAlreadyOpenView(ctx.ui, active.thread_id);
      // The thread was deleted by hand: release the row before opening a new one.
      await closeTicket(ctx.api, active.id).catch(() => undefined);
    }

    const staffRoleId = await staffRole(guild, settings.discord_applications_manage_role_id);
    const thread = await createPrivateThread(parent, guild, {
      name: threadName('ticket', ctx.user.username, ctx.user.id),
      memberId: ctx.user.id,
      staffRoleId,
      reason: `Support ticket opened by ${ctx.user.username}`,
    });
    let ticket;
    try {
      ticket = await createTicket(ctx.api, { thread_id: thread.id, username: ctx.user.username });
    } catch (error) {
      await thread.delete('The ticket could not be saved').catch(() => undefined);
      throw error;
    }
    await thread.send(
      ticketWelcomeView(ctx.uiPublic, {
        ticketId: ticket.id,
        authorId: ctx.user.id,
        staffRoleId,
        settings,
        closeId: ticketClose.encode({ id: ticket.id }),
      }),
    );
    return ticketCreatedView(ctx.ui, thread.id);
  },
});

// ── Public messages (also posted by the poller) ─────────────────────────────

/** The applications panel for these settings. */
export function applicationsPanelMessage(ui: Kit, settings: Partial<GuildSettingsView>): UiMessage {
  return panelView(ui, settings, { apply: applicationOpen.encode({}), ticket: ticketOpen.encode({}) });
}

/** The "applications open / closed" announcement for these settings. */
export function applicationsStatusMessage(ui: Kit, settings: Partial<GuildSettingsView>): AnnouncementMessage {
  return statusAnnouncementView(ui, settings);
}

// ── /admin applications ─────────────────────────────────────────────────────

/** Edits the posted panel in place; `false` when there is none to edit. */
async function refreshPanel(ctx: BaseCtx, settings: GuildSettingsView): Promise<boolean> {
  const guild = ctx.guild;
  const messageId = settings.discord_applications_panel_message_id;
  if (!guild || !messageId) return false;
  const channel = await fetchChannel(guild, settings.discord_applications_channel_id);
  if (!channel || !channel.isTextBased() || !('messages' in channel)) return false;
  try {
    const message: Message = await channel.messages.fetch(messageId);
    await message.edit(inPlace(applicationsPanelMessage(ctx.uiPublic, settings)));
    return true;
  } catch {
    return false;
  }
}

async function setOpen(ctx: BaseCtx, open: boolean): Promise<UiMessage> {
  const current = await settingsAsMember(ctx.api);
  if (current.discord_applications_open === open) return unchangedView(ctx.ui, open);
  const updated = await updateSettingsAsMember(ctx.api, { discord_applications_open: open });
  ctx.settings.forget();
  const settings: GuildSettingsView = { ...current, ...updated, discord_applications_open: open };
  // The poller announces the change; the panel is updated now so the admin sees it at once.
  const panelUpdated = await refreshPanel(ctx, settings);
  return toggledView(ctx.ui, { open, panelUpdated, statusChannelId: settings.discord_applications_status_channel_id ?? null });
}

export const adminCommand = defineCommand({
  name: 'admin',
  module: 'applications',
  description: 'applications.command.description',
  groups: { applications: 'applications.command.group' },
  subcommands: {
    'applications panel': {
      description: 'applications.panelCommand.description',
      access: ADMIN,
      run: async (ctx) => {
        // Read as the member: nothing is posted unless the backend lets them change the settings.
        const settings = await settingsAsMember(ctx.api);
        const channelId = settings.discord_applications_channel_id;
        if (!channelId) return noPanelChannelView(ctx.ui);
        const guild = ctx.guild;
        if (!guild) return serverOnly(ctx.ui);
        const channel = await fetchChannel(guild, channelId);
        if (!channel || isThread(channel) || !channel.isTextBased() || !('send' in channel)) return badPanelChannelView(ctx.ui);
        const posted = await channel.send(applicationsPanelMessage(ctx.uiPublic, settings));
        try {
          await updateSettingsAsMember(ctx.api, { discord_applications_panel_message_id: posted.id });
        } catch (error) {
          // A panel the bot cannot find again would never update: take it back down.
          await posted.delete().catch(() => undefined);
          throw error;
        }
        ctx.settings.forget();
        return panelPostedView(ctx.ui, channelId);
      },
    },
    'applications open': {
      description: 'applications.openCommand.description',
      access: ADMIN,
      run: (ctx) => setOpen(ctx, true),
    },
    'applications close': {
      description: 'applications.closeCommand.description',
      access: ADMIN,
      run: (ctx) => setOpen(ctx, false),
    },
  },
});

export const applicationsModule = defineModule({
  key: 'applications',
  commands: [adminCommand],
  components: [
    applicationOpen,
    applicationForm,
    applicationManage,
    applicationAccept,
    applicationDecline,
    applicationClose,
    ticketOpen,
    ticketClose,
  ],
});
