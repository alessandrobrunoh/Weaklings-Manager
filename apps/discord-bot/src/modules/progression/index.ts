import { expiryFromDays, resolveInternalUserId } from '../../api/resolve-user.js';
import {
  bool,
  choice,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  oneOf,
  perm,
  snowflake,
  str,
  type BaseCtx,
  type ComponentCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import {
  BOARD_PAGE_SIZE,
  adjustXp,
  leaderboardPage,
  memberProgression,
  multiplierOf,
  myProgression,
  rankedCount,
  type AdjustXpRequest,
  type ProgressionView,
} from './api.js';
import {
  ADJUST_FIELDS,
  ADJUST_MODES,
  adjustFormView,
  adjustedView,
  invalidAdjustment,
  invalidView,
  leaderboardView,
  notMemberView,
  rankView,
  undoneView,
  type AdjustMode,
} from './view.js';

/** The rare-unlock post, for the poller (`services/poller.ts`). */
export { achievementAnnouncement } from './view.js';
export type { PendingAchievementAnnouncements } from './api.js';

/** Who may see XP cards and the leaderboard (as `GET api/progression/leaderboard` checks it). */
const VIEW = perm('progression.view');
/** Who may change XP. */
const ADJUST = perm('progression.adjust');
/** Who may read another member's season (`GET api/progression/users/{id}`). */
const OTHERS = perm('progression.adjust', 'warns.view');

function isAdjustMode(value: unknown): value is AdjustMode {
  return typeof value === 'string' && (ADJUST_MODES as readonly string[]).includes(value);
}

// ── XP card ─────────────────────────────────────────────────────────────────

/**
 * A member's XP card. `userId` 0 (or the reader's own Discord id) is the reader's own card;
 * another member's needs `progression.adjust` or `warns.view`, checked before anything is read.
 */
async function cardMessage(ctx: BaseCtx, userId: number, discordId: string): Promise<UiMessage> {
  const boardId = progressionBoardPage.encode({ page: 1 });
  if (userId <= 0 || discordId === ctx.user.id) {
    const [view, total] = await Promise.all([myProgression(ctx.api), rankedCount(ctx.api)]);
    return rankView(ctx.ui, { discordId: ctx.user.id, view, total, boardId, userId: ctx.caps.userId || null });
  }
  await ctx.require(OTHERS);
  const [view, total] = await Promise.all([memberProgression(ctx.api, userId), rankedCount(ctx.api)]);
  return rankView(ctx.ui, { discordId, view, total, boardId, userId });
}

/**
 * "📈 XP card" (adjust confirmation) and `/me` → XP: `v1:progression:card:{userId}:{discordId}`,
 * with `userId` 0 for the reader's own card.
 */
export const progressionCard = defineComponent({
  id: 'progression:card',
  module: 'progression',
  kind: 'button',
  params: { user: int(), discord: snowflake() },
  access: VIEW,
  ackMode: 'reply',
  run: async (ctx, { user, discord }) => cardMessage(ctx, user, discord),
});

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

/** The leaderboard's member picker (officers): another member's XP card. */
export const progressionPick = defineComponent({
  id: 'progression:pick',
  module: 'progression',
  kind: 'select',
  params: {},
  access: VIEW,
  ackMode: 'reply',
  run: async (ctx) => {
    const discordId = ctx.values[0] ?? '';
    if (discordId === ctx.user.id) return cardMessage(ctx, 0, discordId);
    // Another member's season is for officers: refused before the member row is touched.
    await ctx.require(OTHERS);
    const member = await pickedMember(ctx, discordId);
    const userId = member && !member.bot ? await resolveInternalUserId(ctx.api, member, true) : null;
    if (userId === null) return notMemberView(ctx.ui, discordId);
    return cardMessage(ctx, userId, discordId);
  },
});

// ── Leaderboard ─────────────────────────────────────────────────────────────

async function leaderboardMessage(ctx: BaseCtx, page: number | 'mine'): Promise<UiMessage> {
  const me = await myProgression(ctx.api).catch(() => null);
  const current =
    page === 'mine'
      ? typeof me?.rank === 'number' && me.rank > 0
        ? Math.ceil(me.rank / BOARD_PAGE_SIZE)
        : 1
      : Math.max(1, page);
  const [board, canOthers] = await Promise.all([leaderboardPage(ctx.api, current), ctx.can(OTHERS)]);
  return leaderboardView(ctx.ui, {
    entries: board.items,
    page: current,
    pages: board.pages,
    userId: ctx.caps.userId,
    me,
    season: me?.season?.name ?? null,
    pageId: (p) => progressionBoardPage.encode({ page: p }),
    myPositionId: progressionBoardMine.encode({}),
    pickId: canOthers ? progressionPick.encode({}) : null,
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

/** "📍 My position": the page with the reader's own row. */
export const progressionBoardMine = defineComponent({
  id: 'progression:board-mine',
  module: 'progression',
  kind: 'button',
  params: {},
  access: VIEW,
  ackMode: 'update',
  run: async (ctx) => leaderboardMessage(ctx, 'mine'),
});

// ── Adjust ──────────────────────────────────────────────────────────────────

interface AdjustInput {
  target: { id: string; username: string };
  isMember: boolean;
  mode: AdjustMode;
  value: number;
  days: number | null;
  reason: string;
}

/** What "↩ Undo" writes back: XP added in reverse, the XP before, or the multiplier before. */
const UNDO_KINDS = ['add', 'xp', 'mult'] as const;

async function adjust(ctx: BaseCtx, input: AdjustInput): Promise<UiMessage> {
  const { target, mode, value, days } = input;
  // Refuse a bad value before anything is written (the member row included).
  const invalid = invalidAdjustment(mode, value, days);
  if (invalid) {
    const fixId = progressionFix.encode({ discord: target.id, username: target.username, member: input.isMember, mode });
    return invalidView(ctx.ui, invalid, fixId);
  }

  const userId = await resolveInternalUserId(ctx.api, target, input.isMember);
  if (userId === null) return notMemberView(ctx.ui, target.id);

  // What Undo puts back: read before writing, except for added XP (undone by removing it).
  const before: ProgressionView | null = mode === 'add' ? null : await memberProgression(ctx.api, userId).catch(() => null);

  const body: AdjustXpRequest = { reason: input.reason };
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

  let undoId: string | null = null;
  if (mode === 'add') undoId = progressionUndo.encode({ user: userId, discord: target.id, kind: 'add', value: String(-value) });
  else if (before && mode === 'multiplier') {
    undoId = progressionUndo.encode({ user: userId, discord: target.id, kind: 'mult', value: String(multiplierOf(before)) });
  } else if (before) undoId = progressionUndo.encode({ user: userId, discord: target.id, kind: 'xp', value: String(before.xp) });

  return adjustedView(ctx.ui, {
    discordId: target.id,
    mode,
    value,
    until,
    reason: input.reason,
    result,
    undoId,
    cardId: progressionCard.encode({ user: userId, discord: target.id }),
  });
}

/** "↩ Undo" on an adjust confirmation: writes the previous value back and replaces the message. */
export const progressionUndo = defineComponent({
  id: 'progression:undo',
  module: 'progression',
  kind: 'button',
  params: { user: int(), discord: snowflake(), kind: oneOf(UNDO_KINDS), value: str() },
  access: ADJUST,
  ackMode: 'update',
  run: async (ctx, { user, discord, kind, value }) => {
    const amount = Number(value);
    if (!Number.isFinite(amount)) throw new Error(`progression undo: bad value ${value}`);
    const body: AdjustXpRequest = { reason: ctx.tPublic('progression.adjusted.undoReason') };
    if (kind === 'add') body.add_xp = amount;
    else if (kind === 'xp') body.set_xp = amount;
    else body.set_multiplier = amount;
    const result = await adjustXp(ctx.api, user, body);
    return undoneView(ctx.ui, { discordId: discord, result, cardId: progressionCard.encode({ user, discord }) });
  },
});

/** "✏️ Fix" under a refused value: the adjust form, with the mode picked before. */
export const progressionFix = defineComponent({
  id: 'progression:fix',
  module: 'progression',
  kind: 'button',
  params: { discord: snowflake(), username: str(), member: bool(), mode: oneOf(ADJUST_MODES) },
  access: ADJUST,
  ackMode: 'modal',
  run: async (ctx, { discord, username, member, mode }) => {
    await ctx.showModal(
      adjustFormView(ctx.ui, {
        customId: progressionAdjustForm.encode({ discord, username, member }),
        displayName: username,
        mode,
      }),
    );
  },
});

/** A typed number (`1,5`, `-200`), or `NaN`; empty is `null`. */
function parseNumber(raw: string): number | null {
  const value = raw.trim().replace(',', '.');
  if (!value) return null;
  return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
}

/** The adjust form: the same checks and write as `/xp adjust`. */
export const progressionAdjustForm = defineComponent({
  id: 'progression:adjust-form',
  module: 'progression',
  kind: 'modal',
  params: { discord: snowflake(), username: str(), member: bool() },
  access: ADJUST,
  ackMode: 'reply',
  run: async (ctx, { discord, username, member }) => {
    const field = (id: string): string => {
      try {
        return ctx.fields?.getTextInputValue(id) ?? '';
      } catch {
        return '';
      }
    };
    const [picked] = ctx.fields?.getStringSelectValues(ADJUST_FIELDS.mode) ?? [];
    return adjust(ctx, {
      target: { id: discord, username },
      isMember: member,
      mode: isAdjustMode(picked) ? picked : 'add',
      value: parseNumber(field(ADJUST_FIELDS.value)) ?? Number.NaN,
      days: parseNumber(field(ADJUST_FIELDS.days)),
      reason: field(ADJUST_FIELDS.reason).trim(),
    });
  },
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
        return adjust(ctx, {
          target: { id: target.id, username: target.username },
          isMember: options.getMember('user') !== null,
          mode: isAdjustMode(picked) ? picked : 'add',
          value: options.getNumber('value', true),
          days: options.getInteger('days'),
          reason: options.getString('reason', true).trim(),
        });
      },
    },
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
  commands: [xpCommand, leaderboardCommand],
  components: [
    progressionBoardPage,
    progressionBoardMine,
    progressionCard,
    progressionPick,
    progressionUndo,
    progressionFix,
    progressionAdjustForm,
  ],
});
