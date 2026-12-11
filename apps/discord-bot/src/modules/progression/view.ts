import type {
  APIActionRowComponent,
  APIButtonComponent,
  APIComponentInContainer,
  APIComponentInMessageActionRow,
  APIModalInteractionResponseCallbackData,
} from 'discord.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import {
  multiplierOf,
  type AchievementAnnouncement,
  type ProgressionLeaderboardEntry,
  type ProgressionView,
} from './api.js';

type ActionRow = APIActionRowComponent<APIComponentInMessageActionRow>;

/** What `/xp adjust` changes. */
export const ADJUST_MODES = ['add', 'set', 'level', 'multiplier'] as const;
export type AdjustMode = (typeof ADJUST_MODES)[number];

function seasonArea(ui: Kit, view: Pick<ProgressionView, 'season'>): string {
  return view.season?.name
    ? ui.t('progression.season.area', { season: ui.plain(view.season.name, 60) })
    : ui.t('progression.season.areaNone');
}

/** What is ahead: the next guild rank (with the XP still missing) and the next Guild Pass reward. */
function aheadLines(ui: Kit, view: ProgressionView): string[] {
  const { t } = ui;
  const lines: string[] = [];
  const rank = view.next_guild_rank;
  // The backend always sends `min_level` (and the `min_xp` it derives from the curve).
  if (rank?.name && rank.min_level && rank.min_level > 0) {
    const name = ui.plain(rank.name, 40);
    const missing = Math.max(0, (rank.min_xp ?? 0) - view.xp);
    lines.push(
      missing > 0
        ? t('progression.rankView.nextRank', { rank: name, level: rank.min_level, xp: ui.num(missing, 0) })
        : t('progression.rankView.nextRankAt', { rank: name, level: rank.min_level }),
    );
  }
  const reward = view.next_reward;
  if (reward?.title) {
    lines.push(t('progression.rankView.nextReward', { title: ui.plain(reward.title, 60), level: reward.level }));
  }
  return lines;
}

export interface RankInput {
  /** Whose card it is, for the title. */
  discordId: string;
  view: ProgressionView;
  /** Members ranked this season, when the reader may see the leaderboard. */
  total: number | null;
  /** Custom id of "🏆 Leaderboard"; the leaderboard's first page by default. */
  boardId?: string;
  /** The member's local id, for the "🧑 Profile" link; absent or `null` hides it. */
  userId?: number | null;
}

/**
 * `progressionBoardPage.encode({ page: 1 })`, spelled out so that other modules rendering the XP
 * card (`/me` → XP) get a working "🏆 Leaderboard" without importing the module's components.
 */
export const BOARD_FIRST_PAGE_ID = 'v1:progression:board-page:1';

/**
 * The XP card (the old `/rank`, now behind `/me` → XP, the leaderboard's member picker and the
 * adjust confirmation): level and position, the XP bar, the multiplier and what is left to the
 * next level, then the next guild rank and Guild Pass reward.
 */
