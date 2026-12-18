import type { Guild, GuildBasedChannel, Message, User } from 'discord.js';
import {
  ApiError,
  bool,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  member,
  oneOf,
  ownerOr,
  perm,
  snowflake,
  type BaseCtx,
  type CommandCtx,
  type ComponentCtx,
} from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import {
  activeApplication,
  activeApplicationOf,
  activeTicket,
  activeTicketOf,
  closeApplication,
  closeTicket,
  createApplication,
  createApplicationFor,
  createTicket,
  createTicketFor,
  decideApplication,
  decideTrial,
  extendTrial,
  getTrial,
  latestApplication,
  linkCharacter,
  listTrials,
  reopenApplication,
  settingsAsMember,
  updateSettingsAsMember,
  type ApplicationView,
  type GuildSettingsView,
  type TicketView,
  type TrialDecisionView,
  type TrialView,
} from './api.js';
import { avatarIcon, brandColors, drawApplicationBanner, withBanner, type BannerKind } from './banner.js';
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
  removeRoles,
  reopenThread,
  threadName,
} from './discord.js';
import {
  CHARACTER_FIELD,
  adminPanelView,
  alreadyOpenView,
  applicationArchiveView,
  applicationFormView,
  closedNoticeView,
  createdView,
  decidedView,
  declineConfirmCopy,
  forcedAlreadyOpenView,
  forcedOpenedView,
  forcedRefusedView,
  manageMenuView,
  notSetUpView,
  panelView,
  resultView,
  rolesFixedView,
  statusAnnouncementView,
  threadClosedNoteView,
  threadClosedView,
  ticketAlreadyOpenView,
  ticketArchiveView,
  ticketClosedView,
  ticketCreatedView,
  ticketDoneView,
  ticketWelcomeView,
  trialCardView,
  trialDecidedView,
  trialRemoveConfirmCopy,
  trialsListView,
  welcomeView,
  type AnnouncementMessage,
  type Outcome,
  type TrialOutcome,
} from './view.js';

/**
 * The only permission that decides applications: accept, accept on trial, decline, and closing
 * someone else's application or ticket. The Discord staff role and Manage Server grant nothing.
 */
const MANAGE = perm('applications.manage');
/** The admin panel (posting the panel, opening or closing applications) writes the server settings. */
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

/** A member's Discord user from the cache, for their avatar on a banner; `null` when not cached. */
function cachedUser(guild: Guild, userId: string): User | null {
  return guild.members?.cache?.get(userId)?.user ?? null;
}

/** `0` in a role param means "no role". */
const NO_ROLE = '0';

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

/**
 * "Retry" after Discord refused the roles of an accepted applicant: gives them again. The decision
 * is already saved, so nothing is asked of the backend; the member role and the trial role ride in
 * the custom id (`0` for none).
 */
