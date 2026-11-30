import { expiryFromDays, resolveInternalUserId } from '../../api/resolve-user.js';
import {
  choice,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  perm,
  type BaseCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import {
  adjustXp,
  leaderboardPage,
  memberProgression,
  myProgression,
  rankedCount,
  type AdjustXpRequest,
} from './api.js';
import {
  ADJUST_MODES,
  adjustedView,
  invalidAdjustment,
  invalidView,
  leaderboardView,
  notMemberView,
  rankView,
  type AdjustMode,
} from './view.js';

/** The rare-unlock post, for the poller (`services/poller.ts`). */
export { achievementAnnouncement } from './view.js';
export type { PendingAchievementAnnouncements } from './api.js';

/** Who may see ranks and the leaderboard (as `GET api/progression/leaderboard` checks it). */
const VIEW = perm('progression.view');
/** Who may change XP. */
const ADJUST = perm('progression.adjust');
/** Who may read another member's season (`GET api/progression/users/{id}`). */
const OTHERS = perm('progression.adjust', 'warns.view');

function isAdjustMode(value: unknown): value is AdjustMode {
  return typeof value === 'string' && (ADJUST_MODES as readonly string[]).includes(value);
}

async function leaderboardMessage(ctx: BaseCtx, page: number): Promise<UiMessage> {
  const current = Math.max(1, page);
  const [board, me] = await Promise.all([
    leaderboardPage(ctx.api, current),
    myProgression(ctx.api).catch(() => null),
  ]);
  return leaderboardView(ctx.ui, {
    entries: board.items,
    page: current,
    pages: board.pages,
    userId: ctx.caps.userId,
    me,
    season: me?.season?.name ?? null,
    pageId: (p) => progressionBoardPage.encode({ page: p }),
  });
}

/** Page buttons of `/leaderboard`. */
export const progressionBoardPage = defineComponent({
  id: 'progression:board-page',
  module: 'progression',
  kind: 'button',
  params: { page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { page }) => leaderboardMessage(ctx, page),
});

const MODE_CHOICES = ADJUST_MODES.map((mode) => choice(mode, `progression.xp.mode.${mode}`));

export const xpCommand = defineCommand({
  name: 'xp',
  module: 'progression',
  description: 'progression.xp.description',
  subcommands: {
    adjust: {
      description: 'progression.xp.adjust.description',
      access: ADJUST,
      options: (b) =>
        b
          .addUserOption((o) => describe(o.setName('user').setRequired(true), 'progression.xp.adjust.options.user'))
          .addStringOption((o) =>
            describe(o.setName('mode').setRequired(true).addChoices(...MODE_CHOICES), 'progression.xp.adjust.options.mode'),
          )
          .addNumberOption((o) => describe(o.setName('value').setRequired(true), 'progression.xp.adjust.options.value'))
          .addStringOption((o) =>
            describe(o.setName('reason').setRequired(true).setMaxLength(500), 'progression.xp.adjust.options.reason'),
          )
          .addIntegerOption((o) => describe(o.setName('days').setMinValue(1), 'progression.xp.adjust.options.days')),
      run: async (ctx) => {
        const options = ctx.options!;
        const target = options.getUser('user', true);
        const picked = options.getString('mode', true);
        const mode: AdjustMode = isAdjustMode(picked) ? picked : 'add';
        const value = options.getNumber('value', true);
        const days = options.getInteger('days');
        const reason = options.getString('reason', true).trim();

        // Refuse a bad value before anything is written (the member row included).
        const invalid = invalidAdjustment(mode, value, days);
        if (invalid) return invalidView(ctx.ui, invalid);

        const userId = await resolveInternalUserId(ctx.api, target, options.getMember('user') !== null);
        if (userId === null) return notMemberView(ctx.ui, target.id);

        const body: AdjustXpRequest = { reason };
        let until: string | null = null;
        if (mode === 'add') body.add_xp = value;
        else if (mode === 'set') body.set_xp = value;
        else if (mode === 'level') body.set_level = value;
        else {
          body.set_multiplier = value;
          const expires = expiryFromDays(days);
          if (expires) {
            body.multiplier_expires_at = expires;
            until = expires;
          }
        }
        const result = await adjustXp(ctx.api, userId, body);
        return adjustedView(ctx.ui, { discordId: target.id, mode, value, until, reason, result });
      },
    },
  },
});

export const rankCommand = defineCommand({
  name: 'rank',
  module: 'progression',
  description: 'progression.rank.description',
  access: VIEW,
  options: (b) => b.addUserOption((o) => describe(o.setName('member'), 'progression.rank.options.member')),
  run: async (ctx) => {
    const options = ctx.options!;
    const target = options.getUser('member');
    if (!target || target.id === ctx.user.id) {
      const [view, total] = await Promise.all([myProgression(ctx.api), rankedCount(ctx.api)]);
      return rankView(ctx.ui, { discordId: ctx.user.id, view, total });
    }
    // Another member's season is for officers: refused before the member row is touched.
    await ctx.require(OTHERS);
    const userId = await resolveInternalUserId(ctx.api, target, options.getMember('member') !== null);
    if (userId === null) return notMemberView(ctx.ui, target.id);
    const [view, total] = await Promise.all([memberProgression(ctx.api, userId), rankedCount(ctx.api)]);
    return rankView(ctx.ui, { discordId: target.id, view, total });
  },
});

export const leaderboardCommand = defineCommand({
  name: 'leaderboard',
  module: 'progression',
  description: 'progression.leaderboard.description',
  access: VIEW,
  run: async (ctx) => leaderboardMessage(ctx, 1),
});

export const progressionModule = defineModule({
  key: 'progression',
  commands: [xpCommand, rankCommand, leaderboardCommand],
  components: [progressionBoardPage],
});