export function rankView(ui: Kit, input: RankInput): UiMessage {
  const { t } = ui;
  const { view } = input;
  if (!view.season) {
    return ui.card({
      tone: 'info',
      area: t('progression.rankView.area'),
      compact: true,
      title: t('progression.rankView.noSeasonTitle'),
      body: t('progression.rankView.noSeasonBody'),
    });
  }
  const atTop = view.next_level_at <= 0;
  const xp = ui.num(view.xp, 0);
  const headline = [t('progression.rankView.level', { level: view.level })];
  if (typeof view.rank === 'number' && view.rank > 0) {
    headline.push(
      input.total !== null && !atTop
        ? t('progression.rankView.rankOf', { rank: view.rank, total: input.total })
        : t('progression.rankView.rank', { rank: view.rank }),
    );
  }
  const lines = [
    `### ${atTop ? '👑 ' : ''}${headline.join(' · ')}`,
    atTop
      ? `\`${ui.bar(1, 1)}\` ${t('progression.rankView.xpMax', { xp })}`
      : `\`${ui.bar(view.xp, view.next_level_at)}\` ${t('progression.rankView.xp', { xp, next: ui.num(view.next_level_at, 0) })}`,
  ];
  if (!atTop) {
    const small: string[] = [];
    const multiplier = multiplierOf(view);
    if (multiplier !== 1) small.push(t('progression.rankView.multiplier', { multiplier: ui.num(multiplier) }));
    small.push(t('progression.rankView.toNext', { xp: ui.num(Math.max(0, view.xp_to_next), 0), level: view.level + 1 }));
    lines.push(`-# ${small.join(' · ')}`);
  }

  const blocks: APIComponentInContainer[] = [];
  const ahead = atTop ? [] : aheadLines(ui, view);
  if (ahead.length > 0) blocks.push(ui.separator(), ui.text(ahead.join('\n')));

  const buttons: APIButtonComponent[] = [
    ui.button({ label: t('progression.rankView.board'), customId: input.boardId ?? BOARD_FIRST_PAGE_ID }),
  ];
  if (!atTop && input.userId) buttons.push(ui.openOnSite(`/users/${input.userId}`, t('progression.rankView.profile')));
  return ui.card({
    tone: 'brand',
    area: seasonArea(ui, view),
    title: t('progression.rankView.title', { user: ui.mention.user(input.discordId) }),
    titleLevel: 2,
    body: lines.join('\n'),
    blocks,
    actions: [ui.row(...buttons)],
  });
}

export interface LeaderboardInput {
  entries: readonly ProgressionLeaderboardEntry[];
  page: number;
  pages: number;
  /** The reader's local user id, to mark their own row. */
  userId: number;
  /** The reader's own standing (from `api/progression/me`), shown when off the page. */
  me: Pick<ProgressionView, 'rank' | 'level' | 'xp'> | null;
  season: string | null;
  pageId: (page: number) => string;
  /** Custom id of "📍 My position" (shown when the reader is ranked and off the page). */
  myPositionId: string;
  /** Custom id of the member picker for another member's XP card; `null` hides it. */
  pickId: string | null;
}

const MEDALS = ['🥇', '🥈', '🥉'];

/** `/leaderboard`: one page of the season ranking, and always the reader's own position. */
export function leaderboardView(ui: Kit, input: LeaderboardInput): UiMessage {
  const { t } = ui;
  if (input.entries.length === 0 && input.page <= 1) {
    return ui.card({
      tone: 'info',
      area: t('progression.board.area'),
      compact: true,
      title: t('progression.board.emptyTitle'),
      body: t('progression.board.emptyBody'),
    });
  }
  const you = t('progression.board.you');
  const youLine = (rank: number, level: number, xp: number) =>
    t('progression.board.youLine', { rank, you, level, xp: ui.num(xp, 0) });

  const lines = input.entries.map((entry) => {
    if (entry.user_id === input.userId) return youLine(entry.rank, entry.level, entry.xp);
    const vars = { name: ui.plain(entry.username, 40), level: entry.level, xp: ui.num(entry.xp, 0) };
    return entry.rank >= 1 && entry.rank <= 3
      ? t('progression.board.line', { ...vars, medal: MEDALS[entry.rank - 1] })
      : t('progression.board.lineRank', { ...vars, rank: entry.rank });
  });
  const blocks: APIComponentInContainer[] = [ui.separator(), ui.text(lines.join('\n'))];
  const onPage = input.entries.some((entry) => entry.user_id === input.userId);
  const ranked = input.me && typeof input.me.rank === 'number' && input.me.rank > 0 ? input.me : null;
  if (!onPage && ranked) blocks.push(ui.separator(), ui.text(youLine(ranked.rank!, ranked.level, ranked.xp)));

  const buttons: APIButtonComponent[] = [];
  if (input.pages > 1) buttons.push(...(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }).components as APIButtonComponent[]));
  if (!onPage && ranked) buttons.push(ui.button({ label: t('progression.board.myPosition'), customId: input.myPositionId }));
  const actions: ActionRow[] = [];
  if (buttons.length > 0) actions.push(ui.row(...buttons));
  if (input.pickId) actions.push(ui.row(ui.userSelect({ customId: input.pickId, placeholder: t('progression.board.pickMember') })));

  return ui.card({
    tone: 'brand',
    area: t('progression.board.area'),
    headerExtra: input.season ? [t('progression.season.area', { season: ui.plain(input.season, 60) })] : [],
    title: t('progression.board.title'),
    titleLevel: 2,
    blocks,
    actions,
  });
}

