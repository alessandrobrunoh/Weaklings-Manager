import { expiryFromDays, resolveInternalUserId } from '../../api/resolve-user.js';
import type { IssueWarnRequest } from '../../api/types.js';
import {
  ApiError,
  choice,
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
  issuedView,
  memberWarnsView,
  notMemberView,
  revokeConfirmCopy,
  revokedView,
  warnDmView,
  warnFormView,
} from './view.js';

/** Who may issue and revoke warns. */
const ISSUE = perm('warns.issue');
/** Who may read warns and escalations. */
const VIEW = perm('warns.view');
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
  const [active, threshold] = await Promise.all([
    activeWarnCount(ctx.api, userId).catch(() => null),
    warnThreshold(ctx.api),
  ]);
  const severity = issued.severity ?? input.severity ?? 'warn';
  const dmSent = await ctx.dm(
    input.target.id,
    warnDmView(ctx.uiPublic, { reason: issued.reason ?? input.reason, severity, active, threshold }),
  );
  const multiplier = issued.multiplier === null || issued.multiplier === undefined ? null : Number(issued.multiplier);
  return issuedView(ctx.ui, {
    warnId: issued.id,
    targetDiscordId: input.target.id,
    severity,
    active,
    threshold,
    multiplier: Number.isFinite(multiplier) ? multiplier : null,
    multiplierUntil: issued.multiplier_expires_at ?? null,
    dmSent,
  });
}

// ── Components ──────────────────────────────────────────────────────────────

/** Page buttons of `/warn list user:`. */
export const warnPage = defineComponent({
  id: 'warn:page',
  module: 'warns',
  kind: 'button',
  params: { user: int(), discord: snowflake(), page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { user, discord, page }) => memberWarnsMessage(ctx, user, discord, page),
});

/** The "Revoke a warn…" select under a member's warns. */
export const warnRevokePick = defineComponent({
  id: 'warn:revoke-pick',
  module: 'warns',
  kind: 'select',
  params: {},
  access: ISSUE,
  ackMode: 'reply',
  confirm: { render: (ctx) => revokeConfirmCopy(ctx.t, Number(ctx.values[0])) },
  run: async (ctx) => {
    const id = Number(ctx.values[0]);
    await revokeWarn(ctx.api, id);
    return revokedView(ctx.ui, id);
  },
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

/** The "Warn" form opened from the user menu. */
export const warnForm = defineComponent({
  id: 'warn:form',
  module: 'warns',
  kind: 'modal',
  params: { discord: snowflake(), username: str() },
  access: ISSUE,
  ackMode: 'reply',
  run: async (ctx, { discord, username }) => {
    const reason = ctx.fields?.getTextInputValue(FORM_FIELDS.reason).trim() ?? '';
    const [picked] = ctx.fields?.getStringSelectValues(FORM_FIELDS.severity) ?? [];
    return issue(ctx, {
      // The id comes from the form the bot opened on a member of this server.
      target: { id: discord, username },
      isMember: true,
      reason,
      severity: isSeverity(picked) ? picked : undefined,
    });
  },
});

async function memberWarnsMessage(ctx: BaseCtx, userId: number, discordId: string, page: number): Promise<UiMessage> {
  const [list, active, canRevoke] = await Promise.all([
    memberWarns(ctx.api, userId, Math.max(1, page)),
    activeWarnCount(ctx.api, userId),
    ctx.can(ISSUE),
  ]);
  return memberWarnsView(ctx.ui, {
    discordId,
    userId,
    warns: list.items,
    active,
    page: Math.max(1, page),
    pages: list.pages,
    pageId: (p) => warnPage.encode({ user: userId, discord: discordId, page: p }),
    revokeId: canRevoke ? warnRevokePick.encode({}) : null,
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

const SEVERITY_CHOICES = (['note', 'warn', 'strike'] as const).map((s) => choice(s, `warn.severityChoice.${s}`));

export const warnCommand = defineCommand({
  name: 'warn',
  module: 'warns',
  description: 'warn.command.description',
  subcommands: {
    issue: {
      description: 'warn.issue.description',
      access: ISSUE,
      options: (b) =>
        b
          .addUserOption((o) => describe(o.setName('user').setRequired(true), 'warn.issue.options.user'))
          .addStringOption((o) =>
            describe(o.setName('reason').setRequired(true).setMaxLength(500), 'warn.issue.options.reason'),
          )
          .addStringOption((o) =>
            describe(o.setName('severity').addChoices(...SEVERITY_CHOICES), 'warn.issue.options.severity'),
          )
          .addNumberOption((o) =>
            describe(o.setName('multiplier').setMinValue(0).setMaxValue(5), 'warn.issue.options.multiplier'),
          )
          .addIntegerOption((o) => describe(o.setName('days').setMinValue(1), 'warn.issue.options.days')),
      run: async (ctx) => {
        const options = ctx.options!;
        const target = options.getUser('user', true);
        const severity = options.getString('severity');
        return issue(ctx, {
          target: { id: target.id, username: target.username },
          isMember: options.getMember('user') !== null,
          reason: options.getString('reason', true).trim(),
          severity: isSeverity(severity) ? severity : undefined,
          multiplier: options.getNumber('multiplier'),
          days: options.getInteger('days'),
        });
      },
    },
    list: {
      description: 'warn.list.description',
      access: VIEW,
      options: (b) => b.addUserOption((o) => describe(o.setName('user'), 'warn.list.options.user')),
      run: async (ctx) => {
        const options = ctx.options!;
        const target = options.getUser('user');
        if (target) {
          const userId = await resolveInternalUserId(ctx.api, target, options.getMember('user') !== null);
          if (userId === null) return notMemberView(ctx.ui, target.id);
          return memberWarnsMessage(ctx, userId, target.id, 1);
        }
        const [escalations, recent, canAck] = await Promise.all([
          openEscalations(ctx.api),
          recentWarns(ctx.api),
          ctx.can(ACK),
        ]);
        return escalationsView(ctx.ui, {
          escalations,
          recent,
          ackId: canAck ? (id) => warnAck.encode({ id }) : null,
        });
      },
    },
    revoke: {
      description: 'warn.revoke.description',
      access: ISSUE,
      options: (b) =>
        b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'warn.revoke.options.id')),
      confirm: { render: (ctx) => revokeConfirmCopy(ctx.t, ctx.options!.getInteger('id', true)) },
      run: async (ctx) => {
        const id = ctx.options!.getInteger('id', true);
        await revokeWarn(ctx.api, id);
        return revokedView(ctx.ui, id);
      },
    },
    ack: {
      description: 'warn.ack.description',
      access: ACK,
      options: (b) =>
        b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'warn.ack.options.id')),
      run: async (ctx) => acknowledge(ctx, ctx.options!.getInteger('id', true)),
    },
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
  components: [warnPage, warnRevokePick, warnAck, warnForm],
});