export const applicationRoles = defineComponent({
  id: 'application:roles',
  module: 'applications',
  kind: 'button',
  params: { id: int(), user: snowflake(), role: snowflake(), trial: snowflake() },
  access: MANAGE,
  ackMode: 'update',
  run: async (ctx, { id, user, role, trial }): Promise<UiMessage> => {
    const guild = ctx.guild;
    if (!guild) return serverOnly(ctx.ui);
    const settings = await settingsOrEmpty(ctx);
    const ok = await applyAcceptRoles(guild, user, {
      remove: settings.discord_auto_role_id ?? null,
      add: [role, trial].filter((roleId) => roleId !== NO_ROLE),
    });
    if (ok) return rolesFixedView(ctx.ui, id, user);
    return decidedView(ctx.ui, {
      applicationId: id,
      outcome: trial !== NO_ROLE ? 'trial' : 'accepted',
      channelId: '',
      applicantId: user,
      rolesFailed: true,
      retryId: applicationRoles.encode({ id, user, role, trial }),
    });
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
  const applicant = cachedUser(guild, ctx.user.id);
  await thread.send(await applicationWelcome(ctx, settings, application, { applicant, applicantId: ctx.user.id, character, link, reopened, staffRoleId }));
  return createdView(ctx.ui, thread.id, reopened);
}

/** The welcome of an application thread, with its banner when it can be drawn. */
async function applicationWelcome(
  ctx: BaseCtx,
  settings: Partial<GuildSettingsView>,
  application: ApplicationView,
  input: {
    applicant: User | null;
    applicantId: string;
    character: string | null;
    link: Awaited<ReturnType<typeof linkCharacter>> | null;
    reopened: boolean;
    staffRoleId: string | null;
    openedBy?: string | null;
  },
): Promise<UiMessage> {
  const name = application.ingame_name ?? input.character ?? input.applicant?.globalName ?? application.username;
  const banner = await threadBanner(ctx, settings, 'application', name, input.applicant);
  return withBanner(
    welcomeView(ctx.uiPublic, {
      applicationId: application.id,
      applicantId: input.applicantId,
      character: application.ingame_name ?? input.character,
      link: input.link,
      reopened: input.reopened,
      staffRoleId: input.staffRoleId,
      settings,
      manageId: applicationManage.encode({ id: application.id }),
      closeId: applicationClose.encode({ id: application.id }),
      banner: banner?.block ?? null,
      openedBy: input.openedBy ?? null,
    }),
    banner,
  );
}

/** The banner of an application or ticket thread, in the server's language; `null` when it fails. */
async function threadBanner(
  ctx: BaseCtx,
  settings: Partial<GuildSettingsView>,
  kind: BannerKind,
  name: string,
  applicant: User | null,
): ReturnType<typeof drawApplicationBanner> {
  let icon = applicant ? avatarIcon(applicant) : null;
  if (!icon && ctx.guild?.icon) {
    const url = ctx.guild.iconURL({ extension: 'png', size: 256, forceStatic: true });
    icon = url ? { key: `${ctx.guild.id}:${ctx.guild.icon}`, url } : null;
  }
  return drawApplicationBanner(ctx.uiPublic, {
    kind,
    name,
    at: new Date(),
    timezone: settings.discord_event_timezone || 'UTC',
    colors: await brandColors(ctx.api),
    icon,
  });
}

/**
 * After the backend recorded the outcome: roles on accept, the outcome in the thread, the
 * thread's buttons disabled and a note in the archive channel. A decision leaves the thread open
 * with "Close thread" on the outcome, so the staff can still talk to the member and closes it as
 * a second step ({@link applicationCloseThread}). An application its applicant closed is archived
 * at once. The Discord steps are best effort; the decision is already saved.
 */
async function finish(ctx: ComponentCtx, application: ApplicationView, outcome: Outcome): Promise<UiMessage> {
  const guild = ctx.guild;
  const settings = await settingsOrEmpty(ctx);
  let rolesFailed = false;
  const accepted = outcome === 'accepted' || outcome === 'trial';
  if (guild && accepted) {
    rolesFailed = !(await applyAcceptRoles(guild, application.user_discord_id, {
      remove: settings.discord_auto_role_id ?? null,
      add: [application.default_role_discord_id, application.trial_role_discord_id],
    }));
  }
  if (guild) {
    const channel = await fetchChannel(guild, application.channel_id);
    if (channel && channel.isTextBased() && 'send' in channel) {
      const decided = outcome !== 'closed';
      const applicant = accepted
        ? await guild.members
            .fetch(application.user_discord_id)
            .then((m) => m.user ?? null)
            .catch(() => null)
        : null;
      const banner = accepted
        ? await threadBanner(ctx, settings, outcome, application.ingame_name ?? applicant?.globalName ?? application.username, applicant)
        : null;
      // Posting first also wakes a thread Discord auto-archived, so its messages can be edited.
      await channel
        .send(
          withBanner(
            resultView(ctx.uiPublic, {
              applicationId: application.id,
              outcome,
              applicantId: application.user_discord_id,
              deciderId: ctx.user.id,
              roleId: application.default_role_discord_id,
              trialUntil: application.trial_ends_at,
              settings,
              banner: banner?.block ?? null,
              closeThreadId: decided
                ? applicationCloseThread.encode({ id: application.id, user: application.user_discord_id, outcome })
                : null,
            }),
            banner,
          ),
        )
        .catch(() => undefined);
      const ids = applicationButtonIds(application.id);
      await disableButtons(channel, (customId) => ids.has(customId));
      if (!decided) await archiveApplicationChannel(channel, application.user_discord_id, settings);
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
  return decidedView(ctx.ui, {
    applicationId: application.id,
    outcome,
    channelId: application.channel_id,
    applicantId: application.user_discord_id,
    rolesFailed,
    threadUrl: guild ? channelUrl(guild.id, application.channel_id) : null,
    retryId: rolesFailed
      ? applicationRoles.encode({
          id: application.id,
          user: application.user_discord_id,
          role: application.default_role_discord_id || NO_ROLE,
          trial: application.trial_role_discord_id || NO_ROLE,
        })
      : null,
  });
}

/**
 * Archives an application's thread. Applications opened before threads live in their own channel:
 * that one is hidden from the applicant and moved to the archive category.
 */
async function archiveApplicationChannel(
  channel: GuildBasedChannel,
  applicantId: string,
  settings: Partial<GuildSettingsView>,
): Promise<void> {
  if (isThread(channel)) {
    await archiveThread(channel, 'Application resolved');
  } else if ('permissionOverwrites' in channel) {
    await channel.permissionOverwrites.edit(applicantId, { ViewChannel: false }).catch(() => undefined);
    const archiveCategory = settings.discord_applications_archive_category_id;
    if (archiveCategory && 'setParent' in channel) {
      await channel.setParent(archiveCategory, { lockPermissions: false }).catch(() => undefined);
    }
  }
}

/**
 * "Close thread" on a decided application's outcome: the second step after accepting, accepting
 * on trial or declining. Disables the button, says who closed it and archives the thread.
 */
export const applicationCloseThread = defineComponent({
  id: 'application:close-thread',
  module: 'applications',
  kind: 'button',
  params: { id: int(), user: snowflake(), outcome: oneOf(['accepted', 'trial', 'declined'] as const) },
  access: MANAGE,
  ackMode: 'reply',
  run: async (ctx, { id, user, outcome }) => {
    const guild = ctx.guild;
    if (!guild) return serverOnly(ctx.ui);
    const settings = await settingsOrEmpty(ctx);
    const channel = ctx.channel ? await fetchChannel(guild, ctx.channel.id) : null;
    if (channel && channel.isTextBased() && 'send' in channel) {
      const own = applicationCloseThread.encode({ id, user, outcome });
      await disableButtons(channel, (customId) => customId === own);
      await channel.send(threadClosedNoteView(ctx.uiPublic, ctx.user.id)).catch(() => undefined);
      await archiveApplicationChannel(channel, user, settings);
    }
    return threadClosedView(ctx.ui, id);
  },
});

// ── Opened on a member's behalf ─────────────────────────────────────────────

/** The member a staff command names, refused when it is a bot or not in the server. */
async function targetMember(ctx: CommandCtx): Promise<{ user: User } | { refused: UiMessage }> {
  const user = ctx.options!.getUser('user', true);
  if (user.bot) return { refused: forcedRefusedView(ctx.ui, 'bot', user.id) };
  const inServer = ctx.guild ? await ctx.guild.members.fetch(user.id).catch(() => null) : null;
  if (!inServer) return { refused: forcedRefusedView(ctx.ui, 'notMember', user.id) };
  return { user };
}

/**
 * `/application force`: opens an application for a member as if they had pressed Apply, also
 * while applications are closed. The thread, the welcome and the character link are the member's
 * own; the welcome says who opened it.
 */
async function forceApplication(ctx: BaseCtx, user: User, character: string | null): Promise<UiMessage> {
  const guild = ctx.guild;
  if (!guild) return serverOnly(ctx.ui);
  const settings = await ctx.settings.read();
  const parent = await parentChannel(guild, settings.discord_applications_channel_id);
  if (!parent) return notSetUpView(ctx.ui);

  const active = await activeApplicationOf(ctx.api, user.id);
  if (active) {
    if (await fetchChannel(guild, active.channel_id)) return forcedAlreadyOpenView(ctx.ui, 'application', user.id, active.channel_id);
    await closeApplication(ctx.api, active.id).catch(() => undefined);
  }

  const staffRoleId = await staffRole(guild, settings.discord_applications_manage_role_id);
  const thread = await createPrivateThread(parent, guild, {
    name: threadName(ctx.tPublic('applications.threadName'), user.username, user.id),
    memberId: user.id,
    staffRoleId,
    reason: `Application opened for ${user.username} by ${ctx.user.username}`,
  });
  let application: ApplicationView;
  try {
    application = await createApplicationFor(ctx.api, user.id, { channel_id: thread.id, username: user.username, ingame_name: character });
  } catch (error) {
    await thread.delete('The application could not be saved').catch(() => undefined);
    if (error instanceof ApiError && error.status === 409) {
      const open = await activeApplicationOf(ctx.api, user.id).catch(() => null);
      if (open) return forcedAlreadyOpenView(ctx.ui, 'application', user.id, open.channel_id);
    }
    throw error;
  }
  // The link is the member's: an officer's own account must not be linked to their character.
  // Officers link it from the member card when the welcome says it is not linked.
  await thread.send(
    await applicationWelcome(ctx, settings, application, {
      applicant: user,
      applicantId: user.id,
      character,
      link: null,
      reopened: false,
      staffRoleId,
      openedBy: ctx.user.id,
    }),
  );
  return forcedOpenedView(ctx.ui, 'application', user.id, thread.id);
}

/** `/application ticket`: opens a support ticket for a member. */
async function forceTicket(ctx: BaseCtx, user: User): Promise<UiMessage> {
  const guild = ctx.guild;
  if (!guild) return serverOnly(ctx.ui);
  const settings = await ctx.settings.read();
  const parent = await parentChannel(guild, settings.discord_applications_channel_id);
  if (!parent) return notSetUpView(ctx.ui);

  const active = await activeTicketOf(ctx.api, user.id);
  if (active) {
    if (isThread(await fetchChannel(guild, active.thread_id))) return forcedAlreadyOpenView(ctx.ui, 'ticket', user.id, active.thread_id);
    await closeTicket(ctx.api, active.id).catch(() => undefined);
  }

  const staffRoleId = await staffRole(guild, settings.discord_applications_manage_role_id);
  const thread = await createPrivateThread(parent, guild, {
    name: threadName('ticket', user.username, user.id),
    memberId: user.id,
    staffRoleId,
    reason: `Support ticket opened for ${user.username} by ${ctx.user.username}`,
  });
  let ticket: TicketView;
  try {
    ticket = await createTicketFor(ctx.api, user.id, { thread_id: thread.id, username: user.username });
  } catch (error) {
    await thread.delete('The ticket could not be saved').catch(() => undefined);
    throw error;
  }
  await thread.send(await ticketWelcome(ctx, settings, ticket, { author: user, staffRoleId, openedBy: ctx.user.id }));
  return forcedOpenedView(ctx.ui, 'ticket', user.id, thread.id);
}

/** The welcome of a ticket thread, with its banner when it can be drawn. */
async function ticketWelcome(
  ctx: BaseCtx,
  settings: Partial<GuildSettingsView>,
  ticket: TicketView,
  input: { author: User | null; authorId?: string; staffRoleId: string | null; openedBy?: string | null },
): Promise<UiMessage> {
  const authorId = input.author?.id ?? input.authorId ?? ticket.user_discord_id;
  const banner = await threadBanner(ctx, settings, 'ticket', input.author?.globalName ?? ticket.username, input.author);
  return withBanner(
    ticketWelcomeView(ctx.uiPublic, {
      ticketId: ticket.id,
      authorId,
      staffRoleId: input.staffRoleId,
      settings,
      closeId: ticketClose.encode({ id: ticket.id }),
      banner: banner?.block ?? null,
      openedBy: input.openedBy ?? null,
    }),
    banner,
  );
}

// ── Trials ──────────────────────────────────────────────────────────────────

/** The decision buttons of a trial card. */
function trialIds(trial: TrialView) {
  return {
    keep: trialKeep.encode({ id: trial.id }),
    remove: trialRemove.encode({ id: trial.id, user: trial.discord_id }),
    extend: trialExtend.encode({ id: trial.id }),
  };
}

/**
 * The "trial over" notice the poller posts in the trials channel: the member's record and the
 * decision buttons, pinging the applications staff role when one is set.
 */
export function trialNoticeMessage(ui: Kit, trial: TrialView, staffRoleId: string | null): UiMessage {
  return trialCardView(ui, trial, trialIds(trial), { notice: true, staffRoleId });
}

/**
 * Applies a decision on Discord when the backend could not (no bot token there) and answers with
 * the decided card. The roles: the trial role on keep; the trial and member roles on remove.
 */
async function trialDecided(ctx: ComponentCtx, decision: TrialDecisionView, outcome: TrialOutcome): Promise<UiMessage> {
  let rolesFailed = false;
  if (!decision.roles_updated && outcome !== 'extended' && ctx.guild) {
    const roles = outcome === 'kept' ? [decision.trial_role_discord_id] : [decision.trial_role_discord_id, decision.member_role_discord_id];
    rolesFailed = !(await removeRoles(ctx.guild, decision.trial.discord_id, roles, outcome === 'kept' ? 'Trial passed' : 'Trial not passed'));
  }
  // The notice is public, so the decided card is in the server's language.
  return trialDecidedView(ctx.uiPublic, decision.trial, outcome, ctx.user.id, rolesFailed);
}

/** "Keep" on a trial card. */
export const trialKeep = defineComponent({
  id: 'trial:keep',
  module: 'applications',
  kind: 'button',
  params: { id: int() },
  access: MANAGE,
  ackMode: 'update',
  run: async (ctx, { id }) => trialDecided(ctx, await decideTrial(ctx.api, id, 'keep'), 'kept'),
});

/** "Do not keep" on a trial card, after a confirmation. */
export const trialRemove = defineComponent({
  id: 'trial:remove',
  module: 'applications',
  kind: 'button',
  params: { id: int(), user: snowflake() },
  access: MANAGE,
  ackMode: 'update',
  confirm: { render: (ctx, { user }) => trialRemoveConfirmCopy(ctx.t, `<@${user}>`) },
  run: async (ctx, { id }) => trialDecided(ctx, await decideTrial(ctx.api, id, 'remove'), 'removed'),
});

/** The extension select on a trial card: its value is the number of days. */
export const trialExtend = defineComponent({
  id: 'trial:extend',
  module: 'applications',
  kind: 'select',
  params: { id: int() },
  access: MANAGE,
  ackMode: 'update',
  run: async (ctx, { id }) => {
    const days = Number(ctx.values[0]);
    return trialDecided(ctx, await extendTrial(ctx.api, id, Number.isInteger(days) ? days : 7), 'extended');
  },
});

/** The member select of `/application trials`: that trial's card, privately. */
export const trialOpen = defineComponent({
  id: 'trial:open',
  module: 'applications',
  kind: 'select',
  params: {},
  access: MANAGE,
  ackMode: 'reply',
  run: async (ctx) => {
    const trial = await getTrial(ctx.api, Number(ctx.values[0]));
    return trialCardView(ctx.ui, trial, trialIds(trial));
  },
});

/** `/application force|ticket|trials`. */
export const applicationCommand = defineCommand({
  name: 'application',
  module: 'applications',
  description: 'applications.staffCommand.description',
  subcommands: {
    force: {
      description: 'applications.staffCommand.force',
      access: MANAGE,
      options: (b) =>
        b
          .addUserOption((o) => describe(o.setName('user').setRequired(true), 'applications.staffCommand.user'))
          .addStringOption((o) => describe(o.setName('character').setMinLength(2).setMaxLength(64), 'applications.staffCommand.character')),
      run: async (ctx) => {
        const target = await targetMember(ctx);
        if ('refused' in target) return target.refused;
        return forceApplication(ctx, target.user, ctx.options?.getString('character')?.trim() || null);
      },
    },
    ticket: {
      description: 'applications.staffCommand.ticket',
      access: MANAGE,
      options: (b) => b.addUserOption((o) => describe(o.setName('user').setRequired(true), 'applications.staffCommand.user')),
      run: async (ctx) => {
        const target = await targetMember(ctx);
        if ('refused' in target) return target.refused;
        return forceTicket(ctx, target.user);
      },
    },
    trials: {
      description: 'applications.staffCommand.trials',
      access: MANAGE,
      run: async (ctx) => trialsListView(ctx.ui, await listTrials(ctx.api, 'active'), trialOpen.encode({})),
    },
  },
});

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
    const author = cachedUser(guild, ctx.user.id);
    await thread.send(await ticketWelcome(ctx, settings, ticket, { author, authorId: ctx.user.id, staffRoleId }));
    return ticketCreatedView(ctx.ui, thread.id);
  },
});

// ── Public messages (also posted by the poller) ─────────────────────────────

/** The applications panel for these settings. */
export function applicationsPanelMessage(ui: Kit, settings: Partial<GuildSettingsView>): UiMessage {
  return panelView(ui, settings, { apply: applicationOpen.encode({}), ticket: ticketOpen.encode({}) });
}

/**
 * The "applications open / closed" announcement for these settings. With the server id the open
 * announcement carries an Apply link to the panel.
 */
export function applicationsStatusMessage(ui: Kit, settings: Partial<GuildSettingsView>, guildId: string | null = null): AnnouncementMessage {
  const channelId = settings.discord_applications_channel_id;
  const messageId = settings.discord_applications_panel_message_id;
  const panelUrl = guildId && channelId ? channelUrl(guildId, messageId ? `${channelId}/${messageId}` : channelId) : null;
  return statusAnnouncementView(ui, settings, panelUrl);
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

/** Deletes an earlier panel. Best effort: a panel deleted by hand is already gone. */
async function deletePanel(guild: Guild, channelId: string | null | undefined, messageId: string | null | undefined): Promise<void> {
  if (!messageId) return;
  const channel = await fetchChannel(guild, channelId);
  if (!channel || !channel.isTextBased() || !('messages' in channel)) return;
  const message = await channel.messages.fetch(messageId).catch(() => null);
  await message?.delete().catch(() => undefined);
}

/** A text channel of the server the bot can post the panel in; `null` otherwise. */
function postable(channel: GuildBasedChannel | null): (GuildBasedChannel & { send: (message: UiMessage) => Promise<Message> }) | null {
  if (!channel || isThread(channel) || !channel.isTextBased() || !('send' in channel)) return null;
  return channel as GuildBasedChannel & { send: (message: UiMessage) => Promise<Message> };
}

/** The admin panel for these settings, with what the last action did. */
function adminPanel(ui: Kit, settings: Partial<GuildSettingsView>, note: string | null = null): UiMessage {
  const open = settings.discord_applications_open === true;
  return adminPanelView(ui, {
    open,
    channelId: settings.discord_applications_channel_id ?? null,
    posted: Boolean(settings.discord_applications_panel_message_id),
    note,
    ids: {
      toggle: applicationAdminToggle.encode({ open: !open }),
      post: applicationAdminPost.encode({}),
      channel: applicationAdminChannel.encode({}),
    },
  });
}

/**
 * Posts the panel in `channelId` and saves where it is, as the member: nothing stays posted unless
 * the backend lets them change the settings. The panel posted before goes away.
 */
async function postPanel(
  ctx: ComponentCtx,
  current: GuildSettingsView,
  channelId: string,
): Promise<{ refused: UiMessage } | { settings: GuildSettingsView }> {
  const guild = ctx.guild;
  if (!guild) return { refused: serverOnly(ctx.ui) };
  const channel = postable(await fetchChannel(guild, channelId));
  if (!channel) {
    return { refused: adminPanel(ctx.ui, current, ctx.t('applications.admin.badChannel', { channel: ctx.ui.mention.channel(channelId) })) };
  }
  const draft: GuildSettingsView = { ...current, discord_applications_channel_id: channelId };
  const posted = await channel.send(applicationsPanelMessage(ctx.uiPublic, draft));
  const moved = channelId !== current.discord_applications_channel_id;
  let saved: GuildSettingsView;
  try {
    saved = await updateSettingsAsMember(ctx.api, {
      ...(moved ? { discord_applications_channel_id: channelId } : {}),
      discord_applications_panel_message_id: posted.id,
    });
  } catch (error) {
    // A panel the bot cannot find again would never update: take it back down.
    await posted.delete().catch(() => undefined);
    throw error;
  }
  ctx.settings.forget();
  if (current.discord_applications_panel_message_id !== posted.id) {
    await deletePanel(guild, current.discord_applications_channel_id, current.discord_applications_panel_message_id);
  }
  return { settings: { ...current, ...saved, discord_applications_channel_id: channelId, discord_applications_panel_message_id: posted.id } };
}

/** "Open applications" / "Close applications" on the admin panel. */
export const applicationAdminToggle = defineComponent({
  id: 'application:admin-toggle',
  module: 'applications',
  kind: 'button',
  params: { open: bool() },
  access: ADMIN,
  ackMode: 'update',
  run: async (ctx, { open }) => {
    const { t } = ctx;
    const current = await settingsAsMember(ctx.api);
    if (current.discord_applications_open === open) {
      return adminPanel(ctx.ui, current, t(open ? 'applications.admin.alreadyOpen' : 'applications.admin.alreadyClosed'));
    }
    const updated = await updateSettingsAsMember(ctx.api, { discord_applications_open: open });
    ctx.settings.forget();
    const settings: GuildSettingsView = { ...current, ...updated, discord_applications_open: open };
    // The poller announces the change; the panel is updated now so the admin sees it at once.
    const panelUpdated = await refreshPanel(ctx, settings);
    const statusChannel = settings.discord_applications_status_channel_id;
    const note = [
      t(open ? 'applications.admin.opened' : 'applications.admin.closedNow'),
      ...(panelUpdated ? [t('applications.admin.panelUpdated')] : []),
      statusChannel ? t('applications.admin.announced', { channel: ctx.ui.mention.channel(statusChannel) }) : t('applications.admin.noAnnouncement'),
    ].join(' ');
    return adminPanel(ctx.ui, settings, note);
  },
});

/** "Post panel" / "Repost panel": a fresh panel in the configured channel. */
export const applicationAdminPost = defineComponent({
  id: 'application:admin-post',
  module: 'applications',
  kind: 'button',
  params: {},
  access: ADMIN,
  ackMode: 'update',
  run: async (ctx) => {
    const current = await settingsAsMember(ctx.api);
    const channelId = current.discord_applications_channel_id;
    if (!channelId) return adminPanel(ctx.ui, current, ctx.t('applications.admin.choose'));
    const result = await postPanel(ctx, current, channelId);
    if ('refused' in result) return result.refused;
    return adminPanel(ctx.ui, result.settings, ctx.t('applications.admin.posted', { channel: ctx.ui.mention.channel(channelId) }));
  },
});

/** The channel picker on the admin panel: the panel, and new application threads, move there. */
export const applicationAdminChannel = defineComponent({
  id: 'application:admin-channel',
  module: 'applications',
  kind: 'select',
  params: {},
  access: ADMIN,
  ackMode: 'update',
  run: async (ctx) => {
    const current = await settingsAsMember(ctx.api);
    const channelId = ctx.values[0];
    if (!channelId) return adminPanel(ctx.ui, current, ctx.t('applications.admin.choose'));
    const moved = channelId !== current.discord_applications_channel_id;
    const result = await postPanel(ctx, current, channelId);
    if ('refused' in result) return result.refused;
    const channel = ctx.ui.mention.channel(channelId);
    return adminPanel(ctx.ui, result.settings, ctx.t(moved ? 'applications.admin.moved' : 'applications.admin.posted', { channel }));
  },
});

export const adminCommand = defineCommand({
  name: 'admin',
  module: 'applications',
  description: 'applications.command.description',
  subcommands: {
    applications: {
      description: 'applications.command.applications',
      access: ADMIN,
      // Read as the member: the backend answers 403 without admin.settings.manage.
      run: async (ctx) => adminPanel(ctx.ui, await settingsAsMember(ctx.api)),
    },
  },
});

export const applicationsModule = defineModule({
  key: 'applications',
  commands: [adminCommand, applicationCommand],
  components: [
    applicationOpen,
    applicationForm,
    applicationManage,
    applicationAccept,
    applicationDecline,
    applicationClose,
    applicationCloseThread,
    applicationRoles,
    trialKeep,
    trialRemove,
    trialExtend,
    trialOpen,
    applicationAdminToggle,
    applicationAdminPost,
    applicationAdminChannel,
    ticketOpen,
    ticketClose,
  ],
});