export interface AdjustedInput {
  discordId: string;
  mode: AdjustMode;
  value: number;
  /** When a multiplier expires, if it does. */
  until: string | null;
  reason: string;
  result: ProgressionView;
  /** Custom id of "↩ Undo"; `null` hides it (the previous value could not be read). */
  undoId: string | null;
  /** Custom id of "📈 XP card". */
  cardId: string;
}

function nowLine(ui: Kit, result: ProgressionView): string {
  return ui.t('progression.adjusted.now', { level: result.level, xp: ui.num(result.xp, 0) });
}

/** The officer's confirmation after `/xp adjust`, with Undo and the member's XP card. */
export function adjustedView(ui: Kit, input: AdjustedInput): UiMessage {
  const { t } = ui;
  let title: string;
  switch (input.mode) {
    case 'add':
      title = t('progression.adjusted.add', { sign: input.value < 0 ? '−' : '+', amount: ui.num(Math.abs(input.value), 0) });
      break;
    case 'set':
      title = t('progression.adjusted.set', { amount: ui.num(input.value, 0) });
      break;
    case 'level':
      title = t('progression.adjusted.level', { level: input.value });
      break;
    case 'multiplier':
      title = t('progression.adjusted.multiplier', { multiplier: ui.num(input.value) });
      break;
  }
  const reason = t('progression.adjusted.reason', { reason: ui.plain(input.reason, 200) });
  const lines = [
    input.mode === 'multiplier' && input.until
      ? `${t('progression.adjusted.until', { until: ui.ts(input.until, 'R') })} · ${reason}`
      : reason,
    nowLine(ui, input.result),
  ];
  const buttons: APIButtonComponent[] = [];
  if (input.undoId) buttons.push(ui.button({ label: t('progression.adjusted.undo'), customId: input.undoId, tone: 'danger' }));
  buttons.push(ui.button({ label: t('progression.adjusted.card'), customId: input.cardId }));
  return ui.card({
    tone: 'success',
    area: t('progression.adjusted.area', { user: ui.mention.user(input.discordId) }),
    compact: true,
    title,
    body: lines.join('\n'),
    actions: [ui.row(...buttons)],
  });
}

/** After "↩ Undo": the member's level and XP again as they were. */
export function undoneView(ui: Kit, input: { discordId: string; result: ProgressionView; cardId: string }): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'success',
    area: t('progression.adjusted.area', { user: ui.mention.user(input.discordId) }),
    compact: true,
    title: t('progression.adjusted.undoneTitle'),
    body: nowLine(ui, input.result),
    actions: [ui.row(ui.button({ label: t('progression.adjusted.card'), customId: input.cardId }))],
  });
}

export type InvalidReason = 'add' | 'set' | 'level' | 'multiplier' | 'days';

/** Why an `/xp adjust` value is refused, or `null` when it is fine. */
export function invalidAdjustment(mode: AdjustMode, value: number, days: number | null): InvalidReason | null {
  if (days !== null && mode !== 'multiplier') return 'days';
  switch (mode) {
    case 'add':
      return Number.isSafeInteger(value) && value !== 0 ? null : 'add';
    case 'set':
      return Number.isSafeInteger(value) && value >= 0 ? null : 'set';
    case 'level':
      return Number.isSafeInteger(value) && value >= 1 ? null : 'level';
    case 'multiplier':
      return Number.isFinite(value) && value >= 0 && value <= 5 ? null : 'multiplier';
  }
}

/** A refused value, the range in the text and "✏️ Fix" to send it again from a form. */
export function invalidView(ui: Kit, reason: InvalidReason, fixId: string | null): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'warning',
    area: t('progression.rankView.area'),
    compact: true,
    title: t(`progression.invalid.${reason}Title`),
    body: t(`progression.invalid.${reason}`),
    actions: fixId ? [ui.row(ui.button({ label: t('progression.invalid.fix'), customId: fixId, tone: 'primary' }))] : [],
  });
}

