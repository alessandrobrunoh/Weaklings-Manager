import { expiryFromDays, resolveInternalUserId } from '../../api/resolve-user.js';
import type { IssueWarnRequest } from '../../api/types.js';
import {
  ApiError,
  defineCommand,
  defineComponent,
  defineModule,
  defineUserMenu,
  describe,
  int,
  perm,
  snowflake,
  str,
  type BaseCtx,
  type ComponentCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import {
  ackEscalation,
  activeWarnCount,
  isSeverity,
  issueWarn,
  memberWarns,
  openEscalations,
  recentWarns,
  revokeWarn,
  warnThreshold,
  type WarnSeverity,
} from './api.js';
import {
  FORM_FIELDS,
  ackedView,
  alreadyAckedView,
  escalationsView,
  invalidView,
  issuedView,
  memberIssueOnlyView,
  memberWarnsView,
  notMemberView,
  parseFormNumber,
  pickMemberView,
  revokeConfirmCopy,
  revokedView,
  warnDmView,
  warnFormView,
} from './view.js';

/** Who may issue and revoke warns. */
const ISSUE = perm('warns.issue');
/** Who may read warns and escalations. */
const VIEW = perm('warns.view');
/** Who may open the panel: anyone who may read or issue warns. */
const PANEL = perm('warns.view', 'warns.issue');
/** Who may take charge of an escalation (as the backend checks it). */
const ACK = perm('warns.issue', 'progression.settings.manage');

interface IssueInput {
  target: { id: string; username: string };
  isMember: boolean;
  reason: string;
  severity?: WarnSeverity;
  multiplier?: number | null;
  days?: number | null;
}

/** The server's ticket channel (where the applications panel is), for the DM's ticket button. */
async function ticketUrl(ctx: BaseCtx): Promise<string | null> {
  try {
    const channel = (await ctx.settings.read()).discord_applications_channel_id;
    return channel ? `https://discord.com/channels/${ctx.guildId}/${channel}` : null;
  } catch {
    return null;
  }
}

/**
 * Records the warn, then tells the member privately. The warn is saved before the DM: a closed
 * inbox must not look like a failed warn to the officer.
 */
async function issue(ctx: BaseCtx, input: IssueInput): Promise<UiMessage> {
  const userId = await resolveInternalUserId(ctx.api, input.target, input.isMember);
  if (userId === null) return notMemberView(ctx.ui, input.target.id);

  const body: IssueWarnRequest = { user_id: userId, reason: input.reason };
  if (input.severity) body.severity = input.severity;
  if (input.multiplier !== null && input.multiplier !== undefined) body.multiplier = input.multiplier;
  const expires = expiryFromDays(input.days ?? null);
  if (expires) body.multiplier_expires_at = expires;

  const issued = await issueWarn(ctx.api, body);
  const [active, threshold, ticket] = await Promise.all([
    activeWarnCount(ctx.api, userId).catch(() => null),
    warnThreshold(ctx.api),
    ticketUrl(ctx),
  ]);
  const severity = issued.severity ?? input.severity ?? 'warn';
  const dmSent = await ctx.dm(
    input.target.id,
    warnDmView(ctx.uiPublic, { reason: issued.reason ?? input.reason, severity, active, threshold, ticketUrl: ticket }),
  );
  const multiplier = issued.multiplier === null || issued.multiplier === undefined ? null : Number(issued.multiplier);
  return issuedView(ctx.ui, {
    warnId: issued.id,
    targetDiscordId: input.target.id,
    userId,
    severity,
    active,
    threshold,
    multiplier: Number.isFinite(multiplier) ? multiplier : null,
    multiplierUntil: issued.multiplier_expires_at ?? null,
    dmSent,
    revokeId: warnRevoke.encode({ id: issued.id }),
  });
}

/** A Discord member picked with the member picker, or `null` when they are not in the server. */
async function pickedMember(ctx: ComponentCtx, discordId: string): Promise<{ id: string; username: string; bot: boolean } | null> {
  try {
    const member = await ctx.guild?.members.fetch(discordId);
    if (!member) return null;
    return { id: discordId, username: member.user.username, bot: member.user.bot };
  } catch {
    return null;
  }
}

// ── Components ──────────────────────────────────────────────────────────────

/** Page buttons of a member's warns. */
export const warnPage = defineComponent({
  id: 'warn:page',
  module: 'warns',
  kind: 'button',
  params: { user: int(), discord: snowflake(), page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { user, discord, page }) => memberWarnsMessage(ctx, user, discord, page),
});

/** Page buttons of the escalations. */
export const warnEscalationsPage = defineComponent({
  id: 'warn:esc-page',
  module: 'warns',
  kind: 'button',
  params: { page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { page }) => escalationsMessage(ctx, page),
});

/** The "Revoke a warn…" select under a member's warns and under the latest warns. */
export const warnRevokePick = defineComponent({
  id: 'warn:revoke-pick',
  module: 'warns',
  kind: 'select',
  params: {},
  access: ISSUE,
  ackMode: 'reply',
  confirm: { render: (ctx) => revokeConfirmCopy(ctx.t, Number(ctx.values[0])) },
  run: async (ctx) => revoke(ctx, Number(ctx.values[0])),
});

/** "↩ Revoke" on the confirmation of a warn just issued. */
export const warnRevoke = defineComponent({
  id: 'warn:revoke',
  module: 'warns',
  kind: 'button',
  params: { id: int() },
  access: ISSUE,
  ackMode: 'reply',
  confirm: { render: (ctx, { id }) => revokeConfirmCopy(ctx.t, id) },
  run: async (ctx, { id }) => revoke(ctx, id),
});

/** "Take charge" beside an escalation. */
export const warnAck = defineComponent({
  id: 'warn:ack',
  module: 'warns',
  kind: 'button',
  params: { id: int() },
  access: ACK,
  ackMode: 'reply',
  run: async (ctx, { id }) => acknowledge(ctx, id),
});

/** "⚠️ New warn" (and "✏️ Fix"): opens the form on a member already checked. */
export const warnNew = defineComponent({
  id: 'warn:new',
  module: 'warns',
  kind: 'button',
  params: { discord: snowflake(), username: str() },
  access: ISSUE,
  ackMode: 'modal',
  run: async (ctx, { discord, username }) => {
    await ctx.showModal(
      warnFormView(ctx.ui, { customId: warnForm.encode({ discord, username }), displayName: username }),
    );
  },
});

/** The member picker of the panel: opens the picked member's warns. */
export const warnOpen = defineComponent({
  id: 'warn:open',
  module: 'warns',
  kind: 'select',
  params: {},
  access: PANEL,
  ackMode: 'reply',
  run: async (ctx) => {
    const discordId = ctx.values[0] ?? '';
    const member = await pickedMember(ctx, discordId);
    if (!member || member.bot) return notMemberView(ctx.ui, discordId);
    return memberPanel(ctx, member, true);
  },
});

/** The "Warn" form, from the user menu and from "⚠️ New warn". */
export const warnForm = defineComponent({
  id: 'warn:form',
  module: 'warns',
  kind: 'modal',
  params: { discord: snowflake(), username: str() },
  access: ISSUE,
  ackMode: 'reply',
  run: async (ctx, { discord, username }) => {
    // Forms opened before the multiplier fields existed have none: read them as empty.
    const field = (id: string): string => {
      try {
        return ctx.fields?.getTextInputValue(id) ?? '';
      } catch {
        return '';
      }
    };
    const reason = field(FORM_FIELDS.reason).trim();
    const [picked] = ctx.fields?.getStringSelectValues(FORM_FIELDS.severity) ?? [];
    const multiplier = parseFormNumber(field(FORM_FIELDS.multiplier));
    const days = parseFormNumber(field(FORM_FIELDS.days));
    // Refuse a bad value before anything is written (the member row included).
    const fixId = warnNew.encode({ discord, username });
    if (multiplier !== undefined && !(multiplier >= 0 && multiplier <= 5)) return invalidView(ctx.ui, 'multiplier', fixId);
    if (days !== undefined && !(Number.isSafeInteger(days) && days >= 1)) return invalidView(ctx.ui, 'days', fixId);
    return issue(ctx, {
      // The id comes from a form the bot opened on a member of this server.
      target: { id: discord, username },
      isMember: true,
      reason,
      severity: isSeverity(picked) ? picked : undefined,
      multiplier: multiplier ?? null,
      days: days ?? null,
    });
  },
});

async function revoke(ctx: BaseCtx, id: number): Promise<UiMessage> {
  const revoked = await revokeWarn(ctx.api, id);
  return revokedView(ctx.ui, id, typeof revoked?.user_id === 'number' ? revoked.user_id : null);
}

async function memberWarnsMessage(ctx: BaseCtx, userId: number, discordId: string, page: number): Promise<UiMessage> {
  const current = Math.max(1, page);
  const [list, active, threshold, canRevoke] = await Promise.all([
    memberWarns(ctx.api, userId, current),
    activeWarnCount(ctx.api, userId),
    warnThreshold(ctx.api),
    ctx.can(ISSUE),
  ]);
  // The page buttons carry no username: the warns name the member.
  const name = list.items.find((w) => w.username)?.username ?? null;
  return memberWarnsView(ctx.ui, {
    discordId,
    userId,
    warns: list.items,
    active,
    threshold,
    page: current,
    pages: list.pages,
    pageId: (p) => warnPage.encode({ user: userId, discord: discordId, page: p }),
    revokeId: canRevoke ? warnRevokePick.encode({}) : null,
    newId: canRevoke && name ? warnNew.encode({ discord: discordId, username: name }) : null,
  });
}

/** The panel of one member: their warns for readers, "⚠️ New warn" for issuers. */
async function memberPanel(ctx: BaseCtx, target: { id: string; username: string }, isMember: boolean): Promise<UiMessage> {
  const [canView, canIssue] = await Promise.all([ctx.can(VIEW), ctx.can(ISSUE)]);
  const newId = canIssue ? warnNew.encode({ discord: target.id, username: target.username }) : null;
  if (!canView) {
    // Only issuing: the form checks the member when it is sent; nothing to read here.
    if (!isMember) return notMemberView(ctx.ui, target.id);
    return memberIssueOnlyView(ctx.ui, { discordId: target.id, newId: newId! });
  }
  const userId = await resolveInternalUserId(ctx.api, target, isMember);
  if (userId === null) return notMemberView(ctx.ui, target.id);
  const [list, active, threshold] = await Promise.all([
    memberWarns(ctx.api, userId, 1),
    activeWarnCount(ctx.api, userId),
    warnThreshold(ctx.api),
  ]);
  return memberWarnsView(ctx.ui, {
    discordId: target.id,
    userId,
    warns: list.items,
    active,
    threshold,
    page: 1,
    pages: list.pages,
    pageId: (p) => warnPage.encode({ user: userId, discord: target.id, page: p }),
    revokeId: canIssue ? warnRevokePick.encode({}) : null,
    newId,
  });
}

async function escalationsMessage(ctx: BaseCtx, page: number): Promise<UiMessage> {
  const current = Math.max(1, page);
  const [escalations, recent, threshold, canAck, canRevoke] = await Promise.all([
    openEscalations(ctx.api, current),
    recentWarns(ctx.api),
    warnThreshold(ctx.api),
    ctx.can(ACK),
    ctx.can(ISSUE),
  ]);
  return escalationsView(ctx.ui, {
    escalations: escalations.items,
    total: escalations.total,
    threshold,
    recent,
    page: current,
    pages: escalations.pages,
    pageId: (p) => warnEscalationsPage.encode({ page: p }),
    ackId: canAck ? (id) => warnAck.encode({ id }) : null,
    revokeId: canRevoke ? warnRevokePick.encode({}) : null,
    pickId: warnOpen.encode({}),
  });
}

async function acknowledge(ctx: BaseCtx, id: number): Promise<UiMessage> {
  try {
    return ackedView(ctx.ui, await ackEscalation(ctx.api, id));
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return alreadyAckedView(ctx.ui);
    throw error;
  }
}

// ── Commands ────────────────────────────────────────────────────────────────

/**
 * `/warn [user]`: one panel. With a member, their warns with "⚠️ New warn" and the revoke
 * select; without, who reached the threshold with "Take charge", the latest warns and a member
 * picker. Issuing, revoking and taking charge happen from the buttons.
 */
export const warnCommand = defineCommand({
  name: 'warn',
  module: 'warns',
  description: 'warn.command.description',
  access: PANEL,
  options: (b) => b.addUserOption((o) => describe(o.setName('user'), 'warn.command.options.user')),
  run: async (ctx) => {
    const options = ctx.options!;
    const target = options.getUser('user');
    if (target) {
      if (target.bot) return notMemberView(ctx.ui, target.id);
      return memberPanel(ctx, { id: target.id, username: target.username }, options.getMember('user') !== null);
    }
    if (!(await ctx.can(VIEW))) return pickMemberView(ctx.ui, warnOpen.encode({}));
    return escalationsMessage(ctx, 1);
  },
});

/** Apps → Warn on a member: opens the form. */
export const warnMenu = defineUserMenu({
  name: 'Warn',
  nameKey: 'warn.menu.name',
  module: 'warns',
  access: ISSUE,
  ack: 'modal',
  run: async (ctx) => {
    const target = ctx.targetUser!;
    if (!ctx.targetMember || target.bot) return notMemberView(ctx.ui, target.id);
    await ctx.showModal(
      warnFormView(ctx.ui, {
        customId: warnForm.encode({ discord: target.id, username: target.username }),
        displayName: target.globalName ?? target.username,
      }),
    );
  },
});

export const warnModule = defineModule({
  key: 'warns',
  commands: [warnCommand, warnMenu],
  components: [warnPage, warnEscalationsPage, warnRevokePick, warnRevoke, warnAck, warnNew, warnOpen, warnForm],
});
