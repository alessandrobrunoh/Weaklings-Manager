import { resolveInternalUserId } from '../../api/resolve-user.js';
import { defineCommand, defineComponent, defineModule, describe, int, perm, type BaseCtx } from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { DEFAULT_PERIOD, PERIODS, guildReport, playerReport, scoutDetail } from './api.js';
import { guildReportView, notMemberView, playerReportView, scoutView } from './view.js';

/** Who may read the guild report and a member's record (as the routes check it). */
const REPORT = perm('intel.report.view');
/**
 * Who may open a scouted comp from Discord: the readers of the report (its threats) and the
 * scouts (a battle's scout result). The backend route also checks `intel.view`.
 */
const OPEN_SCOUT = perm('intel.report.view', 'intel.create');

/** `user: 0` in the period select's id stands for the guild report. */
const GUILD = 0;

function periodOf(value: string | undefined): number {
  const days = Number(value);
  return (PERIODS as readonly number[]).includes(days) ? days : DEFAULT_PERIOD;
}

async function guildPanel(ctx: BaseCtx, days: number): Promise<UiMessage> {
  return guildReportView(ctx.ui, await guildReport(ctx.api, days), {
    days,
    periodId: intelPeriod.encode({ user: GUILD }),
    threatId: intelScout.encode({}),
  });
}

async function playerPanel(ctx: BaseCtx, userId: number, days: number): Promise<UiMessage> {
  return playerReportView(ctx.ui, await playerReport(ctx.api, userId, days), {
    days,
    periodId: intelPeriod.encode({ user: userId }),
  });
}

// ── Components ──────────────────────────────────────────────────────────────

/** The period select of a report: the same report over 7, 30 or 90 days, in place. */
export const intelPeriod = defineComponent({
  id: 'intel:period',
  module: 'intel',
  kind: 'select',
  params: { user: int() },
  access: REPORT,
  ackMode: 'update',
  run: async (ctx, { user }) => {
    const days = periodOf(ctx.values[0]);
    return user === GUILD ? guildPanel(ctx, days) : playerPanel(ctx, user, days);
  },
});

/** "Open a threat" / "Open a comp": the scouted comp's card, privately. */
export const intelScout = defineComponent({
  id: 'intel:scout',
  module: 'intel',
  kind: 'select',
  params: {},
  access: OPEN_SCOUT,
  ackMode: 'reply',
  run: async (ctx) => scoutView(ctx.ui, await scoutDetail(ctx.api, Number(ctx.values[0]))),
});

// ── Command ─────────────────────────────────────────────────────────────────

/** `/intel [user]`: the guild report, or a member's record with `user:`. */
export const intelCommand = defineCommand({
  name: 'intel',
  module: 'intel',
  description: 'intel.command.description',
  access: REPORT,
  options: (b) => b.addUserOption((o) => describe(o.setName('user'), 'intel.command.options.user')),
  run: async (ctx) => {
    const options = ctx.options!;
    const target = options.getUser('user');
    if (!target) return guildPanel(ctx, DEFAULT_PERIOD);
    const isMember = options.getMember('user') !== null && !target.bot;
    const userId = await resolveInternalUserId(ctx.api, target, isMember);
    if (userId === null) return notMemberView(ctx.ui, target.id);
    return playerPanel(ctx, userId, DEFAULT_PERIOD);
  },
});

export const intelModule = defineModule({
  key: 'intel',
  commands: [intelCommand],
  components: [intelPeriod, intelScout],
});