/** Field ids of the adjust form. */
export const ADJUST_FIELDS = { mode: 'mode', value: 'value', reason: 'reason', days: 'days' } as const;

/** The adjust form behind "✏️ Fix", with the mode picked before. */
export function adjustFormView(
  ui: Kit,
  input: { customId: string; displayName: string; mode: AdjustMode },
): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(input.customId, t('progression.form.title', { user: ui.plain(input.displayName, 40) }), [
    ui.selectField(t('progression.form.mode'), {
      customId: ADJUST_FIELDS.mode,
      placeholder: t('progression.form.mode'),
      options: ADJUST_MODES.map((mode) => ({ label: t(`progression.xp.mode.${mode}`), value: mode, default: mode === input.mode })),
    }),
    ui.textField({ customId: ADJUST_FIELDS.value, label: t('progression.form.value'), placeholder: t('progression.form.valuePlaceholder'), maxLength: 12 }),
    ui.textField({
      customId: ADJUST_FIELDS.reason,
      label: t('progression.form.reason'),
      placeholder: t('progression.form.reasonPlaceholder'),
      paragraph: true,
      maxLength: 500,
    }),
    ui.textField({
      customId: ADJUST_FIELDS.days,
      label: t('progression.form.days'),
      placeholder: t('progression.form.daysPlaceholder'),
      required: false,
      maxLength: 4,
    }),
  ]);
}

const DISCORD_ID = /^\d{17,20}$/;

/** The catalog's icon names (the website's icon set) drawn as emoji on Discord. */
const ACHIEVEMENT_ICONS: Readonly<Record<string, string>> = {
  badge: '🎖️',
  'calendar-check': '📅',
  castle: '🏰',
  compass: '🧭',
  crown: '👑',
  diamond: '💎',
  droplet: '🩸',
  flag: '🚩',
  flame: '🔥',
  gem: '💎',
  heart: '❤️',
  hourglass: '⏳',
  landmark: '🏛️',
  map: '🗺️',
  medal: '🏅',
  'message-circle': '💬',
  scale: '⚖️',
  shield: '🛡️',
  star: '⭐',
  sword: '🗡️',
  swords: '⚔️',
  target: '🎯',
  trophy: '🏆',
  video: '🎬',
};

/** An achievement's icon on Discord: an emoji as written, a known icon name as its emoji, else a medal. */
export function achievementIcon(icon: string | null | undefined): string {
  const value = icon?.trim() ?? '';
  if (!value) return '🏅';
  if (/\p{Extended_Pictographic}/u.test(value)) return Array.from(value).slice(0, 8).join('');
  return ACHIEVEMENT_ICONS[value.toLowerCase()] ?? '🏅';
}

/**
 * A rare unlock, posted by the poller in the achievements channel (server language). It pings only
 * the member who earned it.
 */
export function achievementAnnouncement(ui: Kit, item: AchievementAnnouncement): UiMessage {
  const { t } = ui;
  const linked = item.discord_id && DISCORD_ID.test(item.discord_id) ? item.discord_id : null;
  const user = linked ? ui.mention.user(linked) : `**${ui.plain(item.username, 40)}**`;
  const lines = [`### ${t('progression.achievement.earned', { user })}`];
  if (item.description?.trim()) lines.push(ui.plain(item.description, 280));
  const facts: string[] = [];
  if (typeof item.tier === 'number' && item.tier > 0) facts.push(t('progression.achievement.tier', { tier: item.tier }));
  if (Number.isFinite(item.rarity_percent) && item.rarity_percent > 0) {
    facts.push(t('progression.achievement.rarity', { percent: ui.num(item.rarity_percent, 1) }));
  }
  return ui.card({
    tone: 'brand',
    area: t('progression.achievement.area'),
    title: `${achievementIcon(item.icon)} ${ui.plain(item.name, 80)}`,
    titleLevel: 2,
    body: lines.join('\n'),
    footer: facts.length > 0 ? facts.join(' · ') : undefined,
    mentions: linked ? { users: [linked] } : undefined,
  });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('progression.notMember.title', { user: ui.mention.user(discordId) }),
    body: ui.t('progression.notMember.body'),
  });
}
